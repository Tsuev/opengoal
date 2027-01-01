import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  addDays,
  endOfWeek,
  nowISO,
  startOfWeek,
  todayInTZ,
  zonedDateTimeToUTC,
} from './dates.js';
import { autoPlan, capacityOverview, getPlanning, deadlineDate } from './planner.js';
import { activateMode } from './modes.js';
import { updateTemplate, getTemplate, listTemplates, resyncPeriodToNorm, templatePeriodRange, type PeriodRow } from './recurring.js';
import { readSetting, writeSetting } from '../db.js';

export type RescueRequest =
  | { action: 'minutes_left'; minutes: number }
  | { action: 'free_today' }
  | { action: 'free_days'; days: number }
  | { action: 'lighten_week' }
  | { action: 'pause_regular'; until: string }
  | { action: 'replan_week' };

interface BeforeTask {
  id: string;
  title: string;
  status: string;
  planned_date: string | null;
  planned_start: string | null;
  planned_end: string | null;
  deadline: string | null;
  estimated_minutes: number;
}
interface BeforeSession {
  id: string;
  template_id: string;
  planned_date: string;
  status: string;
}

export interface RescuePlan {
  action: string;
  keep: Array<{ kind: 'task' | 'session'; id: string; title: string; date: string | null; start: string | null; end: string | null }>;
  move: Array<{ kind: 'task'; id: string; title: string; from: string | null; to: string | null; start: string | null; end: string | null }>;
  skipSessions: Array<{ id: string; title: string; date: string }>;
  deadlines: Array<{ id: string; title: string; deadline: string; note: string }>;
  loadBefore: LoadSummary;
  loadAfter: LoadSummary;
  suggestions: string[];
  unscheduled?: Array<{ taskId: string; title: string; reason: string }>;
}

export interface LoadSummary {
  weekStart: string;
  weekEnd: string;
  plannedMinutes: number;
  capacityMinutes: number;
  reserveMinutes: number;
  days: Array<{ date: string; usedMinutes: number; capacityMinutes: number }>;
}

class RollbackSignal extends Error {
  plan: RescuePlan;
  constructor(plan: RescuePlan) {
    super('ROLLBACK');
    this.plan = plan;
  }
}

function snapshotRow(sqlite: Database.Database): string {
  const tasks = sqlite.prepare('SELECT * FROM tasks').all();
  const sessions = sqlite.prepare('SELECT * FROM recurring_sessions').all();
  const periods = sqlite.prepare('SELECT * FROM recurring_periods').all();
  const templates = sqlite.prepare('SELECT * FROM recurring_templates').all();
  const modes = sqlite.prepare('SELECT * FROM load_modes').all();
  const settings = sqlite.prepare('SELECT * FROM settings').all();
  return JSON.stringify({ tasks, sessions, periods, templates, modes, settings, takenAt: nowISO() });
}

function restoreSnapshot(sqlite: Database.Database, snapshotJson: string) {
  const snap = JSON.parse(snapshotJson) as Record<string, Array<Record<string, unknown>>>;
  const restoreTable = (table: string, rows: Array<Record<string, unknown>>) => {
    sqlite.prepare(`DELETE FROM ${table}`).run();
    for (const row of rows) {
      const cols = Object.keys(row);
      const stmt = sqlite.prepare(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`,
      );
      const params: Record<string, unknown> = {};
      for (const c of cols) params[c] = (row as any)[c];
      stmt.run(params);
    }
  };
  restoreTable('tasks', snap.tasks ?? []);
  restoreTable('recurring_sessions', snap.sessions ?? []);
  restoreTable('recurring_periods', snap.periods ?? []);
  restoreTable('recurring_templates', snap.templates ?? []);
  restoreTable('load_modes', snap.modes ?? []);
  restoreTable('settings', snap.settings ?? []);
}

function loadSummary(sqlite: Database.Database, tz: string, now: Date, fromDate?: string): LoadSummary {
  const overview = capacityOverview(sqlite, tz, now);
  const today = todayInTZ(tz, now);
  const start = fromDate ?? today;
  const end = endOfWeek(start);
  const days = overview.week
    .filter((d) => d.date >= start && d.date <= end)
    .map((d) => ({ date: d.date, usedMinutes: d.usedMinutes, capacityMinutes: d.capacityMinutes }));
  // include today even if week overview starts Monday; overview covers current week only
  return {
    weekStart: startOfWeek(today),
    weekEnd: end,
    plannedMinutes: days.reduce((s, d) => s + d.usedMinutes, 0),
    capacityMinutes: days.reduce((s, d) => s + d.capacityMinutes, 0),
    reserveMinutes: days.reduce((s, d) => s + Math.max(0, d.capacityMinutes - d.usedMinutes), 0),
    days,
  };
}

function moveTasksFromDates(
  sqlite: Database.Database,
  dates: Set<string>,
  tz: string,
  now: Date,
  opts: { keepPinnedAndDeadlines?: boolean } = {},
) {
  const iso = now.toISOString();
  const tasks = sqlite
    .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND status IN ('today','scheduled','queued','in_progress')")
    .all() as BeforeTask[];
  const moved: string[] = [];
  for (const t of tasks) {
    if (!t.planned_date || !dates.has(t.planned_date)) continue;
    const dl = deadlineDate(t.deadline, tz);
    const hasNearDeadline = dl && dl <= Array.from(dates).sort().pop()!;
    if (opts.keepPinnedAndDeadlines && (hasNearDeadline || (t as any).pinned)) continue;
    sqlite
      .prepare(
        "UPDATE tasks SET status = 'queued', planned_date = NULL, planned_start = NULL, planned_end = NULL, updated_at = ? WHERE id = ?",
      )
      .run(iso, t.id);
    moved.push(t.id);
  }
  // Sessions on these days are skipped (not carried over)
  const sessions = sqlite
    .prepare("SELECT * FROM recurring_sessions WHERE status = 'planned' AND planned_date BETWEEN ? AND ?")
    .all(Array.from(dates).sort()[0], Array.from(dates).sort().slice(-1)[0]) as BeforeSession[];
  for (const s of sessions) {
    if (!dates.has(s.planned_date)) continue;
    sqlite.prepare("UPDATE recurring_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(iso, s.id);
  }
  return { movedTaskIds: moved, cancelledSessionIds: sessions.map((s) => s.id) };
}

function pauseTemplateUntil(sqlite: Database.Database, templateId: string, until: string, tz: string, now: Date) {
  const template = getTemplate(sqlite, templateId);
  if (!template) return;
  const iso = now.toISOString();
  sqlite.prepare('UPDATE recurring_templates SET paused_until = ?, updated_at = ? WHERE id = ?').run(until, iso, templateId);
  const today = todayInTZ(tz, now);
  sqlite
    .prepare(
      "UPDATE recurring_sessions SET status = 'cancelled', updated_at = ? WHERE template_id = ? AND status = 'planned' AND planned_date >= ? AND planned_date <= ?",
    )
    .run(iso, templateId, today, until);
  const { start, end } = templatePeriodRange(template, today);
  const period = sqlite
    .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_start = ?')
    .get(templateId, start) as PeriodRow | undefined;
  if (period) {
    const newNorm = period.period_end <= until ? 0 : period.norm_count;
    resyncPeriodToNorm(sqlite, template, period, newNorm, today, now);
  }
  void end;
}

export function applyRescue(sqlite: Database.Database, req: RescueRequest, tz: string, now: Date = new Date()): RescuePlan & { snapshotId: string } {
  const snapshot = snapshotRow(sqlite);
  const snapshotId = randomUUID();
  const run = sqlite.transaction(() => {
    const result = mutateRescue(sqlite, req, tz, now);
    sqlite
      .prepare('INSERT INTO replan_snapshots (id, reason, snapshot, created_at) VALUES (?, ?, ?, ?)')
      .run(snapshotId, req.action, snapshot, now.toISOString());
    // Keep the last 20 snapshots; older technical records are pruned.
    sqlite
      .prepare('DELETE FROM replan_snapshots WHERE id NOT IN (SELECT id FROM replan_snapshots ORDER BY created_at DESC LIMIT 20)')
      .run();
    return { ...result, snapshotId };
  });
  return run();
}

export function previewRescue(sqlite: Database.Database, req: RescueRequest, tz: string, now: Date = new Date()): RescuePlan {
  let plan: RescuePlan | null = null;
  try {
    sqlite.transaction(() => {
      plan = mutateRescue(sqlite, req, tz, now);
      throw new RollbackSignal(plan);
    })();
  } catch (e) {
    if (e instanceof RollbackSignal) return e.plan;
    throw e;
  }
  if (!plan) throw new Error('PREVIEW_FAILED');
  return plan;
}

function mutateRescue(sqlite: Database.Database, req: RescueRequest, tz: string, now: Date): RescuePlan {
  const today = todayInTZ(tz, now);
  const iso = now.toISOString();
  const planning = getPlanning(sqlite);
  const before = snapshotState(sqlite);
  const loadBefore = loadSummary(sqlite, tz, now);
  const suggestions: string[] = [];
  let unscheduled: Array<{ taskId: string; title: string; reason: string }> = [];

  if (req.action === 'minutes_left') {
    const minutes = Math.max(5, Math.min(720, req.minutes));
    const tasks = sqlite
      .prepare(
        "SELECT * FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status IN ('today','scheduled','in_progress') ORDER BY (deadline IS NOT NULL) DESC, priority ASC, sort_order",
      )
      .all(today) as any[];
    let used = 0;
    const nowMinutes = Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false })
        .format(now)
        .replace(':', ''),
    );
    let cursor = Math.min(nowMinutes, 23 * 60);
    for (const t of tasks) {
      const dl = deadlineDate(t.deadline, tz);
      const mandatory = (dl && dl <= today) || t.pinned;
      const dur = t.estimated_minutes ?? 30;
      if (mandatory || used + dur <= minutes) {
        used += Math.min(dur, minutes);
        if (!mandatory) {
          sqlite
            .prepare('UPDATE tasks SET planned_start = ?, planned_end = ?, updated_at = ? WHERE id = ?')
            .run(
              `${String(Math.floor(cursor / 60)).padStart(2, '0')}:${String(cursor % 60).padStart(2, '0')}`,
              `${String(Math.floor((cursor + dur) / 60) % 24).padStart(2, '0')}:${String((cursor + dur) % 60).padStart(2, '0')}`,
              iso,
              t.id,
            );
          cursor += dur;
        }
      } else {
        sqlite
          .prepare(
            "UPDATE tasks SET status = 'queued', planned_date = NULL, planned_start = NULL, planned_end = NULL, updated_at = ? WHERE id = ?",
          )
          .run(iso, t.id);
      }
    }
    const sessions = sqlite
      .prepare("SELECT * FROM recurring_sessions WHERE planned_date = ? AND status = 'planned'")
      .all(today) as BeforeSession[];
    for (const s of sessions) {
      const tpl = getTemplate(sqlite, s.template_id);
      if (tpl?.mandatory) continue;
      sqlite.prepare("UPDATE recurring_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(iso, s.id);
    }
    const plan = autoPlan(sqlite, {
      startDate: addDays(today, 1),
      endDate: endOfWeek(today),
      includeExisting: false,
      tz,
      now,
    });
    unscheduled = plan.unscheduled;
    if (plan.unscheduled.length) suggestions.push('Часть задач не помещается на этой неделе — перенесите их или уменьшите объём');
  } else if (req.action === 'free_today') {
    moveTasksFromDates(sqlite, new Set([today]), tz, now, { keepPinnedAndDeadlines: true });
    const plan = autoPlan(sqlite, {
      startDate: addDays(today, 1),
      endDate: endOfWeek(today),
      includeExisting: false,
      tz,
      now,
    });
    unscheduled = plan.unscheduled;
  } else if (req.action === 'free_days') {
    const days = Math.max(1, Math.min(30, req.days));
    const dates = new Set<string>();
    for (let i = 0; i < days; i++) dates.add(addDays(today, i));
    moveTasksFromDates(sqlite, dates, tz, now, { keepPinnedAndDeadlines: true });
    const lastFreed = addDays(today, days - 1);
    const plan = autoPlan(sqlite, {
      startDate: addDays(today, days),
      endDate: addDays(lastFreed, 10),
      includeExisting: false,
      tz,
      now,
    });
    unscheduled = plan.unscheduled;
  } else if (req.action === 'lighten_week') {
    // Use loaded mode for the rest of the week, then auto-return.
    activateMode(sqlite, 'loaded', { reason: 'lighten_week', until: endOfWeek(today), tz }, tz, now);
    const plan = autoPlan(sqlite, {
      startDate: today,
      endDate: endOfWeek(today),
      includeExisting: true,
      tz,
      now,
    });
    unscheduled = plan.unscheduled;
    suggestions.push(`Включён облегчённый режим до ${endOfWeek(today)}`);
  } else if (req.action === 'pause_regular') {
    const until = req.until;
    if (!until || until < today) throw new Error('INVALID_UNTIL');
    for (const t of listTemplates(sqlite)) {
      if (t.mandatory) continue;
      pauseTemplateUntil(sqlite, t.id, until, tz, now);
    }
    const paused = readSetting(sqlite, 'pausedPeriods', []) as Array<{ start: string; end: string }>;
    paused.push({ start: today, end: until });
    writeSetting(sqlite, 'pausedPeriods', paused);
    suggestions.push(`Регулярные занятия приостановлены до ${until}`);
  } else if (req.action === 'replan_week') {
    const plan = autoPlan(sqlite, {
      startDate: today,
      endDate: endOfWeek(today),
      includeExisting: true,
      tz,
      now,
    });
    unscheduled = plan.unscheduled;
    suggestions.push(...plan.suggestions);
  }

  const after = snapshotState(sqlite);
  const loadAfter = loadSummary(sqlite, tz, now);
  const plan = buildPlan(sqlite, req.action, before, after, loadBefore, loadAfter, tz, now, suggestions, unscheduled);
  void planning;
  return plan;
}

interface State {
  tasks: Map<string, BeforeTask>;
  sessions: Map<string, BeforeSession & { title: string }>;
}

function snapshotState(sqlite: Database.Database): State {
  const tasks = new Map<string, BeforeTask>();
  for (const t of sqlite
    .prepare('SELECT id, title, status, planned_date, planned_start, planned_end, deadline, estimated_minutes FROM tasks WHERE deleted_at IS NULL')
    .all() as BeforeTask[]) {
    tasks.set(t.id, t);
  }
  const sessions = new Map<string, BeforeSession & { title: string }>();
  for (const s of sqlite
    .prepare(
      `SELECT rs.id, rs.template_id, rs.planned_date, rs.status, t.title FROM recurring_sessions rs
       JOIN recurring_templates t ON t.id = rs.template_id`,
    )
    .all() as Array<BeforeSession & { title: string }>) {
    sessions.set(s.id, s);
  }
  return { tasks, sessions };
}

function buildPlan(
  sqlite: Database.Database,
  action: string,
  before: State,
  after: State,
  loadBefore: LoadSummary,
  loadAfter: LoadSummary,
  tz: string,
  now: Date,
  suggestions: string[],
  unscheduled: Array<{ taskId: string; title: string; reason: string }>,
): RescuePlan {
  const today = todayInTZ(tz, now);
  const keep: RescuePlan['keep'] = [];
  const move: RescuePlan['move'] = [];
  const skipSessions: RescuePlan['skipSessions'] = [];
  const deadlines: RescuePlan['deadlines'] = [];

  for (const [id, t] of after.tasks) {
    const b = before.tasks.get(id);
    if (!b) continue;
    if (b.planned_date !== t.planned_date && ['today', 'scheduled', 'queued', 'in_progress'].includes(b.status)) {
      move.push({
        kind: 'task',
        id,
        title: t.title,
        from: b.planned_date,
        to: t.planned_date,
        start: t.planned_start,
        end: t.planned_end,
      });
    } else if (
      ['today', 'in_progress'].includes(t.status) &&
      t.planned_date === today &&
      ['today', 'scheduled', 'in_progress'].includes(t.status)
    ) {
      keep.push({ kind: 'task', id, title: t.title, date: t.planned_date, start: t.planned_start, end: t.planned_end });
    }
    const dl = deadlineDate(t.deadline, tz);
    if (dl && dl <= addDays(today, 7) && ['today', 'scheduled', 'queued', 'in_progress', 'deferred'].includes(t.status)) {
      let note = 'В работе по плану';
      if (dl < today) note = 'Срок уже прошёл — требует решения';
      else if (b.planned_date !== t.planned_date) note = t.planned_date ? `Перенесена на ${t.planned_date}` : 'Не запланирована';
      deadlines.push({ id, title: t.title, deadline: t.deadline!, note });
    }
  }
  for (const [id, s] of after.sessions) {
    const b = before.sessions.get(id);
    if (!b) continue;
    if (b.status === 'planned' && s.status === 'cancelled') {
      skipSessions.push({ id, title: s.title, date: s.planned_date });
    } else if (s.status === 'planned' && s.planned_date === today) {
      keep.push({ kind: 'session', id, title: s.title, date: s.planned_date, start: null, end: null });
    }
  }
  return {
    action,
    keep,
    move,
    skipSessions,
    deadlines,
    loadBefore,
    loadAfter,
    suggestions,
    unscheduled,
  };
}

export function undoLastRescue(sqlite: Database.Database): { restored: boolean; reason: string | null } {
  const row = sqlite
    .prepare('SELECT id, reason, snapshot FROM replan_snapshots ORDER BY created_at DESC LIMIT 1')
    .get() as { id: string; reason: string; snapshot: string } | undefined;
  if (!row) return { restored: false, reason: null };
  sqlite.transaction(() => {
    restoreSnapshot(sqlite, row.snapshot);
    sqlite.prepare('DELETE FROM replan_snapshots WHERE id = ?').run(row.id);
  })();
  return { restored: true, reason: row.reason };
}

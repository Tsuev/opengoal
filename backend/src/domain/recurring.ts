import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  addDays,
  eachDate,
  endOfMonth,
  endOfWeek,
  minutesFromTime,
  nowISO,
  startOfMonth,
  startOfWeek,
  timeFromMinutes,
  todayInTZ,
  weekdayIndex,
} from './dates.js';
import { readSetting, DEFAULT_PLANNING } from '../db.js';

export interface RecurringTemplateRow {
  id: string;
  title: string;
  description: string;
  category: string;
  goal_id: string | null;
  norm_type: string;
  norm_count: number;
  weekdays: string;
  interval_days: number;
  target_minutes: number;
  min_minutes: number;
  standard_minutes: number;
  active: number;
  paused_until: string | null;
  mandatory: number;
  auto_distribute: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface PeriodRow {
  id: string;
  template_id: string;
  period_start: string;
  period_end: string;
  norm_count: number;
  target_minutes: number;
  mode_id: string | null;
  created_at: string;
}

export interface SessionRow {
  id: string;
  template_id: string;
  period_id: string;
  planned_date: string;
  planned_start: string | null;
  planned_end: string | null;
  status: string;
  actual_minutes: number;
  completed_at: string | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export function listTemplates(sqlite: Database.Database, includeArchived = false) {
  const where = includeArchived ? 'archived_at IS NULL' : 'archived_at IS NULL';
  return sqlite.prepare(`SELECT * FROM recurring_templates WHERE ${where} ORDER BY created_at`).all() as RecurringTemplateRow[];
}

export function getTemplate(sqlite: Database.Database, id: string): RecurringTemplateRow | undefined {
  return sqlite.prepare('SELECT * FROM recurring_templates WHERE id = ? AND archived_at IS NULL').get(id) as
    | RecurringTemplateRow
    | undefined;
}

export function templatePeriodRange(template: RecurringTemplateRow, today: string) {
  if (template.norm_type === 'monthly') {
    return { start: startOfMonth(today), end: endOfMonth(today) };
  }
  if (template.norm_type === 'interval') {
    const anchor = template.created_at.slice(0, 10);
    const diff = Math.floor((new Date(today).getTime() - new Date(anchor).getTime()) / 86400000);
    const step = Math.max(1, template.interval_days);
    const offset = Math.floor(diff / step) * step;
    const start = addDays(anchor, offset);
    return { start, end: addDays(start, step - 1) };
  }
  return { start: startOfWeek(today), end: endOfWeek(today) };
}

export function periodNorm(template: RecurringTemplateRow, periodStart: string, periodEnd: string): number {
  if (template.norm_type === 'daily') {
    const days = Math.round((new Date(periodEnd).getTime() - new Date(periodStart).getTime()) / 86400000) + 1;
    return days * template.norm_count;
  }
  if (template.norm_type === 'interval') return template.norm_count || 1;
  if (template.norm_type === 'weekdays') {
    const days = JSON.parse(template.weekdays || '[]') as number[];
    return days.length || template.norm_count;
  }
  return template.norm_count;
}

export function ensurePeriodForTemplate(
  sqlite: Database.Database,
  template: RecurringTemplateRow,
  today: string,
  now: Date,
  opts: { modeId?: string | null; skipSchedule?: boolean } = {},
): PeriodRow {
  const { start, end } = templatePeriodRange(template, today);
  let period = sqlite
    .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_start = ?')
    .get(template.id, start) as PeriodRow | undefined;
  if (!period) {
    const norm = template.paused_until && template.paused_until >= today ? 0 : periodNorm(template, start, end);
    const target = norm * (template.standard_minutes || 45);
    const id = randomUUID();
    sqlite
      .prepare(
        'INSERT INTO recurring_periods (id, template_id, period_start, period_end, norm_count, target_minutes, mode_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, template.id, start, end, norm, target, opts.modeId ?? null, now.toISOString());
    period = sqlite.prepare('SELECT * FROM recurring_periods WHERE id = ?').get(id) as PeriodRow;
  }
  if (!opts.skipSchedule) {
    ensureSessionsForPeriod(sqlite, template, period, today, now);
  }
  return period;
}

function dayLoadMinutes(sqlite: Database.Database, date: string): number {
  const taskLoad = sqlite
    .prepare(
      "SELECT COALESCE(SUM(estimated_minutes),0) as m FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status NOT IN ('done','cancelled','deferred','inbox')",
    )
    .get(date) as { m: number };
  const sessionLoad = sqlite
    .prepare(
      "SELECT COALESCE(SUM(COALESCE(rs.planned_end, '')) ,0) as x, COUNT(*) as c FROM recurring_sessions rs WHERE rs.planned_date = ? AND rs.status = 'planned'",
    )
    .get(date) as { x: unknown; c: number };
  void sessionLoad;
  const sessionMins = sqlite
    .prepare(
      `SELECT COALESCE(SUM(t.standard_minutes),0) as m FROM recurring_sessions rs JOIN recurring_templates t ON t.id = rs.template_id
       WHERE rs.planned_date = ? AND rs.status IN ('planned','done')`,
    )
    .get(date) as { m: number };
  return (taskLoad?.m ?? 0) + (sessionMins?.m ?? 0);
}

function candidateWeekdays(template: RecurringTemplateRow, days: string[]): string[] {
  if (template.norm_type === 'weekdays') {
    const wanted = JSON.parse(template.weekdays || '[]') as number[];
    if (wanted.length) return days.filter((d) => wanted.includes(weekdayIndex(d)));
  } else if (template.weekdays && template.weekdays !== '[]') {
    const wanted = JSON.parse(template.weekdays) as number[];
    if (wanted.length) return days.filter((d) => wanted.includes(weekdayIndex(d)));
  }
  return days;
}

/**
 * Create planned sessions for the current period. Only the current period is ever
 * materialised, and sessions are never created for days that already passed.
 */
export function ensureSessionsForPeriod(
  sqlite: Database.Database,
  template: RecurringTemplateRow,
  period: PeriodRow,
  today: string,
  now: Date,
): SessionRow[] {
  const existing = sqlite
    .prepare('SELECT * FROM recurring_sessions WHERE period_id = ? ORDER BY planned_date')
    .all(period.id) as SessionRow[];
  const counted = existing.filter((s) => ['planned', 'done', 'skipped'].includes(s.status));
  // Mark past planned sessions as missed (they are not carried over).
  for (const s of existing) {
    if (s.status === 'planned' && s.planned_date < today) {
      sqlite
        .prepare("UPDATE recurring_sessions SET status = 'missed', updated_at = ? WHERE id = ?")
        .run(now.toISOString(), s.id);
    }
  }
  const needed = Math.max(0, period.norm_count - counted.length);
  if (needed === 0 || template.paused_until && template.paused_until >= today) return existing;

  const periodDays = eachDate(period.period_start, period.period_end);
  const startFrom = period.period_start < today ? today : period.period_start;
  let candidates = periodDays.filter((d) => d >= startFrom);
  candidates = candidateWeekdays(template, candidates);
  // one occurrence of the same habit per day
  const usedDates = new Set(
    sqlite
      .prepare("SELECT planned_date FROM recurring_sessions WHERE template_id = ? AND status IN ('planned','done','skipped')")
      .all(template.id)
      .map((r) => (r as { planned_date: string }).planned_date),
  );
  candidates = candidates.filter((d) => !usedDates.has(d));
  if (candidates.length === 0) return existing;
  const planning = readSetting(sqlite, 'planning', DEFAULT_PLANNING);
  const explicitDays = (() => {
    try {
      return JSON.parse(template.weekdays || '[]') as number[];
    } catch {
      return [];
    }
  })();
  if ((planning.minFreeDaysPerWeek ?? 1) > 0 && template.norm_type === 'weekly' && !explicitDays.includes(6)) {
    const withoutSunday = candidates.filter((d) => weekdayIndex(d) !== 6);
    if (withoutSunday.length >= needed) candidates = withoutSunday;
  }

  // Auto-distribute: pick lowest-load days, keeping them spaced out.
  const scored = candidates.map((date) => ({
    date,
    load: dayLoadMinutes(sqlite, date),
    weekday: weekdayIndex(date),
  }));
  const chosen: string[] = [];
  const remaining = Math.min(needed, scored.length);
  const sortedByLoad = [...scored].sort((a, b) => a.load - b.load || a.date.localeCompare(b.date));
  for (let i = 0; i < remaining; i++) {
    if (template.auto_distribute) {
      // Prefer days far from already chosen ones, avoid packing consecutive days when spread possible.
      const pool = sortedByLoad.filter((s) => !chosen.includes(s.date));
      pool.sort((a, b) => {
        const distA = chosen.length ? Math.min(...chosen.map((c) => Math.abs(new Date(a.date).getTime() - new Date(c).getTime()))) : 999;
        const distB = chosen.length ? Math.min(...chosen.map((c) => Math.abs(new Date(b.date).getTime() - new Date(c).getTime()))) : 999;
        if (a.load !== b.load) return a.load - b.load;
        return distB - distA;
      });
      chosen.push(pool[0].date);
    } else {
      chosen.push(sortedByLoad[i].date);
    }
  }
  chosen.sort();
  const duration = template.standard_minutes || Math.round((template.target_minutes || 45) / Math.max(1, template.norm_count));
  const created: SessionRow[] = [];
  for (const date of chosen) {
    const id = randomUUID();
    const startMin = findSessionStart(sqlite, date, duration, planning);
    const start = timeFromMinutes(startMin);
    const end = timeFromMinutes(startMin + duration);
    sqlite
      .prepare(
        `INSERT INTO recurring_sessions (id, template_id, period_id, planned_date, planned_start, planned_end, status, actual_minutes, completed_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'planned', 0, NULL, '', ?, ?)`,
      )
      .run(id, template.id, period.id, date, start, end, now.toISOString(), now.toISOString());
    created.push(sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(id) as SessionRow);
  }
  return created;
}

/** Finds a non-overlapping start time for a session within the day's free windows. */
function findSessionStart(
  sqlite: Database.Database,
  date: string,
  duration: number,
  planning: { days?: Record<string, any>; sleepEnd?: string },
): number {
  const weekdayKey = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][weekdayIndex(date)];
  const dayPlan = planning.days?.[weekdayKey];
  if (!dayPlan) return 10 * 60;
  let start = minutesFromTime(dayPlan.start || '09:00');
  let end = minutesFromTime(dayPlan.end || '22:00');
  if (planning.sleepEnd) {
    const sleepEnd = minutesFromTime(planning.sleepEnd);
    if (sleepEnd > start && sleepEnd < end) start = sleepEnd;
  }
  const windows: Array<{ start: number; end: number }> = [];
  if (!dayPlan.weekend && dayPlan.workStart && dayPlan.workEnd) {
    const ws = minutesFromTime(dayPlan.workStart);
    const we = minutesFromTime(dayPlan.workEnd);
    if (ws > start) windows.push({ start, end: Math.min(ws, end) });
    if (we < end) windows.push({ start: Math.max(we, start), end });
  } else {
    windows.push({ start, end });
  }
  const busy: Array<{ start: number; end: number }> = [];
  const sessionRows = sqlite
    .prepare("SELECT planned_start, planned_end FROM recurring_sessions WHERE planned_date = ? AND status = 'planned' AND planned_start IS NOT NULL")
    .all(date) as Array<{ planned_start: string; planned_end: string }>;
  for (const s of sessionRows) {
    busy.push({ start: minutesFromTime(s.planned_start), end: minutesFromTime(s.planned_end) });
  }
  const taskRows = sqlite
    .prepare(
      "SELECT planned_start, planned_end FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND planned_start IS NOT NULL AND status NOT IN ('done','cancelled','deferred','inbox')",
    )
    .all(date) as Array<{ planned_start: string; planned_end: string }>;
  for (const t of taskRows) {
    busy.push({ start: minutesFromTime(t.planned_start), end: minutesFromTime(t.planned_end) });
  }
  busy.sort((a, b) => a.start - b.start);
  for (const w of windows) {
    let cursor = Math.max(w.start, 9 * 60);
    for (const b of busy) {
      if (b.end <= cursor) continue;
      if (b.start >= w.end) break;
      if (b.start - cursor >= duration) return cursor;
      cursor = Math.max(cursor, b.end);
    }
    if (w.end - cursor >= duration) return cursor;
  }
  // No gap found: place after the latest busy block but keep it readable.
  const maxStart = Math.max(9 * 60, end - duration);
  return Math.min(maxStart, 21 * 60);
}

export function ensureAllCurrentPeriods(
  sqlite: Database.Database,
  tz: string,
  now: Date = new Date(),
  modeId?: string | null,
): void {
  const today = todayInTZ(tz, now);
  const activeModeId = modeId ?? (readSetting(sqlite, 'activeModeId', 'normal') as string);
  // Past planned sessions are marked missed and never carried over.
  sqlite
    .prepare("UPDATE recurring_sessions SET status = 'missed', updated_at = ? WHERE status = 'planned' AND planned_date < ?")
    .run(now.toISOString(), today);
  const templates = listTemplates(sqlite);
  for (const t of templates) {
    ensurePeriodForTemplate(sqlite, t, today, now, { modeId: activeModeId });
  }
  // Expire paused templates
  for (const t of templates) {
    if (t.paused_until && t.paused_until < today) {
      sqlite.prepare('UPDATE recurring_templates SET paused_until = NULL, updated_at = ? WHERE id = ?').run(now.toISOString(), t.id);
    }
  }
}

export function createTemplate(sqlite: Database.Database, input: Record<string, any>, now: Date) {
  const id = input.id ?? randomUUID();
  const iso = now.toISOString();
  sqlite
    .prepare(
      `INSERT INTO recurring_templates (id, title, description, category, goal_id, norm_type, norm_count, weekdays, interval_days, target_minutes, min_minutes, standard_minutes, active, paused_until, mandatory, auto_distribute, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.title,
      input.description ?? '',
      input.category ?? '',
      input.goalId ?? null,
      input.normType ?? 'weekly',
      input.normCount ?? 1,
      JSON.stringify(input.weekdays ?? []),
      input.intervalDays ?? 2,
      input.targetMinutes ?? (input.standardMinutes ?? 45) * (input.normCount ?? 1),
      input.minMinutes ?? 15,
      input.standardMinutes ?? 45,
      input.active === false ? 0 : 1,
      input.pausedUntil ?? null,
      input.mandatory ? 1 : 0,
      input.autoDistribute === false ? 0 : 1,
      iso,
      iso,
    );
  return getTemplate(sqlite, id)!;
}

export function updateTemplate(sqlite: Database.Database, id: string, patch: Record<string, any>, now: Date, tz: string) {
  const existing = getTemplate(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const map: Record<string, string> = {
    title: 'title',
    description: 'description',
    category: 'category',
    goalId: 'goal_id',
    normType: 'norm_type',
    normCount: 'norm_count',
    intervalDays: 'interval_days',
    targetMinutes: 'target_minutes',
    minMinutes: 'min_minutes',
    standardMinutes: 'standard_minutes',
    active: 'active',
    pausedUntil: 'paused_until',
    mandatory: 'mandatory',
    autoDistribute: 'auto_distribute',
  };
  const sets: string[] = ['updated_at = @updated_at'];
  const params: Record<string, unknown> = { id, updated_at: now.toISOString() };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'weekdays') {
      sets.push('weekdays = @weekdays');
      params.weekdays = JSON.stringify(value ?? []);
      continue;
    }
    const col = map[key];
    if (!col || value === undefined) continue;
    sets.push(`${col} = @${col}`);
    params[col] = typeof value === 'boolean' ? (value ? 1 : 0) : value;
  }
  sqlite.prepare(`UPDATE recurring_templates SET ${sets.join(', ')} WHERE id = @id`).run(params);
  const updated = getTemplate(sqlite, id)!;
  // Norm change: update only current period, preserving history and done sessions.
  const today = todayInTZ(tz, now);
  const { start, end } = templatePeriodRange(updated, today);
  const period = sqlite
    .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_start = ?')
    .get(id, start) as PeriodRow | undefined;
  if (period && (patch.normCount !== undefined || patch.weekdays !== undefined || patch.normType !== undefined)) {
    const newNorm =
      updated.paused_until && updated.paused_until >= today
        ? 0
        : periodNorm(updated, start, end);
    resyncPeriodToNorm(sqlite, updated, period, newNorm, today, now);
  }
  if (patch.pausedUntil !== undefined) {
    if (updated.paused_until && updated.paused_until >= today) {
      sqlite
        .prepare("UPDATE recurring_sessions SET status = 'cancelled', updated_at = ? WHERE template_id = ? AND status = 'planned' AND planned_date > ?")
        .run(now.toISOString(), id, today);
    }
    if (period) {
      const norm =
        updated.paused_until && updated.paused_until >= today ? 0 : periodNorm(updated, start, end);
      resyncPeriodToNorm(sqlite, updated, period, norm, today, now);
    }
  }
  return updated;
}

export function resyncPeriodToNorm(
  sqlite: Database.Database,
  template: RecurringTemplateRow,
  period: PeriodRow,
  newNorm: number,
  today: string,
  now: Date,
  modeId?: string | null,
) {
  const iso = now.toISOString();
  const sessions = sqlite
    .prepare('SELECT * FROM recurring_sessions WHERE period_id = ? ORDER BY planned_date')
    .all(period.id) as SessionRow[];
  const keptDone = sessions.filter((s) => s.status === 'done' || s.status === 'skipped');
  const planned = sessions.filter((s) => s.status === 'planned' && s.planned_date >= today);
  // Keep already completed/skipped; if they already exceed the new norm, drop future plans.
  const needed = Math.max(0, newNorm - keptDone.length);
  if (planned.length > needed) {
    const toRemove = planned.slice(needed);
    const del = sqlite.prepare('DELETE FROM recurring_sessions WHERE id = ?');
    for (const s of toRemove) del.run(s.id);
  }
  sqlite
    .prepare('UPDATE recurring_periods SET norm_count = ?, target_minutes = ?, mode_id = COALESCE(?, mode_id) WHERE id = ?')
    .run(newNorm, newNorm * template.standard_minutes, modeId ?? null, period.id);
  const updatedPeriod = sqlite.prepare('SELECT * FROM recurring_periods WHERE id = ?').get(period.id) as PeriodRow;
  ensureSessionsForPeriod(sqlite, template, updatedPeriod, today, now);
  return updatedPeriod;
}

export function applyModeToTemplates(
  sqlite: Database.Database,
  mode: { id: string; name: string; builtin: number; items: Array<{ templateId?: string | null; title: string; category?: string; count: number; minutes?: number; normType?: string }> },
  today: string,
  now: Date,
) {
  const templates = listTemplates(sqlite);
  for (const t of templates) {
    const matched = mode.items.find(
      (it) =>
        (it.templateId && it.templateId === t.id) ||
        normTitle(it.title) === normTitle(t.title) ||
        (it.category && normTitle(it.category) === normTitle(t.category) && normTitle(it.title) === normTitle(t.title)),
    );
    const { start, end } = templatePeriodRange(t, today);
    let period = sqlite
      .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_start = ?')
      .get(t.id, start) as PeriodRow | undefined;
    if (!period) {
      const norm = matched ? matched.count : t.mandatory || mode.builtin === 0 ? periodNorm(t, start, end) : 0;
      period = ensurePeriodForTemplate(sqlite, t, today, now, { skipSchedule: true, modeId: mode.id });
      sqlite.prepare('UPDATE recurring_periods SET norm_count = ? WHERE id = ?').run(norm, period.id);
      period = sqlite.prepare('SELECT * FROM recurring_periods WHERE id = ?').get(period.id) as PeriodRow;
    }
    let norm: number;
    if (matched) {
      norm = matched.count;
    } else if (t.mandatory) {
      norm = t.norm_count;
    } else if (mode.builtin && mode.id === 'crisis') {
      norm = 0;
    } else if (mode.builtin && mode.id === 'normal') {
      norm = periodNorm(t, start, end);
    } else {
      norm = periodNorm(t, start, end);
    }
    resyncPeriodToNorm(sqlite, t, period, norm, today, now, mode.id);
    if (matched?.minutes) {
      sqlite
        .prepare('UPDATE recurring_templates SET standard_minutes = ?, updated_at = ? WHERE id = ?')
        .run(matched.minutes, now.toISOString(), t.id);
    }
  }
}

function normTitle(s: string): string {
  return (s || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

export function completeSession(
  sqlite: Database.Database,
  sessionId: string,
  actualMinutes: number | undefined,
  note: string,
  now: Date,
) {
  const s = sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
  if (!s) throw new Error('NOT_FOUND');
  const t = getTemplate(sqlite, s.template_id);
  const minutes = actualMinutes ?? (t?.standard_minutes || 30);
  const iso = now.toISOString();
  sqlite
    .prepare("UPDATE recurring_sessions SET status = 'done', actual_minutes = ?, completed_at = ?, note = ?, updated_at = ? WHERE id = ?")
    .run(minutes, iso, note, iso, sessionId);
  sqlite
    .prepare(
      "INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, NULL, 'session_done', '', NULL, NULL, ?, ?)",
    )
    .run(randomUUID(), `Занятие выполнено: ${t?.title ?? 'регулярное занятие'} (${minutes} мин)`, iso);
  return sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow;
}

export function skipSession(sqlite: Database.Database, sessionId: string, now: Date) {
  const s = sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
  if (!s) throw new Error('NOT_FOUND');
  const iso = now.toISOString();
  sqlite
    .prepare("UPDATE recurring_sessions SET status = 'skipped', updated_at = ? WHERE id = ?")
    .run(iso, sessionId);
  const t = getTemplate(sqlite, s.template_id);
  sqlite
    .prepare(
      "INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, NULL, 'session_skipped', '', NULL, NULL, ?, ?)",
    )
    .run(randomUUID(), `Пропущено занятие: ${t?.title ?? 'регулярное занятие'}`, iso);
  return sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow;
}

export function uncompleteSession(sqlite: Database.Database, sessionId: string, now: Date, tz = 'Europe/Moscow') {
  const s = sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
  if (!s) throw new Error('NOT_FOUND');
  const status = s.planned_date < todayInTZ(tz, now) ? 'missed' : 'planned';
  sqlite
    .prepare('UPDATE recurring_sessions SET status = ?, actual_minutes = 0, completed_at = NULL, updated_at = ? WHERE id = ?')
    .run(status, now.toISOString(), sessionId);
  return sqlite.prepare('SELECT * FROM recurring_sessions WHERE id = ?').get(sessionId) as SessionRow;
}

export function parseWeekdays(value: unknown): number[] {
  if (Array.isArray(value)) return value.map(Number).filter((n) => n >= 0 && n <= 6);
  try {
    return parseWeekdays(JSON.parse(String(value || '[]')));
  } catch {
    return [];
  }
}

export function nowIsoSafe(): string {
  return nowISO();
}

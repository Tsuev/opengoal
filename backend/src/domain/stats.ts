import type Database from 'better-sqlite3';
import { readSetting } from '../db.js';
import {
  addDays,
  dateInTZ,
  eachDate,
  endOfWeek,
  startOfWeek,
  todayInTZ,
  weekdayIndex,
} from './dates.js';
import { listGoals, goalProgress, type GoalRow } from './goals.js';

export interface PeriodStats {
  from: string;
  to: string;
  planCompletionPercent: number | null;
  tasksPlanned: number;
  tasksCompleted: number;
  planDoneTasks: number;
  planSessionsDone: number;
  sessionsPlanned: number;
  missedSessions: number;
  skippedSessions: number;
  deferredCount: number;
  plannedMinutes: number;
  actualMinutes: number;
  byCategory: Array<{ category: string; plannedMinutes: number; actualMinutes: number; done: number }>;
  daily: Array<{
    date: string;
    plannedTasks: number;
    doneTasks: number;
    plannedSessions: number;
    doneSessions: number;
    actualMinutes: number;
    plannedMinutes: number;
  }>;
  goals: Array<{
    id: string;
    title: string;
    category: string;
    percent: number;
    status: string;
    forecast: ReturnType<typeof goalProgress>['forecast'];
  }>;
  modes: Array<{ id: string; mode_name: string; started_at: string; ended_at: string | null; reason: string }>;
  habitStability: Array<{
    templateId: string;
    title: string;
    category: string;
    periods: number;
    norm: number;
    done: number;
    skipped: number;
    missed: number;
    rate: number;
  }>;
  productiveDays: Array<{ weekday: number; label: string; completed: number; minutes: number }>;
  frequentlyDeferred: Array<{ id: string; title: string; deferCount: number }>;
}

const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function computePeriodStats(sqlite: Database.Database, from: string, to: string, tz: string): PeriodStats {
  const tasks = sqlite
    .prepare(
      `SELECT * FROM tasks WHERE deleted_at IS NULL AND planned_date BETWEEN ? AND ? AND status NOT IN ('cancelled','inbox')`,
    )
    .all(from, to) as any[];
  const doneDate = (iso: string | null) => (iso ? dateInTZ(new Date(iso), tz) : null);
  const completedTasks = sqlite
    .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND completed_at IS NOT NULL AND status = 'done'")
    .all() as any[];
  const completedInRange = completedTasks.filter((t) => {
    const d = doneDate(t.completed_at);
    return d && d >= from && d <= to;
  });

  const sessions = sqlite
    .prepare(
      `SELECT rs.*, t.title as template_title, t.category as template_category, t.standard_minutes as standard_minutes
       FROM recurring_sessions rs JOIN recurring_templates t ON t.id = rs.template_id
       WHERE rs.planned_date BETWEEN ? AND ? AND rs.status != 'cancelled'`,
    )
    .all(from, to) as any[];

  const planTasks = tasks.filter((t) => t.status !== 'deferred');
  const planDoneTasks = planTasks.filter((t) => t.status === 'done').length;
  const planSessions = sessions.filter((s) => s.status !== 'cancelled');
  const planSessionsDone = planSessions.filter((s) => s.status === 'done').length;
  const missed = planSessions.filter((s) => s.status === 'missed').length;
  const skipped = planSessions.filter((s) => s.status === 'skipped').length;
  const denominator = planTasks.length + planSessions.length;
  const completion = denominator > 0 ? Math.round(((planDoneTasks + planSessionsDone) / denominator) * 1000) / 10 : null;

  const deferredCount = (
    sqlite
      .prepare(
        "SELECT COUNT(*) as c FROM task_history WHERE change_type = 'deferred' AND substr(created_at,1,10) BETWEEN ? AND ?",
      )
      .get(from, to) as { c: number }
  ).c;

  const catMap = new Map<string, { plannedMinutes: number; actualMinutes: number; done: number }>();
  const addCat = (cat: string, planned: number, actual: number, done: boolean) => {
    const key = cat || 'Без категории';
    if (!catMap.has(key)) catMap.set(key, { plannedMinutes: 0, actualMinutes: 0, done: 0 });
    const c = catMap.get(key)!;
    c.plannedMinutes += planned;
    c.actualMinutes += actual;
    if (done) c.done++;
  };
  for (const t of planTasks) {
    addCat(t.category, t.estimated_minutes, t.status === 'done' ? t.actual_minutes : 0, t.status === 'done');
  }
  for (const s of planSessions) {
    addCat(
      s.template_category,
      s.standard_minutes ?? 30,
      s.status === 'done' ? s.actual_minutes : 0,
      s.status === 'done',
    );
  }

  const plannedMinutes =
    planTasks.reduce((sum, t) => sum + (t.estimated_minutes ?? 0), 0) +
    planSessions.reduce((sum, s) => sum + (s.standard_minutes ?? 0), 0);
  const actualMinutes =
    planTasks.filter((t) => t.status === 'done').reduce((sum, t) => sum + (t.actual_minutes ?? 0), 0) +
    planSessions.filter((s) => s.status === 'done').reduce((sum, s) => sum + (s.actual_minutes ?? 0), 0);

  const daily = eachDate(from, to).map((date) => {
    const dayTasks = planTasks.filter((t) => t.planned_date === date);
    const daySessions = planSessions.filter((s) => s.planned_date === date);
    return {
      date,
      plannedTasks: dayTasks.length,
      doneTasks: dayTasks.filter((t) => t.status === 'done').length,
      plannedSessions: daySessions.length,
      doneSessions: daySessions.filter((s) => s.status === 'done').length,
      actualMinutes:
        dayTasks.filter((t) => t.status === 'done').reduce((s, t) => s + (t.actual_minutes ?? 0), 0) +
        daySessions.filter((s) => s.status === 'done').reduce((s, x) => s + (x.actual_minutes ?? 0), 0),
      plannedMinutes:
        dayTasks.reduce((s, t) => s + (t.estimated_minutes ?? 0), 0) +
        daySessions.reduce((s, x) => s + (x.standard_minutes ?? 0), 0),
    };
  });

  // habit stability per template
  const templateRows = sqlite.prepare('SELECT * FROM recurring_templates WHERE archived_at IS NULL').all() as any[];
  const habitStability = templateRows.map((tpl) => {
    const periods = sqlite
      .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_end >= ? AND period_start <= ?')
      .all(tpl.id, from, to) as any[];
    let norm = 0;
    let done = 0;
    let skipped = 0;
    let missed = 0;
    for (const p of periods) {
      const ss = sqlite.prepare('SELECT * FROM recurring_sessions WHERE period_id = ?').all(p.id) as any[];
      norm += p.norm_count;
      done += ss.filter((s) => s.status === 'done').length;
      skipped += ss.filter((s) => s.status === 'skipped').length;
      missed += ss.filter((s) => s.status === 'missed').length;
    }
    const accountable = done + skipped + missed;
    return {
      templateId: tpl.id,
      title: tpl.title,
      category: tpl.category,
      periods: periods.length,
      norm,
      done,
      skipped,
      missed,
      rate: accountable > 0 ? Math.round((done / accountable) * 100) : 0,
    };
  });

  // productive weekdays
  const prodMap = new Map<number, { completed: number; minutes: number }>();
  for (let i = 0; i < 7; i++) prodMap.set(i, { completed: 0, minutes: 0 });
  const countEvent = (date: string | null, minutes: number) => {
    if (!date) return;
    const idx = weekdayIndex(date);
    const p = prodMap.get(idx)!;
    p.completed += 1;
    p.minutes += minutes;
  };
  for (const t of completedInRange) countEvent(doneDate(t.completed_at), t.actual_minutes ?? 0);
  for (const s of sessions.filter((x) => x.status === 'done')) countEvent(s.planned_date, s.actual_minutes ?? 0);
  const productiveDays = Array.from(prodMap.entries()).map(([weekday, v]) => ({
    weekday,
    label: WEEKDAY_LABELS[weekday],
    ...v,
  }));

  const frequentlyDeferred = (
    sqlite
      .prepare(
        `SELECT id, title, defer_count FROM tasks WHERE deleted_at IS NULL AND defer_count > 0 ORDER BY defer_count DESC, updated_at DESC LIMIT 10`,
      )
      .all() as Array<{ id: string; title: string; defer_count: number }>
  ).map((r) => ({ id: r.id, title: r.title, deferCount: r.defer_count }));

  const modes = sqlite
    .prepare(
      `SELECT id, mode_name, started_at, ended_at, reason FROM mode_history
       WHERE (ended_at IS NULL OR substr(ended_at,1,10) >= ?) AND substr(started_at,1,10) <= ?
       ORDER BY started_at DESC`,
    )
    .all(from, to) as PeriodStats['modes'];

  const goals = listGoals(sqlite).map((g) => {
    const p = goalProgress(sqlite, g);
    return {
      id: g.id,
      title: g.title,
      category: g.category,
      percent: p.percent,
      status: g.status,
      forecast: p.forecast,
    };
  });

  return {
    from,
    to,
    planCompletionPercent: completion,
    tasksPlanned: planTasks.length,
    tasksCompleted: completedInRange.length,
    planDoneTasks,
    planSessionsDone,
    sessionsPlanned: planSessions.length,
    missedSessions: missed,
    skippedSessions: skipped,
    deferredCount,
    plannedMinutes,
    actualMinutes,
    byCategory: Array.from(catMap.entries())
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.plannedMinutes - a.plannedMinutes),
    daily,
    goals,
    modes,
    habitStability,
    productiveDays,
    frequentlyDeferred,
  };
}

export function calendarActivity(sqlite: Database.Database, year: number, tz: string) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const stats = computePeriodStats(sqlite, from, to, tz);
  const byDate = new Map(stats.daily.map((d) => [d.date, d]));
  return eachDate(from, to).map((date) => {
    const d = byDate.get(date)!;
    const done = d.doneTasks + d.doneSessions;
    const planned = d.plannedTasks + d.plannedSessions;
    const level = done === 0 ? 0 : done <= 1 ? 1 : done <= 3 ? 2 : done <= 5 ? 3 : 4;
    return { date, done, planned, minutes: d.actualMinutes, level };
  });
}

export function weeklyEfficiencyCheck(sqlite: Database.Database, tz: string, now: Date = new Date()) {
  const today = todayInTZ(tz, now);
  const currentWeekStart = startOfWeek(today);
  const weeks: Array<{ weekStart: string; weekEnd: string; percent: number | null; excluded: boolean; reason?: string }> = [];
  const paused = readSetting(sqlite, 'pausedPeriods', []) as Array<{ start: string; end: string; reason?: string }>;
  const crisis = sqlite.prepare("SELECT started_at, ended_at FROM mode_history WHERE mode_id = 'crisis'").all() as Array<{
    started_at: string;
    ended_at: string | null;
  }>;
  for (let i = 3; i >= 1; i--) {
    // Evaluate the last three completed weeks, not the current one.
    const weekStart = addDays(currentWeekStart, -7 * i);
    const weekEnd = endOfWeek(weekStart);
    const pausedOverlap = paused.some((p) => p.start <= weekEnd && p.end >= weekStart);
    const crisisOverlap = crisis.some((c) => {
      const cs = dateInTZ(new Date(c.started_at), tz);
      const ce = c.ended_at ? dateInTZ(new Date(c.ended_at), tz) : today;
      return cs <= weekEnd && ce >= weekStart;
    });
    if (pausedOverlap || crisisOverlap) {
      weeks.push({
        weekStart,
        weekEnd,
        percent: null,
        excluded: true,
        reason: pausedOverlap ? 'Официальная пауза' : 'Кризисный режим',
      });
      continue;
    }
    const stats = computePeriodStats(sqlite, weekStart, weekEnd, tz);
    const hasPlan = stats.tasksPlanned + stats.sessionsPlanned > 0;
    weeks.push({
      weekStart,
      weekEnd,
      percent: hasPlan ? stats.planCompletionPercent : null,
      excluded: !hasPlan,
      reason: hasPlan ? undefined : 'Нет запланированной нагрузки',
    });
  }
  const active = weeks.filter((w) => !w.excluded && w.percent !== null);
  const threeBelow = active.length === 3 && active.every((w) => (w.percent ?? 0) < 70);
  return {
    triggered: threeBelow,
    weeks,
    message: threeBelow
      ? 'Три недели подряд выполнение ниже 70%. Стоит пересмотреть недельные нормы.'
      : null,
  };
}

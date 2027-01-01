import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readSetting, DEFAULT_PLANNING } from '../db.js';
import {
  addDays,
  dateInTZ,
  eachDate,
  endOfWeek,
  minutesFromTime,
  nowISO,
  startOfWeek,
  timeFromMinutes,
  todayInTZ,
  weekdayKey,
  zonedDateTimeToUTC,
} from './dates.js';
import { ensureAllCurrentPeriods, getTemplate, type SessionRow } from './recurring.js';

export interface DayConfig {
  available: boolean;
  weekend: boolean;
  start: string;
  end: string;
  workStart: string;
  workEnd: string;
}

export interface PlanningSettings {
  timezone: string;
  reservePercent: number;
  maxFlexPerDay: number;
  maxDeepEvening: number;
  minFreeDaysPerWeek: number;
  maxDailyMinutes: number;
  days: Record<string, DayConfig>;
  sleepStart: string;
  sleepEnd: string;
}

export interface Interval {
  start: number;
  end: number;
}

export function getPlanning(sqlite: Database.Database): PlanningSettings {
  const raw = readSetting(sqlite, 'planning', DEFAULT_PLANNING) as PlanningSettings;
  return {
    ...DEFAULT_PLANNING,
    ...raw,
    days: { ...DEFAULT_PLANNING.days, ...(raw.days ?? {}) },
  };
}

export function dayConfig(planning: PlanningSettings, date: string): DayConfig {
  return planning.days[weekdayKey(date)] ?? DEFAULT_PLANNING.days.mon;
}

/** Free personal intervals of a day (available window minus work hours). */
export function freeIntervals(planning: PlanningSettings, date: string): Interval[] {
  const cfg = dayConfig(planning, date);
  if (!cfg.available) return [];
  let start = minutesFromTime(cfg.start);
  let end = minutesFromTime(cfg.end);
  if (end <= start) return [];
  if (planning.sleepEnd) {
    const sleepEnd = minutesFromTime(planning.sleepEnd);
    if (sleepEnd > start && sleepEnd < end) start = sleepEnd;
  }
  let intervals: Interval[] = [{ start, end }];
  if (!cfg.weekend && cfg.workStart && cfg.workEnd) {
    const ws = minutesFromTime(cfg.workStart);
    const we = minutesFromTime(cfg.workEnd);
    if (we > ws) {
      const next: Interval[] = [];
      for (const iv of intervals) {
        if (we <= iv.start || ws >= iv.end) {
          next.push(iv);
        } else {
          if (ws > iv.start) next.push({ start: iv.start, end: Math.min(ws, iv.end) });
          if (we < iv.end) next.push({ start: Math.max(we, iv.start), end: iv.end });
        }
      }
      intervals = next;
    }
  }
  return intervals.filter((iv) => iv.end > iv.start);
}

export function freeMinutes(planning: PlanningSettings, date: string): number {
  return freeIntervals(planning, date).reduce((sum, iv) => sum + (iv.end - iv.start), 0);
}

export function plannedCapacity(planning: PlanningSettings, date: string): number {
  const reserve = Math.min(90, Math.max(0, planning.reservePercent ?? 30));
  const usable = Math.floor((freeMinutes(planning, date) * (100 - reserve)) / 100);
  return Math.max(0, Math.min(usable, planning.maxDailyMinutes ?? usable));
}

function taskMinutes(row: any): number {
  return row.estimated_minutes ?? 30;
}

export function deadlineDate(deadline: string | null | undefined, tz: string): string | null {
  if (!deadline) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return deadline;
  const d = new Date(deadline);
  if (Number.isNaN(d.getTime())) return deadline.slice(0, 10);
  return dateInTZ(d, tz);
}

function priorityRank(p: string): number {
  return { p0: 0, p1: 1, p2: 2, p3: 3 }[p] ?? 2;
}

export function dayScheduleLoad(
  sqlite: Database.Database,
  date: string,
  planning: PlanningSettings,
  opts: { excludeTaskIds?: Set<string> } = {},
) {
  const tasks = sqlite
    .prepare(
      "SELECT * FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status NOT IN ('done','cancelled','deferred','inbox')",
    )
    .all(date) as any[];
  const activeTasks = tasks.filter((t) => !opts.excludeTaskIds?.has(t.id));
  const sessions = sqlite
    .prepare("SELECT * FROM recurring_sessions WHERE planned_date = ? AND status = 'planned'")
    .all(date) as SessionRow[];
  let usedMinutes = 0;
  const busy: Interval[] = [];
  for (const t of activeTasks) {
    usedMinutes += taskMinutes(t);
    if (t.planned_start && t.planned_end) {
      busy.push({ start: minutesFromTime(t.planned_start), end: minutesFromTime(t.planned_end) });
    }
  }
  for (const s of sessions) {
    const tpl = getTemplate(sqlite, s.template_id);
    usedMinutes += tpl?.standard_minutes ?? 30;
    if (s.planned_start && s.planned_end) {
      busy.push({ start: minutesFromTime(s.planned_start), end: minutesFromTime(s.planned_end) });
    }
  }
  return {
    taskCount: activeTasks.length,
    flexCount: activeTasks.filter((t) => t.type !== 'urgent' && !t.pinned).length,
    deepEvening: activeTasks.filter(
      (t) => t.difficulty >= 4 && t.planned_start && minutesFromTime(t.planned_start) >= 18 * 60,
    ).length,
    usedMinutes,
    capacity: plannedCapacity(planning, date),
    freeMinutes: freeMinutes(planning, date),
    busy,
    sessions,
    tasks: activeTasks,
  };
}

export function findSlot(
  planning: PlanningSettings,
  date: string,
  duration: number,
  busy: Interval[],
  opts: { minStart?: number; eveningOnly?: boolean; maxEnd?: number } = {},
): Interval | null {
  const intervals = freeIntervals(planning, date);
  const sortedBusy = [...busy].sort((a, b) => a.start - b.start);
  for (const iv of intervals) {
    let cursor = Math.max(iv.start, opts.minStart ?? 0);
    const limit = Math.min(iv.end, opts.maxEnd ?? 1440);
    for (const b of sortedBusy) {
      if (b.end <= cursor) continue;
      if (b.start >= limit) break;
      if (b.start - cursor >= duration) {
        return finishSlot(cursor, duration, opts);
      }
      cursor = Math.max(cursor, b.end);
    }
    if (limit - cursor >= duration) {
      return finishSlot(cursor, duration, opts);
    }
  }
  return null;
}

function finishSlot(start: number, duration: number, opts: { eveningOnly?: boolean }): Interval | null {
  if (opts.eveningOnly && start < 18 * 60) return null;
  return { start, end: start + duration };
}

export interface AutoPlanOptions {
  startDate?: string;
  endDate?: string;
  includeExisting?: boolean;
  allowReserve?: boolean;
  tz: string;
  now?: Date;
  reason?: string;
}

export interface AutoPlanResult {
  scheduled: Array<{ taskId: string; title: string; date: string; start: string; end: string }>;
  unscheduled: Array<{ taskId: string; title: string; reason: string; deadline: string | null }>;
  days: Array<{
    date: string;
    usedMinutes: number;
    capacityMinutes: number;
    freeMinutes: number;
    reserveMinutes: number;
    taskCount: number;
    sessions: number;
  }>;
  suggestions: string[];
}

export function autoPlan(sqlite: Database.Database, opts: AutoPlanOptions): AutoPlanResult {
  const now = opts.now ?? new Date();
  const tz = opts.tz;
  const today = todayInTZ(tz, now);
  const nowMinutes = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false })
      .format(now)
      .replace(':', ''),
  );
  const startDate = opts.startDate && opts.startDate >= today ? opts.startDate : today;
  const endDate = opts.endDate ?? addDays(startDate, 6);
  const planning = getPlanning(sqlite);
  ensureAllCurrentPeriods(sqlite, tz, now);
  const iso = now.toISOString();

  const tasks = sqlite
    .prepare(
      "SELECT * FROM tasks WHERE deleted_at IS NULL AND status IN ('queued','today','scheduled') ORDER BY created_at",
    )
    .all() as any[];

  const inRange = (d: string | null) => !!d && d >= startDate && d <= endDate;
  const candidates = tasks.filter((t) => {
    if (t.type === 'idea') return false;
    if (t.status === 'in_progress') return false;
    if (t.planned_date && t.planned_date < today) return true;
    if (t.planned_date && inRange(t.planned_date)) return opts.includeExisting !== false;
    if (!t.planned_date && t.status === 'queued') return true;
    if (!t.planned_date && t.status === 'today') return true;
    // Tasks scheduled after range keep their date
    return false;
  });

  const excludedIds = new Set(candidates.map((t) => t.id));
  const days = eachDate(startDate, endDate);
  // Never plan in the past.
  const usableDays = days.filter((d) => d >= today);
  if (usableDays.length === 0) {
    return { scheduled: [], unscheduled: [], days: [], suggestions: [] };
  }

  // Choose free day(s) per week: prefer the last available day with fewest mandatory deadlines.
  const freeDays = chooseFreeDays(sqlite, usableDays, planning);

  // Save old date/status for history
  const dayState = new Map<
    string,
    { used: number; capacity: number; busy: Interval[]; taskCount: number; flexCount: number; deepEvening: number; sessions: number }
  >();
  for (const d of usableDays) {
    const load = dayScheduleLoad(sqlite, d, planning, { excludeTaskIds: excludedIds });
    dayState.set(d, {
      used: load.usedMinutes,
      capacity: opts.allowReserve ? load.freeMinutes : load.capacity,
      busy: [...load.busy],
      taskCount: load.taskCount,
      flexCount: load.flexCount,
      deepEvening: load.deepEvening,
      sessions: load.sessions.length,
    });
  }

  // Sort candidates: pinned/deadline/priority first
  const sorted = [...candidates].sort((a, b) => {
    if (a.pinned !== b.pinned) return b.pinned - a.pinned;
    const da = deadlineDate(a.deadline, tz) ?? '9999-12-31';
    const db = deadlineDate(b.deadline, tz) ?? '9999-12-31';
    const pr = priorityRank(a.priority) - priorityRank(b.priority);
    if (a.priority === 'p0' || b.priority === 'p0') {
      if (pr !== 0) return pr;
    }
    if (da !== db) return da.localeCompare(db);
    if (pr !== 0) return pr;
    return taskMinutes(b) - taskMinutes(a);
  });

  // Clear current assignments of candidates first
  const clearStmt = sqlite.prepare('UPDATE tasks SET planned_date = NULL, planned_start = NULL, planned_end = NULL, updated_at = ? WHERE id = ?');
  for (const t of candidates) clearStmt.run(iso, t.id);

  const scheduled: AutoPlanResult['scheduled'] = [];
  const unscheduled: AutoPlanResult['unscheduled'] = [];

  for (const t of sorted) {
    const duration = Math.max(5, taskMinutes(t));
    const dl = deadlineDate(t.deadline, tz);
    const isFlex = t.type !== 'urgent' && !t.pinned;
    const isDeep = (t.difficulty ?? 3) >= 4;
    // Candidate days: today/future, <= deadline if deadline in future, avoid free day for flexible tasks
    let candidateDays = usableDays.filter((d) => {
      if (dl && dl >= today && d > dl) return false;
      if (isFlex && freeDays.has(d)) return false;
      return true;
    });
    if (dl && dl < today) candidateDays = usableDays;
    if (candidateDays.length === 0) {
      unscheduled.push({ taskId: t.id, title: t.title, reason: 'Нет подходящего дня до дедлайна', deadline: t.deadline });
      continue;
    }
    let placed = false;
    // For tasks with fixed planned date preference or deadline: order days by preference.
    const ordered = [...candidateDays].sort((a, b) => {
      const loadA = dayState.get(a)!.used / Math.max(1, dayState.get(a)!.capacity);
      const loadB = dayState.get(b)!.used / Math.max(1, dayState.get(b)!.capacity);
      // Prefer earlier days for urgent/deadline, else balance load with slight prefer earlier.
      if (t.type === 'urgent' || t.priority === 'p0') return a.localeCompare(b);
      if (Math.abs(loadA - loadB) > 0.15) return loadA - loadB;
      return a.localeCompare(b);
    });
    for (const d of ordered) {
      const st = dayState.get(d)!;
      if (st.used + duration > st.capacity) continue;
      if (isFlex && st.flexCount >= planning.maxFlexPerDay) continue;
      const minStart = d === today ? nowMinutes + 5 : undefined;
      let slot = findSlot(planning, d, duration, st.busy, { minStart });
      if (!slot) continue;
      let startsEvening = slot.start >= 18 * 60;
      if (isDeep && startsEvening && st.deepEvening >= planning.maxDeepEvening) {
        // Evening deep-task limit reached: try to fit earlier in the day instead.
        slot = findSlot(planning, d, duration, st.busy, { minStart, maxEnd: 18 * 60 });
        if (!slot) continue;
        startsEvening = slot.start >= 18 * 60;
      }
      st.busy.push(slot);
      st.used += duration;
      st.taskCount++;
      if (isFlex) st.flexCount++;
      if (isDeep && startsEvening) st.deepEvening++;
      placeTask(sqlite, t.id, d, slot, iso, tz);
      scheduled.push({ taskId: t.id, title: t.title, date: d, start: timeFromMinutes(slot.start), end: timeFromMinutes(slot.end) });
      placed = true;
      break;
    }
    if (!placed) {
      // Put back to queue without date
      const reason = dl && dl < today ? 'Дедлайн уже прошёл' : 'Не хватает свободного времени или лимитов дня';
      unscheduled.push({ taskId: t.id, title: t.title, reason, deadline: t.deadline });
      logHistorySafe(sqlite, t.id, 'unscheduled', reason, iso);
    }
  }

  const resultDays = usableDays.map((d) => {
    const st = dayState.get(d)!;
    const load = dayScheduleLoad(sqlite, d, planning, {});
    return {
      date: d,
      usedMinutes: load.usedMinutes,
      capacityMinutes: load.capacity,
      freeMinutes: load.freeMinutes,
      reserveMinutes: Math.max(0, load.freeMinutes - load.usedMinutes),
      taskCount: load.taskCount,
      sessions: load.sessions.length,
    };
  });

  const suggestions: string[] = [];
  if (unscheduled.length > 0) {
    suggestions.push('Уменьшить нагрузку: часть задач не помещается в доступное время');
    if (unscheduled.some((u) => u.title)) suggestions.push('Перенести проектные задачи на следующую неделю');
    const sessionsCount = sqlite
      .prepare("SELECT COUNT(*) as c FROM recurring_sessions WHERE status = 'planned' AND planned_date BETWEEN ? AND ?")
      .get(startDate, endDate) as { c: number };
    if (sessionsCount.c > 0) suggestions.push('Пропустить отдельные регулярные занятия на этой неделе');
  }
  if (opts.allowReserve) suggestions.push('Использован резерв времени (30%)');

  return { scheduled, unscheduled, days: resultDays, suggestions };
}

function placeTask(sqlite: Database.Database, taskId: string, date: string, slot: Interval, iso: string, tz = 'Europe/Moscow'): void {
  const status = date === todayInTZ(tz, new Date(iso)) ? 'today' : 'scheduled';
  sqlite
    .prepare('UPDATE tasks SET planned_date = ?, planned_start = ?, planned_end = ?, status = ?, updated_at = ? WHERE id = ?')
    .run(date, timeFromMinutes(slot.start), timeFromMinutes(slot.end), status, iso, taskId);
}

function logHistorySafe(sqlite: Database.Database, taskId: string, changeType: string, summary: string, iso: string) {
  sqlite
    .prepare(
      "INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, ?, ?, '', NULL, NULL, ?, ?)",
    )
    .run(randomUUID(), taskId, changeType, summary, iso);
}

function chooseFreeDays(sqlite: Database.Database, days: string[], planning: PlanningSettings): Set<string> {
  const free = new Set<string>();
  const minFree = Math.max(0, planning.minFreeDaysPerWeek ?? 1);
  if (minFree === 0) return free;
  // Group by week
  const byWeek = new Map<string, string[]>();
  for (const d of days) {
    const ws = startOfWeek(d);
    if (!byWeek.has(ws)) byWeek.set(ws, []);
    byWeek.get(ws)!.push(d);
  }
  for (const [, wdays] of byWeek) {
    const available = wdays.filter((d) => dayConfig(planning, d).available);
    if (available.length <= minFree) continue;
    const deadlines = sqlite
      .prepare(
        "SELECT deadline FROM tasks WHERE deleted_at IS NULL AND deadline IS NOT NULL AND status NOT IN ('done','cancelled','deferred')",
      )
      .all() as Array<{ deadline: string }>;
    const deadlineDates = new Set(deadlines.map((r) => deadlineDate(r.deadline, planning.timezone ?? 'Europe/Moscow')));
    const scores = available.map((d) => ({
      date: d,
      mandatory: deadlineDates.has(d) ? 1 : 0,
      weekend: dayConfig(planning, d).weekend ? 1 : 0,
      // Prefer end of week for free day
      order: d,
    }));
    scores.sort((a, b) => {
      if (a.mandatory !== b.mandatory) return a.mandatory - b.mandatory;
      if (a.weekend !== b.weekend) return b.weekend - a.weekend;
      return b.order.localeCompare(a.order);
    });
    for (let i = 0; i < minFree && i < scores.length; i++) {
      if (scores[i].mandatory === 0) free.add(scores[i].date);
    }
  }
  return free;
}

export function capacityOverview(sqlite: Database.Database, tz: string, now: Date = new Date()) {
  const planning = getPlanning(sqlite);
  const today = todayInTZ(tz, now);
  const dates = eachDate(startOfWeek(today), endOfWeek(today));
  return {
    today: todayCapacity(sqlite, today, planning, tz, now),
    week: dates.map((d) => dayCapacity(sqlite, d, planning)),
    planning,
  };
}

export function todayCapacity(
  sqlite: Database.Database,
  date: string,
  planning: PlanningSettings,
  tz: string,
  now: Date,
) {
  const load = dayScheduleLoad(sqlite, date, planning);
  const cap = dayCapacity(sqlite, date, planning);
  const dayTasks = sqlite
    .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status NOT IN ('cancelled','deleted') ORDER BY planned_start IS NULL, planned_start, sort_order")
    .all(date) as any[];
  const sessions = sqlite
    .prepare('SELECT * FROM recurring_sessions WHERE planned_date = ? ORDER BY planned_start')
    .all(date) as SessionRow[];
  return {
    ...cap,
    remainingMinutes: Math.max(0, cap.capacityMinutes - load.usedMinutes),
    taskCount: load.taskCount,
    sessions: sessions.length,
    load,
    tasks: dayTasks,
    tz,
  };
}

export function dayCapacity(sqlite: Database.Database, date: string, planning: PlanningSettings) {
  const load = dayScheduleLoad(sqlite, date, planning);
  return {
    date,
    freeMinutes: load.freeMinutes,
    capacityMinutes: load.capacity,
    usedMinutes: load.usedMinutes,
    reserveMinutes: Math.max(0, load.freeMinutes - load.usedMinutes),
    available: dayConfig(planning, date).available,
  };
}

export function isoAtLocal(date: string, time: string, tz: string): string {
  return zonedDateTimeToUTC(date, time, tz).toISOString();
}

import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from './config.js';
import { readSetting, writeSetting, getMeta } from './db.js';
import { getLogger } from './logger.js';
import {
  addDays,
  dateInTZ,
  diffDays,
  endOfWeek,
  localTimeInTZ,
  minutesFromTime,
  startOfWeek,
  timeInTZ,
  todayInTZ,
  weekdayIndex,
  zonedDateTimeToUTC,
} from './domain/dates.js';
import { ensureAllCurrentPeriods } from './domain/recurring.js';
import { processModeSchedules } from './domain/modes.js';
import { sendPushToAll, isPushConfigured } from './push.js';
import { weeklyEfficiencyCheck } from './domain/stats.js';

interface NotificationSettings {
  enabled: boolean;
  morningEnabled: boolean;
  morningTime: string;
  eveningEnabled: boolean;
  eveningTime: string;
  quietStart: string;
  quietEnd: string;
  maxOptionalPerDay: number;
  timezone: string;
  deadlineEnabled: boolean;
  deadlineHoursBefore: number;
  sessionReminderEnabled: boolean;
  sessionReminderMinutesBefore: number;
  weeklyReviewEnabled: boolean;
  weeklyReviewDay: number;
  weeklyReviewTime: string;
  privacy: 'full' | 'generic';
  returnEnabled: boolean;
  idleReduceAfterDays: number;
}

export function isQuietNow(settings: NotificationSettings, now: Date, tz: string): boolean {
  const cur = minutesFromTime(timeInTZ(now, tz));
  const start = minutesFromTime(settings.quietStart || '21:30');
  const end = minutesFromTime(settings.quietEnd || '08:30');
  if (start === end) return false;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

function logNotification(
  sqlite: Database.Database,
  dedupeKey: string,
  type: string,
  payload: unknown,
  now: Date,
): boolean {
  try {
    sqlite
      .prepare('INSERT INTO notifications_log (id, dedupe_key, type, sent_at, payload) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), dedupeKey, type, now.toISOString(), JSON.stringify(payload).slice(0, 500));
    return true;
  } catch {
    return false; // already sent
  }
}

export function returnDeferredTasks(sqlite: Database.Database, tz: string, now: Date): number {
  const due = sqlite
    .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND status = 'deferred' AND defer_until IS NOT NULL AND defer_until <= ?")
    .all(now.toISOString()) as any[];
  const today = todayInTZ(tz, now);
  const iso = now.toISOString();
  for (const t of due) {
    const status = t.planned_date && t.planned_date <= today ? 'today' : 'queued';
    sqlite
      .prepare('UPDATE tasks SET status = ?, defer_until = NULL, updated_at = ? WHERE id = ?')
      .run(status, iso, t.id);
    sqlite
      .prepare(
        "INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, ?, 'returned', 'status', 'deferred', ?, ?, ?)",
      )
      .run(randomUUID(), t.id, status, `Отложенная задача вернулась в очередь: «${t.title}»`, iso);
  }
  return due.length;
}

export interface SchedulerDeps {
  config: AppConfig;
  sqlite: Database.Database;
  sendPush?: (payload: { title: string; body: string; url?: string; tag?: string }) => Promise<{ sent: number; skipped: boolean }>;
}

export async function runSchedulerTick(deps: SchedulerDeps, now: Date = new Date()): Promise<{ notificationsSent: number }> {
  const { sqlite, config } = deps;
  const logger = getLogger();
  const tz = config.tz;
  const ns = { ...(readSetting(sqlite, 'notifications', {}) as NotificationSettings) };
  const tzNotify = ns.timezone || tz;
  let notificationsSent = 0;
  const dueDeferred = sqlite
    .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND status = 'deferred' AND defer_until IS NOT NULL AND defer_until <= ?")
    .all(now.toISOString()) as any[];
  try {
    processModeSchedules(sqlite, tz, now);
    returnDeferredTasks(sqlite, tz, now);
    ensureAllCurrentPeriods(sqlite, tz, now);
    updateLastActiveIfIdle(sqlite, now);
  } catch (e) {
    logger.error('Scheduler maintenance failed', { error: e instanceof Error ? e.message : 'unknown' });
    return { notificationsSent: 0 };
  }

  if (!ns.enabled) return { notificationsSent: 0 };
  if (!isPushConfigured(config) && !deps.sendPush) return { notificationsSent: 0 };
  if (isQuietNow(ns, now, tzNotify)) return { notificationsSent: 0 };

  const today = todayInTZ(tzNotify, now);
  const dayStartIso = zonedDateTimeToUTC(today, '00:00', tzNotify).toISOString();
  const dayEndIso = zonedDateTimeToUTC(addDays(today, 1), '00:00', tzNotify).toISOString();
  const currentTime = timeInTZ(now, tzNotify);
  const lastActiveAt = getMeta(sqlite, 'last_active_at');
  const lastActiveDate = lastActiveAt ? dateInTZ(new Date(lastActiveAt), tzNotify) : today;
  const idleDays = Math.max(0, diffDays(today, lastActiveDate));
  const reduceFrequency = idleDays >= (ns.idleReduceAfterDays ?? 5);

  const optionalTypes = ['morning_plan', 'evening_summary', 'weekly_review', 'return_after_absence', 'lighten_load', 'test'];
  const optionalSentToday = (
    sqlite
      .prepare(
        `SELECT COUNT(*) as c FROM notifications_log WHERE type IN (${optionalTypes.map(() => '?').join(',')}) AND substr(sent_at,1,10) = ?`,
      )
      .get(...optionalTypes, today) as { c: number }
  ).c;

  const canSendOptional = !reduceFrequency && optionalSentToday < (ns.maxOptionalPerDay ?? 2);
  const send = async (type: string, dedupeKey: string, title: string, body: string, url: string, optional: boolean) => {
    if (optional) {
      if (reduceFrequency) return;
      const sentNow = (
        sqlite
          .prepare(
            `SELECT COUNT(*) as c FROM notifications_log WHERE type IN (${optionalTypes.map(() => '?').join(',')}) AND sent_at >= ? AND sent_at < ?`,
          )
          .get(...optionalTypes, dayStartIso, dayEndIso) as { c: number }
      ).c;
      if (sentNow >= (ns.maxOptionalPerDay ?? 2)) return;
    }
    const subsCount = (sqlite.prepare('SELECT COUNT(*) as c FROM push_subscriptions').get() as { c: number }).c;
    if (subsCount === 0) return;
    if (!logNotification(sqlite, dedupeKey, type, { type, url }, now)) return;
    const finalTitle = ns.privacy === 'generic' ? 'OpenGoal' : title;
    const finalBody = ns.privacy === 'generic' ? 'Откройте приложение, чтобы посмотреть обновление' : body;
    try {
      const result = deps.sendPush
        ? await deps.sendPush({ title: finalTitle, body: finalBody, url, tag: type })
        : await sendPushToAll(sqlite, config, { title: finalTitle, body: finalBody, url, tag: type });
      if (!result.skipped) notificationsSent++;
    } catch (e) {
      logger.warn('Notification send error', { error: e instanceof Error ? e.message : 'unknown' });
    }
  };

  // Returned deferred tasks (only for tasks still awaiting attention)
  for (const t of dueDeferred) {
    const current = sqlite.prepare('SELECT status FROM tasks WHERE id = ? AND deleted_at IS NULL').get(t.id) as { status: string } | undefined;
    if (!current || ['done', 'cancelled', 'deferred'].includes(current.status)) continue;
    await send('deferred_return', `deferred_return:${t.id}:${t.defer_until}`, 'Задача вернулась в план', `«${t.title}» снова в очереди`, `/tasks?task=${t.id}`, false);
  }

  // Return after long absence
  if (ns.returnEnabled && idleDays >= 3) {
    const key = `absence:${today}`;
    let lastAbsence = 0;
    try {
      const prev = sqlite.prepare("SELECT MAX(sent_at) as s FROM notifications_log WHERE type = 'return_after_absence'").get() as {
        s: string | null;
      };
      lastAbsence = prev.s ? new Date(prev.s).getTime() : 0;
    } catch {
      /* ignore */
    }
    if (now.getTime() - lastAbsence > 3 * 86400000) {
      await send('return_after_absence', key, 'С возвращением', 'Начните с облегчённого режима — текущая неделя пересчитана', '/today', false);
    }
  }

  // Morning plan
  if (ns.morningEnabled && ns.morningTime === currentTime && !(reduceFrequency)) {
    const tasks = sqlite
      .prepare("SELECT COUNT(*) as c FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status IN ('today','scheduled','in_progress')")
      .get(today) as { c: number };
    const sessions = sqlite
      .prepare("SELECT COUNT(*) as c FROM recurring_sessions WHERE planned_date = ? AND status = 'planned'")
      .get(today) as { c: number };
    if (tasks.c + sessions.c > 0) {
      await send(
        'morning_plan',
        `morning:${today}`,
        'План на сегодня',
        `Задач: ${tasks.c}, занятий: ${sessions.c}`,
        '/today',
        true,
      );
    }
  }

  // Evening summary
  if (ns.eveningEnabled && ns.eveningTime === currentTime) {
    const doneTasks = sqlite
      .prepare("SELECT COUNT(*) as c FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status = 'done'")
      .get(today) as { c: number };
    const plannedTasks = sqlite
      .prepare("SELECT COUNT(*) as c FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status NOT IN ('cancelled','deferred','inbox')")
      .get(today) as { c: number };
    if (plannedTasks.c > 0) {
      await send(
        'evening_summary',
        `evening:${today}`,
        'Итоги дня',
        `Выполнено ${doneTasks.c} из ${plannedTasks.c} задач`,
        '/today',
        true,
      );
    }
  }

  // Deadline reminders (never for done/cancelled/deferred tasks)
  if (ns.deadlineEnabled) {
    const horizon = new Date(now.getTime() + (ns.deadlineHoursBefore ?? 24) * 3600000).toISOString();
    const tasks = sqlite
      .prepare(
        "SELECT id, title, deadline FROM tasks WHERE deleted_at IS NULL AND deadline IS NOT NULL AND status NOT IN ('done','cancelled','deferred') AND deadline > ? AND deadline <= ?",
      )
      .all(now.toISOString(), horizon) as Array<{ id: string; title: string; deadline: string }>;
    for (const t of tasks) {
      await send('deadline', `deadline:${t.id}:${t.deadline}`, 'Скоро дедлайн', `«${t.title}» — срок ${t.deadline.slice(0, 16).replace('T', ' ')}`, `/tasks?task=${t.id}`, false);
    }
  }

  // Session reminders
  if (ns.sessionReminderEnabled) {
    const sessions = sqlite
      .prepare(
        `SELECT rs.id, rs.planned_date, rs.planned_start, rs.planned_end, t.title FROM recurring_sessions rs
         JOIN recurring_templates t ON t.id = rs.template_id
         WHERE rs.planned_date = ? AND rs.status = 'planned' AND rs.planned_start IS NOT NULL`,
      )
      .all(today) as Array<{ id: string; planned_date: string; planned_start: string; title: string }>;
    for (const s of sessions) {
      const startIso = zonedDateTimeToUTC(s.planned_date, s.planned_start, tzNotify);
      const diffMin = (new Date(startIso).getTime() - now.getTime()) / 60000;
      if (diffMin > 0 && diffMin <= (ns.sessionReminderMinutesBefore ?? 15)) {
        await send('session_reminder', `session:${s.id}`, 'Скоро занятие', `${s.title} в ${s.planned_start}`, '/regular', false);
      }
    }
  }

  // Weekly review (0=Mon ... 6=Sun)
  if (ns.weeklyReviewEnabled && weekdayIndex(today) === (ns.weeklyReviewDay ?? 6) && ns.weeklyReviewTime === currentTime) {
    await send('weekly_review', `weekly:${startOfWeek(today)}`, 'Недельный обзор', 'Подведите итоги недели и сформируйте план на следующую', '/week', true);
  }

  // Weekly efficiency check -> suggest lightening load
  try {
    const check = weeklyEfficiencyCheck(sqlite, tz, now);
    if (check.triggered) {
      await send('lighten_load', `lighten:${startOfWeek(today)}`, 'Нагрузка выше возможностей', check.message ?? 'Стоит пересмотреть нормы', '/stats', true);
    }
  } catch {
    /* ignore stats error */
  }

  // Hourly maintenance: WAL checkpoint + prune technical records
  if (now.getMinutes() === 0) {
    maintenance(sqlite, now);
  }
  return { notificationsSent };
}

function updateLastActiveIfIdle(_sqlite: Database.Database, _now: Date) {
  // Activity is recorded on authenticated API requests; scheduler does not count as user activity.
}

export function touchLastActive(sqlite: Database.Database, now: Date = new Date()): void {
  sqlite.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    'last_active_at',
    now.toISOString(),
  );
}

export function maintenance(sqlite: Database.Database, now: Date = new Date()): void {
  const iso = now.toISOString();
  const cutoff90 = new Date(now.getTime() - 90 * 86400000).toISOString();
  const cutoff180 = new Date(now.getTime() - 180 * 86400000).toISOString();
  const cutoff1 = new Date(now.getTime() - 86400000).toISOString();
  try {
    sqlite.prepare('DELETE FROM sync_operations WHERE applied_at < ?').run(cutoff90);
    sqlite.prepare('DELETE FROM notifications_log WHERE sent_at < ?').run(cutoff180);
    sqlite.prepare('DELETE FROM login_failures WHERE failed_at < ?').run(now.getTime() - 86400000);
    void cutoff1;
    void iso;
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    /* ignore */
  }
}

export function recoverAfterBreak(sqlite: Database.Database, config: AppConfig, now: Date = new Date()) {
  const tz = config.tz;
  const today = todayInTZ(tz, now);
  const lastActive = getMeta(sqlite, 'last_active_at');
  const lastDate = lastActive ? dateInTZ(new Date(lastActive), tz) : today;
  const daysAway = Math.max(0, diffDays(today, lastDate));
  const obligations = sqlite
    .prepare(
      "SELECT id, title, deadline, planned_date, priority FROM tasks WHERE deleted_at IS NULL AND status NOT IN ('done','cancelled','deferred') AND ((deadline IS NOT NULL AND substr(deadline,1,10) < ?) OR (planned_date IS NOT NULL AND planned_date < ?))",
    )
    .all(today, today);
  const weekSessions = sqlite
    .prepare(
      "SELECT COUNT(*) as c FROM recurring_sessions WHERE status = 'planned' AND planned_date BETWEEN ? AND ?",
    )
    .get(today, endOfWeek(today)) as { c: number };
  return {
    needsRecovery: daysAway >= 2,
    daysAway,
    obligations,
    remainingSessionsThisWeek: weekSessions.c,
    suggestions:
      daysAway >= 2
        ? [
            'Пропущенные регулярные занятия не переносятся',
            'Начать с облегчённого режима',
            'Пересчитать текущую неделю',
          ]
        : [],
    suggestedModeId: daysAway >= 2 ? 'loaded' : null,
    today,
    weekStart: startOfWeek(today),
  };
}

export function applyRecovery(
  sqlite: Database.Database,
  config: AppConfig,
  opts: { lighten?: boolean } = {},
  now: Date = new Date(),
) {
  const tz = config.tz;
  const today = todayInTZ(tz, now);
  const actions: string[] = [];
  ensureAllCurrentPeriods(sqlite, tz, now);
  if (opts.lighten) {
    // loaded mode until end of week
    const { activateMode } = require_mode();
    activateMode(sqlite, 'loaded', { reason: 'recovery', until: endOfWeek(today), tz }, tz, now);
    actions.push(`Включён облегчённый режим до ${endOfWeek(today)}`);
  }
  const { autoPlan } = require_planner();
  const plan = autoPlan(sqlite, { startDate: today, endDate: endOfWeek(today), includeExisting: true, tz, now });
  actions.push(`Пересчитана текущая неделя: запланировано ${plan.scheduled.length} задач`);
  touchLastActive(sqlite, now);
  const paused = readSetting(sqlite, 'pausedPeriods', []);
  void paused;
  void writeSetting;
  return { actions, plan };
}

// Lazy imports to avoid circular dependency issues at module init.
function require_mode() {
  return { activateMode: modeModule.activateMode };
}
function require_planner() {
  return { autoPlan: plannerModule.autoPlan };
}
import * as modeModule from './domain/modes.js';
import * as plannerModule from './domain/planner.js';

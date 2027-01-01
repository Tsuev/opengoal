import { describe, it, expect } from 'vitest';
import { makeDb, TZ } from './helpers.js';
import { createTask, completeTask, uncompleteTask, deferTask, updateTask, duplicateTask, parseQuickAdd, listTasks, returnDeferredTask, getTask } from '../src/domain/tasks.js';
import { returnDeferredTasks, runSchedulerTick, isQuietNow } from '../src/scheduler.js';
import { writeSetting, readSetting, DEFAULT_NOTIFICATIONS } from '../src/db.js';
import { makeConfig } from './helpers.js';

const NOW = new Date('2027-01-04T09:00:00Z');
const TODAY = '2027-01-04';

describe('tasks & deferral', () => {
  it('quick-add parses priority, category, duration and date', () => {
    const parsed = parseQuickAdd('Написать статью !p1 @OpenDeploy ~60м завтра', { tz: TZ, now: NOW });
    expect(parsed.title).toBe('Написать статью');
    expect(parsed.priority).toBe('p1');
    expect(parsed.category).toBe('OpenDeploy');
    expect(parsed.estimatedMinutes).toBe(60);
    expect(parsed.plannedDate).toBe('2027-01-05');
    expect(parsed.status).toBe('scheduled');
  });

  it('completes, uncompletes, duplicates and tracks timer', () => {
    const appDb = makeDb();
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(appDb.sqlite, { title: 'Задача', status: 'today', plannedDate: TODAY, estimatedMinutes: 30 }, ctx);
    const done = completeTask(appDb.sqlite, t.id as string, ctx, 25);
    expect(done.status).toBe('done');
    expect(done.actual_minutes).toBe(25);
    const un = uncompleteTask(appDb.sqlite, t.id as string, ctx);
    expect(un.status).toBe('today');
    expect(un.completed_at).toBeNull();
    const dup = duplicateTask(appDb.sqlite, t.id as string, ctx);
    expect(dup.title).toBe('Задача (копия)');
    appDb.close();
  });

  it('repeating task creates only next occurrence on completion', () => {
    const appDb = makeDb();
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(
      appDb.sqlite,
      { title: 'Повтор', status: 'today', plannedDate: TODAY, recurrenceRule: { freq: 'weekly', interval: 1 } },
      ctx,
    );
    completeTask(appDb.sqlite, t.id as string, ctx);
    const all = listTasks(appDb.sqlite);
    expect(all.length).toBe(2);
    const next = all.find((x) => x.status !== 'done')!;
    expect(next.planned_date).toBe('2027-01-11');
    appDb.close();
  });

  it('defer options compute separate planned date and return date, and 3rd deferral suggests options', () => {
    const appDb = makeDb();
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(appDb.sqlite, { title: 'Откладываемая', status: 'today', plannedDate: TODAY, estimatedMinutes: 45 }, ctx);
    const r1 = deferTask(appDb.sqlite, t.id as string, { kind: 'tomorrow' }, ctx);
    expect(r1.task.status).toBe('deferred');
    expect(r1.task.planned_date).toBe('2027-01-05');
    expect(r1.task.defer_until).toContain('2027-01-05');
    expect(r1.task.deadline).toBeNull();
    expect(r1.suggestion).toBeNull();
    const r2 = deferTask(appDb.sqlite, t.id as string, { kind: 'next_week' }, ctx);
    expect(r2.task.defer_count).toBe(2);
    const r3 = deferTask(appDb.sqlite, t.id as string, { kind: 'hours', hours: 3 }, ctx);
    expect(r3.suggestion).not.toBeNull();
    expect(r3.suggestion!.options).toContain('break_into_subtasks');
    // queue
    const q = deferTask(appDb.sqlite, t.id as string, { kind: 'queue' }, ctx);
    expect(q.task.status).toBe('queued');
    expect(q.task.defer_until).toBeNull();
    // until date + next free day
    const t2 = createTask(appDb.sqlite, { title: 'Вторая', status: 'today', plannedDate: TODAY }, ctx);
    const r4 = deferTask(appDb.sqlite, t2.id as string, { kind: 'until', date: '2027-02-01' }, ctx);
    expect(r4.task.planned_date).toBe('2027-02-01');
    const t3 = createTask(appDb.sqlite, { title: 'Третья', status: 'today', plannedDate: TODAY }, ctx);
    const r5 = deferTask(appDb.sqlite, t3.id as string, { kind: 'next_free_day' }, ctx);
    expect(r5.task.planned_date! > TODAY).toBe(true);
    appDb.close();
  });

  it('deferred tasks automatically return to queue when time comes', () => {
    const appDb = makeDb();
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(appDb.sqlite, { title: 'Вернётся', status: 'today', plannedDate: TODAY }, ctx);
    deferTask(appDb.sqlite, t.id as string, { kind: 'hours', hours: 2 }, ctx);
    expect((getTask(appDb.sqlite, t.id as string) as any).status).toBe('deferred');
    const later = new Date(NOW.getTime() + 3 * 3600000);
    const returned = returnDeferredTasks(appDb.sqlite, TZ, later);
    expect(returned).toBe(1);
    const after = getTask(appDb.sqlite, t.id as string) as any;
    expect(after.status).toBe('today');
    expect(after.defer_until).toBeNull();
    appDb.close();
  });

  it('scheduler respects quiet hours and does not send notifications for deferred tasks', async () => {
    const appDb = makeDb();
    const config = makeConfig();
    const t = createTask(appDb.sqlite, { title: 'Скоро дедлайн', status: 'queued', deadline: '2027-01-04T12:00:00.000Z' }, { tz: TZ, now: NOW });
    deferTask(appDb.sqlite, t.id as string, { kind: 'tomorrow' }, { tz: TZ, now: NOW });
    const sent: any[] = [];
    // No subscriptions: create fake sub row so send is attempted
    appDb.sqlite
      .prepare('INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, failures) VALUES (?, ?, ?, ?, ?, 0)')
      .run('s1', 'https://push.example/1', 'k', 'a', NOW.toISOString());
    const deps = {
      config,
      sqlite: appDb.sqlite,
      sendPush: async (p: any) => {
        sent.push(p);
        return { sent: 1, skipped: false };
      },
    };
    const noon = new Date('2027-01-04T09:00:00Z'); // 12:00 MSK
    await runSchedulerTick(deps, noon);
    // deadline task is deferred -> no deadline push
    expect(sent.some((p) => p.tag === 'deadline')).toBe(false);
    // quiet hours 21:30-08:30 MSK; 22:00 MSK = 19:00 UTC
    const quiet = new Date('2027-01-04T19:00:00Z');
    expect(isQuietNow({ ...DEFAULT_NOTIFICATIONS }, quiet, TZ)).toBe(true);
    expect(isQuietNow({ ...DEFAULT_NOTIFICATIONS }, noon, TZ)).toBe(false);
    const before = sent.length;
    await runSchedulerTick(deps, quiet);
    expect(sent.length).toBe(before);
    appDb.close();
  });

  it('sends a push when a deferred task returns unless it was completed', async () => {
    const appDb = makeDb();
    const config = makeConfig();
    appDb.sqlite
      .prepare('INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, failures) VALUES (?, ?, ?, ?, ?, 0)')
      .run('s1', 'https://push.example/1', 'k', 'a', NOW.toISOString());
    appDb.sqlite.prepare("UPDATE app_meta SET value = ? WHERE key = 'last_active_at'").run(NOW.toISOString());
    writeSetting(appDb.sqlite, 'notifications', {
      ...DEFAULT_NOTIFICATIONS,
      morningEnabled: false,
      eveningEnabled: false,
      weeklyReviewEnabled: false,
      deadlineEnabled: false,
      sessionReminderEnabled: false,
      returnEnabled: false,
    });
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(appDb.sqlite, { title: 'Вернуть', status: 'today', plannedDate: TODAY }, ctx);
    deferTask(appDb.sqlite, t.id as string, { kind: 'hours', hours: 1 }, ctx);
    const sent: any[] = [];
    const deps = {
      config,
      sqlite: appDb.sqlite,
      sendPush: async (p: any) => {
        sent.push(p);
        return { sent: 1, skipped: false };
      },
    };
    const later = new Date(NOW.getTime() + 2 * 3600000);
    await runSchedulerTick(deps, later);
    expect(sent.some((p) => p.tag === 'deferred_return')).toBe(true);
    const count = appDb.sqlite.prepare("SELECT COUNT(*) as c FROM notifications_log WHERE type = 'deferred_return'").get() as { c: number };
    expect(count.c).toBe(1);
    await runSchedulerTick(deps, later);
    const count2 = appDb.sqlite.prepare("SELECT COUNT(*) as c FROM notifications_log WHERE type = 'deferred_return'").get() as { c: number };
    expect(count2.c).toBe(1);
    appDb.close();
  });

  it('scheduler deduplicates notifications and respects max optional per day', async () => {
    const appDb = makeDb();
    const config = makeConfig();
    writeSetting(appDb.sqlite, 'notifications', {
      ...DEFAULT_NOTIFICATIONS,
      morningTime: '12:00',
      eveningTime: '12:00',
      maxOptionalPerDay: 1,
      weeklyReviewEnabled: false,
      deadlineEnabled: false,
      sessionReminderEnabled: false,
    });
    appDb.sqlite
      .prepare('INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, failures) VALUES (?, ?, ?, ?, ?, 0)')
      .run('s1', 'https://push.example/1', 'k', 'a', NOW.toISOString());
    appDb.sqlite.prepare("UPDATE app_meta SET value = ? WHERE key = 'last_active_at'").run(NOW.toISOString());
    createTask(appDb.sqlite, { title: 'Сегодня', status: 'today', plannedDate: TODAY }, { tz: TZ, now: NOW });
    const sent: any[] = [];
    const deps = {
      config,
      sqlite: appDb.sqlite,
      sendPush: async (p: any) => {
        sent.push(p);
        return { sent: 1, skipped: false };
      },
    };
    const noon = new Date('2027-01-04T09:00:00Z');
    await runSchedulerTick(deps, noon);
    expect(sent.filter((s) => s.tag === 'morning_plan' || s.tag === 'evening_summary').length).toBe(1);
    // second tick same minute: dedupe + limit -> no new notification
    await runSchedulerTick(deps, noon);
    expect(sent.length).toBe(1);
    const log = appDb.sqlite.prepare('SELECT COUNT(*) as c FROM notifications_log').get() as { c: number };
    expect(log.c).toBe(1);
    appDb.close();
  });
});

import { describe, it, expect } from 'vitest';
import { makeDb, TZ } from './helpers.js';
import { createTask, listTasks, getTask, deferTask } from '../src/domain/tasks.js';
import { autoPlan, getPlanning } from '../src/domain/planner.js';
import { previewRescue, applyRescue, undoLastRescue } from '../src/domain/rescue.js';
import { writeSetting, DEFAULT_PLANNING, readSetting, DEFAULT_NOTIFICATIONS } from '../src/db.js';
import { computePeriodStats, weeklyEfficiencyCheck } from '../src/domain/stats.js';
import { seedInitialData } from '../src/domain/seed.js';
import { createTemplate, ensureAllCurrentPeriods } from '../src/domain/recurring.js';
import { recoverAfterBreak, applyRecovery } from '../src/scheduler.js';
import { makeConfig } from './helpers.js';
import { addDays } from '../src/domain/dates.js';

const NOW = new Date('2027-01-04T09:00:00Z'); // Monday 12:00 MSK
const TODAY = '2027-01-04';

describe('rescue ("не успеваю") & recovery', () => {
  it('preview does not mutate data, apply does, and undo restores', () => {
    const appDb = makeDb();
    writeSetting(appDb.sqlite, 'planning', { ...DEFAULT_PLANNING, timezone: TZ });
    const ctx = { tz: TZ, now: NOW };
    const t1 = createTask(appDb.sqlite, { title: 'Гибкая', status: 'today', plannedDate: TODAY, plannedStart: '13:00', plannedEnd: '14:00', estimatedMinutes: 60 }, ctx);
    const t2 = createTask(appDb.sqlite, { title: 'Дедлайн сегодня', status: 'today', plannedDate: TODAY, estimatedMinutes: 30, deadline: '2027-01-04T17:00:00.000Z', priority: 'p0' }, ctx);
    createTask(appDb.sqlite, { title: 'Завтрашняя', status: 'scheduled', plannedDate: '2027-01-05', estimatedMinutes: 30 }, ctx);

    const preview = previewRescue(appDb.sqlite, { action: 'free_today' }, TZ, NOW);
    expect(preview.move.length).toBeGreaterThanOrEqual(1);
    expect(preview.keep.length).toBeGreaterThanOrEqual(1);
    expect(preview.loadAfter).toBeTruthy();
    // nothing changed in DB after preview
    expect((getTask(appDb.sqlite, t1.id as string) as any).planned_date).toBe(TODAY);
    expect((getTask(appDb.sqlite, t2.id as string) as any).planned_date).toBe(TODAY);

    const applied = applyRescue(appDb.sqlite, { action: 'free_today' }, TZ, NOW);
    expect(applied.snapshotId).toBeTruthy();
    const t1After = getTask(appDb.sqlite, t1.id as string) as any;
    expect(t1After.planned_date).not.toBe(TODAY);
    expect(t1After.planned_date).not.toBeNull();
    // undo
    const undo = undoLastRescue(appDb.sqlite);
    expect(undo.restored).toBe(true);
    const t1Restored = getTask(appDb.sqlite, t1.id as string) as any;
    expect(t1Restored.planned_date).toBe(TODAY);
    expect(t1Restored.planned_start).toBe('13:00');
    appDb.close();
  });

  it('minutes_left keeps tasks fitting the budget and moves the rest', () => {
    const appDb = makeDb();
    writeSetting(appDb.sqlite, 'planning', { ...DEFAULT_PLANNING, timezone: TZ });
    const ctx = { tz: TZ, now: NOW };
    const a = createTask(appDb.sqlite, { title: 'Короткая', status: 'today', plannedDate: TODAY, estimatedMinutes: 15, priority: 'p1' }, ctx);
    const b = createTask(appDb.sqlite, { title: 'Длинная', status: 'today', plannedDate: TODAY, estimatedMinutes: 90, priority: 'p2' }, ctx);
    const result = previewRescue(appDb.sqlite, { action: 'minutes_left', minutes: 30 }, TZ, NOW);
    const movedIds = result.move.map((m) => m.id);
    expect(movedIds).toContain(b.id);
    const keptIds = result.keep.map((k) => k.id);
    expect(keptIds).toContain(a.id);
    appDb.close();
  });

  it('free_days frees several days and reschedules later', () => {
    const appDb = makeDb();
    writeSetting(appDb.sqlite, 'planning', { ...DEFAULT_PLANNING, timezone: TZ });
    const ctx = { tz: TZ, now: NOW };
    const t = createTask(appDb.sqlite, { title: 'Задача', status: 'today', plannedDate: TODAY, estimatedMinutes: 45 }, ctx);
    createTask(appDb.sqlite, { title: 'Завтра', status: 'scheduled', plannedDate: '2027-01-05', estimatedMinutes: 45 }, ctx);
    const plan = applyRescue(appDb.sqlite, { action: 'free_days', days: 5 }, TZ, NOW);
    const moved = plan.move.find((m) => m.id === t.id);
    expect(moved).toBeTruthy();
    expect(moved!.to! >= '2027-01-09').toBe(true);
    expect(plan.skipSessions.length).toBeGreaterThanOrEqual(0);
    // undo returns to original
    undoLastRescue(appDb.sqlite);
    expect((getTask(appDb.sqlite, t.id as string) as any).planned_date).toBe(TODAY);
    appDb.close();
  });

  it('lighten_week switches to loaded mode temporarily and replans', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const result = applyRescue(appDb.sqlite, { action: 'lighten_week' }, TZ, NOW);
    expect(result.suggestions.join(' ')).toContain('облегчённый');
    const active = JSON.parse((appDb.sqlite.prepare("SELECT value FROM settings WHERE key='activeModeId'").get() as any).value);
    expect(active).toBe('loaded');
    const eng = (appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Английский') as any[])[0];
    const period = appDb.sqlite.prepare('SELECT * FROM recurring_periods WHERE template_id = ?').get(eng.id) as any;
    expect(period.norm_count).toBe(2);
    appDb.close();
  });

  it('pause_regular pauses templates until date and records official pause period', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    applyRescue(appDb.sqlite, { action: 'pause_regular', until: '2027-01-10' }, TZ, NOW);
    const paused = readSetting(appDb.sqlite, 'pausedPeriods', []) as any[];
    expect(paused.length).toBe(1);
    expect(paused[0].start).toBe(TODAY);
    const eng = (appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Английский') as any[])[0];
    expect(eng.paused_until).toBe('2027-01-10');
    const planned = appDb.sqlite
      .prepare("SELECT COUNT(*) as c FROM recurring_sessions WHERE template_id = ? AND status = 'planned'")
      .get(eng.id) as { c: number };
    expect(planned.c).toBe(0);
    appDb.close();
  });

  it('recovery after long break does not accumulate sessions and recalculates week', () => {
    const appDb = makeDb();
    const config = makeConfig();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const tpl = createTemplate(appDb.sqlite, { title: 'Чтение', normType: 'weekly', normCount: 5, standardMinutes: 30 }, NOW);
    // simulate user away: last active 10 days ago
    appDb.sqlite.prepare("UPDATE app_meta SET value = ? WHERE key = 'last_active_at'").run('2026-12-25T09:00:00.000Z');
    const info = recoverAfterBreak(appDb.sqlite, config, NOW);
    expect(info.needsRecovery).toBe(true);
    expect(info.daysAway).toBeGreaterThanOrEqual(10);
    expect(info.suggestions.some((s) => s.includes('регулярные'))).toBe(true);
    // sessions only current week, not 10 days worth
    const sessions = appDb.sqlite.prepare('SELECT * FROM recurring_sessions WHERE template_id = ?').all(tpl.id) as any[];
    expect(sessions.length).toBeLessThanOrEqual(7);
    const rec = applyRecovery(appDb.sqlite, config, { lighten: true }, NOW);
    expect(rec.actions.length).toBeGreaterThan(0);
    const active = JSON.parse((appDb.sqlite.prepare("SELECT value FROM settings WHERE key='activeModeId'").get() as any).value);
    expect(active).toBe('loaded');
    appDb.close();
  });

  it('stats completion rate, missed sessions, deferrals and weekly check', () => {
    const appDb = makeDb();
    writeSetting(appDb.sqlite, 'planning', { ...DEFAULT_PLANNING, timezone: TZ });
    const ctx = { tz: TZ, now: NOW };
    createTask(appDb.sqlite, { title: 'Готово', status: 'done', plannedDate: TODAY, completedAt: NOW.toISOString(), actualMinutes: 30, estimatedMinutes: 30, category: 'Работа' }, ctx);
    const pending = createTask(appDb.sqlite, { title: 'Не готово', status: 'today', plannedDate: TODAY, estimatedMinutes: 45, category: 'Работа' }, ctx);
    deferTask(appDb.sqlite, pending.id as string, { kind: 'tomorrow' }, ctx);
    const tpl = createTemplate(appDb.sqlite, { title: 'Спорт', normType: 'weekly', normCount: 2, standardMinutes: 45, category: 'Здоровье' }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const s = appDb.sqlite.prepare('SELECT * FROM recurring_sessions WHERE template_id = ?').all(tpl.id) as any[];
    // mark one missed
    appDb.sqlite.prepare("UPDATE recurring_sessions SET status = 'missed' WHERE id = ?").run(s[0].id);
    const stats = computePeriodStats(appDb.sqlite, TODAY, '2027-01-10', TZ);
    expect(stats.tasksCompleted).toBe(1);
    expect(stats.deferredCount).toBeGreaterThanOrEqual(1);
    expect(stats.missedSessions).toBeGreaterThanOrEqual(1);
    expect(stats.planCompletionPercent).not.toBeNull();
    expect(stats.byCategory.length).toBeGreaterThanOrEqual(1);
    // weekly check not triggered by only one week
    const check = weeklyEfficiencyCheck(appDb.sqlite, TZ, NOW);
    expect(check.triggered).toBe(false);
    appDb.close();
  });

  it('three consecutive weeks below 70% trigger load review suggestion, paused weeks excluded', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Спорт', normType: 'weekly', normCount: 2, standardMinutes: 45 }, NOW);
    // create 4 past weeks manually: 2026-12-07, 12-14, 12-21, 12-28 all missed
    const starts = ['2026-12-14', '2026-12-21', '2026-12-28'];
    for (const ws of starts) {
      const now = new Date(`${ws}T09:00:00Z`);
      const t = createTemplate(appDb.sqlite, { title: `Задача ${ws}`, normType: 'weekly', normCount: 2, standardMinutes: 30 }, now);
      ensureAllCurrentPeriods(appDb.sqlite, TZ, now);
      appDb.sqlite.prepare("UPDATE recurring_sessions SET status = 'missed' WHERE template_id = ?").run(t.id);
    }
    const check = weeklyEfficiencyCheck(appDb.sqlite, TZ, NOW);
    expect(check.weeks.length).toBe(3);
    expect(check.triggered).toBe(true);
    expect(check.message).toContain('70');
    // exclude one week as official pause -> no trigger
    writeSetting(appDb.sqlite, 'pausedPeriods', [{ start: '2026-12-14', end: '2026-12-20' }]);
    const check2 = weeklyEfficiencyCheck(appDb.sqlite, TZ, NOW);
    expect(check2.triggered).toBe(false);
    void tpl;
    appDb.close();
  });
});

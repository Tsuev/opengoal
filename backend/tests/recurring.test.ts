import { describe, it, expect } from 'vitest';
import { makeDb, TZ } from './helpers.js';
import {
  createTemplate,
  ensureAllCurrentPeriods,
  ensurePeriodForTemplate,
  completeSession,
  skipSession,
  updateTemplate,
  resyncPeriodToNorm,
  templatePeriodRange,
  type PeriodRow,
  type SessionRow,
} from '../src/domain/recurring.js';
import { activateMode, getMode } from '../src/domain/modes.js';
import { seedInitialData } from '../src/domain/seed.js';
import { addDays, startOfWeek } from '../src/domain/dates.js';

// Monday 2027-01-04 12:00 MSK
const NOW = new Date('2027-01-04T09:00:00Z');
const TODAY = '2027-01-04';

function sessionsOf(appDb: ReturnType<typeof makeDb>, templateId: string) {
  return appDb.sqlite
    .prepare('SELECT * FROM recurring_sessions WHERE template_id = ? ORDER BY planned_date')
    .all(templateId) as SessionRow[];
}
function periodsOf(appDb: ReturnType<typeof makeDb>, templateId: string) {
  return appDb.sqlite
    .prepare('SELECT * FROM recurring_periods WHERE template_id = ? ORDER BY period_start')
    .all(templateId) as PeriodRow[];
}

describe('recurring & weekly norms', () => {
  it('creates only current week sessions (never hundreds) and distributes them', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Английский', normType: 'weekly', normCount: 5, standardMinutes: 30 }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const sessions = sessionsOf(appDb, tpl.id);
    expect(sessions.length).toBe(5);
    expect(new Set(sessions.map((s) => s.planned_date)).size).toBe(5);
    for (const s of sessions) {
      expect(s.planned_date >= TODAY).toBe(true);
      expect(s.planned_date <= '2027-01-10').toBe(true);
      expect(s.status).toBe('planned');
    }
    // calling ensure again does not duplicate
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    expect(sessionsOf(appDb, tpl.id).length).toBe(5);
    appDb.close();
  });

  it('does not carry incomplete sessions into the next week (3 of 5 -> next week starts at 5)', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Английский', normType: 'weekly', normCount: 5, standardMinutes: 30 }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const sessions = sessionsOf(appDb, tpl.id);
    completeSession(appDb.sqlite, sessions[0].id, 30, '', NOW);
    completeSession(appDb.sqlite, sessions[1].id, 35, '', NOW);
    completeSession(appDb.sqlite, sessions[2].id, 30, '', NOW);
    const nextWeekNow = new Date('2027-01-11T09:00:00Z');
    ensureAllCurrentPeriods(appDb.sqlite, TZ, nextWeekNow);
    const all = sessionsOf(appDb, tpl.id);
    const periods = periodsOf(appDb, tpl.id);
    expect(periods.length).toBe(2);
    expect(periods[0].period_start).toBe('2027-01-04');
    expect(periods[0].norm_count).toBe(5);
    expect(periods[1].period_start).toBe('2027-01-11');
    expect(periods[1].norm_count).toBe(5); // not 7
    const nextWeekSessions = all.filter((s) => s.planned_date >= '2027-01-11');
    expect(nextWeekSessions.length).toBe(5);
    const oldWeek = all.filter((s) => s.planned_date <= '2027-01-10');
    expect(oldWeek.filter((s) => s.status === 'done').length).toBe(3);
    // old unfinished sessions are marked missed, not moved
    expect(oldWeek.filter((s) => s.planned_date < '2027-01-11' && s.status === 'planned').length).toBe(0);
    appDb.close();
  });

  it('skips individual occurrence without penalty and preserves history on norm change', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Спорт', normType: 'weekly', normCount: 3, standardMinutes: 45 }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const sessions = sessionsOf(appDb, tpl.id);
    skipSession(appDb.sqlite, sessions[1].id, NOW);
    completeSession(appDb.sqlite, sessions[0].id, 50, '', NOW);
    // change norm to 5: current week gets 5 total, kept done+skipped = 2 -> 3 new planned
    updateTemplate(appDb.sqlite, tpl.id, { normCount: 5 }, NOW, TZ);
    const updated = sessionsOf(appDb, tpl.id);
    expect(updated.filter((s) => s.status === 'done').length).toBe(1);
    expect(updated.filter((s) => s.status === 'skipped').length).toBe(1);
    expect(updated.filter((s) => s.status === 'planned').length).toBe(3);
    const period = periodsOf(appDb, tpl.id)[0];
    expect(period.norm_count).toBe(5);
    appDb.close();
  });

  it('handles monthly norms and weekdays', () => {
    const appDb = makeDb();
    const tpl = createTemplate(
      appDb.sqlite,
      { title: 'Месяц', normType: 'monthly', normCount: 4, weekdays: [0, 3], standardMinutes: 60 },
      NOW,
    );
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const sessions = sessionsOf(appDb, tpl.id);
    expect(sessions.length).toBe(4);
    for (const s of sessions) {
      const jsDay = new Date(`${s.planned_date}T00:00:00Z`).getUTCDay();
      expect([1, 4]).toContain(jsDay); // Mon or Thu
    }
    const periods = periodsOf(appDb, tpl.id);
    expect(periods[0].period_start).toBe('2027-01-01');
    expect(periods[0].period_end).toBe('2027-01-31');
    appDb.close();
  });

  it('mode switch recalculates remaining load counting completed sessions', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    // Find English template with normal 5
    const templates = appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Английский') as any[];
    const eng = templates[0];
    expect(eng.norm_count).toBe(5);
    let sessions = sessionsOf(appDb, eng.id);
    expect(sessions.length).toBe(5);
    completeSession(appDb.sqlite, sessions[0].id, 30, '', NOW);
    completeSession(appDb.sqlite, sessions[1].id, 30, '', NOW);
    // switch to loaded (English 2): 2 done -> 0 remaining planned, history kept
    activateMode(appDb.sqlite, 'loaded', { reason: 'test' }, TZ, NOW);
    sessions = sessionsOf(appDb, eng.id);
    expect(sessions.filter((s) => s.status === 'done').length).toBe(2);
    expect(sessions.filter((s) => s.status === 'planned').length).toBe(0);
    let period = periodsOf(appDb, eng.id)[0];
    expect(period.norm_count).toBe(2);
    // switch back to normal (5): 2 done -> 3 planned
    activateMode(appDb.sqlite, 'normal', { reason: 'test' }, TZ, NOW);
    sessions = sessionsOf(appDb, eng.id);
    expect(sessions.filter((s) => s.status === 'done').length).toBe(2);
    expect(sessions.filter((s) => s.status === 'planned').length).toBe(3);
    period = periodsOf(appDb, eng.id)[0];
    expect(period.norm_count).toBe(5);
    appDb.close();
  });

  it('crisis mode pauses optional regular activities but keeps mandatory', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const sport = (appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Спорт') as any[])[0];
    updateTemplate(appDb.sqlite, sport.id, { mandatory: true }, NOW, TZ);
    activateMode(appDb.sqlite, 'crisis', { reason: 'test' }, TZ, NOW);
    const eng = (appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Английский') as any[])[0];
    expect(periodsOf(appDb, eng.id)[0].norm_count).toBe(0);
    expect(sessionsOf(appDb, eng.id).filter((s) => s.status === 'planned').length).toBe(0);
    expect(periodsOf(appDb, sport.id)[0].norm_count).toBe(3); // mandatory keeps its period norm
    appDb.close();
  });

  it('crisis mode removes non-deadline flexible tasks from the plan and keeps deadlines/pinned', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const ctx = { tz: TZ, now: NOW };
    const { createTask, getTask } = requireTasks();
    const flexible = createTask(appDb.sqlite, { title: 'Гибкая', status: 'today', plannedDate: TODAY, plannedStart: '13:00', plannedEnd: '14:00' }, ctx);
    const deadline = createTask(appDb.sqlite, { title: 'С дедлайном', status: 'today', plannedDate: TODAY, deadline: '2027-01-05T10:00:00.000Z' }, ctx);
    const pinned = createTask(appDb.sqlite, { title: 'Закреплённая', status: 'today', plannedDate: TODAY, pinned: true }, ctx);
    activateMode(appDb.sqlite, 'crisis', { reason: 'test' }, TZ, NOW);
    expect((getTask(appDb.sqlite, flexible.id as string) as any).status).toBe('queued');
    expect((getTask(appDb.sqlite, flexible.id as string) as any).planned_date).toBeNull();
    expect((getTask(appDb.sqlite, deadline.id as string) as any).planned_date).toBe(TODAY);
    expect((getTask(appDb.sqlite, pinned.id as string) as any).planned_date).toBe(TODAY);
    appDb.close();
  });

  it('temporary mode auto-returns after end date', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    activateMode(appDb.sqlite, 'loaded', { reason: 'test', until: addDays(TODAY, 2) }, TZ, NOW);
    const eng = (appDb.sqlite.prepare('SELECT * FROM recurring_templates WHERE title = ?').all('Английский') as any[])[0];
    expect(periodsOf(appDb, eng.id)[0].norm_count).toBe(2);
    const after = new Date('2027-01-07T09:00:00Z');
    ensureAllCurrentPeriods(appDb.sqlite, TZ, after);
    const { processModeSchedules } = requireMod();
    processModeSchedules(appDb.sqlite, TZ, after);
    expect((appDb.sqlite.prepare("SELECT value FROM settings WHERE key='activeModeId'").get() as any).value).toBe('"normal"');
    expect((getMode(appDb.sqlite, 'normal') as any).id).toBe('normal');
    appDb.close();
  });

  it('pausing a template cancels planned sessions until date', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Английский', normType: 'weekly', normCount: 5, standardMinutes: 30 }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    updateTemplate(appDb.sqlite, tpl.id, { pausedUntil: '2027-01-06' }, NOW, TZ);
    const sessions = sessionsOf(appDb.sqlite ? appDb : appDb, tpl.id);
    expect(sessions.filter((s) => s.status === 'planned' && s.planned_date <= '2027-01-06').length).toBe(0);
    appDb.close();
  });

  it('daily norm generates one per day of week', () => {
    const appDb = makeDb();
    const tpl = createTemplate(appDb.sqlite, { title: 'Зарядка', normType: 'daily', normCount: 1, standardMinutes: 10 }, NOW);
    ensureAllCurrentPeriods(appDb.sqlite, TZ, NOW);
    const sessions = sessionsOf(appDb, tpl.id);
    // Only today..Sunday remain in the current week (Monday start from today)
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.length).toBeLessThanOrEqual(7);
    expect(templatePeriodRange(tpl, TODAY).start).toBe(startOfWeek(TODAY));
    appDb.close();
  });
});

function requireMod() {
  return { processModeSchedules: modesMod.processModeSchedules };
}
import * as modesMod from '../src/domain/modes.js';

import * as tasksMod from '../src/domain/tasks.js';
function requireTasks() { return { createTask: tasksMod.createTask, getTask: tasksMod.getTask }; }

import { describe, it, expect } from 'vitest';
import { makeDb, TZ } from './helpers.js';
import { readSetting, writeSetting, DEFAULT_PLANNING } from '../src/db.js';
import { createTask, listTasks } from '../src/domain/tasks.js';
import { autoPlan, freeIntervals, plannedCapacity, getPlanning } from '../src/domain/planner.js';
import { addDays, todayInTZ } from '../src/domain/dates.js';

// Monday 2027-01-04 09:30 Europe/Moscow = 06:30 UTC
const NOW = new Date('2027-01-04T06:30:00Z');
const TODAY = '2027-01-04';

function seedPlanning(appDb: ReturnType<typeof makeDb>) {
  const planning = {
    ...DEFAULT_PLANNING,
    timezone: TZ,
    reservePercent: 30,
    maxFlexPerDay: 3,
    maxDeepEvening: 1,
    minFreeDaysPerWeek: 1,
    maxDailyMinutes: 420,
  };
  writeSetting(appDb.sqlite, 'planning', planning);
  return planning;
}

describe('planner', () => {
  it('uses 70% of available time by default and subtracts work hours', () => {
    const appDb = makeDb();
    const planning = getPlanning(appDb.sqlite);
    // Monday: 09:00-22:00 minus work 10:00-19:00 = 60 + 180 = 240 min free
    const free = freeIntervals(planning, TODAY);
    expect(free.reduce((s, i) => s + i.end - i.start, 0)).toBe(240);
    expect(plannedCapacity(planning, TODAY)).toBe(168);
    appDb.close();
  });

  it('schedules tasks respecting priorities, no past dates, no overlaps', () => {
    const appDb = makeDb();
    seedPlanning(appDb);
    const ctx = { tz: TZ, now: NOW };
    createTask(appDb.sqlite, { title: 'P1', priority: 'p1', estimatedMinutes: 60, status: 'queued' }, ctx);
    createTask(appDb.sqlite, { title: 'P3', priority: 'p3', estimatedMinutes: 60, status: 'queued' }, ctx);
    createTask(appDb.sqlite, { title: 'Deadline', priority: 'p2', estimatedMinutes: 30, status: 'queued', deadline: '2027-01-05T15:00:00.000Z' }, ctx);
    const result = autoPlan(appDb.sqlite, { startDate: TODAY, endDate: addDays(TODAY, 6), tz: TZ, now: NOW });
    expect(result.scheduled.length).toBe(3);
    const tasks = listTasks(appDb.sqlite, {});
    for (const t of tasks) {
      expect(t.planned_date).toBeTruthy();
      expect(t.planned_date! >= TODAY).toBe(true);
      expect(t.planned_start).toBeTruthy();
      expect(t.planned_end! > t.planned_start!).toBe(true);
    }
    const deadlineTask = tasks.find((t) => t.title === 'Deadline')!;
    expect(deadlineTask.planned_date! <= '2027-01-05').toBe(true);
    // no overlapping intervals on same day
    const byDate = new Map<string, Array<[string, string]>>();
    for (const t of tasks) {
      if (!byDate.has(t.planned_date as string)) byDate.set(t.planned_date as string, []);
      byDate.get(t.planned_date as string)!.push([t.planned_start as string, t.planned_end as string]);
    }
    for (const [, intervals] of byDate) {
      intervals.sort();
      for (let i = 1; i < intervals.length; i++) {
        expect(intervals[i][0] >= intervals[i - 1][1]).toBe(true);
      }
    }
    appDb.close();
  });

  it('caps flexible tasks at 3 per day and keeps a free day each week', () => {
    const appDb = makeDb();
    seedPlanning(appDb);
    const ctx = { tz: TZ, now: NOW };
    for (let i = 0; i < 12; i++) {
      createTask(appDb.sqlite, { title: `Flex ${i}`, priority: 'p2', estimatedMinutes: 30, status: 'queued', type: 'oneoff' }, ctx);
    }
    const result = autoPlan(appDb.sqlite, { startDate: TODAY, endDate: addDays(TODAY, 6), tz: TZ, now: NOW });
    expect(result.scheduled.length).toBe(12);
    const tasks = listTasks(appDb.sqlite);
    const perDay = new Map<string, number>();
    for (const t of tasks) perDay.set(t.planned_date as string, (perDay.get(t.planned_date as string) ?? 0) + 1);
    for (const [, count] of perDay) expect(count).toBeLessThanOrEqual(3);
    // one day (usually Sunday) has zero planned tasks
    const days = new Set(tasks.map((t) => t.planned_date as string));
    expect(days.size).toBeLessThanOrEqual(6);
    appDb.close();
  });

  it('respects planned capacity (reserve 30% stays free) and overflows with suggestions', () => {
    const appDb = makeDb();
    seedPlanning(appDb);
    const ctx = { tz: TZ, now: NOW };
    for (let i = 0; i < 12; i++) {
      createTask(appDb.sqlite, { title: `Big ${i}`, priority: 'p0', estimatedMinutes: 120, status: 'queued', type: 'project' }, ctx);
    }
    const result = autoPlan(appDb.sqlite, { startDate: TODAY, endDate: addDays(TODAY, 2), tz: TZ, now: NOW });
    expect(result.unscheduled.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeGreaterThan(0);
    const planning = getPlanning(appDb.sqlite);
    for (const day of result.days) {
      expect(day.usedMinutes).toBeLessThanOrEqual(plannedCapacity(planning, day.date) + 1);
    }
    appDb.close();
  });

  it('never plans dates in the past', () => {
    const appDb = makeDb();
    seedPlanning(appDb);
    const ctx = { tz: TZ, now: NOW };
    createTask(appDb.sqlite, { title: 'Old', status: 'today', plannedDate: '2027-01-01', estimatedMinutes: 30 }, ctx);
    const result = autoPlan(appDb.sqlite, { startDate: '2027-01-01', endDate: addDays(TODAY, 6), includeExisting: true, tz: TZ, now: NOW });
    expect(result.days.every((d) => d.date >= TODAY)).toBe(true);
    const tasks = listTasks(appDb.sqlite);
    expect(tasks[0].planned_date! >= TODAY).toBe(true);
    appDb.close();
  });

  it('limits a single complex deep task in the evening', () => {
    const appDb = makeDb();
    seedPlanning(appDb);
    const ctx = { tz: TZ, now: NOW };
    // Fill daytime with p0 tasks so deep tasks must go evenings
    for (let i = 0; i < 4; i++) {
      createTask(appDb.sqlite, { title: `Deep ${i}`, priority: 'p1', estimatedMinutes: 90, difficulty: 5, status: 'queued' }, ctx);
    }
    const result = autoPlan(appDb.sqlite, { startDate: TODAY, endDate: addDays(TODAY, 3), tz: TZ, now: NOW });
    const tasks = listTasks(appDb.sqlite);
    for (const d of Array.from(new Set(tasks.map((t) => t.planned_date)))) {
      const eveningDeep = tasks.filter(
        (t) => t.planned_date === d && (t.difficulty as number) >= 4 && (t.planned_start as string) >= '18:00',
      );
      expect(eveningDeep.length).toBeLessThanOrEqual(1);
    }
    expect(result.scheduled.length).toBeGreaterThan(0);
    appDb.close();
  });
});

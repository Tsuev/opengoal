import { describe, it, expect } from 'vitest';
import { makeDb, TZ } from './helpers.js';
import { applySyncOps } from '../src/domain/sync.js';
import { getTask, createTask, updateTask } from '../src/domain/tasks.js';
import { seedInitialData } from '../src/domain/seed.js';

const NOW = new Date('2027-01-04T09:00:00Z');
const TODAY = '2027-01-04';

describe('offline sync', () => {
  it('applies ops idempotently (duplicate opId not applied twice)', () => {
    const appDb = makeDb();
    const op = {
      opId: 'op-1',
      type: 'task.create',
      payload: {
        task: {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Офлайн задача',
          status: 'today',
          plannedDate: TODAY,
          estimatedMinutes: 30,
        },
      },
    };
    const r1 = applySyncOps(appDb.sqlite, [op], TZ, NOW);
    expect(r1[0].status).toBe('applied');
    const r2 = applySyncOps(appDb.sqlite, [op], TZ, NOW);
    expect(r2[0].status).toBe('duplicate');
    const count = appDb.sqlite.prepare('SELECT COUNT(*) as c FROM tasks').get() as { c: number };
    expect(count.c).toBe(1);
    appDb.close();
  });

  it('complete op is idempotent and survives order/duplication', () => {
    const appDb = makeDb();
    const t = createTask(appDb.sqlite, { title: 'Отметить', status: 'today', plannedDate: TODAY }, { tz: TZ, now: NOW });
    const op = { opId: 'complete-1', type: 'task.complete', payload: { id: t.id, actualMinutes: 20 } };
    const r1 = applySyncOps(appDb.sqlite, [op, op], TZ, NOW);
    expect(r1[0].status).toBe('applied');
    expect(r1[1].status).toBe('duplicate');
    expect((getTask(appDb.sqlite, t.id as string) as any).status).toBe('done');
    appDb.close();
  });

  it('resolves conflicts: newer server version wins for updates, semantic complete still applies', () => {
    const appDb = makeDb();
    const t = createTask(appDb.sqlite, { title: 'Конфликт', status: 'today', plannedDate: TODAY }, { tz: TZ, now: NOW });
    const olderClientTime = new Date(NOW.getTime() - 3600000).toISOString();
    // another device updated server after client snapshot
    const r = applySyncOps(
      appDb.sqlite,
      [
        {
          opId: 'upd-1',
          type: 'task.update',
          payload: { id: t.id, patch: { title: 'Новое имя с клиента' } },
          clientUpdatedAt: olderClientTime,
        },
      ],
      TZ,
      NOW,
    );
    expect(r[0].status).toBe('conflict');
    expect((r[0].data as any).title).toBe('Конфликт');
    // future client time applies
    const newerTime = new Date(NOW.getTime() + 3600000).toISOString();
    const r2 = applySyncOps(
      appDb.sqlite,
      [
        {
          opId: 'upd-2',
          type: 'task.update',
          payload: { id: t.id, patch: { title: 'Новое имя' } },
          clientUpdatedAt: newerTime,
        },
      ],
      TZ,
      NOW,
    );
    expect(r2[0].status).toBe('applied');
    expect((getTask(appDb.sqlite, t.id as string) as any).title).toBe('Новое имя');
    appDb.close();
  });

  it('supports offline defer, goal create, idea convert and session complete', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const t = createTask(appDb.sqlite, { title: 'Отложить', status: 'today', plannedDate: TODAY }, { tz: TZ, now: NOW });
    const results = applySyncOps(
      appDb.sqlite,
      [
        { opId: 'd1', type: 'task.defer', payload: { id: t.id, option: { kind: 'tomorrow' } } },
        {
          opId: 'g1',
          type: 'goal.create',
          payload: { goal: { id: 'goal-offline-1', title: 'Офлайн цель', type: 'increase', targetValue: 10 } },
        },
        { opId: 'i1', type: 'idea.create', payload: { idea: { id: 'idea-offline-1', title: 'Идея', category: 'Разное' } } },
        { opId: 'i2', type: 'idea.convert', payload: { id: 'idea-offline-1' } },
      ],
      TZ,
      NOW,
    );
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    const session = appDb.sqlite.prepare("SELECT id FROM recurring_sessions WHERE status = 'planned' LIMIT 1").get() as { id: string };
    const res2 = applySyncOps(appDb.sqlite, [{ opId: 's1', type: 'session.complete', payload: { id: session.id, actualMinutes: 30 } }], TZ, NOW);
    expect(res2[0].status).toBe('applied');
    appDb.close();
  });
});

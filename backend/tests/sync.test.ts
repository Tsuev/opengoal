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

  it('allows a queued chain of offline edits on the same task within one batch', () => {
    const appDb = makeDb();
    const id = '22222222-2222-4222-8222-222222222222';
    const oldTime = new Date(NOW.getTime() - 3600000).toISOString();
    const r = applySyncOps(
      appDb.sqlite,
      [
        { opId: 'c1', type: 'task.create', payload: { task: { id, title: 'Офлайн', status: 'today', plannedDate: TODAY } }, clientUpdatedAt: oldTime },
        { opId: 'u1', type: 'task.update', payload: { id, patch: { title: 'Офлайн 2' } }, clientUpdatedAt: oldTime },
        { opId: 'u2', type: 'task.update', payload: { id, patch: { priority: 'p0' } }, clientUpdatedAt: oldTime },
        { opId: 'd1', type: 'task.complete', payload: { id } },
      ],
      TZ,
      NOW,
    );
    expect(r.map((x) => x.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    const t = getTask(appDb.sqlite, id) as any;
    expect(t.title).toBe('Офлайн 2');
    expect(t.priority).toBe('p0');
    expect(t.status).toBe('done');
    appDb.close();
  });

  it('supports offline quick add, bulk actions, goals metrics/stages and recurring edits', () => {
    const appDb = makeDb();
    seedInitialData(appDb.sqlite, TZ, NOW);
    const t1 = '33333333-3333-4333-8333-333333333333';
    const t2 = '44444444-4444-4444-8444-444444444444';
    const goal = appDb.sqlite.prepare('SELECT id FROM goals LIMIT 1').get() as { id: string };
    const results = applySyncOps(
      appDb.sqlite,
      [
        { opId: 'q1', type: 'task.quick', payload: { id: t1, text: 'Статья !p1 @OpenDeploy ~45м сегодня' } },
        { opId: 'q2', type: 'task.quick', payload: { id: t2, text: 'Вторая задача' } },
        { opId: 'b1', type: 'tasks.bulk', payload: { kind: 'complete', ids: [t1] } },
        { opId: 'gm', type: 'goal.metric.add', payload: { id: goal.id, value: 42, note: 'Офлайн' } },
        { opId: 'gs', type: 'goal.stage.add', payload: { id: goal.id, stageId: 'stage-1', title: 'Этап' } },
        { opId: 'gsu', type: 'goal.stage.update', payload: { goalId: goal.id, stageId: 'stage-1', patch: { status: 'done' } } },
        { opId: 'rc', type: 'recurring.create', payload: { template: { id: 'tpl-offline-1', title: 'Чтение', normType: 'weekly', normCount: 3, standardMinutes: 20 } } },
        { opId: 'ru', type: 'recurring.update', payload: { id: 'tpl-offline-1', patch: { normCount: 4 } } },
        { opId: 'ic', type: 'idea.create', payload: { idea: { id: 'idea-1', title: 'Идея офлайн' } } },
        { opId: 'cv', type: 'idea.convert', payload: { id: 'idea-1', taskId: 'task-from-idea-1', status: 'today' } },
      ],
      TZ,
      NOW,
    );
    expect(results.filter((x) => x.status !== 'applied')).toEqual([]);
    const quick = getTask(appDb.sqlite, t1) as any;
    expect(quick.title).toBe('Статья');
    expect(quick.category).toBe('OpenDeploy');
    expect(quick.priority).toBe('p1');
    expect(quick.estimated_minutes).toBe(45);
    expect(quick.status).toBe('done');
    expect((getTask(appDb.sqlite, 'task-from-idea-1') as any).title).toBe('Идея офлайн');
    const metric = appDb.sqlite.prepare('SELECT * FROM goal_metrics WHERE goal_id = ?').get(goal.id) as any;
    expect(metric.value).toBe(42);
    const stage = appDb.sqlite.prepare("SELECT * FROM goal_stages WHERE id = 'stage-1'").get() as any;
    expect(stage.status).toBe('done');
    const tpl = appDb.sqlite.prepare("SELECT * FROM recurring_templates WHERE id = 'tpl-offline-1'").get() as any;
    expect(tpl.norm_count).toBe(4);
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

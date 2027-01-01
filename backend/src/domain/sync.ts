import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { TaskInputSchema, TaskPatchSchema, GoalInputSchema, IdeaInputSchema } from './model.js';
import {
  completeTask,
  createTask,
  deferTask,
  deleteTask,
  getTask,
  startTimer,
  stopTimer,
  uncompleteTask,
  updateTask,
  uid,
  type Ctx,
  type DeferOption,
} from './tasks.js';
import { completeSession, skipSession } from './recurring.js';
import { getGoal } from './goals.js';

export interface SyncOp {
  opId: string;
  type: string;
  payload: Record<string, any>;
  clientUpdatedAt?: string;
}

export interface SyncResult {
  opId: string;
  status: 'applied' | 'duplicate' | 'conflict' | 'error';
  data?: unknown;
  error?: string;
}

const ALLOWED_OP_TYPES = new Set([
  'task.create',
  'task.update',
  'task.complete',
  'task.uncomplete',
  'task.delete',
  'task.defer',
  'task.timer.start',
  'task.timer.stop',
  'task.duplicate',
  'goal.create',
  'goal.update',
  'idea.create',
  'idea.update',
  'idea.delete',
  'idea.convert',
  'session.complete',
  'session.skip',
]);

export function applySyncOps(sqlite: Database.Database, ops: SyncOp[], tz: string, now: Date = new Date()): SyncResult[] {
  const ctx: Ctx = { tz, now };
  const results: SyncResult[] = [];
  for (const op of ops) {
    if (!op?.opId || !ALLOWED_OP_TYPES.has(op.type)) {
      results.push({ opId: op?.opId ?? 'unknown', status: 'error', error: 'UNKNOWN_OPERATION' });
      continue;
    }
    const existing = sqlite.prepare('SELECT result FROM sync_operations WHERE op_id = ?').get(op.opId) as
      | { result: string }
      | undefined;
    if (existing) {
      let data: unknown;
      try {
        data = JSON.parse(existing.result);
      } catch {
        data = undefined;
      }
      results.push({ opId: op.opId, status: 'duplicate', data });
      continue;
    }
    try {
      const run = sqlite.transaction((): SyncResult => {
        const outcome = executeSyncOp(sqlite, op, ctx);
        sqlite
          .prepare('INSERT INTO sync_operations (op_id, applied_at, result) VALUES (?, ?, ?)')
          .run(op.opId, now.toISOString(), JSON.stringify(outcome.data ?? {}).slice(0, 2000));
        return outcome;
      });
      results.push(run());
    } catch (e) {
      const message = e instanceof Error ? e.message : 'ERROR';
      results.push({ opId: op.opId, status: 'error', error: message });
    }
  }
  return results;
}

function executeSyncOp(sqlite: Database.Database, op: SyncOp, ctx: Ctx): SyncResult {
  const p = op.payload ?? {};
  switch (op.type) {
    case 'task.create': {
      const input = TaskInputSchema.parse(p.task ?? p);
      if (input.id && getTask(sqlite, input.id)) {
        return { opId: op.opId, status: 'duplicate', data: getTask(sqlite, input.id) };
      }
      if (input.id) {
        const existsDeleted = sqlite.prepare('SELECT id FROM tasks WHERE id = ?').get(input.id);
        if (existsDeleted) {
          return { opId: op.opId, status: 'duplicate', data: null };
        }
      }
      const task = createTask(sqlite, { ...input, source: 'offline' }, ctx);
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'task.update': {
      const id = p.id as string;
      const server = getTask(sqlite, id);
      if (!server) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      const patch = TaskPatchSchema.parse(p.patch ?? {});
      if (op.clientUpdatedAt && (server.updated_at as string) > op.clientUpdatedAt) {
        return { opId: op.opId, status: 'conflict', data: server };
      }
      const task = updateTask(sqlite, id, patch, ctx);
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'task.complete': {
      const id = p.id as string;
      const server = getTask(sqlite, id);
      if (!server) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      if (server.status === 'done') return { opId: op.opId, status: 'duplicate', data: server };
      const task = completeTask(sqlite, id, ctx, p.actualMinutes);
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'task.uncomplete': {
      const task = uncompleteTask(sqlite, p.id, ctx);
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'task.delete': {
      deleteTask(sqlite, p.id, ctx);
      return { opId: op.opId, status: 'applied', data: { ok: true } };
    }
    case 'task.defer': {
      const option = p.option as DeferOption;
      const res = deferTask(sqlite, p.id, option, ctx);
      return { opId: op.opId, status: 'applied', data: res };
    }
    case 'task.timer.start': {
      return { opId: op.opId, status: 'applied', data: startTimer(sqlite, p.id, ctx) };
    }
    case 'task.timer.stop': {
      return { opId: op.opId, status: 'applied', data: stopTimer(sqlite, p.id, ctx) };
    }
    case 'task.duplicate': {
      const server = getTask(sqlite, p.id);
      if (!server) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      const task = createTask(
        sqlite,
        {
          ...server,
          id: p.newId ?? undefined,
          title: `${server.title} (копия)`,
          status: server.status === 'done' ? 'queued' : server.status,
          completedAt: null,
          plannedStart: server.planned_start,
          plannedEnd: server.planned_end,
          source: 'offline',
        },
        ctx,
      );
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'goal.create': {
      const input = GoalInputSchema.parse(p.goal ?? p);
      if (input.id && getGoal(sqlite, input.id)) {
        return { opId: op.opId, status: 'duplicate', data: getGoal(sqlite, input.id) };
      }
      const id = input.id ?? uid();
      const iso = (ctx.now ?? new Date()).toISOString();
      sqlite
        .prepare(
          `INSERT INTO goals (id, title, description, category, priority, type, start_value, current_value, target_value, unit, start_date, end_date, status, parent_id, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.title,
          input.description ?? '',
          input.category ?? '',
          input.priority ?? 'p2',
          input.type ?? 'qualitative',
          input.startValue ?? null,
          input.currentValue ?? null,
          input.targetValue ?? null,
          input.unit ?? '',
          input.startDate ?? null,
          input.endDate ?? null,
          input.status ?? 'active',
          input.parentId ?? null,
          input.sortOrder ?? 0,
          iso,
          iso,
        );
      return { opId: op.opId, status: 'applied', data: getGoal(sqlite, id) };
    }
    case 'goal.update': {
      const id = p.id as string;
      const server = getGoal(sqlite, id);
      if (!server) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      if (op.clientUpdatedAt && server.updated_at > op.clientUpdatedAt) {
        return { opId: op.opId, status: 'conflict', data: server };
      }
      const patch = GoalInputSchema.partial().parse(p.patch ?? {});
      const iso = (ctx.now ?? new Date()).toISOString();
      const map: Record<string, string> = {
        title: 'title',
        description: 'description',
        category: 'category',
        priority: 'priority',
        type: 'type',
        startValue: 'start_value',
        currentValue: 'current_value',
        targetValue: 'target_value',
        unit: 'unit',
        startDate: 'start_date',
        endDate: 'end_date',
        status: 'status',
        parentId: 'parent_id',
        sortOrder: 'sort_order',
      };
      const sets: string[] = ['updated_at = ?'];
      const params: unknown[] = [iso];
      for (const [k, v] of Object.entries(patch)) {
        if (map[k] && v !== undefined) {
          sets.push(`${map[k]} = ?`);
          params.push(v);
        }
      }
      params.push(id);
      sqlite.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      return { opId: op.opId, status: 'applied', data: getGoal(sqlite, id) };
    }
    case 'idea.create': {
      const input = IdeaInputSchema.parse(p.idea ?? p);
      const id = input.id ?? uid();
      const exists = sqlite.prepare('SELECT id FROM ideas WHERE id = ?').get(id);
      if (exists) {
        return { opId: op.opId, status: 'duplicate', data: sqlite.prepare('SELECT * FROM ideas WHERE id = ?').get(id) };
      }
      const iso = (ctx.now ?? new Date()).toISOString();
      sqlite
        .prepare('INSERT INTO ideas (id, title, description, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.title, input.description ?? '', input.category ?? '', iso, iso);
      return { opId: op.opId, status: 'applied', data: sqlite.prepare('SELECT * FROM ideas WHERE id = ?').get(id) };
    }
    case 'idea.update': {
      const id = p.id as string;
      const existing = sqlite.prepare('SELECT * FROM ideas WHERE id = ? AND deleted_at IS NULL').get(id) as any;
      if (!existing) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      if (op.clientUpdatedAt && existing.updated_at > op.clientUpdatedAt) {
        return { opId: op.opId, status: 'conflict', data: existing };
      }
      const iso = (ctx.now ?? new Date()).toISOString();
      const patch = p.patch ?? {};
      sqlite
        .prepare('UPDATE ideas SET title = ?, description = ?, category = ?, updated_at = ? WHERE id = ?')
        .run(patch.title ?? existing.title, patch.description ?? existing.description, patch.category ?? existing.category, iso, id);
      return { opId: op.opId, status: 'applied', data: sqlite.prepare('SELECT * FROM ideas WHERE id = ?').get(id) };
    }
    case 'idea.delete': {
      const iso = (ctx.now ?? new Date()).toISOString();
      sqlite.prepare('UPDATE ideas SET deleted_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, p.id);
      return { opId: op.opId, status: 'applied', data: { ok: true } };
    }
    case 'idea.convert': {
      const existing = sqlite.prepare('SELECT * FROM ideas WHERE id = ? AND deleted_at IS NULL').get(p.id) as any;
      if (!existing) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      if (existing.converted_task_id) {
        return { opId: op.opId, status: 'duplicate', data: getTask(sqlite, existing.converted_task_id) };
      }
      const task = createTask(
        sqlite,
        { title: existing.title, description: existing.description, category: existing.category, status: 'inbox', source: 'idea' },
        ctx,
      );
      sqlite
        .prepare('UPDATE ideas SET converted_task_id = ?, updated_at = ? WHERE id = ?')
        .run(task.id, (ctx.now ?? new Date()).toISOString(), existing.id);
      return { opId: op.opId, status: 'applied', data: task };
    }
    case 'session.complete': {
      const s = sqlite.prepare('SELECT status FROM recurring_sessions WHERE id = ?').get(p.id) as { status: string } | undefined;
      if (!s) return { opId: op.opId, status: 'error', error: 'NOT_FOUND' };
      if (s.status === 'done') return { opId: op.opId, status: 'duplicate', data: p.id };
      const session = completeSession(sqlite, p.id, p.actualMinutes, p.note ?? '', ctx.now ?? new Date());
      return { opId: op.opId, status: 'applied', data: session };
    }
    case 'session.skip': {
      const session = skipSession(sqlite, p.id, ctx.now ?? new Date());
      return { opId: op.opId, status: 'applied', data: session };
    }
    default:
      return { opId: op.opId, status: 'error', error: 'UNKNOWN_OPERATION' };
  }
}

export { randomUUID };

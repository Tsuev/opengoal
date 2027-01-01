import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { addDays, nowISO, todayInTZ, weekdayKey, zonedDateTimeToUTC } from './dates.js';

export interface Ctx {
  now?: Date;
  tz: string;
}

export function uid(): string {
  return randomUUID();
}

export function logHistory(
  sqlite: Database.Database,
  entry: {
    taskId?: string | null;
    changeType: string;
    field?: string;
    oldValue?: string | null;
    newValue?: string | null;
    summary?: string;
    createdAt?: string;
  },
): void {
  sqlite
    .prepare(
      'INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      uid(),
      entry.taskId ?? null,
      entry.changeType,
      entry.field ?? '',
      entry.oldValue ?? null,
      entry.newValue ?? null,
      entry.summary ?? '',
      entry.createdAt ?? nowISO(),
    );
}

const TASK_FIELDS: Record<string, string> = {
  title: 'title',
  description: 'description',
  goalId: 'goal_id',
  parentId: 'parent_id',
  category: 'category',
  priority: 'priority',
  type: 'type',
  status: 'status',
  estimatedMinutes: 'estimated_minutes',
  actualMinutes: 'actual_minutes',
  difficulty: 'difficulty',
  plannedDate: 'planned_date',
  plannedStart: 'planned_start',
  plannedEnd: 'planned_end',
  deadline: 'deadline',
  deferUntil: 'defer_until',
  deferCount: 'defer_count',
  recurrenceRule: 'recurrence_rule',
  reminderSettings: 'reminder_settings',
  pinned: 'pinned',
  source: 'source',
  completedAt: 'completed_at',
  cancelledAt: 'cancelled_at',
  timerStartedAt: 'timer_started_at',
  sortOrder: 'sort_order',
  updatedAt: 'updated_at',
  deletedAt: 'deleted_at',
};

function serialize(field: string, value: unknown): unknown {
  if (value === undefined) return undefined;
  if (field === 'recurrenceRule' || field === 'reminderSettings') {
    if (value === null) return null;
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (field === 'pinned') return value ? 1 : 0;
  return value;
}

export function getTask(sqlite: Database.Database, id: string): Record<string, unknown> | undefined {
  return sqlite.prepare('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL').get(id) as
    | Record<string, unknown>
    | undefined;
}

export function listTasks(sqlite: Database.Database, filters: Record<string, string | undefined> = {}) {
  const where: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (filters.status) {
    const statuses = filters.status.split(',');
    where.push(`status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  if (filters.type) {
    where.push('type = ?');
    params.push(filters.type);
  }
  if (filters.category) {
    where.push('category = ?');
    params.push(filters.category);
  }
  if (filters.priority) {
    where.push('priority = ?');
    params.push(filters.priority);
  }
  if (filters.goalId) {
    where.push('goal_id = ?');
    params.push(filters.goalId);
  }
  if (filters.parentId) {
    where.push('parent_id = ?');
    params.push(filters.parentId);
  }
  if (filters.date) {
    where.push('planned_date = ?');
    params.push(filters.date);
  }
  if (filters.from) {
    where.push('planned_date >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    where.push('planned_date <= ?');
    params.push(filters.to);
  }
  if (filters.q) {
    where.push('(title LIKE ? OR description LIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  return sqlite
    .prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY sort_order ASC, created_at ASC`)
    .all(...params) as Array<Record<string, unknown>>;
}

export function createTask(sqlite: Database.Database, input: Record<string, any>, ctx: Ctx) {
  const now = ctx.now ?? new Date();
  const iso = now.toISOString();
  const id = input.id ?? uid();
  const status = input.status ?? (input.type === 'idea' ? 'inbox' : 'inbox');
  const values: Record<string, unknown> = {
    id,
    title: input.title,
    description: input.description ?? '',
    goal_id: input.goalId ?? null,
    parent_id: input.parentId ?? null,
    category: input.category ?? '',
    priority: input.priority ?? 'p2',
    type: input.type ?? 'oneoff',
    status,
    estimated_minutes: input.estimatedMinutes ?? 30,
    actual_minutes: input.actualMinutes ?? 0,
    difficulty: input.difficulty ?? 3,
    planned_date: input.plannedDate ?? null,
    planned_start: input.plannedStart ?? null,
    planned_end: input.plannedEnd ?? null,
    deadline: input.deadline ?? null,
    defer_until: input.deferUntil ?? null,
    defer_count: input.deferCount ?? 0,
    recurrence_rule: input.recurrenceRule
      ? typeof input.recurrenceRule === 'string'
        ? input.recurrenceRule
        : JSON.stringify(input.recurrenceRule)
      : null,
    reminder_settings: input.reminderSettings
      ? typeof input.reminderSettings === 'string'
        ? input.reminderSettings
        : JSON.stringify(input.reminderSettings)
      : null,
    pinned: input.pinned ? 1 : 0,
    source: input.source ?? 'manual',
    completed_at: input.completedAt ?? null,
    cancelled_at: input.cancelledAt ?? null,
    timer_started_at: null,
    sort_order: input.sortOrder ?? 0,
    created_at: iso,
    updated_at: iso,
    deleted_at: null,
  };
  const cols = Object.keys(values);
  sqlite
    .prepare(`INSERT INTO tasks (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`)
    .run(values);
  logHistory(sqlite, { taskId: id, changeType: 'created', summary: `Создана задача «${input.title}»`, createdAt: iso });
  return getTask(sqlite, id)!;
}

export function updateTask(
  sqlite: Database.Database,
  id: string,
  patch: Record<string, any>,
  ctx: Ctx,
  changeType = 'updated',
) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const now = ctx.now ?? new Date();
  const sets: string[] = [];
  const params: Record<string, unknown> = { id, updated_at: now.toISOString() };
  for (const [key, value] of Object.entries(patch)) {
    const col = TASK_FIELDS[key];
    if (!col || key === 'id' || value === undefined) continue;
    const val = serialize(key, value);
    if (JSON.stringify(existing[col]) !== JSON.stringify(val)) {
      sets.push(`${col} = @${col}`);
      params[col] = val;
      const changed = ['status', 'plannedDate', 'deadline', 'deferUntil', 'priority', 'goalId'].includes(key);
      if (changed) {
        logHistory(sqlite, {
          taskId: id,
          changeType,
          field: key,
          oldValue: existing[col] === null ? null : String(existing[col]),
          newValue: val === null ? null : String(val),
          summary: summarizeChange(key, existing[col], val),
          createdAt: now.toISOString(),
        });
      }
    }
  }
  sets.push('updated_at = @updated_at');
  sqlite.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return getTask(sqlite, id)!;
}

function summarizeChange(field: string, oldVal: unknown, newVal: unknown): string {
  if (field === 'status') return `Статус: ${oldVal} → ${newVal}`;
  if (field === 'plannedDate') return `Плановая дата: ${oldVal ?? 'нет'} → ${newVal ?? 'нет'}`;
  if (field === 'deadline') return `Дедлайн: ${oldVal ?? 'нет'} → ${newVal ?? 'нет'}`;
  if (field === 'deferUntil') return `Отложено до: ${newVal ?? 'нет'}`;
  if (field === 'priority') return `Приоритет: ${oldVal} → ${newVal}`;
  if (field === 'goalId') return `Цель: ${oldVal ?? 'нет'} → ${newVal ?? 'нет'}`;
  return `${field}: ${oldVal} → ${newVal}`;
}

export function completeTask(sqlite: Database.Database, id: string, ctx: Ctx, actualMinutes?: number) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const now = ctx.now ?? new Date();
  const iso = now.toISOString();
  let actual = actualMinutes ?? (existing.actual_minutes as number);
  if (existing.timer_started_at) {
    const elapsed = Math.max(0, Math.round((now.getTime() - new Date(existing.timer_started_at as string).getTime()) / 60000));
    actual = actualMinutes ?? actual + elapsed;
  }
  if (actual === 0) actual = existing.estimated_minutes as number;
  const updated = updateTask(
    sqlite,
    id,
    { status: 'done', completedAt: iso, timerStartedAt: null, actualMinutes: actual },
    ctx,
    'completed',
  );
  logHistory(sqlite, { taskId: id, changeType: 'completed', summary: `Выполнена задача «${existing.title}»`, createdAt: iso });

  // Repeating task: create only the next occurrence, never a batch of future instances.
  if (existing.recurrence_rule) {
    try {
      const rule = JSON.parse(existing.recurrence_rule as string) as { freq?: string; interval?: number };
      const interval = rule.interval ?? 1;
      const step = rule.freq === 'weekly' ? 7 * interval : interval;
      const baseDate = (existing.planned_date as string | null) ?? todayInTZ(ctx.tz, now);
      const nextDate = addDays(baseDate, step);
      createTask(
        sqlite,
        {
          title: existing.title,
          description: existing.description,
          goalId: existing.goal_id,
          parentId: existing.parent_id,
          category: existing.category,
          priority: existing.priority,
          type: existing.type,
          status: 'queued',
          estimatedMinutes: existing.estimated_minutes,
          difficulty: existing.difficulty,
          plannedDate: nextDate,
          deadline: existing.deadline ? shiftDateTime(existing.deadline as string, step) : null,
          recurrenceRule: existing.recurrence_rule,
          reminderSettings: existing.reminder_settings,
          pinned: existing.pinned,
          source: existing.source,
        },
        ctx,
      );
    } catch {
      /* invalid rule ignored */
    }
  }
  return updated;
}

function shiftDateTime(value: string, days: number): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return addDays(value, days);
  try {
    return new Date(new Date(value).getTime() + days * 86400000).toISOString();
  } catch {
    return value;
  }
}

export function uncompleteTask(sqlite: Database.Database, id: string, ctx: Ctx) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const today = todayInTZ(ctx.tz, ctx.now ?? new Date());
  let status = 'queued';
  if (existing.planned_date === today) status = 'today';
  else if (existing.planned_date) status = 'scheduled';
  const updated = updateTask(
    sqlite,
    id,
    { status, completedAt: null, timerStartedAt: null },
    ctx,
    'uncompleted',
  );
  logHistory(sqlite, { taskId: id, changeType: 'uncompleted', summary: 'Выполнение отменено', createdAt: (ctx.now ?? new Date()).toISOString() });
  return updated;
}

export function deleteTask(sqlite: Database.Database, id: string, ctx: Ctx) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const iso = (ctx.now ?? new Date()).toISOString();
  sqlite.prepare('UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, id);
  logHistory(sqlite, { taskId: id, changeType: 'deleted', summary: `Удалена задача «${existing.title}»`, createdAt: iso });
  return { ok: true };
}

export function duplicateTask(sqlite: Database.Database, id: string, ctx: Ctx, newId?: string) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  if (newId && sqlite.prepare('SELECT id FROM tasks WHERE id = ?').get(newId)) {
    return getTask(sqlite, newId)!;
  }
  return createTask(
    sqlite,
    {
      id: newId,
      title: `${existing.title} (копия)`,
      description: existing.description,
      goalId: existing.goal_id,
      parentId: existing.parent_id,
      category: existing.category,
      priority: existing.priority,
      type: existing.type,
      status: existing.status === 'done' ? 'queued' : existing.status,
      estimatedMinutes: existing.estimated_minutes,
      difficulty: existing.difficulty,
      plannedDate: existing.planned_date,
      deadline: existing.deadline,
      recurrenceRule: existing.recurrence_rule,
      reminderSettings: existing.reminder_settings,
      pinned: existing.pinned,
      source: existing.source,
    },
    ctx,
  );
}

export function startTimer(sqlite: Database.Database, id: string, ctx: Ctx) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  return updateTask(sqlite, id, { status: 'in_progress', timerStartedAt: (ctx.now ?? new Date()).toISOString() }, ctx);
}

export function stopTimer(sqlite: Database.Database, id: string, ctx: Ctx) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const now = ctx.now ?? new Date();
  const elapsed = existing.timer_started_at
    ? Math.max(0, Math.round((now.getTime() - new Date(existing.timer_started_at as string).getTime()) / 60000))
    : 0;
  const status = existing.status === 'in_progress' ? (existing.planned_date === todayInTZ(ctx.tz, now) ? 'today' : 'queued') : existing.status;
  return updateTask(
    sqlite,
    id,
    { status, timerStartedAt: null, actualMinutes: (existing.actual_minutes as number) + elapsed },
    ctx,
  );
}

export type DeferOption =
  | { kind: 'hours'; hours: number }
  | { kind: 'tomorrow' }
  | { kind: 'next_free_day' }
  | { kind: 'next_week' }
  | { kind: 'until'; date: string }
  | { kind: 'queue' }
  | { kind: 'skip'; date?: string };

export function deferTask(sqlite: Database.Database, id: string, option: DeferOption, ctx: Ctx) {
  const existing = getTask(sqlite, id);
  if (!existing) throw new Error('NOT_FOUND');
  const now = ctx.now ?? new Date();
  const iso = now.toISOString();
  const today = todayInTZ(ctx.tz, now);

  if (option.kind === 'queue') {
    const updated = updateTask(sqlite, id, { status: 'queued', deferUntil: null, plannedDate: null }, ctx, 'deferred');
    return { task: updated, suggestion: null };
  }
  if (option.kind === 'skip') {
    const updated = updateTask(sqlite, id, { status: 'cancelled', cancelledAt: iso }, ctx, 'skipped');
    return { task: updated, suggestion: null };
  }

  let deferUntil: string;
  let plannedDate: string | null = existing.planned_date as string | null;
  if (option.kind === 'hours') {
    deferUntil = new Date(now.getTime() + option.hours * 3600000).toISOString();
    plannedDate = todayInTZ(ctx.tz, new Date(deferUntil));
  } else if (option.kind === 'tomorrow') {
    plannedDate = addDays(today, 1);
    deferUntil = zonedDateTimeToUTC(plannedDate, '09:00', ctx.tz).toISOString();
  } else if (option.kind === 'next_free_day') {
    plannedDate = findNextFreeDay(sqlite, today, ctx);
    deferUntil = zonedDateTimeToUTC(plannedDate, '09:00', ctx.tz).toISOString();
  } else if (option.kind === 'next_week') {
    const day = weekdayKey(today);
    const offset = day === 'mon' ? 7 : 7 - ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].indexOf(day);
    plannedDate = addDays(today, offset);
    deferUntil = zonedDateTimeToUTC(plannedDate, '09:00', ctx.tz).toISOString();
  } else {
    plannedDate = option.date;
    deferUntil = zonedDateTimeToUTC(option.date, '09:00', ctx.tz).toISOString();
  }

  const deferCount = (existing.defer_count as number) + 1;
  const updated = updateTask(
    sqlite,
    id,
    { status: 'deferred', deferUntil, plannedDate, deferCount },
    ctx,
    'deferred',
  );
  logHistory(sqlite, {
    taskId: id,
    changeType: 'deferred',
    field: 'deferUntil',
    newValue: deferUntil,
    summary: `Отложена (${deferCount}-й раз) до ${deferUntil.slice(0, 16).replace('T', ' ')}`,
    createdAt: iso,
  });
  const suggestion =
    deferCount >= 3
      ? {
          taskId: id,
          deferCount,
          options: [
            'break_into_subtasks',
            'reduce_scope',
            'change_priority',
            'snooze_indefinitely',
            'drop_task',
          ],
        }
      : null;
  return { task: updated, suggestion };
}

function findNextFreeDay(sqlite: Database.Database, today: string, ctx: Ctx): string {
  for (let i = 1; i <= 14; i++) {
    const d = addDays(today, i);
    const count = sqlite
      .prepare(
        `SELECT COUNT(*) as c FROM tasks WHERE deleted_at IS NULL AND planned_date = ? AND status NOT IN ('done','cancelled','deferred')`,
      )
      .get(d) as { c: number };
    if (count.c < 3) return d;
  }
  return addDays(today, 1);
}

export function returnDeferredTask(sqlite: Database.Database, id: string, ctx: Ctx) {
  return updateTask(
    sqlite,
    id,
    {
      status: 'queued',
      deferUntil: null,
      plannedDate: null,
    },
    ctx,
    'returned',
  );
}

export function bulkTasks(
  sqlite: Database.Database,
  action: { kind: string; ids: string[]; payload?: Record<string, unknown> },
  ctx: Ctx,
) {
  const results = [];
  for (const id of action.ids) {
    if (!getTask(sqlite, id)) continue;
    if (action.kind === 'complete') results.push(completeTask(sqlite, id, ctx));
    else if (action.kind === 'delete') results.push(deleteTask(sqlite, id, ctx));
    else if (action.kind === 'queue') results.push(updateTask(sqlite, id, { status: 'queued', plannedDate: null }, ctx));
    else if (action.kind === 'today') results.push(updateTask(sqlite, id, { status: 'today', plannedDate: todayInTZ(ctx.tz, ctx.now ?? new Date()) }, ctx));
    else if (action.kind === 'inbox') results.push(updateTask(sqlite, id, { status: 'inbox' }, ctx));
    else if (action.kind === 'defer') results.push(deferTask(sqlite, id, (action.payload?.option as DeferOption) ?? { kind: 'tomorrow' }, ctx).task);
    else if (action.kind === 'update') results.push(updateTask(sqlite, id, (action.payload ?? {}) as Record<string, unknown>, ctx));
  }
  return results;
}

/** Quick-add parser: "Название !p1 @категория #цель ~45м завтра" */
export function parseQuickAdd(text: string, ctx: Ctx) {
  const now = ctx.now ?? new Date();
  const today = todayInTZ(ctx.tz, now);
  let title = text.trim();
  let priority: string | undefined;
  let category: string | undefined;
  let estimatedMinutes: number | undefined;
  let plannedDate: string | null | undefined;
  let deadline: string | null | undefined;
  let type: string | undefined;

  title = title.replace(/\s!p([0-3])\b/i, (_m, p) => {
    priority = `p${p}`;
    return '';
  });
  title = title.replace(/\s@([\p{L}\p{N}_-]+)/u, (_m, c) => {
    category = c;
    return '';
  });
  title = title.replace(/\s~(\d+)\s*(?:мин|м|m)?(?=\s|$)/i, (_m, n) => {
    estimatedMinutes = Number(n);
    return '';
  });
  title = title.replace(/\s(завтра)(?=\s|$)/i, () => {
    plannedDate = addDays(today, 1);
    return '';
  });
  title = title.replace(/\s(сегодня)(?=\s|$)/i, () => {
    plannedDate = today;
    return '';
  });
  title = title.replace(/\s#срочно\b/i, () => {
    type = 'urgent';
    priority = priority ?? 'p0';
    return '';
  });
  if (/\s#входящие\b/i.test(title)) {
    title = title.replace(/\s#входящие\b/i, '');
    plannedDate = null;
  }
  title = title.replace(/\s+/g, ' ').trim();
  return {
    title,
    priority,
    category,
    estimatedMinutes,
    plannedDate,
    deadline,
    type,
    status: plannedDate ? (plannedDate === today ? 'today' : 'scheduled') : 'inbox',
  };
}

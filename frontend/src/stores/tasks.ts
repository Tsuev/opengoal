import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { api } from '../lib/api';
import { kvSet } from '../lib/idb';
import { todayISO } from '../lib/format';

export interface Task {
  id: string;
  title: string;
  description: string;
  goal_id: string | null;
  parent_id: string | null;
  category: string;
  priority: string;
  type: string;
  status: string;
  estimated_minutes: number;
  actual_minutes: number;
  difficulty: number;
  planned_date: string | null;
  planned_start: string | null;
  planned_end: string | null;
  deadline: string | null;
  defer_until: string | null;
  defer_count: number;
  recurrence_rule: string | null;
  reminder_settings: string | null;
  pinned: number;
  source: string;
  completed_at: string | null;
  cancelled_at: string | null;
  timer_started_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

let tempCounter = 0;

function parseQuickClient(text: string) {
  let title = text.trim();
  let priority: string | undefined;
  let category: string | undefined;
  let estimatedMinutes: number | undefined;
  let plannedDate: string | null | undefined;
  title = title.replace(/\s!p([0-3])(?=\s|$)/i, (_m, p) => {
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
  const today = todayISO();
  title = title.replace(/\s(завтра)(?=\s|$)/i, () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    plannedDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return '';
  });
  title = title.replace(/\s(сегодня)(?=\s|$)/i, () => {
    plannedDate = today;
    return '';
  });
  if (/\s#входящие(?=\s|$)/i.test(title)) {
    title = title.replace(/\s#входящие(?=\s|$)/i, '');
    plannedDate = null;
  }
  title = title.replace(/\s+/g, ' ').trim();
  const status = plannedDate ? (plannedDate === today ? 'today' : 'scheduled') : 'inbox';
  return { title, priority, category, estimatedMinutes, plannedDate, status };
}

export const useTasksStore = defineStore('tasks', () => {
  const tasks = ref<Task[]>([]);
  const loaded = ref(false);
  const loading = ref(false);

  function persist() {
    void kvSet('cache:/api/tasks', { tasks: tasks.value });
  }

  async function load(force = false) {
    if (loaded.value && !force) return;
    loading.value = true;
    try {
      const data = await api.get<{ tasks: Task[] }>('/api/tasks');
      tasks.value = data.tasks;
      loaded.value = true;
      persist();
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ tasks: Task[] }>('/api/tasks');
      tasks.value = data.tasks;
      loaded.value = true;
      persist();
    } catch {
      /* keep cached */
    }
  }

  function upsert(task: Task) {
    const idx = tasks.value.findIndex((t) => t.id === task.id);
    if (idx >= 0) tasks.value[idx] = task;
    else tasks.value.push(task);
    persist();
  }

  function patchLocal(id: string, patch: Partial<Task>) {
    const idx = tasks.value.findIndex((t) => t.id === id);
    if (idx >= 0) tasks.value[idx] = { ...tasks.value[idx], ...patch, updated_at: new Date().toISOString() };
    persist();
  }

  function removeLocal(id: string) {
    tasks.value = tasks.value.filter((t) => t.id !== id);
    persist();
  }

  function makeLocal(input: any, status?: string): Task {
    const now = new Date().toISOString();
    const id = input.id ?? `local-${Date.now()}-${tempCounter++}`;
    return {
      id,
      title: input.title,
      description: input.description ?? '',
      goal_id: input.goalId ?? input.goal_id ?? null,
      parent_id: input.parentId ?? null,
      category: input.category ?? '',
      priority: input.priority ?? 'p2',
      type: input.type ?? 'oneoff',
      status: status ?? input.status ?? 'inbox',
      estimated_minutes: input.estimatedMinutes ?? 30,
      actual_minutes: input.actualMinutes ?? 0,
      difficulty: input.difficulty ?? 3,
      planned_date: input.plannedDate ?? null,
      planned_start: input.plannedStart ?? null,
      planned_end: input.plannedEnd ?? null,
      deadline: input.deadline ?? null,
      defer_until: input.deferUntil ?? null,
      defer_count: input.deferCount ?? 0,
      recurrence_rule: input.recurrenceRule ? JSON.stringify(input.recurrenceRule) : null,
      reminder_settings: null,
      pinned: input.pinned ? 1 : 0,
      source: input.source ?? 'manual',
      completed_at: null,
      cancelled_at: null,
      timer_started_at: null,
      sort_order: 0,
      created_at: now,
      updated_at: now,
    };
  }

  async function create(input: Record<string, unknown>) {
    const newInput = input.id ? input : { ...input, id: crypto.randomUUID() };
    const optimisticTask = makeLocal(newInput);
    const res = await api.post<Task>('/api/tasks', newInput, {
      type: 'task.create',
      payload: { task: newInput },
      optimistic: () => optimisticTask,
    });
    upsert(res && (res as any).id ? res : optimisticTask);
    return res;
  }

  async function quickAdd(text: string) {
    const id = crypto.randomUUID();
    const parsed = parseQuickClient(text);
    const optimisticTask = makeLocal({ ...parsed, id, source: 'quick' }, parsed.status);
    const res = await api.post<Task>('/api/tasks/quick', { text, id }, {
      type: 'task.quick',
      payload: { id, text },
      optimistic: () => optimisticTask,
    });
    upsert(res && (res as any).id ? res : optimisticTask);
    return res;
  }

  function addLocal(input: Record<string, unknown>): Task {
    const task = makeLocal(input, input.status as string | undefined);
    upsert(task);
    return task;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    patchLocal(id, normalizePatch(patch) as Partial<Task>);
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.patch<Task>(`/api/tasks/${id}`, patch, {
      type: 'task.update',
      payload: { id, patch },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function complete(id: string) {
    patchLocal(id, { status: 'done', completed_at: new Date().toISOString() });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<Task>(`/api/tasks/${id}/complete`, {}, {
      type: 'task.complete',
      payload: { id },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function uncomplete(id: string) {
    patchLocal(id, { status: 'today', completed_at: null });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<Task>(`/api/tasks/${id}/uncomplete`, {}, {
      type: 'task.uncomplete',
      payload: { id },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function remove(id: string) {
    removeLocal(id);
    return api.delete(`/api/tasks/${id}`, undefined, {
      type: 'task.delete',
      payload: { id },
      optimistic: () => ({ ok: true }),
    });
  }

  async function duplicate(id: string) {
    const source = tasks.value.find((t) => t.id === id);
    const newId = crypto.randomUUID();
    const optimistic: Task | undefined = source
      ? {
          ...source,
          id: newId,
          title: `${source.title} (копия)`,
          status: source.status === 'done' ? 'queued' : source.status,
          completed_at: null,
          timer_started_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }
      : undefined;
    if (optimistic) upsert(optimistic);
    const res = await api.post<Task>(`/api/tasks/${id}/duplicate`, { newId }, {
      type: 'task.duplicate',
      payload: { id, newId },
      optimistic: () => optimistic ?? ({} as Task),
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function defer(id: string, option: Record<string, unknown>) {
    patchLocal(id, { status: 'deferred', defer_count: (tasks.value.find((t) => t.id === id)?.defer_count ?? 0) + 1 });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<any>(`/api/tasks/${id}/defer`, { option }, {
      type: 'task.defer',
      payload: { id, option },
      optimistic: () => ({ task: optimistic, suggestion: null }),
    });
    if (res?.task && !res.offline) {
      upsert(res.task);
      if (res.task.status === 'cancelled') removeLocal(id);
    }
    return res;
  }

  async function returnTask(id: string) {
    patchLocal(id, { status: 'queued', defer_until: null, planned_date: null, planned_start: null, planned_end: null });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<Task>(`/api/tasks/${id}/return`, {}, {
      type: 'task.update',
      payload: { id, patch: { status: 'queued', deferUntil: null, plannedDate: null, plannedStart: null, plannedEnd: null } },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function startTimer(id: string) {
    patchLocal(id, { status: 'in_progress', timer_started_at: new Date().toISOString() });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<Task>(`/api/tasks/${id}/timer/start`, {}, {
      type: 'task.timer.start',
      payload: { id },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function stopTimer(id: string) {
    const current = tasks.value.find((t) => t.id === id);
    const elapsed = current?.timer_started_at
      ? Math.max(0, Math.round((Date.now() - new Date(current.timer_started_at).getTime()) / 60000))
      : 0;
    patchLocal(id, {
      status: current?.planned_date === todayISO() ? 'today' : 'queued',
      timer_started_at: null,
      actual_minutes: (current?.actual_minutes ?? 0) + elapsed,
    });
    const optimistic = tasks.value.find((t) => t.id === id);
    const res = await api.post<Task>(`/api/tasks/${id}/timer/stop`, {}, {
      type: 'task.timer.stop',
      payload: { id },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function bulk(kind: string, ids: string[], payload?: Record<string, unknown>) {
    const idSet = new Set(ids);
    if (kind === 'delete') {
      tasks.value = tasks.value.filter((t) => !idSet.has(t.id));
    } else {
      for (const t of tasks.value) {
        if (!idSet.has(t.id)) continue;
        if (kind === 'complete') Object.assign(t, { status: 'done', completed_at: new Date().toISOString() });
        else if (kind === 'queue') Object.assign(t, { status: 'queued', planned_date: null });
        else if (kind === 'today') Object.assign(t, { status: 'today', planned_date: todayISO() });
        else if (kind === 'inbox') Object.assign(t, { status: 'inbox' });
        else if (kind === 'defer') Object.assign(t, { status: 'deferred' });
        else if (kind === 'update') Object.assign(t, normalizePatch((payload ?? {}) as Record<string, unknown>));
        t.updated_at = new Date().toISOString();
      }
    }
    persist();
    const res = await api.post<{ tasks: Task[] }>('/api/tasks/bulk', { kind, ids, payload }, {
      type: 'tasks.bulk',
      payload: { kind, ids, payload },
      optimistic: () => ({ tasks: tasks.value.filter((t) => idSet.has(t.id)) }),
    });
    if (res && !(res as any).offline) {
      if (kind === 'delete') ids.forEach(removeLocal);
      else for (const t of res.tasks ?? []) if (t && t.id) upsert(t);
    }
    return res;
  }

  const active = computed(() => tasks.value.filter((t) => !['done', 'cancelled'].includes(t.status)));
  const inbox = computed(() => tasks.value.filter((t) => t.status === 'inbox'));
  const deferred = computed(() => tasks.value.filter((t) => t.status === 'deferred'));
  const byId = computed(() => new Map(tasks.value.map((t) => [t.id, t])));

  return {
    tasks,
    loaded,
    loading,
    active,
    inbox,
    deferred,
    byId,
    load,
    refresh,
    create,
    quickAdd,
    update,
    complete,
    uncomplete,
    remove,
    duplicate,
    defer,
    returnTask,
    startTimer,
    stopTimer,
    bulk,
    upsert,
    patchLocal,
    removeLocal,
    addLocal,
  };
});

function normalizePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    goalId: 'goal_id',
    parentId: 'parent_id',
    estimatedMinutes: 'estimated_minutes',
    actualMinutes: 'actual_minutes',
    plannedDate: 'planned_date',
    plannedStart: 'planned_start',
    plannedEnd: 'planned_end',
    deferUntil: 'defer_until',
    deferCount: 'defer_count',
    recurrenceRule: 'recurrence_rule',
    reminderSettings: 'reminder_settings',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    out[map[k] ?? k] = v;
  }
  return out;
}

import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { api } from '../lib/api';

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

export const useTasksStore = defineStore('tasks', () => {
  const tasks = ref<Task[]>([]);
  const loaded = ref(false);
  const loading = ref(false);

  async function load(force = false) {
    if (loaded.value && !force) return;
    loading.value = true;
    try {
      const data = await api.get<{ tasks: Task[] }>('/api/tasks');
      tasks.value = data.tasks;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ tasks: Task[] }>('/api/tasks');
      tasks.value = data.tasks;
      loaded.value = true;
    } catch {
      /* keep cached */
    }
  }

  function upsert(task: Task) {
    const idx = tasks.value.findIndex((t) => t.id === task.id);
    if (idx >= 0) tasks.value[idx] = task;
    else tasks.value.push(task);
  }

  function patchLocal(id: string, patch: Partial<Task>) {
    const idx = tasks.value.findIndex((t) => t.id === id);
    if (idx >= 0) tasks.value[idx] = { ...tasks.value[idx], ...patch, updated_at: new Date().toISOString() };
  }

  function removeLocal(id: string) {
    tasks.value = tasks.value.filter((t) => t.id !== id);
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
    const res = await api.post<Task>('/api/tasks/quick', { text });
    upsert(res);
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    patchLocal(id, normalizePatch(patch) as Partial<Task>);
    const res = await api.patch<Task>(`/api/tasks/${id}`, patch, {
      type: 'task.update',
      payload: { id, patch },
      optimistic: () => tasks.value.find((t) => t.id === id),
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function complete(id: string) {
    patchLocal(id, { status: 'done', completed_at: new Date().toISOString() });
    const res = await api.post<Task>(`/api/tasks/${id}/complete`, {}, {
      type: 'task.complete',
      payload: { id },
      optimistic: () => tasks.value.find((t) => t.id === id),
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function uncomplete(id: string) {
    patchLocal(id, { status: 'today', completed_at: null });
    const res = await api.post<Task>(`/api/tasks/${id}/uncomplete`, {}, {
      type: 'task.uncomplete',
      payload: { id },
      optimistic: () => tasks.value.find((t) => t.id === id),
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
    const res = await api.post<Task>(`/api/tasks/${id}/duplicate`, {});
    upsert(res);
    return res;
  }

  async function defer(id: string, option: Record<string, unknown>) {
    patchLocal(id, { status: 'deferred', defer_count: (tasks.value.find((t) => t.id === id)?.defer_count ?? 0) + 1 });
    const res = await api.post<any>(`/api/tasks/${id}/defer`, { option }, {
      type: 'task.defer',
      payload: { id, option },
      optimistic: () => ({ task: tasks.value.find((t) => t.id === id), suggestion: null }),
    });
    if (res?.task && !res.offline) {
      upsert(res.task);
      if (res.task.status === 'cancelled') removeLocal(id);
    }
    return res;
  }

  async function returnTask(id: string) {
    patchLocal(id, { status: 'queued', defer_until: null });
    const res = await api.post<Task>(`/api/tasks/${id}/return`, {});
    if (res) upsert(res);
    return res;
  }

  async function startTimer(id: string) {
    patchLocal(id, { status: 'in_progress', timer_started_at: new Date().toISOString() });
    const res = await api.post<Task>(`/api/tasks/${id}/timer/start`, {}, {
      type: 'task.timer.start',
      payload: { id },
      optimistic: () => tasks.value.find((t) => t.id === id),
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function stopTimer(id: string) {
    const res = await api.post<Task>(`/api/tasks/${id}/timer/stop`, {}, {
      type: 'task.timer.stop',
      payload: { id },
      optimistic: () => tasks.value.find((t) => t.id === id),
    });
    if (res && !(res as any).offline && (res as any).id) upsert(res);
    return res;
  }

  async function bulk(kind: string, ids: string[], payload?: Record<string, unknown>) {
    const res = await api.post<{ tasks: Task[] }>('/api/tasks/bulk', { kind, ids, payload });
    if (kind === 'delete') ids.forEach(removeLocal);
    else for (const t of res.tasks ?? []) if (t && t.id) upsert(t);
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

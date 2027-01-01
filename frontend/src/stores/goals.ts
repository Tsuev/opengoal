import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';
import { kvSet } from '../lib/idb';

export interface Goal {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: string;
  type: string;
  start_value: number | null;
  current_value: number | null;
  target_value: number | null;
  unit: string;
  start_date: string | null;
  end_date: string | null;
  status: string;
  parent_id: string | null;
  progress?: {
    percent: number;
    stagesTotal: number;
    stagesDone: number;
    latestMetric: any;
    forecast: { status: string; forecastDate: string | null; reason: string; ratePerWeek?: number };
  };
  stages?: any[];
  metrics?: any[];
  tasks?: any[];
  subgoals?: any[];
}

export const useGoalsStore = defineStore('goals', () => {
  const goals = ref<Goal[]>([]);
  const loaded = ref(false);
  const loading = ref(false);

  function persist() {
    void kvSet('cache:/api/goals', { goals: goals.value });
  }

  async function load(force = false, includeArchived = false) {
    if (loaded.value && !force && !includeArchived) return;
    loading.value = true;
    try {
      const data = await api.get<{ goals: Goal[] }>(`/api/goals${includeArchived ? '?includeArchived=true' : ''}`);
      goals.value = data.goals;
      loaded.value = true;
      persist();
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ goals: Goal[] }>('/api/goals');
      goals.value = data.goals;
      persist();
    } catch {
      /* offline */
    }
  }

  async function create(input: Record<string, unknown>) {
    const newInput = input.id ? input : { ...input, id: crypto.randomUUID() };
    const optimisticGoal = {
      ...newInput,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      progress: { percent: 0, stagesTotal: 0, stagesDone: 0, latestMetric: null, forecast: { status: 'insufficient_data', forecastDate: null, reason: '' } },
    } as unknown as Goal;
    const res = await api.post<Goal>('/api/goals', newInput, {
      type: 'goal.create',
      payload: { goal: newInput },
      optimistic: () => optimisticGoal,
    });
    goals.value.push(res && (res as any).id ? res : optimisticGoal);
    persist();
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const idx = goals.value.findIndex((g) => g.id === id);
    if (idx >= 0) goals.value[idx] = { ...goals.value[idx], ...normalizeGoalPatch(patch) } as Goal;
    persist();
    const optimistic = goals.value.find((g) => g.id === id);
    const res = await api.patch<Goal>(`/api/goals/${id}`, patch, {
      type: 'goal.update',
      payload: { id, patch },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline) {
      const idx2 = goals.value.findIndex((g) => g.id === id);
      if (idx2 >= 0) goals.value[idx2] = res;
      persist();
    }
    return res;
  }

  async function remove(id: string) {
    goals.value = goals.value.filter((g) => g.id !== id);
    persist();
    await api.delete(`/api/goals/${id}`, undefined, {
      type: 'goal.delete',
      payload: { id },
      optimistic: () => ({ ok: true }),
    });
  }

  async function detail(id: string) {
    return api.get<Goal>(`/api/goals/${id}`);
  }

  async function addMetric(id: string, value: number, note: string, recordedAt?: string) {
    const at = recordedAt ?? new Date().toISOString();
    const optimisticGoal = goals.value.find((g) => g.id === id);
    const optimistic = {
      metric: { id: crypto.randomUUID(), goal_id: id, value, recorded_at: at, note },
      goal: optimisticGoal ? { ...optimisticGoal, current_value: value } : null,
    };
    const res = await api.post<any>(`/api/goals/${id}/metrics`, { value, note, recordedAt: at }, {
      type: 'goal.metric.add',
      payload: { id, value, note, recordedAt: at },
      optimistic: () => optimistic,
    });
    if (res && !res.offline && res.goal) {
      const idx = goals.value.findIndex((g) => g.id === id);
      if (idx >= 0) goals.value[idx] = { ...goals.value[idx], ...res.goal, progress: res.goal.progress };
    } else if (optimisticGoal) {
      optimisticGoal.current_value = value;
    }
    persist();
    return res;
  }

  async function addStage(id: string, input: { title: string; periodLabel?: string; dueDate?: string | null }) {
    const stageId = crypto.randomUUID();
    const optimistic = {
      id: stageId,
      goal_id: id,
      title: input.title,
      period_label: input.periodLabel ?? '',
      due_date: input.dueDate ?? null,
      status: 'planned',
    };
    const res = await api.post<any>(`/api/goals/${id}/stages`, { ...input, stageId }, {
      type: 'goal.stage.add',
      payload: { id, stageId, ...input },
      optimistic: () => optimistic,
    });
    return res && !res.offline ? res : optimistic;
  }

  async function updateStage(id: string, stageId: string, patch: Record<string, unknown>) {
    return api.patch<any>(
      `/api/goals/${id}/stages/${stageId}`,
      patch,
      {
        type: 'goal.stage.update',
        payload: { goalId: id, stageId, patch },
        optimistic: () => ({ id: stageId, goal_id: id, ...patch }),
      },
    );
  }

  async function deleteStage(id: string, stageId: string) {
    return api.delete(`/api/goals/${id}/stages/${stageId}`, undefined, {
      type: 'goal.stage.delete',
      payload: { goalId: id, stageId },
      optimistic: () => ({ ok: true }),
    });
  }

  return { goals, loaded, loading, load, refresh, create, update, remove, detail, addMetric, addStage, updateStage, deleteStage };
});

function normalizeGoalPatch(patch: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    startValue: 'start_value',
    currentValue: 'current_value',
    targetValue: 'target_value',
    startDate: 'start_date',
    endDate: 'end_date',
    parentId: 'parent_id',
    sortOrder: 'sort_order',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) out[map[k] ?? k] = v;
  return out;
}

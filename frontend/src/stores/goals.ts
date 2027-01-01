import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';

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

  async function load(force = false, includeArchived = false) {
    if (loaded.value && !force && !includeArchived) return;
    loading.value = true;
    try {
      const data = await api.get<{ goals: Goal[] }>(`/api/goals${includeArchived ? '?includeArchived=true' : ''}`);
      goals.value = data.goals;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ goals: Goal[] }>('/api/goals');
      goals.value = data.goals;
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
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const res = await api.patch<Goal>(`/api/goals/${id}`, patch, {
      type: 'goal.update',
      payload: { id, patch },
      optimistic: () => goals.value.find((g) => g.id === id),
    });
    if (res && !(res as any).offline) {
      const idx = goals.value.findIndex((g) => g.id === id);
      if (idx >= 0) goals.value[idx] = res;
    }
    return res;
  }

  async function remove(id: string) {
    await api.delete(`/api/goals/${id}`);
    goals.value = goals.value.filter((g) => g.id !== id);
  }

  async function detail(id: string) {
    return api.get<Goal>(`/api/goals/${id}`);
  }

  async function addMetric(id: string, value: number, note: string, recordedAt?: string) {
    const res = await api.post<any>(`/api/goals/${id}/metrics`, { value, note, recordedAt });
    const idx = goals.value.findIndex((g) => g.id === id);
    if (idx >= 0 && res.goal) goals.value[idx] = { ...goals.value[idx], ...res.goal, progress: res.goal.progress };
    return res;
  }

  async function addStage(id: string, input: { title: string; periodLabel?: string; dueDate?: string | null }) {
    return api.post<any>(`/api/goals/${id}/stages`, input);
  }

  async function updateStage(id: string, stageId: string, patch: Record<string, unknown>) {
    return api.patch<any>(`/api/goals/${id}/stages/${stageId}`, patch);
  }

  async function deleteStage(id: string, stageId: string) {
    return api.delete(`/api/goals/${id}/stages/${stageId}`);
  }

  return { goals, loaded, loading, load, refresh, create, update, remove, detail, addMetric, addStage, updateStage, deleteStage };
});

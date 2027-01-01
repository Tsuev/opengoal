import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';
import { kvSet } from '../lib/idb';
import { useTasksStore } from './tasks';

export interface Idea {
  id: string;
  title: string;
  description: string;
  category: string;
  converted_task_id: string | null;
  created_at: string;
  updated_at: string;
}

export const useIdeasStore = defineStore('ideas', () => {
  const ideas = ref<Idea[]>([]);
  const loaded = ref(false);

  function persist() {
    void kvSet('cache:/api/ideas', { ideas: ideas.value });
  }

  async function load(force = false) {
    if (loaded.value && !force) return;
    try {
      const data = await api.get<{ ideas: Idea[] }>('/api/ideas');
      ideas.value = data.ideas;
      loaded.value = true;
      persist();
    } catch {
      /* offline */
    }
  }

  async function refresh() {
    await load(true);
  }

  async function create(input: Record<string, unknown>) {
    const newInput = input.id ? input : { ...input, id: crypto.randomUUID() };
    const optimisticIdea = { ...newInput, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } as unknown as Idea;
    const res = await api.post<Idea>('/api/ideas', newInput, {
      type: 'idea.create',
      payload: { idea: newInput },
      optimistic: () => optimisticIdea,
    });
    ideas.value.unshift(res && (res as any).id ? res : optimisticIdea);
    persist();
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const optimistic = { ...ideas.value.find((i) => i.id === id), ...patch } as Idea;
    const res = await api.patch<Idea>(`/api/ideas/${id}`, patch, {
      type: 'idea.update',
      payload: { id, patch },
      optimistic: () => optimistic,
    });
    if (res && !(res as any).offline) {
      const idx = ideas.value.findIndex((i) => i.id === id);
      if (idx >= 0) ideas.value[idx] = res;
    } else {
      const idx = ideas.value.findIndex((i) => i.id === id);
      if (idx >= 0) ideas.value[idx] = optimistic;
    }
    persist();
    return res;
  }

  async function remove(id: string) {
    ideas.value = ideas.value.filter((i) => i.id !== id);
    persist();
    await api.delete(`/api/ideas/${id}`, undefined, {
      type: 'idea.delete',
      payload: { id },
      optimistic: () => ({ ok: true }),
    });
  }

  async function convert(id: string, status = 'inbox') {
    const idea = ideas.value.find((i) => i.id === id);
    const taskId = crypto.randomUUID();
    const tasksStore = useTasksStore();
    const optimisticTask = tasksStore.addLocal({
      id: taskId,
      title: idea?.title ?? 'Идея',
      description: idea?.description ?? '',
      category: idea?.category ?? '',
      status,
      plannedDate: status === 'today' ? new Date().toISOString().slice(0, 10) : null,
      source: 'idea',
    });
    const task = await api.post<any>(`/api/ideas/${id}/convert`, { status, taskId }, {
      type: 'idea.convert',
      payload: { id, status, taskId },
      optimistic: () => optimisticTask,
    });
    const idx = ideas.value.findIndex((i) => i.id === id);
    if (idx >= 0) ideas.value[idx] = { ...ideas.value[idx], converted_task_id: task?.id ?? taskId };
    persist();
    if (task && !task.offline && task.id && task.id !== taskId) {
      tasksStore.removeLocal(taskId);
      tasksStore.upsert(task);
    }
    return task;
  }

  return { ideas, loaded, load, refresh, create, update, remove, convert };
});

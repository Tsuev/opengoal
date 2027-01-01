import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';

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

  async function load(force = false) {
    if (loaded.value && !force) return;
    try {
      const data = await api.get<{ ideas: Idea[] }>('/api/ideas');
      ideas.value = data.ideas;
      loaded.value = true;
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
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const res = await api.patch<Idea>(`/api/ideas/${id}`, patch, {
      type: 'idea.update',
      payload: { id, patch },
      optimistic: () => ({ ...ideas.value.find((i) => i.id === id), ...patch }) as Idea,
    });
    if (res && !(res as any).offline) {
      const idx = ideas.value.findIndex((i) => i.id === id);
      if (idx >= 0) ideas.value[idx] = res;
    }
    return res;
  }

  async function remove(id: string) {
    await api.delete(`/api/ideas/${id}`, undefined, {
      type: 'idea.delete',
      payload: { id },
      optimistic: () => ({ ok: true }),
    });
    ideas.value = ideas.value.filter((i) => i.id !== id);
  }

  async function convert(id: string, status = 'inbox') {
    const task = await api.post<any>(`/api/ideas/${id}/convert`, { status });
    const idx = ideas.value.findIndex((i) => i.id === id);
    if (idx >= 0) ideas.value[idx] = { ...ideas.value[idx], converted_task_id: task.id };
    return task;
  }

  return { ideas, loaded, load, refresh, create, update, remove, convert };
});

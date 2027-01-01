import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';

export interface RecurringSession {
  id: string;
  template_id: string;
  period_id: string;
  planned_date: string;
  planned_start: string | null;
  planned_end: string | null;
  status: string;
  actual_minutes: number;
  completed_at: string | null;
  note: string;
}

export interface RecurringTemplate {
  id: string;
  title: string;
  description: string;
  category: string;
  goal_id: string | null;
  norm_type: string;
  norm_count: number;
  weekdays: number[];
  interval_days: number;
  target_minutes: number;
  min_minutes: number;
  standard_minutes: number;
  active: number;
  paused_until: string | null;
  mandatory: number;
  auto_distribute: number;
  currentPeriod: {
    id: string;
    period_start: string;
    period_end: string;
    norm_count: number;
    target_minutes: number;
  } | null;
  sessions: RecurringSession[];
  doneCount: number;
  history: any[];
}

export const useRecurringStore = defineStore('recurring', () => {
  const templates = ref<RecurringTemplate[]>([]);
  const today = ref('');
  const loaded = ref(false);
  const loading = ref(false);

  async function load(force = false) {
    if (loaded.value && !force) return;
    loading.value = true;
    try {
      const data = await api.get<{ templates: RecurringTemplate[]; today: string }>('/api/recurring');
      templates.value = data.templates;
      today.value = data.today;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ templates: RecurringTemplate[]; today: string }>('/api/recurring');
      templates.value = data.templates;
      today.value = data.today;
    } catch {
      /* offline */
    }
  }

  async function create(input: Record<string, unknown>) {
    const res = await api.post<any>('/api/recurring', input);
    await refresh();
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const res = await api.patch<any>(`/api/recurring/${id}`, patch);
    await refresh();
    return res;
  }

  async function remove(id: string) {
    await api.delete(`/api/recurring/${id}`);
    templates.value = templates.value.filter((t) => t.id !== id);
  }

  async function pause(id: string, until: string) {
    await api.post(`/api/recurring/${id}/pause`, { until });
    await refresh();
  }

  async function resume(id: string) {
    await api.post(`/api/recurring/${id}/resume`, {});
    await refresh();
  }

  function patchSessionLocal(sessionId: string, patch: Partial<RecurringSession>) {
    for (const tpl of templates.value) {
      const s = tpl.sessions.find((x) => x.id === sessionId);
      if (s) {
        Object.assign(s, patch);
        tpl.doneCount = tpl.sessions.filter((x) => x.status === 'done').length;
        break;
      }
    }
  }

  async function completeSession(sessionId: string, actualMinutes?: number, note = '') {
    patchSessionLocal(sessionId, { status: 'done', completed_at: new Date().toISOString() });
    const res = await api.post<any>(`/api/recurring/sessions/${sessionId}/complete`, { actualMinutes, note }, {
      type: 'session.complete',
      payload: { id: sessionId, actualMinutes, note },
      optimistic: () => ({ id: sessionId, status: 'done' }),
    });
    if (res && !res.offline) await refresh();
    return res;
  }

  async function skipSession(sessionId: string) {
    patchSessionLocal(sessionId, { status: 'skipped' });
    const res = await api.post<any>(`/api/recurring/sessions/${sessionId}/skip`, {}, {
      type: 'session.skip',
      payload: { id: sessionId },
      optimistic: () => ({ id: sessionId, status: 'skipped' }),
    });
    if (res && !res.offline) await refresh();
    return res;
  }

  async function uncompleteSession(sessionId: string) {
    await api.post(`/api/recurring/sessions/${sessionId}/uncomplete`, {});
    await refresh();
  }

  return {
    templates,
    today,
    loaded,
    loading,
    load,
    refresh,
    create,
    update,
    remove,
    pause,
    resume,
    completeSession,
    skipSession,
    uncompleteSession,
  };
});

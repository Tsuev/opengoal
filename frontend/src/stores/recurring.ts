import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../lib/api';
import { kvSet } from '../lib/idb';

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

  function persist() {
    void kvSet('cache:/api/recurring', { templates: templates.value, today: today.value });
  }

  async function load(force = false) {
    if (loaded.value && !force) return;
    loading.value = true;
    try {
      const data = await api.get<{ templates: RecurringTemplate[]; today: string }>('/api/recurring');
      templates.value = data.templates;
      today.value = data.today;
      loaded.value = true;
      persist();
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    try {
      const data = await api.get<{ templates: RecurringTemplate[]; today: string }>('/api/recurring');
      templates.value = data.templates;
      today.value = data.today;
      persist();
    } catch {
      /* offline */
    }
  }

  async function create(input: Record<string, unknown>) {
    const id = (input.id as string) || crypto.randomUUID();
    const newInput = { ...input, id };
    const now = new Date().toISOString();
    const optimistic: RecurringTemplate = {
      id,
      title: String(input.title ?? ''),
      description: String(input.description ?? ''),
      category: String(input.category ?? ''),
      goal_id: (input.goalId as string) ?? null,
      norm_type: String(input.normType ?? 'weekly'),
      norm_count: Number(input.normCount ?? 1),
      weekdays: (input.weekdays as number[]) ?? [],
      interval_days: Number(input.intervalDays ?? 2),
      target_minutes: Number(input.targetMinutes ?? 0),
      min_minutes: Number(input.minMinutes ?? 15),
      standard_minutes: Number(input.standardMinutes ?? 45),
      active: input.active === false ? 0 : 1,
      paused_until: (input.pausedUntil as string) ?? null,
      mandatory: input.mandatory ? 1 : 0,
      auto_distribute: input.autoDistribute === false ? 0 : 1,
      currentPeriod: null,
      sessions: [],
      doneCount: 0,
      history: [],
    };
    const res = await api.post<any>('/api/recurring', newInput, {
      type: 'recurring.create',
      payload: { template: newInput },
      optimistic: () => optimistic,
    });
    if (res && !res.offline) await refresh();
    else {
      templates.value.push(optimistic);
      persist();
    }
    return res;
  }

  async function update(id: string, patch: Record<string, unknown>) {
    const idx = templates.value.findIndex((t) => t.id === id);
    if (idx >= 0) {
      const normalized = normalizeTemplatePatch(patch);
      templates.value[idx] = { ...templates.value[idx], ...normalized } as RecurringTemplate;
      persist();
    }
    const res = await api.patch<any>(`/api/recurring/${id}`, patch, {
      type: 'recurring.update',
      payload: { id, patch },
      optimistic: () => templates.value.find((t) => t.id === id),
    });
    if (res && !res.offline) await refresh();
    return res;
  }

  async function remove(id: string) {
    templates.value = templates.value.filter((t) => t.id !== id);
    persist();
    await api.delete(`/api/recurring/${id}`, undefined, {
      type: 'recurring.delete',
      payload: { id },
      optimistic: () => ({ ok: true }),
    });
  }

  async function pause(id: string, until: string) {
    await update(id, { pausedUntil: until });
  }

  async function resume(id: string) {
    await update(id, { pausedUntil: null });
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
    persist();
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
    patchSessionLocal(sessionId, { status: 'planned', completed_at: null, actual_minutes: 0 });
    const res = await api.post<any>(`/api/recurring/sessions/${sessionId}/uncomplete`, {}, {
      type: 'session.uncomplete',
      payload: { id: sessionId },
      optimistic: () => ({ id: sessionId, status: 'planned' }),
    });
    if (res && !res.offline) await refresh();
    return res;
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

function normalizeTemplatePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    goalId: 'goal_id',
    normType: 'norm_type',
    normCount: 'norm_count',
    intervalDays: 'interval_days',
    targetMinutes: 'target_minutes',
    minMinutes: 'min_minutes',
    standardMinutes: 'standard_minutes',
    pausedUntil: 'paused_until',
    autoDistribute: 'auto_distribute',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'mandatory' || k === 'active') out[k] = v ? 1 : 0;
    else out[map[k] ?? k] = v;
  }
  return out;
}

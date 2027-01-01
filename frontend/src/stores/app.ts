import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { api } from '../lib/api';

export interface LoadModeItem {
  templateId?: string | null;
  title: string;
  category?: string;
  count: number;
  minutes?: number;
}

export interface LoadMode {
  id: string;
  name: string;
  description: string;
  builtin: number;
  items: LoadModeItem[];
  created_at: string;
}

export const useAppStore = defineStore('app', () => {
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref('');
  const seed = ref({ imported: false });
  const recovery = ref<any>(null);
  const activeMode = ref<{ mode: LoadMode | null; schedule: any }>({ mode: null, schedule: null });
  const modes = ref<LoadMode[]>([]);
  const settings = ref<any>({
    planning: null,
    notifications: null,
    aiLimits: null,
    pausedPeriods: [],
  });
  const today = ref<any>(null);
  const timezone = ref('Europe/Moscow');
  const ai = ref({ configured: false, model: '' });
  const push = ref<{ configured: boolean; publicKey: string | null }>({ configured: false, publicKey: null });
  const username = ref('');
  const networkError = ref(false);

  async function load() {
    loading.value = true;
    error.value = '';
    try {
      const data = await api.get<any>('/api/bootstrap');
      seed.value = data.seed;
      recovery.value = data.recovery;
      activeMode.value = data.activeMode;
      modes.value = data.modes;
      settings.value = data.settings;
      today.value = data.today;
      timezone.value = data.timezone;
      ai.value = data.ai;
      push.value = data.push;
      username.value = data.auth?.username ?? '';
      loaded.value = true;
      networkError.value = false;
    } catch (e: any) {
      error.value = e?.message ?? 'Не удалось загрузить приложение';
      networkError.value = true;
    } finally {
      loading.value = false;
    }
  }

  async function refreshToday() {
    try {
      const data = await api.get<any>('/api/bootstrap');
      today.value = data.today;
      activeMode.value = data.activeMode;
      recovery.value = data.recovery;
      modes.value = data.modes;
      settings.value = data.settings;
      seed.value = data.seed;
    } catch {
      /* offline: keep cached */
    }
  }

  async function refreshModes() {
    const data = await api.get<{ modes: LoadMode[]; active: any }>('/api/modes');
    modes.value = data.modes;
    activeMode.value = data.active;
  }

  async function importInitial() {
    const res = await api.post<any>('/api/seed/initial-goals', {});
    await load();
    return res;
  }

  async function updateSettings(key: string, value: unknown) {
    await api.put(`/api/settings/${key}`, value);
    settings.value = { ...settings.value, [key]: key === 'pausedPeriods' ? value : { ...settings.value[key], ...(value as any) } };
  }

  async function activateMode(modeId: string, until?: string | null) {
    const res = await api.post<any>(`/api/modes/${modeId}/activate`, { until: until ?? null });
    await Promise.all([refreshModes(), refreshToday()]);
    return res;
  }

  async function applyRecovery(lighten: boolean) {
    const res = await api.post<any>('/api/recovery/apply', { lighten });
    await load();
    return res;
  }

  async function refreshActive() {
    await refreshToday();
  }

  const activeModeId = computed(() => activeMode.value.mode?.id ?? 'normal');
  const activeModeName = computed(() => activeMode.value.mode?.name ?? '—');
  const todayDate = computed<string>(() => recovery.value?.today ?? today.value?.date ?? '');

  return {
    loaded,
    loading,
    error,
    networkError,
    seed,
    recovery,
    activeMode,
    activeModeId,
    activeModeName,
    modes,
    settings,
    today,
    todayDate,
    timezone,
    ai,
    push,
    username,
    load,
    refreshToday,
    refreshModes,
    refreshActive,
    importInitial,
    updateSettings,
    activateMode,
    applyRecovery,
  };
});

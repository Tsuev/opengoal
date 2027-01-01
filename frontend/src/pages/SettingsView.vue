<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  KeyRound,
  SlidersHorizontal,
  Layers,
  Bell,
  Sparkles,
  Smartphone,
  Database,
  Plus,
  Trash2,
  Check,
  Download,
} from 'lucide-vue-next';
import { useAppStore, type LoadMode } from '../stores/app';
import { useAuthStore } from '../stores/auth';
import { api } from '../lib/api';
import { useRouter } from 'vue-router';
import AppModal from '../components/AppModal.vue';
import { WEEKDAYS_SHORT, fmtDateTime, fmtDate } from '../lib/format';

const app = useAppStore();
const auth = useAuthStore();
const router = useRouter();

const tab = ref<'access' | 'planning' | 'modes' | 'notifications' | 'ai' | 'pwa' | 'data'>('planning');
const message = ref('');
const error = ref('');
const saving = ref(false);

const tabs = [
  { id: 'planning', label: 'Планирование', icon: SlidersHorizontal },
  { id: 'modes', label: 'Режимы нагрузки', icon: Layers },
  { id: 'notifications', label: 'Уведомления', icon: Bell },
  { id: 'ai', label: 'ИИ и лимиты', icon: Sparkles },
  { id: 'access', label: 'Доступ и сессии', icon: KeyRound },
  { id: 'pwa', label: 'Установка PWA', icon: Smartphone },
  { id: 'data', label: 'Данные', icon: Database },
] as const;

const planning = reactive<any>({
  reservePercent: 30,
  maxFlexPerDay: 3,
  maxDeepEvening: 1,
  minFreeDaysPerWeek: 1,
  maxDailyMinutes: 420,
  sleepStart: '23:30',
  sleepEnd: '08:30',
  days: {},
});
const notifications = reactive<any>({});
const aiLimits = reactive<any>({ dailyTokens: 200000, monthlyTokens: 2000000 });
const sessions = ref<any[]>([]);
const currentSessionId = ref('');
const pushStatus = ref<any>({ configured: false, subscriptions: [] });
const pushBusy = ref(false);
const installPrompt = ref<any>(null);
const newModeOpen = ref(false);
const newMode = reactive<{ name: string; description: string; items: Array<{ title: string; category: string; count: number; minutes: number }> }>({
  name: '',
  description: '',
  items: [{ title: '', category: '', count: 1, minutes: 30 }],
});
const modeEdits = ref<Record<string, LoadMode>>({});

function syncForms() {
  const p = app.settings.planning;
  if (p) {
    planning.reservePercent = p.reservePercent;
    planning.maxFlexPerDay = p.maxFlexPerDay;
    planning.maxDeepEvening = p.maxDeepEvening;
    planning.minFreeDaysPerWeek = p.minFreeDaysPerWeek;
    planning.maxDailyMinutes = p.maxDailyMinutes;
    planning.sleepStart = p.sleepStart;
    planning.sleepEnd = p.sleepEnd;
    planning.days = JSON.parse(JSON.stringify(p.days));
  }
  const n = app.settings.notifications;
  if (n) Object.assign(notifications, JSON.parse(JSON.stringify(n)));
  const lim = app.settings.aiLimits;
  if (lim) Object.assign(aiLimits, lim);
  const edits: Record<string, LoadMode> = {};
  for (const m of app.modes) edits[m.id] = JSON.parse(JSON.stringify(m));
  modeEdits.value = edits;
}

async function loadAux() {
  try {
    const s = await api.get<any>('/api/auth/sessions');
    sessions.value = s.sessions;
    currentSessionId.value = s.currentSessionId;
  } catch {
    /* ignore */
  }
  try {
    pushStatus.value = await api.get<any>('/api/push/status');
  } catch {
    /* ignore */
  }
}

onMounted(async () => {
  if (!app.loaded) await app.load();
  syncForms();
  await loadAux();
  window.addEventListener('beforeinstallprompt', (e: any) => {
    e.preventDefault();
    installPrompt.value = e;
  });
});

async function savePlanning() {
  saving.value = true;
  message.value = '';
  error.value = '';
  try {
    await app.updateSettings('planning', { ...planning, timezone: app.settings.planning.timezone });
    await app.refreshToday();
    message.value = 'Настройки планирования сохранены';
  } catch (e: any) {
    error.value = e?.message ?? 'Ошибка сохранения';
  } finally {
    saving.value = false;
  }
}

async function saveModes() {
  saving.value = true;
  message.value = '';
  error.value = '';
  try {
    for (const m of app.modes) {
      const edited = modeEdits.value[m.id];
      if (!edited) continue;
      await api.patch(`/api/modes/${m.id}`, { name: edited.name, description: edited.description, items: edited.items });
    }
    await app.refreshModes();
    syncForms();
    message.value = 'Режимы нагрузки сохранены';
  } catch (e: any) {
    error.value = e?.message ?? 'Ошибка сохранения режимов';
  } finally {
    saving.value = false;
  }
}

async function activateMode(id: string) {
  await app.activateMode(id, null);
  message.value = 'Режим переключён';
}

async function deleteMode(id: string) {
  if (!confirm('Удалить пользовательский режим?')) return;
  await api.delete(`/api/modes/${id}`);
  await app.refreshModes();
  syncForms();
}

function addNewModeItem() {
  newMode.items.push({ title: '', category: '', count: 1, minutes: 30 });
}

async function createMode() {
  if (!newMode.name.trim()) return;
  const items = newMode.items
    .filter((i) => i.title.trim())
    .map((i) => {
      const match = app.modes[0]?.items.find((x) => x.title.toLowerCase() === i.title.trim().toLowerCase());
      const tpl = match?.templateId;
      return { templateId: tpl ?? null, title: i.title.trim(), category: i.category, count: Number(i.count) || 0, minutes: Number(i.minutes) || 30 };
    });
  await api.post('/api/modes', { name: newMode.name.trim(), description: newMode.description, items });
  await app.refreshModes();
  syncForms();
  newModeOpen.value = false;
  newMode.name = '';
  newMode.description = '';
  newMode.items = [{ title: '', category: '', count: 1, minutes: 30 }];
}

async function saveNotifications() {
  saving.value = true;
  message.value = '';
  error.value = '';
  try {
    await app.updateSettings('notifications', { ...notifications });
    message.value = 'Настройки уведомлений сохранены';
  } catch (e: any) {
    error.value = e?.message ?? 'Ошибка сохранения';
  } finally {
    saving.value = false;
  }
}

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function enablePush() {
  pushBusy.value = true;
  message.value = '';
  error.value = '';
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      throw new Error('Браузер не поддерживает Web Push. На iPhone сначала установите приложение на экран «Домой».');
    }
    const vapid = await api.get<any>('/api/push/vapid');
    if (!vapid.configured || !vapid.publicKey) throw new Error('Push-уведомления не настроены на сервере (нет VAPID-ключей)');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Разрешение на уведомления не выдано');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
      });
    }
    const json = sub.toJSON();
    await api.post('/api/push/subscribe', { endpoint: json.endpoint, keys: json.keys });
    pushStatus.value = await api.get('/api/push/status');
    message.value = 'Push-уведомления включены на этом устройстве';
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось включить уведомления';
  } finally {
    pushBusy.value = false;
  }
}

async function sendTestPush() {
  pushBusy.value = true;
  message.value = '';
  error.value = '';
  try {
    const res = await api.post<any>('/api/push/test', {});
    message.value = res.sent > 0 ? `Тестовое уведомление отправлено (${res.sent})` : 'Нет активных подписок на этом сервере';
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось отправить тест';
  } finally {
    pushBusy.value = false;
  }
}

async function saveAiLimits() {
  saving.value = true;
  try {
    await app.updateSettings('aiLimits', { ...aiLimits });
    message.value = 'Лимиты токенов сохранены';
  } catch (e: any) {
    error.value = e?.message ?? 'Ошибка';
  } finally {
    saving.value = false;
  }
}

async function revokeSession(id: string) {
  if (!confirm('Завершить сессию на этом устройстве?')) return;
  await api.delete(`/api/auth/sessions/${id}`);
  await loadAux();
  if (id === currentSessionId.value) {
    auth.forceLogout();
    router.replace('/login');
  }
}

async function revokeAllOthers() {
  if (!confirm('Завершить все остальные сессии?')) return;
  for (const s of sessions.value) {
    if (s.id !== currentSessionId.value) await api.delete(`/api/auth/sessions/${s.id}`);
  }
  await loadAux();
}

async function importSeed() {
  saving.value = true;
  try {
    await app.importInitial();
    message.value = 'Начальные цели загружены';
  } catch (e: any) {
    error.value = e?.message ?? 'Ошибка импорта';
  } finally {
    saving.value = false;
  }
}

async function installPwa() {
  if (installPrompt.value) {
    installPrompt.value.prompt();
    installPrompt.value = null;
  }
}

const isStandalone = computed(() => typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone));
const isIOS = computed(() => typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Настройки</h1>
        <p class="lede">Планирование, режимы, уведомления, доступ и установка приложения</p>
      </div>
    </div>

    <div class="settings-layout">
      <nav class="settings-tabs" aria-label="Разделы настроек">
        <button v-for="t in tabs" :key="t.id" :class="{ active: tab === t.id }" @click="tab = t.id; message = ''; error = ''">
          <component :is="t.icon" :size="15" :stroke-width="1.5" />
          {{ t.label }}
        </button>
      </nav>

      <div class="stack">
        <div v-if="message" class="banner green"><div class="small flex-1">{{ message }}</div></div>
        <div v-if="error" class="form-error">{{ error }}</div>

        <!-- Planning -->
        <template v-if="tab === 'planning'">
          <section class="card stack">
            <div>
              <h2>Автоматическое планирование</h2>
              <p class="card-sub mt-4">По умолчанию планируется только 70% доступного времени, 30% остаётся резервом.</p>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="pl-reserve">Резерв времени, %</label>
                <input id="pl-reserve" v-model.number="planning.reservePercent" type="number" min="0" max="90" class="input" />
              </div>
              <div class="field">
                <label for="pl-max">Максимум минут в день</label>
                <input id="pl-max" v-model.number="planning.maxDailyMinutes" type="number" min="0" max="960" class="input" />
              </div>
              <div class="field">
                <label for="pl-flex">Максимум гибких задач в день</label>
                <input id="pl-flex" v-model.number="planning.maxFlexPerDay" type="number" min="1" max="12" class="input" />
              </div>
              <div class="field">
                <label for="pl-deep">Сложных задач за вечер</label>
                <input id="pl-deep" v-model.number="planning.maxDeepEvening" type="number" min="0" max="5" class="input" />
              </div>
              <div class="field">
                <label for="pl-free">Минимум свободных дней в неделю</label>
                <input id="pl-free" v-model.number="planning.minFreeDaysPerWeek" type="number" min="0" max="6" class="input" />
              </div>
              <div class="field">
                <label for="pl-sleep">Сон с</label>
                <input id="pl-sleep" v-model="planning.sleepStart" type="time" class="input" />
              </div>
              <div class="field">
                <label for="pl-sleep2">Сон до</label>
                <input id="pl-sleep2" v-model="planning.sleepEnd" type="time" class="input" />
              </div>
              <div class="field">
                <label>Часовой пояс</label>
                <input :value="app.settings.planning?.timezone" class="input" disabled />
              </div>
            </div>
            <div>
              <h3 class="mb-8">Доступное время по дням</h3>
              <div v-for="(d, key) in planning.days" :key="key" class="day-row">
                <span class="mono">{{ WEEKDAYS_SHORT[Number(key)] }}</span>
                <label class="row small"><input v-model="d.available" type="checkbox" /> доступен</label>
                <input v-model="d.start" type="time" class="input input-sm" aria-label="Начало дня" />
                <input v-model="d.end" type="time" class="input input-sm" aria-label="Конец дня" />
                <input v-model="d.workStart" type="time" class="input input-sm" aria-label="Работа с" :disabled="d.weekend" />
                <input v-model="d.workEnd" type="time" class="input input-sm" aria-label="Работа до" :disabled="d.weekend" />
                <label class="row small"><input v-model="d.weekend" type="checkbox" /> выходной</label>
              </div>
            </div>
            <div class="row" style="justify-content: flex-end">
              <button class="btn" :disabled="saving" @click="savePlanning">Сохранить планирование</button>
            </div>
          </section>
        </template>

        <!-- Modes -->
        <template v-if="tab === 'modes'">
          <section class="card stack">
            <div class="row-between">
              <div>
                <h2>Режимы нагрузки</h2>
                <p class="card-sub mt-4">Переключение пересчитывает оставшиеся занятия текущей недели с учётом выполненных и не удаляет историю.</p>
              </div>
              <button class="btn btn-sm btn-secondary" @click="newModeOpen = true"><Plus :size="14" :stroke-width="1.5" /> Свой режим</button>
            </div>
            <div v-for="m in app.modes" :key="m.id" class="card card-tight" style="background: var(--surface-soft)">
              <div class="row-between mb-8">
                <div class="row">
                  <span class="dot" :class="app.activeModeId === m.id ? (m.id === 'crisis' ? 'red' : m.id === 'loaded' ? 'warn' : 'green') : ''" />
                  <input v-model="modeEdits[m.id].name" class="input input-sm" style="width: 180px" :aria-label="`Название режима ${m.name}`" />
                  <span v-if="m.builtin" class="chip">Встроенный</span>
                  <span v-if="app.activeModeId === m.id" class="chip chip-green">Активен</span>
                </div>
                <div class="row">
                  <button v-if="app.activeModeId !== m.id" class="btn btn-sm btn-secondary" @click="activateMode(m.id)">Активировать</button>
                  <button v-if="!m.builtin" class="btn-icon danger" aria-label="Удалить режим" @click="deleteMode(m.id)"><Trash2 :size="14" :stroke-width="1.5" /></button>
                </div>
              </div>
              <input v-model="modeEdits[m.id].description" class="input input-sm mb-8" placeholder="Описание" />
              <div v-if="!modeEdits[m.id].items.length" class="small muted">Занятий нет — режим приостанавливает необязательные практики.</div>
              <div v-for="(item, idx) in modeEdits[m.id].items" :key="idx" class="row wrap" style="margin-bottom: 6px">
                <input v-model="item.title" class="input input-sm" style="flex: 2; min-width: 160px" placeholder="Название занятия" />
                <input v-model="item.category" class="input input-sm" style="flex: 1; min-width: 120px" placeholder="Категория" />
                <input v-model.number="item.count" type="number" min="0" max="60" class="input input-sm" style="width: 74px" aria-label="Количество" />
                <input v-model.number="item.minutes" type="number" min="0" max="1440" class="input input-sm" style="width: 86px" aria-label="Минуты" />
                <button class="btn-icon danger" aria-label="Удалить пункт" @click="modeEdits[m.id].items.splice(idx, 1)"><Trash2 :size="13" :stroke-width="1.5" /></button>
              </div>
              <button class="btn btn-sm btn-ghost" @click="modeEdits[m.id].items.push({ title: '', category: '', count: 1, minutes: 30, templateId: null })">+ занятие в режим</button>
            </div>
            <div class="row" style="justify-content: flex-end">
              <button class="btn" :disabled="saving" @click="saveModes">Сохранить режимы</button>
            </div>
          </section>
        </template>

        <!-- Notifications -->
        <template v-if="tab === 'notifications'">
          <section class="card stack">
            <div>
              <h2>Push-уведомления</h2>
              <p class="card-sub mt-4">Работают через Service Worker на установленной PWA (iPhone, Android, desktop). На iPhone сначала добавьте приложение на экран «Домой».</p>
            </div>
            <div class="row wrap">
              <span class="chip" :class="pushStatus.configured ? 'chip-green' : 'chip-warn'">
                <span class="dot" :class="pushStatus.configured ? 'green' : 'warn'" />
                {{ pushStatus.configured ? 'VAPID настроен' : 'VAPID не настроен' }}
              </span>
              <span class="chip">Подписок: {{ pushStatus.subscriptions?.length ?? 0 }}</span>
              <button class="btn btn-sm btn-secondary" :disabled="pushBusy || !pushStatus.configured" @click="enablePush">Включить на устройстве</button>
              <button class="btn btn-sm btn-secondary" :disabled="pushBusy || !pushStatus.configured" @click="sendTestPush">Тестовое уведомление</button>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="nt-morning">Утренний план</label>
                <div class="row">
                  <input id="nt-morning" v-model="notifications.morningTime" type="time" class="input" />
                  <label class="checkbox-row"><input v-model="notifications.morningEnabled" type="checkbox" /> вкл</label>
                </div>
              </div>
              <div class="field">
                <label for="nt-evening">Вечерние итоги</label>
                <div class="row">
                  <input id="nt-evening" v-model="notifications.eveningTime" type="time" class="input" />
                  <label class="checkbox-row"><input v-model="notifications.eveningEnabled" type="checkbox" /> вкл</label>
                </div>
              </div>
              <div class="field">
                <label for="nt-qs">Тихие часы с</label>
                <input id="nt-qs" v-model="notifications.quietStart" type="time" class="input" />
              </div>
              <div class="field">
                <label for="nt-qe">Тихие часы до</label>
                <input id="nt-qe" v-model="notifications.quietEnd" type="time" class="input" />
              </div>
              <div class="field">
                <label for="nt-max">Максимум необязательных в сутки</label>
                <input id="nt-max" v-model.number="notifications.maxOptionalPerDay" type="number" min="0" max="10" class="input" />
              </div>
              <div class="field">
                <label for="nt-privacy">Текст уведомлений</label>
                <select id="nt-privacy" v-model="notifications.privacy" class="select">
                  <option value="full">Показывать детали задач</option>
                  <option value="generic">Скрывать детали (приватность)</option>
                </select>
              </div>
              <div class="field">
                <label for="nt-deadline">Напоминать о дедлайне за, часов</label>
                <input id="nt-deadline" v-model.number="notifications.deadlineHoursBefore" type="number" min="1" max="168" class="input" />
              </div>
              <div class="field">
                <label for="nt-session">Напоминать о занятии за, минут</label>
                <input id="nt-session" v-model.number="notifications.sessionReminderMinutesBefore" type="number" min="1" max="180" class="input" />
              </div>
              <div class="field">
                <label for="nt-wd">День недельного обзора</label>
                <select id="nt-wd" v-model.number="notifications.weeklyReviewDay" class="select">
                  <option v-for="(d, i) in WEEKDAYS_SHORT" :key="d" :value="i">{{ d }}</option>
                </select>
              </div>
              <div class="field">
                <label for="nt-wt">Время недельного обзора</label>
                <input id="nt-wt" v-model="notifications.weeklyReviewTime" type="time" class="input" />
              </div>
            </div>
            <div class="stack-sm">
              <label class="checkbox-row"><input v-model="notifications.enabled" type="checkbox" /> Уведомления включены</label>
              <label class="checkbox-row"><input v-model="notifications.deadlineEnabled" type="checkbox" /> Напоминания о дедлайнах</label>
              <label class="checkbox-row"><input v-model="notifications.sessionReminderEnabled" type="checkbox" /> Напоминания о начале занятий</label>
              <label class="checkbox-row"><input v-model="notifications.weeklyReviewEnabled" type="checkbox" /> Недельный обзор</label>
              <label class="checkbox-row"><input v-model="notifications.returnEnabled" type="checkbox" /> Возвращение после отсутствия</label>
            </div>
            <p class="form-hint">Тихие часы: с 21:30 до 08:30, часовой пояс Europe/Moscow по умолчанию. Уведомления не отправляются по выполненным, отменённым и отложенным задачам.</p>
            <div class="row" style="justify-content: flex-end">
              <button class="btn" :disabled="saving" @click="saveNotifications">Сохранить уведомления</button>
            </div>
          </section>
        </template>

        <!-- AI -->
        <template v-if="tab === 'ai'">
          <section class="card stack">
            <div>
              <h2>DeepSeek и лимиты токенов</h2>
              <p class="card-sub mt-4">
                Статус: {{ app.ai.configured ? `подключён, модель ${app.ai.model}` : 'не настроен (нужен DEEPSEEK_API_KEY на сервере)' }}.
                В запрос передаётся только агрегированный контекст, не вся база.
              </p>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="ai-day">Дневной лимит токенов</label>
                <input id="ai-day" v-model.number="aiLimits.dailyTokens" type="number" min="0" class="input" />
              </div>
              <div class="field">
                <label for="ai-month">Месячный лимит токенов</label>
                <input id="ai-month" v-model.number="aiLimits.monthlyTokens" type="number" min="0" class="input" />
              </div>
            </div>
            <div class="row" style="justify-content: flex-end">
              <button class="btn" :disabled="saving" @click="saveAiLimits">Сохранить лимиты</button>
            </div>
          </section>
        </template>

        <!-- Access -->
        <template v-if="tab === 'access'">
          <section class="card stack">
            <div>
              <h2>Активные сессии</h2>
              <p class="card-sub mt-4">Сессия сохраняется после перезапуска сервера, обновлений и перезагрузки телефона. Выйти можно вручную или отозвав сессию.</p>
            </div>
            <div class="list" style="border: 1px solid var(--line); border-radius: 10px; overflow: hidden">
              <div v-for="s in sessions" :key="s.id" class="list-row">
                <div class="list-main">
                  <div class="list-title">
                    {{ s.device || 'Устройство' }}
                    <span v-if="s.id === currentSessionId" class="chip chip-green" style="margin-left: 6px">Это устройство</span>
                  </div>
                  <div class="list-meta">
                    <span class="mono">создана {{ fmtDateTime(s.created_at) }}</span>
                    <span class="mono">активна {{ fmtDateTime(s.last_seen_at) }}</span>
                  </div>
                  <div class="small muted" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 420px">{{ s.user_agent }}</div>
                </div>
                <button class="btn btn-sm btn-danger" @click="revokeSession(s.id)">Завершить</button>
              </div>
            </div>
            <div class="row">
              <button class="btn btn-sm btn-secondary" @click="revokeAllOthers">Завершить все остальные</button>
            </div>
          </section>
        </template>

        <!-- PWA -->
        <template v-if="tab === 'pwa'">
          <section class="card stack">
            <div>
              <h2>Установка приложения</h2>
              <p class="card-sub mt-4">OpenGoal устанавливается как PWA и работает офлайн после первого входа.</p>
            </div>
            <div v-if="isStandalone" class="banner green"><div class="small">Приложение уже открыто в режиме установки.</div></div>
            <button v-if="installPrompt" class="btn" style="align-self: flex-start" @click="installPwa"><Download :size="16" :stroke-width="1.5" /> Установить OpenGoal</button>
            <div class="stack-sm">
              <h3>iPhone и iPad (Safari)</h3>
              <p class="small secondary">Откройте сайт в Safari → кнопка «Поделиться» → «На экран Домой» → «Добавить». Затем откройте OpenGoal с экрана Домой. Для уведомлений: Настройки → Уведомления → «Включить на устройстве» и разрешите уведомления.</p>
              <h3 class="mt-8">Android (Chrome)</h3>
              <p class="small secondary">Меню браузера → «Установить приложение» или «Добавить на главный экран». Уведомления включаются в настройках приложения.</p>
              <h3 class="mt-8">Компьютер (Chrome, Edge, Safari)</h3>
              <p class="small secondary">В адресной строке нажмите значок установки или меню браузера → «Установить OpenGoal». Обновления подхватываются автоматически при следующем открытии, данные и сессия сохраняются.</p>
            </div>
          </section>
        </template>

        <!-- Data -->
        <template v-if="tab === 'data'">
          <section class="card stack">
            <div>
              <h2>Данные</h2>
              <p class="card-sub mt-4">Единственная база SQLite на сервере, без резервного копирования. Повторный деплой не затрагивает базу, сессии и настройки.</p>
            </div>
            <div class="row wrap">
              <span class="chip">Часовой пояс: {{ app.timezone }}</span>
              <span class="chip" :class="app.seed.imported ? 'chip-green' : 'chip-warn'">
                {{ app.seed.imported ? 'Начальные цели импортированы' : 'Начальные цели не импортированы' }}
              </span>
            </div>
            <div v-if="!app.seed.imported" class="row">
              <button class="btn" :disabled="saving" @click="importSeed">Импортировать цели на 2027 год</button>
            </div>
            <p class="small muted">Импорт выполняется один раз и только по кнопке. Задачи из целей не создаются автоматически.</p>
          </section>
        </template>
      </div>
    </div>

    <AppModal v-if="newModeOpen" title="Свой режим нагрузки" @close="newModeOpen = false">
      <form class="stack" @submit.prevent="createMode">
        <div class="field"><label for="nm-name">Название</label><input id="nm-name" v-model="newMode.name" class="input" maxlength="100" /></div>
        <div class="field"><label for="nm-desc">Описание</label><input id="nm-desc" v-model="newMode.description" class="input" /></div>
        <div>
          <div class="field-label mb-8">Занятия и нормы</div>
          <div v-for="(item, i) in newMode.items" :key="i" class="row wrap" style="margin-bottom: 6px">
            <input v-model="item.title" class="input input-sm" style="flex: 2; min-width: 150px" placeholder="Английский" />
            <input v-model="item.category" class="input input-sm" style="flex: 1; min-width: 110px" placeholder="Категория" />
            <input v-model.number="item.count" type="number" min="0" class="input input-sm" style="width: 64px" aria-label="Количество" />
            <input v-model.number="item.minutes" type="number" min="0" class="input input-sm" style="width: 76px" aria-label="Минуты" />
            <button type="button" class="btn-icon danger" aria-label="Удалить" @click="newMode.items.splice(i, 1)"><Trash2 :size="13" :stroke-width="1.5" /></button>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" @click="addNewModeItem">+ добавить занятие</button>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" @click="newModeOpen = false">Отмена</button>
          <button type="submit" class="btn" :disabled="!newMode.name.trim()">Создать режим</button>
        </div>
      </form>
    </AppModal>
  </div>
</template>

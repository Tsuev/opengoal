<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  Calendar,
  CalendarDays,
  Target,
  ListTodo,
  Repeat,
  Inbox,
  Clock3,
  Lightbulb,
  BarChart3,
  Sparkles,
  History,
  Settings,
  Menu,
  LogOut,
  RefreshCw,
  WifiOff,
  TriangleAlert,
  X,
  CircleUser,
  Download,
} from 'lucide-vue-next';
import { useAppStore } from '../stores/app';
import { useAuthStore } from '../stores/auth';
import { useTasksStore } from '../stores/tasks';
import { useRecurringStore } from '../stores/recurring';
import { useGoalsStore } from '../stores/goals';
import { useIdeasStore } from '../stores/ideas';
import { syncState, manualSync, flushOutbox, refreshPending } from '../lib/sync';
import ModeSwitcher from './ModeSwitcher.vue';
import RescueModal from './RescueModal.vue';

const route = useRoute();
const router = useRouter();
const app = useAppStore();
const auth = useAuthStore();
const tasks = useTasksStore();
const recurring = useRecurringStore();
const goals = useGoalsStore();
const ideas = useIdeasStore();

const drawerOpen = ref(false);
const profileOpen = ref(false);
const rescueOpen = ref(false);
const updateAvailable = ref(false);
let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;

const navGroups = computed(() => [
  {
    label: 'План',
    items: [
      { to: '/today', label: 'Сегодня', icon: Calendar },
      { to: '/week', label: 'Неделя', icon: CalendarDays },
      { to: '/calendar', label: 'Календарь', icon: CalendarDays },
    ],
  },
  {
    label: 'Работа',
    items: [
      { to: '/goals', label: 'Цели', icon: Target },
      { to: '/tasks', label: 'Задачи', icon: ListTodo },
      { to: '/regular', label: 'Регулярные занятия', icon: Repeat },
      { to: '/inbox', label: 'Входящие', icon: Inbox, count: tasks.inbox.length },
      { to: '/deferred', label: 'Отложенные', icon: Clock3, count: tasks.deferred.length },
      { to: '/ideas', label: 'Банк идей', icon: Lightbulb },
    ],
  },
  {
    label: 'Анализ',
    items: [
      { to: '/stats', label: 'Статистика', icon: BarChart3 },
      { to: '/assistant', label: 'ИИ-помощник', icon: Sparkles },
      { to: '/history', label: 'История', icon: History },
    ],
  },
  {
    label: 'Система',
    items: [{ to: '/settings', label: 'Настройки', icon: Settings }],
  },
]);

const pageTitle = computed(() => (route.meta.title as string) ?? 'OpenGoal');

function closeDrawer() {
  drawerOpen.value = false;
}

async function onSynced() {
  await Promise.all([app.load(), tasks.refresh(), recurring.refresh(), goals.refresh(), ideas.refresh()]);
  await refreshPending();
}

function onUnauthorized() {
  auth.forceLogout();
  router.replace('/login');
}

function onUpdateReady() {
  updateAvailable.value = true;
}

async function refreshAll() {
  await manualSync();
}

async function logout() {
  profileOpen.value = false;
  await auth.logout();
  router.replace('/login');
}

onMounted(async () => {
  window.addEventListener('og:synced', onSynced);
  window.addEventListener('og:unauthorized', onUnauthorized);
  window.addEventListener('og:update-ready', onUpdateReady);
  await app.load();
  if (app.loaded) {
    await Promise.all([tasks.load(), recurring.load(), goals.load(), ideas.load()]);
    if (syncState.pending > 0) void flushOutbox();
  }
  try {
    const mod = await import('virtual:pwa-register');
    updateSW = mod.registerSW({
      immediate: true,
      onNeedRefresh() {
        updateAvailable.value = true;
      },
      onOfflineReady() {
        /* offline shell ready */
      },
    }) as any;
  } catch {
    /* PWA not available in dev */
  }
});
onUnmounted(() => {
  window.removeEventListener('og:synced', onSynced);
  window.removeEventListener('og:unauthorized', onUnauthorized);
  window.removeEventListener('og:update-ready', onUpdateReady);
});
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar desktop">
      <RouterLink to="/today" class="brand">
        <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" fill="#000000" />
          <circle cx="32" cy="32" r="26" fill="none" stroke="#ffffff" stroke-width="6" />
          <rect x="3" y="29" width="58" height="6" fill="#ffffff" />
        </svg>
        OpenGoal
      </RouterLink>
      <nav>
        <div v-for="group in navGroups" :key="group.label" class="nav-group">
          <div class="nav-label">{{ group.label }}</div>
          <RouterLink v-for="item in group.items" :key="item.to" :to="item.to" class="nav-item">
            <component :is="item.icon" class="nav-icon" :size="16" :stroke-width="1.5" />
            <span>{{ item.label }}</span>
            <span v-if="item.count" class="nav-count">{{ item.count }}</span>
          </RouterLink>
        </div>
      </nav>
      <div class="sidebar-footer">
        <div class="row small muted" style="padding: 0 10px 8px; justify-content: space-between">
          <span>{{ auth.username || app.username }}</span>
          <span class="dot" :class="syncState.online ? 'green' : 'warn'" :title="syncState.online ? 'Онлайн' : 'Офлайн'" />
        </div>
        <button class="nav-item" style="width: 100%; border: none; background: none" @click="logout">
          <LogOut class="nav-icon" :size="16" :stroke-width="1.5" />
          <span>Выйти</span>
        </button>
      </div>
    </aside>

    <div class="main-area">
      <header class="topbar">
        <button class="btn-icon menu-button" aria-label="Открыть меню" @click="drawerOpen = true">
          <Menu :size="18" :stroke-width="1.5" />
        </button>
        <span class="topbar-title">{{ pageTitle }}</span>
        <span class="topbar-spacer" />
        <ModeSwitcher />
        <button
          class="btn btn-secondary btn-sm sync-btn"
          :aria-label="syncState.error || (syncState.online ? 'Синхронизировать' : 'Офлайн-режим')"
          :title="syncState.error || (syncState.online ? 'Синхронизировать' : 'Офлайн-режим')"
          @click="refreshAll"
        >
          <WifiOff v-if="!syncState.online" :size="14" :stroke-width="1.5" />
          <RefreshCw v-else :size="14" :stroke-width="1.5" :class="{ spinning: syncState.syncing }" />
          <span class="hide-mobile">
            <template v-if="!syncState.online">Офлайн</template>
            <template v-else-if="syncState.pending">Очередь: {{ syncState.pending }}</template>
            <template v-else>Синхронизировано</template>
          </span>
        </button>
        <button class="btn btn-sm rescue-btn" @click="rescueOpen = true">Не успеваю</button>
        <div class="menu-wrap">
          <button class="btn-icon profile-btn" aria-label="Профиль" aria-haspopup="menu" @click="profileOpen = !profileOpen">
            <CircleUser :size="20" :stroke-width="1.5" />
          </button>
          <div v-if="profileOpen" class="popover" role="menu" @mouseleave="profileOpen = false">
            <div class="small muted" style="padding: 6px 10px">{{ auth.username || app.username }}</div>
            <RouterLink to="/settings" @click="profileOpen = false">
              <Settings :size="14" :stroke-width="1.5" /> Настройки
            </RouterLink>
            <button class="danger" @click="logout"><LogOut :size="14" :stroke-width="1.5" /> Выйти</button>
          </div>
        </div>
      </header>

      <div v-if="updateAvailable" class="banner green banner-shell">
        <Download :size="16" :stroke-width="1.5" style="margin-top: 2px" />
        <div class="flex-1">Доступна новая версия приложения.</div>
        <button class="btn btn-sm" @click="updateSW?.(true)">Обновить</button>
      </div>
      <div v-if="!syncState.online" class="banner warn banner-shell">
        <WifiOff :size="16" :stroke-width="1.5" style="margin-top: 2px" />
        <div class="flex-1">
          Нет сети. Изменения сохраняются на устройстве<span v-if="syncState.pending"> (в очереди {{ syncState.pending }})</span> и отправятся на сервер автоматически при подключении.
        </div>
      </div>
      <div v-if="syncState.error" class="banner warn banner-shell">
        <TriangleAlert :size="16" :stroke-width="1.5" style="margin-top: 2px" />
        <div class="flex-1">{{ syncState.error }}</div>
        <button class="btn btn-sm btn-secondary" @click="refreshAll">Повторить</button>
      </div>

      <main>
        <div v-if="app.loading && !app.loaded" class="page-loader"><span class="spinner" /> Загрузка…</div>
        <RouterView v-else />
      </main>
    </div>

    <template v-if="drawerOpen">
      <div class="drawer-backdrop" @click="closeDrawer" />
      <div class="drawer">
        <div class="row-between" style="padding: 0 8px 16px">
          <div class="brand" style="padding: 0">OpenGoal</div>
          <button class="btn-icon" aria-label="Закрыть меню" @click="closeDrawer"><X :size="18" :stroke-width="1.5" /></button>
        </div>
        <div v-for="group in navGroups" :key="group.label" class="nav-group">
          <div class="nav-label">{{ group.label }}</div>
          <RouterLink
            v-for="item in group.items"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            style="height: 44px"
            @click="closeDrawer"
          >
            <component :is="item.icon" class="nav-icon" :size="16" :stroke-width="1.5" />
            <span>{{ item.label }}</span>
            <span v-if="item.count" class="nav-count">{{ item.count }}</span>
          </RouterLink>
        </div>
        <button class="nav-item" style="width: 100%; border: none; background: none; height: 44px" @click="logout">
          <LogOut class="nav-icon" :size="16" :stroke-width="1.5" />
          <span>Выйти</span>
        </button>
      </div>
    </template>

    <RescueModal v-if="rescueOpen" @close="rescueOpen = false" @applied="onSynced" />
  </div>
</template>

<style scoped>
.spinning {
  animation: spin 0.9s linear infinite;
}
</style>

import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from './stores/auth';
import AppShell from './components/AppShell.vue';

const routes = [
  { path: '/login', name: 'login', component: () => import('./pages/LoginView.vue'), meta: { public: true, title: 'Вход' } },
  {
    path: '/',
    component: AppShell,
    children: [
      { path: '', redirect: '/today' },
      { path: 'today', name: 'today', component: () => import('./pages/TodayView.vue'), meta: { title: 'Сегодня' } },
      { path: 'week', name: 'week', component: () => import('./pages/WeekView.vue'), meta: { title: 'Неделя' } },
      { path: 'calendar', name: 'calendar', component: () => import('./pages/CalendarView.vue'), meta: { title: 'Календарь' } },
      { path: 'goals', name: 'goals', component: () => import('./pages/GoalsView.vue'), meta: { title: 'Цели' } },
      { path: 'tasks', name: 'tasks', component: () => import('./pages/TasksView.vue'), meta: { title: 'Задачи' } },
      { path: 'regular', name: 'regular', component: () => import('./pages/RegularView.vue'), meta: { title: 'Регулярные занятия' } },
      { path: 'inbox', name: 'inbox', component: () => import('./pages/InboxView.vue'), meta: { title: 'Входящие' } },
      { path: 'deferred', name: 'deferred', component: () => import('./pages/DeferredView.vue'), meta: { title: 'Отложенные задачи' } },
      { path: 'ideas', name: 'ideas', component: () => import('./pages/IdeasView.vue'), meta: { title: 'Банк идей' } },
      { path: 'stats', name: 'stats', component: () => import('./pages/StatsView.vue'), meta: { title: 'Статистика' } },
      { path: 'assistant', name: 'assistant', component: () => import('./pages/AssistantView.vue'), meta: { title: 'ИИ-помощник' } },
      { path: 'history', name: 'history', component: () => import('./pages/HistoryView.vue'), meta: { title: 'История' } },
      { path: 'settings', name: 'settings', component: () => import('./pages/SettingsView.vue'), meta: { title: 'Настройки' } },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/today' },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior() {
    return { top: 0 };
  },
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.checked) await auth.check();
  if (!to.meta.public && !auth.authenticated) return { name: 'login', query: { redirect: to.fullPath } };
  if (to.name === 'login' && auth.authenticated) return { path: '/today' };
  return true;
});

export default router;

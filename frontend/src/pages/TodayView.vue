<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Check, Plus, X, CalendarPlus, Target } from 'lucide-vue-next';
import { useAppStore } from '../stores/app';
import { useTasksStore, type Task } from '../stores/tasks';
import { useRecurringStore } from '../stores/recurring';
import { useGoalsStore } from '../stores/goals';
import TaskItem from '../components/TaskItem.vue';
import TaskModal from '../components/TaskModal.vue';
import CapacityBar from '../components/CapacityBar.vue';
import QuickAdd from '../components/QuickAdd.vue';
import EmptyState from '../components/EmptyState.vue';
import DeferSuggestionModal from '../components/DeferSuggestionModal.vue';
import { fmtDateFull, fmtMinutes, deadlineLabel, todayISO, fmtDate } from '../lib/format';
import { api } from '../lib/api';

const app = useAppStore();
const tasks = useTasksStore();
const recurring = useRecurringStore();
const goals = useGoalsStore();
const router = useRouter();

const today = computed(() => app.todayDate || todayISO());
const showRecovery = ref(false);
const recoveryBusy = ref(false);
const seedBusy = ref(false);
const planningBusy = ref(false);
const editTask = ref<Task | null>(null);
const createOpen = ref(false);
const suggestion = ref<any>(null);

onMounted(() => {
  if (!tasks.loaded) void tasks.load();
  if (!recurring.loaded) void recurring.load();
  if (!goals.loaded) void goals.load();
  showRecovery.value = !!app.recovery?.needsRecovery;
});

const todayTasks = computed(() =>
  tasks.tasks
    .filter((t) => t.planned_date === today.value && ['today', 'scheduled', 'in_progress', 'done'].includes(t.status))
    .sort((a, b) => {
      if (a.status === 'done' && b.status !== 'done') return 1;
      if (b.status === 'done' && a.status !== 'done') return -1;
      if (a.planned_start && b.planned_start) return a.planned_start.localeCompare(b.planned_start);
      if (a.planned_start) return -1;
      if (b.planned_start) return 1;
      return a.sort_order - b.sort_order;
    }),
);
const todaySessions = computed(() => {
  const out: Array<{ session: any; template: any }> = [];
  for (const tpl of recurring.templates) {
    for (const s of tpl.sessions) {
      if (s.planned_date === today.value && s.status !== 'cancelled') out.push({ session: s, template: tpl });
    }
  }
  return out.sort((a, b) => (a.session.planned_start ?? '').localeCompare(b.session.planned_start ?? ''));
});
const doneCount = computed(() => todayTasks.value.filter((t) => t.status === 'done').length + todaySessions.value.filter((s) => s.session.status === 'done').length);
const plannedTotal = computed(() => todayTasks.value.length + todaySessions.value.filter((s) => s.session.status !== 'skipped' && s.session.status !== 'missed').length);
const deadlines = computed(() =>
  tasks.tasks
    .filter((t) => t.deadline && !['done', 'cancelled'].includes(t.status))
    .filter((t) => {
      const diff = (new Date(t.deadline!).getTime() - Date.now()) / 86400000;
      return diff <= 7;
    })
    .sort((a, b) => (a.deadline ?? '').localeCompare(b.deadline ?? ''))
    .slice(0, 5),
);
const overallPercent = computed(() => (plannedTotal.value ? Math.round((doneCount.value / plannedTotal.value) * 100) : null));
const capacity = computed(() => app.today);

async function importSeed() {
  seedBusy.value = true;
  try {
    await app.importInitial();
    await Promise.all([recurring.refresh(), goals.refresh()]);
  } finally {
    seedBusy.value = false;
  }
}

async function applyRecovery(lighten: boolean) {
  recoveryBusy.value = true;
  try {
    await app.applyRecovery(lighten);
    showRecovery.value = false;
    await Promise.all([tasks.refresh(), recurring.refresh()]);
  } finally {
    recoveryBusy.value = false;
  }
}

async function completeSession(sessionId: string, actualMinutes?: number) {
  await recurring.completeSession(sessionId, actualMinutes);
  await app.refreshToday();
}

async function skipSession(sessionId: string) {
  await recurring.skipSession(sessionId);
}

async function autoPlanToday() {
  planningBusy.value = true;
  try {
    await api.post('/api/planner/auto', { startDate: today.value, endDate: today.value, includeExisting: true });
    await Promise.all([tasks.refresh(), app.refreshToday()]);
  } finally {
    planningBusy.value = false;
  }
}

async function onChanged() {
  await app.refreshToday();
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Сегодня</h1>
        <p class="lede">{{ fmtDateFull(today) }} · {{ app.activeModeName }}</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" :disabled="planningBusy" @click="autoPlanToday">
          <CalendarPlus :size="16" :stroke-width="1.5" /> {{ planningBusy ? 'Планирование…' : 'Разложить день' }}
        </button>
        <button class="btn" @click="createOpen = true"><Plus :size="16" :stroke-width="1.5" /> Задача</button>
      </div>
    </div>

    <div class="stack">
      <div v-if="showRecovery && app.recovery" class="banner warn">
        <div class="flex-1">
          <div style="color: var(--text); font-weight: 500">Возвращение после перерыва: {{ app.recovery.daysAway }} дн. без приложения</div>
          <p class="small secondary mt-4">
            Пропущенные регулярные занятия не перенесены. Незакрытых обязательств: {{ app.recovery.obligations.length }}. Текущая неделя пересчитана только на оставшиеся дни.
          </p>
          <div class="row mt-12 wrap">
            <button class="btn btn-sm" :disabled="recoveryBusy" @click="applyRecovery(true)">Облегчённый режим и пересчёт</button>
            <button class="btn btn-sm btn-secondary" :disabled="recoveryBusy" @click="applyRecovery(false)">Только пересчитать неделю</button>
            <button class="btn btn-sm btn-ghost" @click="showRecovery = false">Скрыть</button>
          </div>
        </div>
      </div>

      <div v-if="!app.seed.imported" class="banner green">
        <Target :size="16" :stroke-width="1.5" style="margin-top: 2px" />
        <div class="flex-1">
          <div style="color: var(--text); font-weight: 500">Начальные цели на 2027 год</div>
          <p class="small secondary mt-4">Импортируйте редактируемый набор целей по семи направлениям. Задачи из них автоматически не создаются — декомпозиция по мере планирования.</p>
        </div>
        <button class="btn btn-sm" :disabled="seedBusy" @click="importSeed">{{ seedBusy ? 'Импорт…' : 'Импортировать' }}</button>
      </div>

      <div class="grid grid-main-side">
        <div class="stack">
          <section class="focus-card">
            <div class="focus-head" style="flex-direction: column; align-items: stretch; gap: 14px">
              <div class="row-between">
                <div>
                  <div class="card-title">План на сегодня</div>
                  <div class="card-sub">
                    {{ overallPercent === null ? 'Пока ничего не запланировано' : `Выполнено ${doneCount} из ${plannedTotal} · ${overallPercent}%` }}
                  </div>
                </div>
                <span class="chip" :class="app.recovery?.needsRecovery ? 'chip-warn' : 'chip-green'">
                  <span class="dot" :class="app.activeModeId === 'crisis' ? 'red' : app.activeModeId === 'loaded' ? 'warn' : 'green'" />
                  {{ app.activeModeName }}
                </span>
              </div>
              <QuickAdd @added="onChanged" />
            </div>

            <div v-if="todayTasks.length === 0 && todaySessions.length === 0" class="empty" style="border: none">
              <h3>На сегодня пусто</h3>
              <p>Добавьте задачу строкой выше или разложите очередь по дню.</p>
            </div>

            <div v-if="todayTasks.length" class="list">
              <TaskItem
                v-for="t in todayTasks"
                :key="t.id"
                :task="t"
                @edit="editTask = $event"
                @changed="onChanged"
                @suggestion="suggestion = $event"
              />
            </div>

            <template v-if="todaySessions.length">
              <div class="focus-head" style="border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 10px 20px">
                <span class="card-sub">Регулярные занятия</span>
              </div>
              <div
                v-for="item in todaySessions"
                :key="item.session.id"
                class="session-row"
                :style="{ opacity: item.session.status === 'done' ? 0.65 : 1 }"
              >
                <button
                  class="task-check"
                  :class="{ checked: item.session.status === 'done' }"
                  :aria-label="item.session.status === 'done' ? 'Отменить занятие' : 'Отметить занятие'"
                  @click="item.session.status === 'done' ? recurring.uncompleteSession(item.session.id) : completeSession(item.session.id)"
                >
                  <Check v-if="item.session.status === 'done'" :size="12" :stroke-width="2.5" />
                </button>
                <div class="list-main">
                  <div class="list-title" :class="{ done: item.session.status === 'done' }">{{ item.template.title }}</div>
                  <div class="list-meta">
                    <span class="mono">{{ item.session.planned_start }}–{{ item.session.planned_end }}</span>
                    <span class="mono">{{ fmtMinutes(item.template.standard_minutes) }}</span>
                    <span v-if="item.session.status === 'skipped'" class="chip chip-warn">Пропущено</span>
                  </div>
                </div>
                <div class="list-actions">
                  <button
                    v-if="item.session.status === 'planned'"
                    class="btn btn-sm btn-ghost"
                    @click="skipSession(item.session.id)"
                  >
                    Пропустить
                  </button>
                </div>
              </div>
            </template>
          </section>
        </div>

        <div class="stack">
          <section class="card">
            <div class="card-head">
              <div class="card-title">Время сегодня</div>
              <span class="card-sub mono">{{ fmtMinutes(capacity?.usedMinutes ?? 0) }}</span>
            </div>
            <CapacityBar
              :used-minutes="capacity?.usedMinutes ?? 0"
              :capacity-minutes="capacity?.capacityMinutes ?? 0"
              :free-minutes="capacity?.freeMinutes ?? 0"
            />
            <div class="stat-row mt-16" style="grid-template-columns: repeat(2, minmax(0, 1fr))">
              <div>
                <div class="metric-label">Свободно по плану</div>
                <div class="metric" style="font-size: 20px">{{ fmtMinutes(Math.max(0, (capacity?.capacityMinutes ?? 0) - (capacity?.usedMinutes ?? 0))) }}</div>
              </div>
              <div>
                <div class="metric-label">Резерв</div>
                <div class="metric" style="font-size: 20px">{{ fmtMinutes(capacity?.reserveMinutes ?? 0) }}</div>
              </div>
            </div>
            <p class="small muted mt-12">Планируется 70% доступного времени, 30% остаётся резервом.</p>
          </section>

          <section class="card">
            <div class="card-head">
              <div class="card-title">Недельные нормы</div>
              <RouterLink to="/regular" class="text-button small">Все</RouterLink>
            </div>
            <div v-if="!recurring.templates.length" class="small muted">Регулярные занятия ещё не настроены.</div>
            <div class="stack-sm">
              <div v-for="tpl in recurring.templates" :key="tpl.id" class="progress-row">
                <div class="progress-meta">
                  <span>{{ tpl.title }}</span>
                  <span class="mono">{{ tpl.doneCount }} / {{ tpl.currentPeriod?.norm_count ?? tpl.norm_count }}</span>
                </div>
                <div class="progress">
                  <span
                    :style="{
                      width: Math.min(100, ((tpl.doneCount / Math.max(1, tpl.currentPeriod?.norm_count ?? tpl.norm_count)) * 100)) + '%',
                      background: tpl.paused_until ? 'var(--text-3)' : undefined,
                    }"
                  />
                </div>
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <div class="card-title">Ближайшие дедлайны</div>
              <RouterLink to="/tasks" class="text-button small">Задачи</RouterLink>
            </div>
            <div v-if="!deadlines.length" class="small muted">Нет дедлайнов на ближайшие 7 дней.</div>
            <div v-else class="stack-sm">
              <div v-for="t in deadlines" :key="t.id" class="row-between">
                <span class="small" style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ t.title }}</span>
                <span class="mono small" :style="{ color: new Date(t.deadline!) < new Date() ? '#f3b4b7' : 'var(--text-3)' }">{{ deadlineLabel(t.deadline) }}</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>

    <TaskModal v-if="createOpen" :defaults="{ plannedDate: today }" @close="createOpen = false" @saved="onChanged" />
    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="onChanged" />
    <DeferSuggestionModal v-if="suggestion" :suggestion="suggestion" @close="suggestion = null" @changed="onChanged" />
  </div>
</template>

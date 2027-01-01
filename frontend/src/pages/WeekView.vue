<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ChevronLeft, ChevronRight, CalendarPlus, ClipboardCheck } from 'lucide-vue-next';
import { useAppStore } from '../stores/app';
import { useTasksStore, type Task } from '../stores/tasks';
import { useRecurringStore } from '../stores/recurring';
import TaskModal from '../components/TaskModal.vue';
import AppModal from '../components/AppModal.vue';
import ModeSwitcher from '../components/ModeSwitcher.vue';
import { addDays, endOfWeek, fmtMinutes, fmtDate, startOfWeek, todayISO, WEEKDAYS_SHORT } from '../lib/format';
import { api } from '../lib/api';

const app = useAppStore();
const tasks = useTasksStore();
const recurring = useRecurringStore();
const base = ref(startOfWeek(todayISO()));
const offset = ref(0);
const editTask = ref<Task | null>(null);
const planBusy = ref(false);
const reviewOpen = ref(false);
const reviewData = ref<any>(null);
const reviewBusy = ref(false);
const reviewAnswers = ref({
  done: '',
  interfered: '',
  stale: '',
  available: '',
  threeResults: '',
});
const reviewMessage = ref('');

const weekStart = computed(() => addDays(base.value, offset.value * 7));
const days = computed(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart.value, i)));
const today = computed(() => app.todayDate || todayISO());

function dayConfig(date: string) {
  const cfg = app.settings?.planning?.days?.[['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][(new Date(date + 'T00:00:00').getDay() + 6) % 7]];
  return cfg ?? { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '09:00', workEnd: '18:00' };
}
function toMin(t: string) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}
function freeMinutes(date: string) {
  const cfg = dayConfig(date);
  if (!cfg.available) return 0;
  let total = Math.max(0, toMin(cfg.end) - toMin(cfg.start));
  if (!cfg.weekend && cfg.workStart && cfg.workEnd) total -= Math.max(0, toMin(cfg.workEnd) - toMin(cfg.workStart));
  return Math.max(0, total);
}
function capacity(date: string) {
  const planning = app.settings?.planning;
  const usable = Math.floor((freeMinutes(date) * (100 - (planning?.reservePercent ?? 30))) / 100);
  return Math.min(usable, planning?.maxDailyMinutes ?? usable);
}

const dayTasks = computed(() => {
  const map = new Map<string, Task[]>();
  for (const d of days.value) map.set(d, []);
  for (const t of tasks.tasks) {
    if (t.planned_date && map.has(t.planned_date) && !['cancelled', 'deferred', 'inbox'].includes(t.status)) {
      map.get(t.planned_date)!.push(t);
    }
  }
  for (const [, list] of map) {
    list.sort((a, b) => {
      if (a.planned_start && b.planned_start) return a.planned_start.localeCompare(b.planned_start);
      if (a.planned_start) return -1;
      if (b.planned_start) return 1;
      return 0;
    });
  }
  return map;
});

function daySessions(date: string) {
  const out: Array<{ session: any; template: any }> = [];
  for (const tpl of recurring.templates) {
    for (const s of tpl.sessions) {
      if (s.planned_date === date && !['cancelled', 'missed'].includes(s.status)) out.push({ session: s, template: tpl });
    }
  }
  return out.sort((a, b) => (a.session.planned_start ?? '').localeCompare(b.session.planned_start ?? ''));
}

function dayUsed(date: string) {
  const t = (dayTasks.value.get(date) ?? []).filter((x) => x.status !== 'done').reduce((s, x) => s + x.estimated_minutes, 0);
  const s = daySessions(date)
    .filter((x) => x.session.status === 'planned')
    .reduce((sum, x) => sum + x.template.standard_minutes, 0);
  return t + s;
}
function weekUsed() {
  return days.value.reduce((s, d) => s + dayUsed(d), 0);
}
function weekCapacity() {
  return days.value.reduce((s, d) => s + capacity(d), 0);
}
function loadPercent(date: string) {
  const cap = capacity(date);
  return cap > 0 ? Math.min(100, Math.round((dayUsed(date) / cap) * 100)) : 0;
}

onMounted(() => {
  if (!tasks.loaded) void tasks.load();
  if (!recurring.loaded) void recurring.load();
});

watch(offset, () => {
  reviewOpen.value = false;
});

async function planWeek() {
  planBusy.value = true;
  try {
    await api.post('/api/planner/auto', {
      startDate: weekStart.value >= today.value ? weekStart.value : today.value,
      endDate: endOfWeek(weekStart.value),
      includeExisting: true,
    });
    await Promise.all([tasks.refresh(), recurring.refresh(), app.refreshToday()]);
  } finally {
    planBusy.value = false;
  }
}

async function openReview() {
  reviewOpen.value = true;
  reviewMessage.value = '';
  try {
    reviewData.value = await api.get(`/api/weekly-review?weekStart=${weekStart.value}`);
    if (reviewData.value.review?.answers) {
      try {
        reviewAnswers.value = { ...reviewAnswers.value, ...JSON.parse(reviewData.value.review.answers) };
      } catch {
        /* ignore */
      }
    }
  } catch {
    reviewData.value = null;
  }
}

async function submitReview(generatePlan: boolean, withAnswers: boolean) {
  reviewBusy.value = true;
  reviewMessage.value = '';
  try {
    const res = await api.post<any>('/api/weekly-review', {
      weekStart: weekStart.value,
      answers: withAnswers ? reviewAnswers.value : {},
      generatePlan,
    });
    reviewMessage.value = res.planSummary ?? 'Сохранено';
    await Promise.all([tasks.refresh(), recurring.refresh()]);
  } catch (e: any) {
    reviewMessage.value = e?.message ?? 'Ошибка';
  } finally {
    reviewBusy.value = false;
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Неделя</h1>
        <p class="lede">{{ fmtDate(weekStart) }} — {{ fmtDate(endOfWeek(weekStart)) }} · план {{ fmtMinutes(weekUsed()) }} из {{ fmtMinutes(weekCapacity()) }}</p>
      </div>
      <div class="page-actions">
        <div class="segmented">
          <button aria-label="Предыдущая неделя" @click="offset--"><ChevronLeft :size="14" :stroke-width="1.5" /></button>
          <button :class="{ active: offset === 0 }" @click="offset = 0">Эта неделя</button>
          <button aria-label="Следующая неделя" @click="offset++"><ChevronRight :size="14" :stroke-width="1.5" /></button>
        </div>
        <ModeSwitcher />
        <button class="btn btn-secondary" @click="openReview"><ClipboardCheck :size="16" :stroke-width="1.5" /> Обзор недели</button>
        <button class="btn" :disabled="planBusy" @click="planWeek"><CalendarPlus :size="16" :stroke-width="1.5" /> {{ planBusy ? 'Планирование…' : 'Разложить неделю' }}</button>
      </div>
    </div>

    <div class="week-grid">
      <div
        v-for="(d, i) in days"
        :key="d"
        class="week-day"
        :class="{ today: d === today, free: dayUsed(d) === 0 && dayTasks.get(d)?.length === 0 && daySessions(d).length === 0 }"
      >
        <div class="week-day-head">
          <div>
            <div class="week-day-name">{{ WEEKDAYS_SHORT[i] }}</div>
            <div class="week-day-date">{{ fmtDate(d) }}</div>
          </div>
          <div class="mono small" :style="{ color: loadPercent(d) > 100 ? 'var(--warn)' : 'var(--text-3)' }">
            {{ fmtMinutes(dayUsed(d)) }}
          </div>
        </div>
        <div class="progress" :class="{ warn: loadPercent(d) > 100 }">
          <span :style="{ width: loadPercent(d) + '%' }" />
        </div>
        <div class="mono" style="font-size: 10.5px; color: var(--text-3)">ёмкость {{ fmtMinutes(capacity(d)) }}</div>

        <div v-for="t in dayTasks.get(d)" :key="t.id" class="week-item" :class="{ done: t.status === 'done' }" @click="editTask = t">
          <span>{{ t.title }}</span>
          <span v-if="t.planned_start" class="week-item-meta">{{ t.planned_start }}–{{ t.planned_end }} · {{ t.estimated_minutes }} мин</span>
        </div>
        <div v-for="item in daySessions(d)" :key="item.session.id" class="week-item session" :class="{ done: item.session.status === 'done' }">
          <span>{{ item.template.title }}</span>
          <span class="week-item-meta">{{ item.session.planned_start }}–{{ item.session.planned_end }}</span>
        </div>
        <div v-if="dayTasks.get(d)?.length === 0 && daySessions(d).length === 0" class="small muted" style="font-size: 11.5px">
          Свободно
        </div>
      </div>
    </div>

    <div class="card mt-16">
      <div class="row-between wrap">
        <div class="small secondary">
          Переносы и пропуски не накапливаются: невыполненные регулярные занятия остаются в истории прошлой недели, следующая начинается с той же нормы.
        </div>
        <div class="mono small muted">резерв {{ fmtMinutes(Math.max(0, weekCapacity() - weekUsed())) }}</div>
      </div>
    </div>

    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="tasks.refresh()" />

    <AppModal v-if="reviewOpen" title="Недельный обзор" :subtitle="`${fmtDate(weekStart)} — ${fmtDate(endOfWeek(weekStart))}`" wide @close="reviewOpen = false">
      <div class="stack">
        <div v-if="reviewData?.stats" class="grid grid-4">
          <div class="card card-tight"><div class="metric-label">Выполнение</div><div class="metric">{{ reviewData.stats.planCompletionPercent ?? '—' }}%</div></div>
          <div class="card card-tight"><div class="metric-label">Задач выполнено</div><div class="metric">{{ reviewData.stats.tasksCompleted }}</div></div>
          <div class="card card-tight"><div class="metric-label">Пропущено занятий</div><div class="metric">{{ reviewData.stats.missedSessions + reviewData.stats.skippedSessions }}</div></div>
          <div class="card card-tight"><div class="metric-label">Переносов</div><div class="metric">{{ reviewData.stats.deferredCount }}</div></div>
        </div>
        <div v-if="reviewData?.suggestions?.length" class="banner warn">
          <ul class="proposal-actions" style="margin: 0"><li v-for="s in reviewData.suggestions" :key="s">{{ s }}</li></ul>
        </div>
        <div class="field">
          <label for="rv-done">Что удалось выполнить</label>
          <textarea id="rv-done" v-model="reviewAnswers.done" class="textarea" />
        </div>
        <div class="field">
          <label for="rv-int">Что помешало</label>
          <textarea id="rv-int" v-model="reviewAnswers.interfered" class="textarea" />
        </div>
        <div class="field">
          <label for="rv-stale">Какие задачи потеряли актуальность</label>
          <textarea id="rv-stale" v-model="reviewAnswers.stale" class="textarea" />
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="rv-avail">Сколько времени доступно на следующей неделе</label>
            <input id="rv-avail" v-model="reviewAnswers.available" class="input" placeholder="Например, 10 часов" />
          </div>
          <div class="field">
            <label for="rv-three">Три результата, которые важнее всего</label>
            <input id="rv-three" v-model="reviewAnswers.threeResults" class="input" placeholder="Через запятую" />
          </div>
        </div>
        <div v-if="reviewMessage" class="banner green"><div class="small">{{ reviewMessage }}</div></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" :disabled="reviewBusy" @click="submitReview(true, false)">Сформировать план без опроса</button>
          <button class="btn" :disabled="reviewBusy" @click="submitReview(true, true)">Сохранить и составить план</button>
        </div>
      </div>
    </AppModal>
  </div>
</template>

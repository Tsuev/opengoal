<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-vue-next';
import { useAppStore } from '../stores/app';
import { useTasksStore, type Task } from '../stores/tasks';
import { useRecurringStore } from '../stores/recurring';
import TaskModal from '../components/TaskModal.vue';
import TaskItem from '../components/TaskItem.vue';
import { MONTHS_NOM, addDays, fmtDateFull, todayISO, WEEKDAYS_SHORT } from '../lib/format';

const app = useAppStore();
const tasks = useTasksStore();
const recurring = useRecurringStore();
const today = computed(() => app.todayDate || todayISO());
const cursor = ref(new Date(today.value.slice(0, 4) as any, Number(today.value.slice(5, 7)) - 1, 1));
const selected = ref(today.value);
const createOpen = ref(false);
const editTask = ref<Task | null>(null);

onMounted(() => {
  if (!tasks.loaded) void tasks.load();
  if (!recurring.loaded) void recurring.load();
});

const monthTitle = computed(() => `${MONTHS_NOM[cursor.value.getMonth()]} ${cursor.value.getFullYear()}`);
const cells = computed(() => {
  const year = cursor.value.getFullYear();
  const month = cursor.value.getMonth();
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  const out: Array<{ date: string; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ date, inMonth: d.getMonth() === month });
  }
  return out;
});

function tasksOn(date: string) {
  return tasks.tasks.filter((t) => t.planned_date === date && !['cancelled', 'inbox'].includes(t.status));
}
function sessionsOn(date: string) {
  const out: Array<{ session: any; template: any }> = [];
  for (const tpl of recurring.templates) {
    for (const s of tpl.sessions) if (s.planned_date === date && !['cancelled', 'missed'].includes(s.status)) out.push({ session: s, template: tpl });
  }
  return out;
}
function shiftMonth(delta: number) {
  cursor.value = new Date(cursor.value.getFullYear(), cursor.value.getMonth() + delta, 1);
}
const selectedTasks = computed(() => tasksOn(selected.value));
const selectedSessions = computed(() => sessionsOn(selected.value));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Календарь</h1>
        <p class="lede">Запланированные задачи и занятия по дням</p>
      </div>
      <div class="page-actions">
        <div class="segmented">
          <button aria-label="Предыдущий месяц" @click="shiftMonth(-1)"><ChevronLeft :size="14" :stroke-width="1.5" /></button>
          <button class="active" style="pointer-events: none">{{ monthTitle }}</button>
          <button aria-label="Следующий месяц" @click="shiftMonth(1)"><ChevronRight :size="14" :stroke-width="1.5" /></button>
        </div>
        <button class="btn" @click="createOpen = true"><Plus :size="16" :stroke-width="1.5" /> Задача на {{ selected.slice(8, 10) }}.{{ selected.slice(5, 7) }}</button>
      </div>
    </div>

    <div class="grid grid-main-side">
      <div class="card card-tight">
        <div class="calendar-grid" style="margin-bottom: 6px">
          <div v-for="d in WEEKDAYS_SHORT" :key="d" class="calendar-head">{{ d }}</div>
        </div>
        <div class="calendar-grid">
          <button
            v-for="cell in cells"
            :key="cell.date"
            class="calendar-cell"
            :class="{ other: !cell.inMonth, today: cell.date === today, selected: cell.date === selected }"
            @click="selected = cell.date"
          >
            <span class="calendar-day-num">{{ Number(cell.date.slice(8, 10)) }}</span>
            <span v-if="tasksOn(cell.date).length || sessionsOn(cell.date).length" class="calendar-mark">
              <template v-if="tasksOn(cell.date).some((t) => t.status === 'done')">✓ </template>
              {{ tasksOn(cell.date).map((t) => t.title).join(', ') }}
              <template v-if="sessionsOn(cell.date).length"> · {{ sessionsOn(cell.date).map((s) => s.template.title).join(', ') }}</template>
            </span>
          </button>
        </div>
      </div>

      <div class="card card-list">
        <div style="padding: 16px 16px 12px; border-bottom: 1px solid var(--line)">
          <div class="card-title">{{ fmtDateFull(selected) }}</div>
          <div class="card-sub mt-4">{{ selectedTasks.length }} задач · {{ selectedSessions.length }} занятий</div>
        </div>
        <div v-if="!selectedTasks.length && !selectedSessions.length" class="empty" style="border: none">
          <p>В этот день ничего не запланировано</p>
          <button class="btn btn-sm btn-secondary" @click="createOpen = true">Добавить задачу</button>
        </div>
        <div v-if="selectedTasks.length" class="list">
          <TaskItem v-for="t in selectedTasks" :key="t.id" :task="t" @edit="editTask = $event" @changed="tasks.refresh()" />
        </div>
        <div v-for="item in selectedSessions" :key="item.session.id" class="session-row">
          <span class="dot green" />
          <div class="flex-1">
            <div class="list-title" :class="{ done: item.session.status === 'done' }">{{ item.template.title }}</div>
            <div class="list-meta mono">{{ item.session.planned_start }}–{{ item.session.planned_end }} · {{ item.session.status }}</div>
          </div>
        </div>
      </div>
    </div>

    <TaskModal v-if="createOpen" :defaults="{ plannedDate: selected }" @close="createOpen = false" @saved="tasks.refresh()" />
    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="tasks.refresh()" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  Check,
  Clock,
  Copy,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Trash2,
  Pin,
  CalendarClock,
} from 'lucide-vue-next';
import type { Task } from '../stores/tasks';
import { useTasksStore } from '../stores/tasks';
import { fmtMinutes, deadlineLabel, PRIORITY_LABELS, fmtDate } from '../lib/format';

const props = defineProps<{ task: Task; showEdit?: boolean; selectable?: boolean; selected?: boolean }>();
const emit = defineEmits<{ (e: 'edit', task: Task): void; (e: 'changed'): void; (e: 'suggestion', data: any): void; (e: 'select', id: string): void }>();
const store = useTasksStore();
const menuOpen = ref(false);
const deferOpen = ref(false);
const busy = ref(false);
const customDate = ref('');
const nowTick = ref(Date.now());
let timer: number | undefined;

const isDone = computed(() => props.task.status === 'done');
const isRunning = computed(() => !!props.task.timer_started_at);
const runningMinutes = computed(() => {
  if (!props.task.timer_started_at) return 0;
  return Math.max(0, Math.round((nowTick.value - new Date(props.task.timer_started_at).getTime()) / 60000));
});
const plannedLabel = computed(() => {
  if (!props.task.planned_date) return '';
  const base = fmtDate(props.task.planned_date);
  if (props.task.planned_start) return `${base}, ${props.task.planned_start}${props.task.planned_end ? `–${props.task.planned_end}` : ''}`;
  return base;
});
const isOverdue = computed(() => {
  if (!props.task.deadline || isDone.value || ['cancelled', 'deferred'].includes(props.task.status)) return false;
  return new Date(props.task.deadline).getTime() < Date.now();
});

onMounted(() => {
  if (isRunning.value) timer = window.setInterval(() => (nowTick.value = Date.now()), 30000);
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
});

function closeMenus() {
  menuOpen.value = false;
  deferOpen.value = false;
}

async function toggle() {
  if (busy.value) return;
  busy.value = true;
  try {
    if (isDone.value) await store.uncomplete(props.task.id);
    else await store.complete(props.task.id);
    emit('changed');
  } finally {
    busy.value = false;
  }
}

async function toggleTimer() {
  if (busy.value) return;
  busy.value = true;
  try {
    if (isRunning.value) await store.stopTimer(props.task.id);
    else await store.startTimer(props.task.id);
    emit('changed');
  } finally {
    busy.value = false;
  }
}

async function doDefer(option: Record<string, unknown>) {
  closeMenus();
  const res = await store.defer(props.task.id, option);
  if (res?.suggestion) emit('suggestion', res.suggestion);
  emit('changed');
}

async function duplicate() {
  closeMenus();
  await store.duplicate(props.task.id);
  emit('changed');
}

async function remove() {
  closeMenus();
  await store.remove(props.task.id);
  emit('changed');
}

function openDefer() {
  menuOpen.value = false;
  deferOpen.value = true;
}
</script>

<template>
  <div class="list-row" :class="{ selected: isRunning || selected }">
    <input v-if="selectable" type="checkbox" :checked="selected" aria-label="Выбрать задачу" @change="emit('select', task.id)" />
    <button
      class="task-check"
      :class="{ checked: isDone }"
      :aria-label="isDone ? 'Отменить выполнение' : 'Выполнить задачу'"
      :disabled="busy"
      @click="toggle"
    >
      <Check v-if="isDone" :size="12" :stroke-width="2.5" />
    </button>
    <div class="list-main">
      <div class="list-title" :class="{ done: isDone }">
        <Pin v-if="task.pinned" :size="12" :stroke-width="1.5" style="vertical-align: -1px; color: var(--warn); margin-right: 4px" />
        {{ task.title }}
      </div>
      <div class="list-meta">
        <span v-if="task.category" class="mono">{{ task.category }}</span>
        <span v-if="task.priority === 'p0' || task.priority === 'p1'" class="mono" :style="{ color: task.priority === 'p0' ? '#f3b4b7' : 'var(--warn)' }">
          {{ PRIORITY_LABELS[task.priority] }}
        </span>
        <span v-if="plannedLabel" class="mono">{{ plannedLabel }}</span>
        <span v-if="task.deadline" class="mono" :style="{ color: isOverdue ? '#f3b4b7' : 'var(--text-3)' }">
          срок {{ deadlineLabel(task.deadline) }}
        </span>
        <span class="mono">{{ fmtMinutes(task.estimated_minutes) }}</span>
        <span v-if="isRunning" class="mono" style="color: var(--accent)">таймер {{ fmtMinutes(runningMinutes) }}</span>
        <span v-if="task.defer_count > 0" class="mono">переносов {{ task.defer_count }}</span>
      </div>
    </div>
    <div class="list-actions">
      <button
        v-if="!isDone && task.status !== 'cancelled'"
        class="btn-icon"
        :aria-label="isRunning ? 'Остановить таймер' : 'Запустить таймер'"
        :title="isRunning ? 'Остановить таймер' : 'Таймер'"
        @click="toggleTimer"
      >
        <Pause v-if="isRunning" :size="16" :stroke-width="1.5" />
        <Play v-else :size="16" :stroke-width="1.5" />
      </button>
      <button v-if="showEdit !== false && !isDone" class="btn-icon" aria-label="Редактировать" title="Редактировать" @click="emit('edit', task)">
        <Pencil :size="15" :stroke-width="1.5" />
      </button>
      <div class="menu-wrap">
        <button class="btn-icon" aria-label="Действия" aria-haspopup="menu" @click="menuOpen = !menuOpen">
          <MoreHorizontal :size="16" :stroke-width="1.5" />
        </button>
        <div v-if="menuOpen" class="popover" role="menu" @mouseleave="closeMenus">
          <button v-if="!isDone" @click="openDefer"><Clock :size="14" :stroke-width="1.5" /> Отложить</button>
          <button v-if="!isDone" @click="emit('edit', task)"><Pencil :size="14" :stroke-width="1.5" /> Редактировать</button>
          <button @click="duplicate"><Copy :size="14" :stroke-width="1.5" /> Дублировать</button>
          <button v-if="isDone" @click="toggle"><RotateCcw :size="14" :stroke-width="1.5" /> Вернуть в работу</button>
          <button class="danger" @click="remove"><Trash2 :size="14" :stroke-width="1.5" /> Удалить</button>
        </div>
        <div v-if="deferOpen" class="popover" style="min-width: 240px" @mouseleave="closeMenus">
          <button @click="doDefer({ kind: 'hours', hours: 3 })"><Clock :size="14" :stroke-width="1.5" /> Через 3 часа</button>
          <button @click="doDefer({ kind: 'tomorrow' })"><CalendarClock :size="14" :stroke-width="1.5" /> На завтра</button>
          <button @click="doDefer({ kind: 'next_free_day' })"><CalendarClock :size="14" :stroke-width="1.5" /> На ближайший свободный день</button>
          <button @click="doDefer({ kind: 'next_week' })"><CalendarClock :size="14" :stroke-width="1.5" /> На следующую неделю</button>
          <button @click="doDefer({ kind: 'queue' })"><RotateCcw :size="14" :stroke-width="1.5" /> Вернуть в очередь</button>
          <button v-if="task.status !== 'deferred'" @click="doDefer({ kind: 'skip' })"><Trash2 :size="14" :stroke-width="1.5" /> Пропустить повторение</button>
          <div style="display: flex; gap: 6px; padding: 6px 8px; align-items: center">
            <input v-model="customDate" type="date" class="input input-sm" style="flex: 1" aria-label="Дата возврата" />
            <button class="btn btn-sm btn-secondary" :disabled="!customDate" @click="doDefer({ kind: 'until', date: customDate })">Ок</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

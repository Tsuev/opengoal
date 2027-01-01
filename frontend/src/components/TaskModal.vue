<script setup lang="ts">
import { computed, reactive, ref, onMounted } from 'vue';
import AppModal from './AppModal.vue';
import { useTasksStore, type Task } from '../stores/tasks';
import { useGoalsStore } from '../stores/goals';
import { PRIORITY_LABELS, TASK_TYPE_LABELS, STATUS_LABELS } from '../lib/format';

const props = defineProps<{ task?: Task | null; defaults?: Record<string, any> }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', task: any): void }>();
const store = useTasksStore();
const goalsStore = useGoalsStore();
const saving = ref(false);
const error = ref('');

function toLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return `${iso}T09:00`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let recurrence: { freq: string; interval: number } = { freq: 'weekly', interval: 1 };
if (props.task?.recurrence_rule) {
  try {
    recurrence = JSON.parse(props.task.recurrence_rule);
  } catch {
    /* ignore */
  }
}

const form = reactive({
  title: props.task?.title ?? props.defaults?.title ?? '',
  description: props.task?.description ?? '',
  goalId: props.task?.goal_id ?? props.defaults?.goalId ?? '',
  category: props.task?.category ?? props.defaults?.category ?? '',
  priority: props.task?.priority ?? 'p2',
  type: props.task?.type ?? 'oneoff',
  status: props.task?.status ?? 'inbox',
  estimatedMinutes: props.task?.estimated_minutes ?? 30,
  actualMinutes: props.task?.actual_minutes ?? 0,
  difficulty: props.task?.difficulty ?? 3,
  plannedDate: props.task?.planned_date ?? props.defaults?.plannedDate ?? '',
  plannedStart: props.task?.planned_start ?? '',
  plannedEnd: props.task?.planned_end ?? '',
  deadline: toLocalDateTime(props.task?.deadline),
  pinned: Boolean(props.task?.pinned),
  recurrenceEnabled: Boolean(props.task?.recurrence_rule),
  recurrenceFreq: recurrence.freq ?? 'weekly',
  recurrenceInterval: recurrence.interval ?? 1,
  parentId: props.task?.parent_id ?? '',
  source: props.task?.source ?? 'manual',
});

const parentCandidates = computed(() => store.active.filter((t) => t.id !== props.task?.id && t.type === 'project'));

onMounted(() => {
  if (!goalsStore.loaded) void goalsStore.load();
});

async function save() {
  if (!form.title.trim()) {
    error.value = 'Введите название задачи';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const payload: Record<string, any> = {
      title: form.title.trim(),
      description: form.description,
      goalId: form.goalId || null,
      category: form.category,
      priority: form.priority,
      type: form.type,
      status: form.status,
      estimatedMinutes: Number(form.estimatedMinutes) || 30,
      actualMinutes: Number(form.actualMinutes) || 0,
      difficulty: Number(form.difficulty) || 3,
      plannedDate: form.plannedDate || null,
      plannedStart: form.plannedStart || null,
      plannedEnd: form.plannedEnd || null,
      deadline: form.deadline ? new Date(form.deadline).toISOString() : null,
      pinned: form.pinned,
      parentId: form.parentId || null,
      recurrenceRule: form.recurrenceEnabled
        ? { freq: form.recurrenceFreq, interval: Number(form.recurrenceInterval) || 1 }
        : null,
    };
    if (form.plannedDate && form.plannedDate === new Date().toISOString().slice(0, 10) && !props.task) {
      payload.status = form.status === 'inbox' ? 'today' : form.status;
    }
    let saved;
    if (props.task) {
      saved = await store.update(props.task.id, payload);
    } else {
      saved = await store.create(payload);
    }
    emit('saved', saved);
    emit('close');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось сохранить задачу';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppModal :title="task ? 'Редактировать задачу' : 'Новая задача'" wide @close="emit('close')">
    <form class="stack" @submit.prevent="save">
      <div class="field">
        <label for="task-title">Название</label>
        <input id="task-title" v-model="form.title" class="input" placeholder="Что нужно сделать" maxlength="300" />
      </div>
      <div class="field">
        <label for="task-desc">Описание</label>
        <textarea id="task-desc" v-model="form.description" class="textarea" placeholder="Контекст, заметки" />
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="task-goal">Цель</label>
          <select id="task-goal" v-model="form.goalId" class="select">
            <option value="">Без цели</option>
            <option v-for="g in goalsStore.goals" :key="g.id" :value="g.id">{{ g.title }}</option>
          </select>
        </div>
        <div class="field">
          <label for="task-cat">Категория</label>
          <input id="task-cat" v-model="form.category" class="input" placeholder="Например, OpenDeploy" maxlength="100" />
        </div>
        <div class="field">
          <label for="task-priority">Приоритет</label>
          <select id="task-priority" v-model="form.priority" class="select">
            <option v-for="(label, key) in PRIORITY_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="task-type">Тип</label>
          <select id="task-type" v-model="form.type" class="select">
            <option v-for="(label, key) in TASK_TYPE_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="task-status">Статус</label>
          <select id="task-status" v-model="form.status" class="select">
            <option v-for="(label, key) in STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="task-parent">Родительская задача</label>
          <select id="task-parent" v-model="form.parentId" class="select">
            <option value="">Нет</option>
            <option v-for="t in parentCandidates" :key="t.id" :value="t.id">{{ t.title }}</option>
          </select>
        </div>
        <div class="field">
          <label for="task-est">Оценка, минут</label>
          <input id="task-est" v-model.number="form.estimatedMinutes" type="number" min="1" max="1440" class="input" />
        </div>
        <div class="field">
          <label for="task-diff">Сложность (1–5)</label>
          <input id="task-diff" v-model.number="form.difficulty" type="number" min="1" max="5" class="input" />
        </div>
        <div class="field">
          <label for="task-planned">Плановая дата</label>
          <input id="task-planned" v-model="form.plannedDate" type="date" class="input" />
          <span class="form-hint">Отдельно от настоящего дедлайна</span>
        </div>
        <div class="field">
          <label for="task-deadline">Крайний срок</label>
          <input id="task-deadline" v-model="form.deadline" type="datetime-local" class="input" />
        </div>
        <div class="field">
          <label for="task-start">Начало слота</label>
          <input id="task-start" v-model="form.plannedStart" type="time" class="input" />
        </div>
        <div class="field">
          <label for="task-end">Конец слота</label>
          <input id="task-end" v-model="form.plannedEnd" type="time" class="input" />
        </div>
      </div>
      <div class="checkbox-row">
        <input id="task-pinned" v-model="form.pinned" type="checkbox" />
        <label for="task-pinned">Закрепить задачу (остаётся в кризисном режиме)</label>
      </div>
      <div class="checkbox-row">
        <input id="task-recur" v-model="form.recurrenceEnabled" type="checkbox" />
        <label for="task-recur">Повторять задачу после выполнения</label>
      </div>
      <div v-if="form.recurrenceEnabled" class="form-grid">
        <div class="field">
          <label for="task-recur-freq">Периодичность</label>
          <select id="task-recur-freq" v-model="form.recurrenceFreq" class="select">
            <option value="daily">Ежедневно</option>
            <option value="weekly">Еженедельно</option>
          </select>
        </div>
        <div class="field">
          <label for="task-recur-int">Интервал</label>
          <input id="task-recur-int" v-model.number="form.recurrenceInterval" type="number" min="1" max="90" class="input" />
        </div>
      </div>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" @click="emit('close')">Отмена</button>
        <button type="submit" class="btn" :disabled="saving">{{ saving ? 'Сохранение…' : 'Сохранить' }}</button>
      </div>
    </form>
  </AppModal>
</template>

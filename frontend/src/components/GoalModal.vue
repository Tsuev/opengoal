<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import AppModal from './AppModal.vue';
import { useGoalsStore, type Goal } from '../stores/goals';
import { GOAL_TYPE_LABELS, GOAL_STATUS_LABELS, PRIORITY_LABELS } from '../lib/format';

const parentOptions = computed(() => store.goals.filter((g) => g.id !== props.goal?.id && !g.parent_id));

const props = defineProps<{ goal?: Goal | null }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>();
const store = useGoalsStore();
const saving = ref(false);
const error = ref('');

const form = reactive({
  title: props.goal?.title ?? '',
  description: props.goal?.description ?? '',
  category: props.goal?.category ?? '',
  priority: props.goal?.priority ?? 'p2',
  type: props.goal?.type ?? 'qualitative',
  startValue: props.goal?.start_value ?? ('' as number | string),
  currentValue: props.goal?.current_value ?? ('' as number | string),
  targetValue: props.goal?.target_value ?? ('' as number | string),
  unit: props.goal?.unit ?? '',
  startDate: props.goal?.start_date ?? '',
  endDate: props.goal?.end_date ?? '',
  status: props.goal?.status ?? 'active',
  parentId: props.goal?.parent_id ?? '',
});

async function save() {
  if (!form.title.trim()) {
    error.value = 'Введите название цели';
    return;
  }
  saving.value = true;
  error.value = '';
  const toNum = (v: unknown) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
  const payload = {
    title: form.title.trim(),
    description: form.description,
    category: form.category,
    priority: form.priority,
    type: form.type,
    startValue: toNum(form.startValue),
    currentValue: toNum(form.currentValue),
    targetValue: toNum(form.targetValue),
    unit: form.unit,
    startDate: form.startDate || null,
    endDate: form.endDate || null,
    status: form.status,
    parentId: form.parentId || null,
  };
  try {
    if (props.goal) await store.update(props.goal.id, payload);
    else await store.create(payload);
    emit('saved');
    emit('close');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось сохранить цель';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppModal :title="goal ? 'Редактировать цель' : 'Новая цель'" wide @close="emit('close')">
    <form class="stack" @submit.prevent="save">
      <div class="field">
        <label for="goal-title">Название</label>
        <input id="goal-title" v-model="form.title" class="input" maxlength="300" />
      </div>
      <div class="field">
        <label for="goal-desc">Описание</label>
        <textarea id="goal-desc" v-model="form.description" class="textarea" />
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="goal-cat">Категория</label>
          <input id="goal-cat" v-model="form.category" class="input" placeholder="Здоровье, OpenDeploy…" />
        </div>
        <div class="field">
          <label for="goal-priority">Приоритет</label>
          <select id="goal-priority" v-model="form.priority" class="select">
            <option v-for="(label, key) in PRIORITY_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="goal-type">Тип цели</label>
          <select id="goal-type" v-model="form.type" class="select">
            <option v-for="(label, key) in GOAL_TYPE_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="goal-status">Статус</label>
          <select id="goal-status" v-model="form.status" class="select">
            <option v-for="(label, key) in GOAL_STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label for="goal-start-val">Начальное значение</label>
          <input id="goal-start-val" v-model="form.startValue" type="number" step="any" class="input" />
        </div>
        <div class="field">
          <label for="goal-cur-val">Текущее значение</label>
          <input id="goal-cur-val" v-model="form.currentValue" type="number" step="any" class="input" />
        </div>
        <div class="field">
          <label for="goal-target-val">Целевое значение</label>
          <input id="goal-target-val" v-model="form.targetValue" type="number" step="any" class="input" />
        </div>
        <div class="field">
          <label for="goal-unit">Единица измерения</label>
          <input id="goal-unit" v-model="form.unit" class="input" placeholder="кг, ₽, клиентов" />
        </div>
        <div class="field">
          <label for="goal-parent">Родительская цель</label>
          <select id="goal-parent" v-model="form.parentId" class="select">
            <option value="">Нет</option>
            <option v-for="g in parentOptions" :key="g.id" :value="g.id">{{ g.title }}</option>
          </select>
        </div>
        <div class="field">
          <label for="goal-start">Дата начала</label>
          <input id="goal-start" v-model="form.startDate" type="date" class="input" />
        </div>
        <div class="field">
          <label for="goal-end">Дата завершения</label>
          <input id="goal-end" v-model="form.endDate" type="date" class="input" />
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

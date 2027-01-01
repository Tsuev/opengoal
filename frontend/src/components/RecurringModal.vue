<script setup lang="ts">
import { reactive, ref, onMounted } from 'vue';
import AppModal from './AppModal.vue';
import { useRecurringStore, type RecurringTemplate } from '../stores/recurring';
import { useGoalsStore } from '../stores/goals';
import { WEEKDAYS_SHORT } from '../lib/format';

const props = defineProps<{ template?: RecurringTemplate | null }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>();
const store = useRecurringStore();
const goalsStore = useGoalsStore();
const saving = ref(false);
const error = ref('');

const form = reactive({
  title: props.template?.title ?? '',
  description: props.template?.description ?? '',
  category: props.template?.category ?? '',
  goalId: props.template?.goal_id ?? '',
  normType: props.template?.norm_type ?? 'weekly',
  normCount: props.template?.norm_count ?? 3,
  weekdays: [...(props.template?.weekdays ?? [])],
  intervalDays: props.template?.interval_days ?? 2,
  standardMinutes: props.template?.standard_minutes ?? 45,
  minMinutes: props.template?.min_minutes ?? 15,
  targetMinutes: props.template?.target_minutes ?? (props.template?.standard_minutes ?? 45) * (props.template?.norm_count ?? 3),
  mandatory: Boolean(props.template?.mandatory),
  autoDistribute: props.template?.auto_distribute !== 0,
  pausedUntil: props.template?.paused_until ?? '',
});

onMounted(() => {
  if (!goalsStore.loaded) void goalsStore.load();
});

function toggleWeekday(i: number) {
  const idx = form.weekdays.indexOf(i);
  if (idx >= 0) form.weekdays.splice(idx, 1);
  else form.weekdays.push(i);
}

async function save() {
  if (!form.title.trim()) {
    error.value = 'Введите название';
    return;
  }
  saving.value = true;
  error.value = '';
  const payload = {
    title: form.title.trim(),
    description: form.description,
    category: form.category,
    goalId: form.goalId || null,
    normType: form.normType,
    normCount: Number(form.normCount) || 1,
    weekdays: form.normType === 'weekdays' ? form.weekdays : form.weekdays,
    intervalDays: Number(form.intervalDays) || 2,
    standardMinutes: Number(form.standardMinutes) || 30,
    minMinutes: Number(form.minMinutes) || 15,
    targetMinutes: Number(form.targetMinutes) || Number(form.standardMinutes) * Number(form.normCount),
    mandatory: form.mandatory,
    autoDistribute: form.autoDistribute,
    pausedUntil: form.pausedUntil || null,
  };
  try {
    if (props.template) await store.update(props.template.id, payload);
    else await store.create(payload);
    emit('saved');
    emit('close');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось сохранить';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppModal :title="template ? 'Редактировать занятие' : 'Новое регулярное занятие'" wide @close="emit('close')">
    <form class="stack" @submit.prevent="save">
      <div class="form-grid">
        <div class="field full">
          <label for="rec-title">Название</label>
          <input id="rec-title" v-model="form.title" class="input" maxlength="200" />
        </div>
        <div class="field">
          <label for="rec-cat">Категория</label>
          <input id="rec-cat" v-model="form.category" class="input" />
        </div>
        <div class="field">
          <label for="rec-goal">Цель</label>
          <select id="rec-goal" v-model="form.goalId" class="select">
            <option value="">Без цели</option>
            <option v-for="g in goalsStore.goals" :key="g.id" :value="g.id">{{ g.title }}</option>
          </select>
        </div>
        <div class="field">
          <label for="rec-type">Тип нормы</label>
          <select id="rec-type" v-model="form.normType" class="select">
            <option value="weekly">Количество в неделю</option>
            <option value="monthly">Количество в месяц</option>
            <option value="daily">Ежедневно</option>
            <option value="weekdays">Определённые дни недели</option>
            <option value="interval">Через интервал дней</option>
          </select>
        </div>
        <div class="field">
          <label for="rec-count">Количество выполнений</label>
          <input id="rec-count" v-model.number="form.normCount" type="number" min="1" max="60" class="input" />
        </div>
        <div class="field">
          <label for="rec-std">Стандартная длительность, минут</label>
          <input id="rec-std" v-model.number="form.standardMinutes" type="number" min="1" max="1440" class="input" />
        </div>
        <div class="field">
          <label for="rec-min">Минимальная длительность, минут</label>
          <input id="rec-min" v-model.number="form.minMinutes" type="number" min="0" max="1440" class="input" />
        </div>
        <div class="field">
          <label for="rec-target">Норма времени за период, минут</label>
          <input id="rec-target" v-model.number="form.targetMinutes" type="number" min="0" class="input" />
        </div>
        <div v-if="form.normType === 'interval'" class="field">
          <label for="rec-int">Интервал, дней</label>
          <input id="rec-int" v-model.number="form.intervalDays" type="number" min="1" max="90" class="input" />
        </div>
        <div class="field">
          <label for="rec-pause">Пауза до даты</label>
          <input id="rec-pause" v-model="form.pausedUntil" type="date" class="input" />
        </div>
        <div class="field full">
          <label for="rec-desc">Описание</label>
          <textarea id="rec-desc" v-model="form.description" class="textarea" />
        </div>
      </div>
      <div v-if="form.normType === 'weekdays'" class="field">
        <span class="field-label">Дни недели</span>
        <div class="row wrap">
          <button
            v-for="(d, i) in WEEKDAYS_SHORT"
            :key="d"
            type="button"
            class="chip"
            :class="{ 'chip-green': form.weekdays.includes(i) }"
            style="cursor: pointer"
            @click="toggleWeekday(i)"
          >
            {{ d }}
          </button>
        </div>
      </div>
      <div class="checkbox-row">
        <input id="rec-mand" v-model="form.mandatory" type="checkbox" />
        <label for="rec-mand">Обязательное (остаётся в кризисном режиме)</label>
      </div>
      <div class="checkbox-row">
        <input id="rec-auto" v-model="form.autoDistribute" type="checkbox" />
        <label for="rec-auto">Автоматически распределять по дням</label>
      </div>
      <p class="form-hint">Изменение нормы не стирает историю прошлых периодов. За прошлые пропуски занятия не переносятся.</p>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" @click="emit('close')">Отмена</button>
        <button type="submit" class="btn" :disabled="saving">{{ saving ? 'Сохранение…' : 'Сохранить' }}</button>
      </div>
    </form>
  </AppModal>
</template>

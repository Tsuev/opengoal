<script setup lang="ts">
import { ref, computed } from 'vue';
import AppModal from './AppModal.vue';
import { api } from '../lib/api';
import { fmtMinutes, fmtDate, deadlineLabel } from '../lib/format';
import { useAppStore } from '../stores/app';

const emit = defineEmits<{ (e: 'close'): void; (e: 'applied'): void }>();
const app = useAppStore();
const mode = ref<'choose' | 'preview' | 'done'>('choose');
const busy = ref(false);
const error = ref('');
const preview = ref<any>(null);
const applied = ref<any>(null);
const customMinutes = ref(30);
const freeDays = ref(5);
const pauseUntil = ref('');
const undoAvailable = ref(false);

const request = ref<any>(null);

async function previewAction(req: Record<string, unknown>) {
  busy.value = true;
  error.value = '';
  try {
    request.value = req;
    preview.value = await api.post('/api/rescue/preview', req);
    mode.value = 'preview';
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось рассчитать план';
  } finally {
    busy.value = false;
  }
}

async function apply() {
  busy.value = true;
  error.value = '';
  try {
    applied.value = await api.post('/api/rescue/apply', request.value);
    undoAvailable.value = true;
    mode.value = 'done';
    emit('applied');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось применить изменения';
  } finally {
    busy.value = false;
  }
}

async function undo() {
  busy.value = true;
  try {
    await api.post('/api/rescue/undo', {});
    undoAvailable.value = false;
    mode.value = 'choose';
    preview.value = null;
    applied.value = null;
    emit('applied');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось отменить';
  } finally {
    busy.value = false;
  }
}

const loadDelta = computed(() => {
  if (!preview.value) return 0;
  return preview.value.loadAfter.plannedMinutes - preview.value.loadBefore.plannedMinutes;
});
</script>

<template>
  <AppModal title="Не успеваю" subtitle="Быстро перестроить текущий план без накопления долгов" wide @close="emit('close')">
    <div v-if="mode === 'choose'" class="stack">
      <div class="grid grid-2">
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'minutes_left', minutes: 15 })">
          <div class="card-title">Осталось 15 минут</div>
          <div class="card-sub">Оставить только то, что успевается</div>
        </button>
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'minutes_left', minutes: 30 })">
          <div class="card-title">Осталось 30 минут</div>
          <div class="card-sub">Короткий блок дел на сегодня</div>
        </button>
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'minutes_left', minutes: 60 })">
          <div class="card-title">Осталось 60 минут</div>
          <div class="card-sub">Час на главное сегодня</div>
        </button>
        <div class="card card-tight">
          <div class="card-title">Своё время</div>
          <div class="row mt-8">
            <input v-model.number="customMinutes" type="number" min="5" max="720" class="input input-sm" style="width: 90px" aria-label="Минут осталось" />
            <button class="btn btn-sm btn-secondary" :disabled="busy" @click="previewAction({ action: 'minutes_left', minutes: customMinutes })">Рассчитать</button>
          </div>
        </div>
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'free_today' })">
          <div class="card-title">Освободить сегодняшний день</div>
          <div class="card-sub">Гибкие задачи переедут на следующие дни</div>
        </button>
        <div class="card card-tight">
          <div class="card-title">Освободить несколько дней</div>
          <div class="row mt-8">
            <input v-model.number="freeDays" type="number" min="1" max="30" class="input input-sm" style="width: 80px" aria-label="Количество дней" />
            <button class="btn btn-sm btn-secondary" :disabled="busy" @click="previewAction({ action: 'free_days', days: freeDays })">Освободить</button>
          </div>
        </div>
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'lighten_week' })">
          <div class="card-title">Облегчить текущую неделю</div>
          <div class="card-sub">Включить загруженный режим до конца недели</div>
        </button>
        <div class="card card-tight">
          <div class="card-title">Приостановить занятия</div>
          <div class="row mt-8">
            <input v-model="pauseUntil" type="date" class="input input-sm" style="flex: 1" aria-label="Дата возвращения" />
            <button class="btn btn-sm btn-secondary" :disabled="busy || !pauseUntil" @click="previewAction({ action: 'pause_regular', until: pauseUntil })">Пауза</button>
          </div>
        </div>
        <button class="card card-tight" style="text-align: left" :disabled="busy" @click="previewAction({ action: 'replan_week' })">
          <div class="card-title">Полностью перепланировать неделю</div>
          <div class="card-sub">Автоматически распределить оставшиеся задачи</div>
        </button>
      </div>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div v-if="undoAvailable" class="row-between">
        <span class="small muted">Последнее перепланирование можно отменить</span>
        <button class="btn btn-sm btn-secondary" :disabled="busy" @click="undo">Отменить последнее</button>
      </div>
    </div>

    <div v-else-if="mode === 'preview' && preview" class="stack">
      <div class="grid grid-3">
        <div class="card card-tight">
          <div class="metric-label">Останется сегодня</div>
          <div class="metric">{{ preview.keep.length }}</div>
        </div>
        <div class="card card-tight">
          <div class="metric-label">Будет перенесено</div>
          <div class="metric">{{ preview.move.length }}</div>
        </div>
        <div class="card card-tight">
          <div class="metric-label">Занятий пропущено</div>
          <div class="metric">{{ preview.skipSessions.length }}</div>
        </div>
      </div>
      <div class="card card-tight">
        <div class="card-title mb-8">Нагрузка на неделю</div>
        <div class="row-between small">
          <span class="secondary">Было: {{ fmtMinutes(preview.loadBefore.plannedMinutes) }} из {{ fmtMinutes(preview.loadBefore.capacityMinutes) }}</span>
          <span class="mono" :style="{ color: loadDelta <= 0 ? 'var(--accent)' : 'var(--warn)' }">
            {{ loadDelta > 0 ? '+' : '' }}{{ fmtMinutes(loadDelta) }}
          </span>
        </div>
        <div class="row-between small mt-4">
          <span class="secondary">Станет: {{ fmtMinutes(preview.loadAfter.plannedMinutes) }} из {{ fmtMinutes(preview.loadAfter.capacityMinutes) }}</span>
          <span class="muted">Резерв: {{ fmtMinutes(preview.loadAfter.reserveMinutes) }}</span>
        </div>
      </div>

      <div v-if="preview.keep.length" class="card card-tight">
        <div class="card-title mb-8">Останутся</div>
        <ul class="proposal-actions" style="margin: 0">
          <li v-for="k in preview.keep" :key="k.id">
            {{ k.title }} <span class="muted mono">{{ k.start ? `${k.start}${k.end ? `–${k.end}` : ''}` : '' }}</span>
          </li>
        </ul>
      </div>
      <div v-if="preview.move.length" class="card card-tight">
        <div class="card-title mb-8">Будут перенесены</div>
        <ul class="proposal-actions" style="margin: 0">
          <li v-for="m in preview.move" :key="m.id">
            {{ m.title }} <span class="muted mono">{{ m.from ? fmtDate(m.from) : 'без даты' }} → {{ m.to ? fmtDate(m.to) : 'очередь' }}</span>
          </li>
        </ul>
      </div>
      <div v-if="preview.skipSessions.length" class="card card-tight">
        <div class="card-title mb-8">Занятия, которые будут пропущены</div>
        <ul class="proposal-actions" style="margin: 0">
          <li v-for="s in preview.skipSessions" :key="s.id">{{ s.title }} <span class="muted mono">{{ fmtDate(s.date) }}</span></li>
        </ul>
      </div>
      <div v-if="preview.deadlines.length" class="card card-tight">
        <div class="card-title mb-8">Дедлайны требуют внимания</div>
        <ul class="proposal-actions" style="margin: 0">
          <li v-for="d in preview.deadlines" :key="d.id">
            {{ d.title }} <span class="muted mono">{{ deadlineLabel(d.deadline) }}</span> — {{ d.note }}
          </li>
        </ul>
      </div>
      <div v-if="preview.suggestions?.length" class="banner warn">
        <ul class="proposal-actions" style="margin: 0">
          <li v-for="s in preview.suggestions" :key="s">{{ s }}</li>
        </ul>
      </div>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div class="modal-actions">
        <button class="btn btn-ghost" :disabled="busy" @click="mode = 'choose'">Назад</button>
        <button class="btn" :disabled="busy" @click="apply">{{ busy ? 'Применение…' : 'Применить' }}</button>
      </div>
    </div>

    <div v-else-if="mode === 'done'" class="stack">
      <div class="banner green">
        <div>
          <div style="color: var(--text); font-weight: 500">План перестроен</div>
          <div class="small secondary mt-4">
            Перенесено задач: {{ applied?.move?.length ?? 0 }}, пропущено занятий: {{ applied?.skipSessions?.length ?? 0 }}
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-secondary" :disabled="busy" @click="undo">Отменить последнее</button>
        <button class="btn" @click="emit('close')">Готово</button>
      </div>
    </div>
  </AppModal>
</template>

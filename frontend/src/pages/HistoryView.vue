<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { History } from 'lucide-vue-next';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import EmptyState from '../components/EmptyState.vue';

const events = ref<any[]>([]);
const loading = ref(false);
const type = ref('');
const from = ref('');
const to = ref('');

const TYPES: Record<string, string> = {
  created: 'Создано',
  completed: 'Выполнено',
  uncompleted: 'Отмена выполнения',
  updated: 'Изменено',
  deferred: 'Отложено',
  returned: 'Возврат из отложенных',
  skipped: 'Пропущено',
  deleted: 'Удалено',
  session_done: 'Занятие выполнено',
  session_skipped: 'Занятие пропущено',
  rescue: 'Перепланирование',
  rescheduled: 'Перенос',
};

async function load() {
  loading.value = true;
  try {
    const params = new URLSearchParams();
    if (type.value) params.set('type', type.value);
    if (from.value) params.set('from', from.value);
    if (to.value) params.set('to', to.value);
    params.set('limit', '200');
    const data = await api.get<{ events: any[] }>(`/api/stats/history?${params.toString()}`);
    events.value = data.events;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch([type, from, to], load);

function label(t: string) {
  return TYPES[t] ?? t;
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>История</h1>
        <p class="lede">Изменения задач, выполнение занятий и перепланирования</p>
      </div>
      <div class="page-actions">
        <select v-model="type" class="select select-sm" style="width: auto" aria-label="Тип события">
          <option value="">Все события</option>
          <option v-for="(l, k) in TYPES" :key="k" :value="k">{{ l }}</option>
        </select>
        <input v-model="from" type="date" class="input input-sm" style="width: auto" aria-label="С даты" />
        <input v-model="to" type="date" class="input input-sm" style="width: auto" aria-label="По дату" />
      </div>
    </div>

    <div v-if="events.length" class="card card-list">
      <div v-for="e in events" :key="e.id" class="list-row">
        <div class="list-main">
          <div class="list-title">{{ e.summary || label(e.change_type) }}</div>
          <div class="list-meta">
            <span class="chip" style="height: 20px">{{ label(e.change_type) }}</span>
            <span v-if="e.task_title" class="mono">{{ e.task_title }}</span>
          </div>
        </div>
        <span class="mono small muted nowrap">{{ fmtDateTime(e.created_at) }}</span>
      </div>
    </div>
    <EmptyState v-else title="Событий пока нет" text="Здесь появится история изменений задач и занятий." :icon="History" />
  </div>
</template>

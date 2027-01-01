<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Clock3 } from 'lucide-vue-next';
import { useTasksStore, type Task } from '../stores/tasks';
import TaskItem from '../components/TaskItem.vue';
import TaskModal from '../components/TaskModal.vue';
import DeferSuggestionModal from '../components/DeferSuggestionModal.vue';
import EmptyState from '../components/EmptyState.vue';
import { fmtDateTime } from '../lib/format';

const store = useTasksStore();
const editTask = ref<Task | null>(null);
const suggestion = ref<any>(null);

onMounted(() => void store.load(true));

const deferred = computed(() =>
  store.deferred.sort((a, b) => (a.defer_until ?? '9999').localeCompare(b.defer_until ?? '9999')),
);

function askSuggestion(t: Task) {
  suggestion.value = { taskId: t.id, deferCount: t.defer_count, options: [] };
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Отложенные задачи</h1>
        <p class="lede">Автоматически вернутся в очередь в назначенное время. Плановая дата, дедлайн и дата возврата хранятся отдельно.</p>
      </div>
    </div>

    <div v-if="deferred.length" class="card card-list">
      <div v-for="t in deferred" :key="t.id" class="stack" style="gap: 0; border-bottom: 1px solid var(--line)">
        <div class="row-between" style="padding: 10px 16px 0; gap: 12px; flex-wrap: wrap">
          <span class="small muted">
            Вернётся: <span class="mono">{{ fmtDateTime(t.defer_until) }}</span>
            <template v-if="t.defer_count >= 3"> · перенесена {{ t.defer_count }} раз подряд</template>
          </span>
          <div class="row">
            <button v-if="t.defer_count >= 3" class="btn btn-sm btn-secondary" @click="askSuggestion(t)">Что с ней делать</button>
            <button class="btn btn-sm btn-secondary" @click="store.returnTask(t.id)">Вернуть в очередь</button>
          </div>
        </div>
        <TaskItem :task="t" @edit="editTask = $event" @changed="store.refresh()" @suggestion="suggestion = $event" />
      </div>
    </div>
    <EmptyState v-else title="Нет отложенных задач" text="Отложите задачу из списка — она вернётся без потери дедлайна." :icon="Clock3" />

    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="store.refresh()" />
    <DeferSuggestionModal v-if="suggestion" :suggestion="suggestion" @close="suggestion = null" @changed="store.refresh()" />
  </div>
</template>

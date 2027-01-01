<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Inbox, ArrowRight, Calendar, Lightbulb } from 'lucide-vue-next';
import { useTasksStore, type Task } from '../stores/tasks';
import { useIdeasStore } from '../stores/ideas';
import { useAppStore } from '../stores/app';
import QuickAdd from '../components/QuickAdd.vue';
import TaskModal from '../components/TaskModal.vue';
import EmptyState from '../components/EmptyState.vue';
import { todayISO, fmtMinutes } from '../lib/format';

const store = useTasksStore();
const ideas = useIdeasStore();
const app = useAppStore();
const editTask = ref<Task | null>(null);
const createOpen = ref(false);

onMounted(() => {
  void store.load(true);
  void ideas.load();
});

const inbox = computed(() => store.inbox.sort((a, b) => b.created_at.localeCompare(a.created_at)));
const today = computed(() => app.todayDate || todayISO());

async function toQueue(task: Task) {
  await store.update(task.id, { status: 'queued' });
  await app.refreshToday();
}
async function toToday(task: Task) {
  await store.update(task.id, { status: 'today', plannedDate: today.value });
  await app.refreshToday();
}
async function toIdea(task: Task) {
  await ideas.create({ title: task.title, description: task.description, category: task.category });
  await store.remove(task.id);
}
async function scheduleTomorrow(task: Task) {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await store.update(task.id, { status: 'scheduled', plannedDate: date });
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Входящие</h1>
        <p class="lede">Быстрый разбор: очередь, сегодня, завтра или банк идей. Ничего не теряется.</p>
      </div>
      <div class="page-actions">
        <button class="btn" @click="createOpen = true">Задача</button>
      </div>
    </div>

    <div class="stack">
      <div class="card card-tight">
        <QuickAdd placeholder="Записать мысль: название @категория ~30м" @added="store.refresh()" />
      </div>

      <div v-if="inbox.length" class="card card-list">
        <div class="list">
          <div v-for="t in inbox" :key="t.id" class="list-row" style="align-items: flex-start">
            <div class="list-main">
              <div class="list-title">{{ t.title }}</div>
              <div class="list-meta">
                <span v-if="t.category" class="mono">{{ t.category }}</span>
                <span class="mono">{{ fmtMinutes(t.estimated_minutes) }}</span>
                <span v-if="t.priority !== 'p2'" class="mono">{{ t.priority.toUpperCase() }}</span>
              </div>
              <p v-if="t.description" class="small secondary mt-4">{{ t.description }}</p>
            </div>
            <div class="list-actions wrap" style="flex-wrap: wrap; justify-content: flex-end">
              <button class="btn btn-sm btn-secondary" @click="toToday(t)"><Calendar :size="14" :stroke-width="1.5" /> Сегодня</button>
              <button class="btn btn-sm btn-secondary" @click="toQueue(t)"><ArrowRight :size="14" :stroke-width="1.5" /> В очередь</button>
              <button class="btn btn-sm btn-secondary" @click="scheduleTomorrow(t)">На завтра</button>
              <button class="btn btn-sm btn-ghost" title="В банк идей" @click="toIdea(t)"><Lightbulb :size="14" :stroke-width="1.5" /> Идея</button>
              <button class="btn btn-sm btn-ghost" @click="editTask = t">Изменить</button>
              <button class="btn btn-sm btn-ghost" style="color: #f3b4b7" @click="store.remove(t.id)">Удалить</button>
            </div>
          </div>
        </div>
      </div>
      <EmptyState v-else title="Входящие пусты" text="Сюда попадают быстро добавленные задачи до разбора." :icon="Inbox" />
    </div>

    <TaskModal v-if="createOpen" @close="createOpen = false" @saved="store.refresh()" />
    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="store.refresh()" />
  </div>
</template>

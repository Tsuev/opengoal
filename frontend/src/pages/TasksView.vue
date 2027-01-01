<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Plus, Search, Trash2, CheckCircle2, CalendarClock } from 'lucide-vue-next';
import { useTasksStore, type Task } from '../stores/tasks';
import { useGoalsStore } from '../stores/goals';
import TaskItem from '../components/TaskItem.vue';
import TaskModal from '../components/TaskModal.vue';
import QuickAdd from '../components/QuickAdd.vue';
import DeferSuggestionModal from '../components/DeferSuggestionModal.vue';
import EmptyState from '../components/EmptyState.vue';
import { STATUS_LABELS, TASK_TYPE_LABELS, PRIORITY_LABELS } from '../lib/format';

const store = useTasksStore();
const goalsStore = useGoalsStore();
const query = ref('');
const status = ref('active');
const category = ref('');
const priority = ref('');
const type = ref('');
const goalId = ref('');
const sort = ref('date');
const editTask = ref<Task | null>(null);
const createOpen = ref(false);
const selected = ref<Set<string>>(new Set());
const suggestion = ref<any>(null);
const bulkBusy = ref(false);

onMounted(() => {
  if (!store.loaded) void store.load(true);
  if (!goalsStore.loaded) void goalsStore.load();
});

watch([status, category, priority, type, goalId, sort, query], () => {
  selected.value = new Set();
});

const categories = computed(() => Array.from(new Set(store.tasks.map((t) => t.category).filter(Boolean))).sort());

const filtered = computed(() => {
  let list = [...store.tasks];
  if (status.value === 'active') list = list.filter((t) => !['done', 'cancelled'].includes(t.status));
  else if (status.value !== 'all') list = list.filter((t) => t.status === status.value);
  if (category.value) list = list.filter((t) => t.category === category.value);
  if (priority.value) list = list.filter((t) => t.priority === priority.value);
  if (type.value) list = list.filter((t) => t.type === type.value);
  if (goalId.value) list = list.filter((t) => t.goal_id === goalId.value);
  if (query.value.trim()) {
    const q = query.value.trim().toLowerCase();
    list = list.filter((t) => t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q));
  }
  const prio = (p: string) => ({ p0: 0, p1: 1, p2: 2, p3: 3 })[p] ?? 2;
  list.sort((a, b) => {
    if (sort.value === 'priority') return prio(a.priority) - prio(b.priority) || a.sort_order - b.sort_order;
    if (sort.value === 'deadline') return (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999');
    if (sort.value === 'created') return b.created_at.localeCompare(a.created_at);
    if (sort.value === 'title') return a.title.localeCompare(b.title, 'ru');
    return (a.planned_date ?? '9999').localeCompare(b.planned_date ?? '9999') || prio(a.priority) - prio(b.priority);
  });
  return list;
});

const allSelected = computed(() => filtered.value.length > 0 && filtered.value.every((t) => selected.value.has(t.id)));

function toggleSelect(id: string) {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function toggleAll() {
  if (allSelected.value) selected.value = new Set();
  else selected.value = new Set(filtered.value.map((t) => t.id));
}

async function runBulk(kind: string, payload?: Record<string, unknown>) {
  if (!selected.value.size) return;
  bulkBusy.value = true;
  try {
    await store.bulk(kind, Array.from(selected.value), payload);
    selected.value = new Set();
  } finally {
    bulkBusy.value = false;
  }
}

async function onChanged() {
  selected.value = new Set();
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Задачи</h1>
        <p class="lede">Все задачи с поиском, фильтрами, сортировкой и массовыми действиями</p>
      </div>
      <div class="page-actions">
        <button class="btn" @click="createOpen = true"><Plus :size="16" :stroke-width="1.5" /> Задача</button>
      </div>
    </div>

    <div class="stack">
      <div class="card card-tight">
        <QuickAdd @added="store.refresh()" />
      </div>

      <div class="card card-tight">
        <div class="row wrap" style="gap: 8px">
          <div class="row" style="flex: 1; min-width: 200px">
            <Search :size="16" :stroke-width="1.5" style="color: var(--text-3)" />
            <input v-model="query" class="input input-sm flex-1" placeholder="Поиск по названию и описанию" aria-label="Поиск задач" />
          </div>
          <select v-model="status" class="select select-sm" style="width: auto" aria-label="Статус">
            <option value="active">Активные</option>
            <option value="all">Все</option>
            <option v-for="(label, key) in STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
          <select v-model="category" class="select select-sm" style="width: auto" aria-label="Категория">
            <option value="">Все категории</option>
            <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
          </select>
          <select v-model="priority" class="select select-sm" style="width: auto" aria-label="Приоритет">
            <option value="">Любой приоритет</option>
            <option v-for="(label, key) in PRIORITY_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
          <select v-model="type" class="select select-sm" style="width: auto" aria-label="Тип">
            <option value="">Любой тип</option>
            <option v-for="(label, key) in TASK_TYPE_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
          <select v-model="goalId" class="select select-sm" style="width: auto" aria-label="Цель">
            <option value="">Любая цель</option>
            <option v-for="g in goalsStore.goals" :key="g.id" :value="g.id">{{ g.title }}</option>
          </select>
          <select v-model="sort" class="select select-sm" style="width: auto" aria-label="Сортировка">
            <option value="date">По плановой дате</option>
            <option value="priority">По приоритету</option>
            <option value="deadline">По дедлайну</option>
            <option value="created">По дате создания</option>
            <option value="title">По названию</option>
          </select>
        </div>
      </div>

      <div v-if="selected.size" class="banner" style="padding: 10px 14px">
        <span class="small">Выбрано: {{ selected.size }}</span>
        <div class="row wrap flex-1" style="justify-content: flex-end">
          <button class="btn btn-sm btn-secondary" :disabled="bulkBusy" @click="runBulk('complete')"><CheckCircle2 :size="14" :stroke-width="1.5" /> Выполнить</button>
          <button class="btn btn-sm btn-secondary" :disabled="bulkBusy" @click="runBulk('today')">На сегодня</button>
          <button class="btn btn-sm btn-secondary" :disabled="bulkBusy" @click="runBulk('queue')">В очередь</button>
          <button class="btn btn-sm btn-secondary" :disabled="bulkBusy" @click="runBulk('inbox')">Во входящие</button>
          <button class="btn btn-sm btn-secondary" :disabled="bulkBusy" @click="runBulk('defer', { option: { kind: 'tomorrow' } })"><CalendarClock :size="14" :stroke-width="1.5" /> На завтра</button>
          <button class="btn btn-sm btn-danger" :disabled="bulkBusy" @click="runBulk('delete')"><Trash2 :size="14" :stroke-width="1.5" /> Удалить</button>
        </div>
      </div>

      <div v-if="filtered.length" class="card card-list">
        <div class="list-row" style="padding: 8px 16px; border-bottom: 1px solid var(--line)">
          <input type="checkbox" :checked="allSelected" aria-label="Выбрать все" @change="toggleAll" />
          <span class="small muted">Выбрать все показанные · {{ filtered.length }}</span>
        </div>
        <div class="list">
          <TaskItem
            v-for="t in filtered"
            :key="t.id"
            :task="t"
            selectable
            :selected="selected.has(t.id)"
            @select="toggleSelect"
            @edit="editTask = $event"
            @changed="onChanged"
            @suggestion="suggestion = $event"
          />
        </div>
      </div>
      <EmptyState v-else title="Задач не найдено" text="Измените фильтры или добавьте задачу строкой быстрого ввода." :icon="Search" />
    </div>

    <TaskModal v-if="createOpen" @close="createOpen = false" @saved="store.refresh()" />
    <TaskModal v-if="editTask" :task="editTask" @close="editTask = null" @saved="onChanged" />
    <DeferSuggestionModal v-if="suggestion" :suggestion="suggestion" @close="suggestion = null" @changed="onChanged" />
  </div>
</template>

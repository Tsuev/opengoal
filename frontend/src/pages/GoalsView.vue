<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Plus, Target, ChevronDown, ChevronRight } from 'lucide-vue-next';
import { useGoalsStore, type Goal } from '../stores/goals';
import GoalModal from '../components/GoalModal.vue';
import AppModal from '../components/AppModal.vue';
import EmptyState from '../components/EmptyState.vue';
import { FORECAST_LABELS, GOAL_STATUS_LABELS, GOAL_TYPE_LABELS, fmtDate } from '../lib/format';

const store = useGoalsStore();
const createOpen = ref(false);
const editGoal = ref<Goal | null>(null);
const detail = ref<any>(null);
const detailOpen = ref(false);
const showArchived = ref(false);
const metricValue = ref<number | string>('');
const metricNote = ref('');
const newStage = ref('');
const stageDue = ref('');
const filterCategory = ref('');

onMounted(() => void store.load(true, showArchived.value));

const categories = computed(() => {
  const set = new Set(store.goals.map((g) => g.category || 'Без категории'));
  return Array.from(set);
});
const groups = computed(() => {
  const groupsMap = new Map<string, Goal[]>();
  for (const g of store.goals) {
    if (filterCategory.value && g.category !== filterCategory.value) continue;
    const key = g.category || 'Без категории';
    if (!groupsMap.has(key)) groupsMap.set(key, []);
    groupsMap.get(key)!.push(g);
  }
  return Array.from(groupsMap.entries());
});
const activeCount = computed(() => store.goals.filter((g) => g.status === 'active').length);
const avgProgress = computed(() => {
  const active = store.goals.filter((g) => g.status === 'active');
  if (!active.length) return 0;
  return Math.round(active.reduce((s, g) => s + (g.progress?.percent ?? 0), 0) / active.length);
});

async function reload(includeArchived = showArchived.value) {
  await store.load(true, includeArchived);
}

async function toggleArchived() {
  showArchived.value = !showArchived.value;
  await reload();
}

async function openDetail(goal: Goal) {
  try {
    detail.value = await store.detail(goal.id);
    detailOpen.value = true;
  } catch {
    detail.value = { ...goal, stages: [], metrics: [], tasks: [], subgoals: [] };
    detailOpen.value = true;
  }
}

async function refreshDetail() {
  if (!detail.value) return;
  detail.value = await store.detail(detail.value.id);
  await reload();
}

async function addMetric() {
  if (metricValue.value === '' || Number.isNaN(Number(metricValue.value))) return;
  await store.addMetric(detail.value.id, Number(metricValue.value), metricNote.value);
  metricValue.value = '';
  metricNote.value = '';
  await refreshDetail();
}

async function addStage() {
  if (!newStage.value.trim()) return;
  await store.addStage(detail.value.id, { title: newStage.value.trim(), dueDate: stageDue.value || null });
  newStage.value = '';
  stageDue.value = '';
  await refreshDetail();
}

async function setStageStatus(stage: any, status: string) {
  await store.updateStage(detail.value.id, stage.id, { status });
  await refreshDetail();
}

async function removeStage(stage: any) {
  await store.deleteStage(detail.value.id, stage.id);
  await refreshDetail();
}

async function setStatus(goal: Goal, status: string) {
  await store.update(goal.id, { status });
  await reload();
}

async function removeGoal(goal: Goal) {
  if (!confirm(`Удалить цель «${goal.title}»? История показателей также будет удалена.`)) return;
  await store.remove(goal.id);
  await reload();
}

function forecastChip(status: string) {
  if (status === 'on_track' || status === 'ahead') return 'chip-green';
  if (status === 'behind' || status === 'unreachable') return 'chip-warn';
  return '';
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Цели</h1>
        <p class="lede">Годовые цели, этапы и подцели · активных {{ activeCount }} · средний прогресс {{ avgProgress }}%</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary btn-sm" @click="toggleArchived">{{ showArchived ? 'Скрыть архив' : 'Показать архив' }}</button>
        <select v-model="filterCategory" class="select select-sm" aria-label="Категория">
          <option value="">Все категории</option>
          <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
        </select>
        <button class="btn" @click="createOpen = true"><Plus :size="16" :stroke-width="1.5" /> Цель</button>
      </div>
    </div>

    <div v-if="!store.goals.length && !store.loading" class="empty">
      <Target :size="24" :stroke-width="1.5" />
      <h3>Целей пока нет</h3>
      <p>Добавьте годовую цель или импортируйте набор на 2027 год на странице «Сегодня».</p>
      <button class="btn btn-sm" @click="createOpen = true">Добавить цель</button>
    </div>

    <div class="stack" style="gap: 28px">
      <section v-for="[category, goals] in groups" :key="category">
        <div class="row-between mb-16">
          <h2>{{ category }}</h2>
          <span class="mono small muted">{{ goals.length }}</span>
        </div>
        <div class="grid grid-2">
          <article v-for="g in goals" :key="g.id" class="card goal-card">
            <div class="row-between" style="align-items: flex-start">
              <div style="min-width: 0">
                <div class="goal-title">{{ g.title }}</div>
                <div class="goal-cat mt-4">{{ GOAL_TYPE_LABELS[g.type] ?? g.type }} · {{ GOAL_STATUS_LABELS[g.status] ?? g.status }}</div>
              </div>
              <button class="btn-icon" aria-label="Подробнее" @click="openDetail(g)"><ChevronRight :size="16" :stroke-width="1.5" /></button>
            </div>
            <p v-if="g.description" class="small secondary mt-8">{{ g.description }}</p>
            <div class="mt-16">
              <div class="progress-meta">
                <span>Прогресс</span>
                <span class="mono">{{ g.progress?.percent ?? 0 }}%</span>
              </div>
              <div class="progress mt-4"><span :style="{ width: Math.min(100, g.progress?.percent ?? 0) + '%' }" /></div>
            </div>
            <div class="goal-meta">
              <span v-if="g.target_value !== null" class="mono">
                {{ g.current_value ?? g.start_value ?? 0 }} / {{ g.target_value }} {{ g.unit }}
              </span>
              <span v-if="g.end_date">{{ fmtDate(g.end_date) }}</span>
              <span v-if="g.progress?.forecast" class="chip" :class="forecastChip(g.progress.forecast.status)">
                {{ FORECAST_LABELS[g.progress.forecast.status] ?? g.progress.forecast.status }}
                <template v-if="g.progress.forecast.forecastDate"> · {{ fmtDate(g.progress.forecast.forecastDate) }}</template>
              </span>
            </div>
            <div class="row mt-16 wrap" style="gap: 4px">
              <button class="btn btn-sm btn-ghost" @click="editGoal = g">Редактировать</button>
              <button v-if="g.status === 'active'" class="btn btn-sm btn-ghost" @click="setStatus(g, 'paused')">Пауза</button>
              <button v-if="g.status === 'paused'" class="btn btn-sm btn-ghost" @click="setStatus(g, 'active')">Возобновить</button>
              <button v-if="g.status !== 'completed'" class="btn btn-sm btn-ghost" @click="setStatus(g, 'completed')">Достигнута</button>
              <button v-if="g.status !== 'archived'" class="btn btn-sm btn-ghost" @click="setStatus(g, 'archived')">В архив</button>
              <button v-else class="btn btn-sm btn-ghost" @click="setStatus(g, 'active')">Вернуть</button>
              <button class="btn btn-sm btn-ghost" style="color: #f3b4b7" @click="removeGoal(g)">Удалить</button>
            </div>
          </article>
        </div>
      </section>
    </div>

    <GoalModal v-if="createOpen" @close="createOpen = false" @saved="reload()" />
    <GoalModal v-if="editGoal" :goal="editGoal" @close="editGoal = null" @saved="reload()" />

    <AppModal v-if="detailOpen && detail" :title="detail.title" :subtitle="`${detail.category || 'Без категории'} · ${GOAL_TYPE_LABELS[detail.type] ?? detail.type}`" wide @close="detailOpen = false">
      <div class="stack">
        <p v-if="detail.description" class="secondary">{{ detail.description }}</p>
        <div class="grid grid-3">
          <div class="card card-tight"><div class="metric-label">Прогресс</div><div class="metric">{{ detail.progress?.percent ?? 0 }}%</div></div>
          <div class="card card-tight"><div class="metric-label">Текущее / цель</div><div class="metric" style="font-size: 20px">{{ detail.current_value ?? '—' }} / {{ detail.target_value ?? '—' }} {{ detail.unit }}</div></div>
          <div class="card card-tight">
            <div class="metric-label">Прогноз</div>
            <div class="small mt-4">{{ FORECAST_LABELS[detail.progress?.forecast?.status] ?? '—' }}</div>
            <div class="small muted">{{ detail.progress?.forecast?.reason }}</div>
          </div>
        </div>

        <section v-if="detail.type === 'stages' || detail.stages?.length" class="card card-tight">
          <div class="card-title mb-8">Этапы</div>
          <div class="stage-list">
            <div v-for="s in detail.stages" :key="s.id" class="stage-item">
              <button class="task-check" :class="{ checked: s.status === 'done' }" :aria-label="s.status === 'done' ? 'Вернуть в работу' : 'Завершить этап'" @click="setStageStatus(s, s.status === 'done' ? 'active' : 'done')">
                <span v-if="s.status === 'done'" style="font-size: 11px">✓</span>
              </button>
              <span class="flex-1" :style="{ opacity: s.status === 'done' ? 0.6 : 1, textDecoration: s.status === 'done' ? 'line-through' : 'none' }">{{ s.title }}</span>
              <span v-if="s.due_date" class="mono small muted">{{ fmtDate(s.due_date) }}</span>
              <button class="btn-icon danger" aria-label="Удалить этап" @click="removeStage(s)">×</button>
            </div>
          </div>
          <div class="row mt-12">
            <input v-model="newStage" class="input input-sm flex-1" placeholder="Новый этап" @keyup.enter="addStage" />
            <input v-model="stageDue" type="date" class="input input-sm" style="width: 140px" aria-label="Срок этапа" />
            <button class="btn btn-sm btn-secondary" :disabled="!newStage.trim()" @click="addStage">Добавить</button>
          </div>
        </section>

        <section class="card card-tight">
          <div class="card-title mb-8">История показателя</div>
          <div class="row">
            <input v-model="metricValue" type="number" step="any" class="input input-sm flex-1" placeholder="Новое значение" />
            <input v-model="metricNote" class="input input-sm flex-1" placeholder="Комментарий" />
            <button class="btn btn-sm btn-secondary" :disabled="metricValue === ''" @click="addMetric">Записать</button>
          </div>
          <div v-if="detail.metrics?.length" class="list mt-12">
            <div v-for="m in detail.metrics.slice(0, 12)" :key="m.id" class="row-between" style="padding: 6px 0; border-bottom: 1px solid var(--line)">
              <span class="mono">{{ m.value }} {{ detail.unit }}</span>
              <span class="small muted">{{ m.note }} · {{ fmtDate(m.recorded_at) }}</span>
            </div>
          </div>
          <p v-else class="small muted mt-8">Записей пока нет. Для прогноза нужно минимум 3 измерения за 7+ дней.</p>
        </section>

        <section v-if="detail.tasks?.length" class="card card-tight">
          <div class="card-title mb-8">Связанные задачи ({{ detail.tasks.length }})</div>
          <div class="stack-sm">
            <div v-for="t in detail.tasks.slice(0, 8)" :key="t.id" class="row-between small">
              <span>{{ t.title }}</span>
              <span class="mono muted">{{ t.status }}</span>
            </div>
          </div>
        </section>

        <section v-if="detail.habits?.length" class="card card-tight">
          <div class="card-title mb-8">Связанные регулярные занятия</div>
          <div v-for="h in detail.habits" :key="h.id" class="row-between small">
            <span>{{ h.title }}</span>
            <span class="mono muted">{{ h.norm_count }} в {{ h.norm_type === 'monthly' ? 'месяц' : 'неделю' }} · {{ h.standard_minutes }} мин</span>
          </div>
        </section>

        <section v-if="detail.subgoals?.length" class="card card-tight">
          <div class="card-title mb-8">Подцели</div>
          <div v-for="sg in detail.subgoals" :key="sg.id" class="small">{{ sg.title }}</div>
        </section>
      </div>
    </AppModal>
  </div>
</template>

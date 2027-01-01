<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Plus, Repeat, Check, Play } from 'lucide-vue-next';
import { useRecurringStore, type RecurringTemplate } from '../stores/recurring';
import { useAppStore } from '../stores/app';
import RecurringModal from '../components/RecurringModal.vue';
import EmptyState from '../components/EmptyState.vue';
import { fmtDate, fmtMinutes, WEEKDAYS_SHORT } from '../lib/format';

const store = useRecurringStore();
const app = useAppStore();
const createOpen = ref(false);
const editTpl = ref<RecurringTemplate | null>(null);
const expanded = ref<string | null>(null);
const pauseDate = ref('');
const pausingId = ref<string | null>(null);

onMounted(() => {
  void store.load(true);
  if (!app.loaded) void app.load();
});

const NORM_TYPE_LABELS: Record<string, string> = {
  weekly: 'в неделю',
  monthly: 'в месяц',
  daily: 'ежедневно',
  weekdays: 'по дням недели',
  interval: 'через интервал',
};

function periodLabel(tpl: RecurringTemplate) {
  const p = tpl.currentPeriod;
  if (!p) return '—';
  return `${fmtDate(p.period_start)} — ${fmtDate(p.period_end)}`;
}

async function complete(sessionId: string, minutes?: number) {
  await store.completeSession(sessionId, minutes);
  await app.refreshToday();
}

async function skip(sessionId: string) {
  await store.skipSession(sessionId);
}

async function startPause(tpl: RecurringTemplate) {
  pausingId.value = tpl.id;
  pauseDate.value = tpl.paused_until ?? '';
}

async function confirmPause() {
  if (!pausingId.value || !pauseDate.value) return;
  await store.pause(pausingId.value, pauseDate.value);
  pausingId.value = null;
  pauseDate.value = '';
}

async function resume(id: string) {
  await store.resume(id);
}

async function remove(tpl: RecurringTemplate) {
  if (!confirm(`Удалить регулярное занятие «${tpl.title}»? История периодов сохранится в статистике.`)) return;
  await store.remove(tpl.id);
}

const totalNorm = computed(() => store.templates.reduce((s, t) => s + (t.currentPeriod?.norm_count ?? 0), 0));
const totalDone = computed(() => store.templates.reduce((s, t) => s + t.doneCount, 0));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Регулярные занятия</h1>
        <p class="lede">Недельные нормы вместо жёстких ежедневных обязательств · выполнено {{ totalDone }} из {{ totalNorm }} за текущий период</p>
      </div>
      <div class="page-actions">
        <button class="btn" @click="createOpen = true"><Plus :size="16" :stroke-width="1.5" /> Занятие</button>
      </div>
    </div>

    <div v-if="!store.templates.length && !store.loading" class="empty">
      <Repeat :size="24" :stroke-width="1.5" />
      <h3>Регулярных занятий пока нет</h3>
      <p>Задайте норму на неделю или месяц — приложение само распределит занятия по свободным дням.</p>
      <button class="btn btn-sm" @click="createOpen = true">Добавить занятие</button>
    </div>

    <div class="grid grid-2">
      <article v-for="tpl in store.templates" :key="tpl.id" class="card">
        <div class="row-between" style="align-items: flex-start">
          <div>
            <div class="row">
              <h2>{{ tpl.title }}</h2>
              <span v-if="tpl.paused_until" class="chip chip-warn">Пауза до {{ fmtDate(tpl.paused_until) }}</span>
              <span v-if="tpl.mandatory" class="chip">Обязательное</span>
            </div>
            <div class="card-sub mt-4">
              {{ tpl.category || 'Без категории' }} · норма {{ tpl.currentPeriod?.norm_count ?? tpl.norm_count }} {{ NORM_TYPE_LABELS[tpl.norm_type] ?? tpl.norm_type }}
              · {{ fmtMinutes(tpl.standard_minutes) }}
            </div>
          </div>
          <span class="mono muted">{{ tpl.doneCount }}/{{ tpl.currentPeriod?.norm_count ?? tpl.norm_count }}</span>
        </div>

        <div class="mt-12">
          <div class="progress-meta">
            <span>{{ periodLabel(tpl) }}</span>
            <span>{{ tpl.currentPeriod?.target_minutes ? fmtMinutes(tpl.currentPeriod.target_minutes) : '' }}</span>
          </div>
          <div class="progress mt-4">
            <span :style="{ width: Math.min(100, (tpl.doneCount / Math.max(1, tpl.currentPeriod?.norm_count ?? tpl.norm_count)) * 100) + '%', background: tpl.paused_until ? 'var(--text-3)' : undefined }" />
          </div>
        </div>

        <div class="list mt-12" style="border: 1px solid var(--line); border-radius: 10px; overflow: hidden">
          <div v-if="!tpl.sessions.length" class="small muted" style="padding: 12px 14px">На текущий период занятий нет (пауза или норма 0).</div>
          <div v-for="s in tpl.sessions" :key="s.id" class="session-row" style="padding: 10px 14px">
            <button
              class="task-check"
              :class="{ checked: s.status === 'done' }"
              :aria-label="s.status === 'done' ? 'Отменить занятие' : 'Отметить занятие'"
              @click="s.status === 'done' ? store.uncompleteSession(s.id) : complete(s.id)"
            >
              <Check v-if="s.status === 'done'" :size="12" :stroke-width="2.5" />
            </button>
            <div class="flex-1">
              <div class="list-title" :class="{ done: s.status === 'done' }">{{ fmtDate(s.planned_date) }}</div>
              <div class="list-meta mono">
                <span>{{ s.planned_start }}–{{ s.planned_end }}</span>
                <span v-if="s.status === 'done'">выполнено {{ s.actual_minutes }} мин</span>
                <span v-if="s.status === 'skipped'" style="color: var(--warn)">пропущено</span>
                <span v-if="s.status === 'missed'" style="color: var(--text-3)">не выполнено</span>
              </div>
            </div>
            <button v-if="s.status === 'planned'" class="btn btn-sm btn-ghost" @click="skip(s.id)">Пропустить</button>
          </div>
        </div>

        <div v-if="tpl.history.filter((h) => h.done !== undefined).length > 1" class="row mt-12 wrap" style="gap: 12px">
          <template v-for="h in tpl.history.slice(0, 8)" :key="h.id">
            <span class="mono small muted" :title="`${h.period_start}: ${h.done}/${h.norm_count}`">
              {{ h.done }}/{{ h.norm_count }}
            </span>
          </template>
        </div>

        <div class="row mt-16 wrap" style="gap: 4px">
          <button class="btn btn-sm btn-ghost" @click="editTpl = tpl">Редактировать</button>
          <button v-if="!tpl.paused_until" class="btn btn-sm btn-ghost" @click="startPause(tpl)">Пауза</button>
          <button v-else class="btn btn-sm btn-ghost" @click="resume(tpl.id)">Возобновить</button>
          <button class="btn btn-sm btn-ghost" style="color: #f3b4b7" @click="remove(tpl)">Удалить</button>
          <button class="btn btn-sm btn-ghost" style="margin-left: auto" @click="expanded = expanded === tpl.id ? null : tpl.id">
            {{ expanded === tpl.id ? 'Скрыть историю' : 'История периодов' }}
          </button>
        </div>

        <div v-if="pausingId === tpl.id" class="row mt-12">
          <input v-model="pauseDate" type="date" class="input input-sm" style="flex: 1" aria-label="Пауза до даты" />
          <button class="btn btn-sm btn-secondary" :disabled="!pauseDate" @click="confirmPause">Приостановить</button>
          <button class="btn btn-sm btn-ghost" @click="pausingId = null">Отмена</button>
        </div>

        <div v-if="expanded === tpl.id" class="mt-12">
          <div class="small muted mb-8">Последние периоды — выполнено из нормы</div>
          <div class="stack-sm">
            <div v-for="h in tpl.history" :key="h.id" class="row-between small">
              <span class="mono">{{ fmtDate(h.period_start) }} — {{ fmtDate(h.period_end) }}</span>
              <span class="mono">{{ h.done }} / {{ h.norm_count }} {{ h.mode_id ? `· ${h.mode_id}` : '' }}</span>
            </div>
          </div>
        </div>
      </article>
    </div>

    <RecurringModal v-if="createOpen" @close="createOpen = false" @saved="app.refreshToday()" />
    <RecurringModal v-if="editTpl" :template="editTpl" @close="editTpl = null" @saved="app.refreshToday()" />
  </div>
</template>

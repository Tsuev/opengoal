<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useAppStore } from '../stores/app';
import { api } from '../lib/api';
import { fmtDate, fmtMinutes, fmtDateShort, FORECAST_LABELS, todayISO, addDays, startOfWeek } from '../lib/format';

const app = useAppStore();
const period = ref<'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom'>('week');
const from = ref(todayISO());
const to = ref(todayISO());
const stats = ref<any>(null);
const calendar = ref<any[]>([]);
const weeklyCheck = ref<any>(null);
const loading = ref(false);
const error = ref('');
const calendarYear = ref(new Date().getFullYear());

function rangeFor(p: typeof period.value) {
  const today = app.todayDate || todayISO();
  const d = new Date(today + 'T00:00:00');
  if (p === 'day') return { from: today, to: today };
  if (p === 'week') return { from: startOfWeek(today), to: addDays(startOfWeek(today), 6) };
  if (p === 'month') {
    const first = `${today.slice(0, 7)}-01`;
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return { from: first, to: `${today.slice(0, 7)}-${String(last).padStart(2, '0')}` };
  }
  if (p === 'quarter') {
    const q = Math.floor(d.getMonth() / 3);
    const startM = q * 3;
    const first = new Date(d.getFullYear(), startM, 1);
    const last = new Date(d.getFullYear(), startM + 3, 0);
    const fmt = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    return { from: fmt(first), to: fmt(last) };
  }
  if (p === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  return { from: from.value, to: to.value };
}

async function loadStats() {
  loading.value = true;
  error.value = '';
  try {
    if (period.value !== 'custom') {
      const r = rangeFor(period.value);
      from.value = r.from;
      to.value = r.to;
    }
    stats.value = await api.get(`/api/stats?from=${from.value}&to=${to.value}`);
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось загрузить статистику';
  } finally {
    loading.value = false;
  }
}

async function loadExtras() {
  try {
    const [cal, check] = await Promise.all([
      api.get<any>(`/api/stats/calendar?year=${calendarYear.value}`),
      api.get<any>('/api/stats/weekly-check'),
    ]);
    calendar.value = cal.days ?? [];
    weeklyCheck.value = check;
  } catch {
    /* ignore */
  }
}

onMounted(() => {
  void loadStats();
  void loadExtras();
});

watch(period, () => void loadStats());
watch(calendarYear, () => void loadExtras());

function setPeriod(p: typeof period.value) {
  period.value = p;
}

const chart = computed(() => {
  const daily = stats.value?.daily ?? [];
  if (!daily.length) return { points: [], max: 1, width: 600, height: 170, step: 0, lines: { planned: '', done: '' } };
  const max = Math.max(1, ...daily.map((d: any) => Math.max(d.plannedTasks + d.plannedSessions, d.doneTasks + d.doneSessions)));
  const width = 640;
  const height = 160;
  const step = daily.length > 1 ? width / (daily.length - 1) : 0;
  const lines = {
    planned: daily.map((d: any, i: number) => `${(i * step).toFixed(1)},${(height - ((d.plannedTasks + d.plannedSessions) / max) * (height - 20) - 10).toFixed(1)}`).join(' '),
    done: daily.map((d: any, i: number) => `${(i * step).toFixed(1)},${(height - ((d.doneTasks + d.doneSessions) / max) * (height - 20) - 10).toFixed(1)}`).join(' '),
  };
  return { points: daily, max, width, height, step, lines };
});

const heatmapCells = computed(() => {
  if (!calendar.value.length) return [];
  const first = new Date(calendar.value[0].date + 'T00:00:00');
  const offset = (first.getDay() + 6) % 7;
  const cells: Array<{ date: string; level: number; done: number } | null> = Array(offset).fill(null);
  for (const d of calendar.value) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  // CSS grid flows by column (7 rows), so reorder columns*7 naturally already by week Mon..Sun
  return cells;
});

const maxCat = computed(() => Math.max(1, ...(stats.value?.byCategory ?? []).map((c: any) => Math.max(c.plannedMinutes, c.actualMinutes))));
const calendarYears = computed(() => {
  const y = Number(todayISO().slice(0, 4));
  return [y - 1, y, y + 1];
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Статистика</h1>
        <p class="lede">План и факт, пропуски, переносы, динамика целей и стабильность привычек</p>
      </div>
      <div class="page-actions">
        <div class="segmented">
          <button v-for="p in (['day', 'week', 'month', 'quarter', 'year', 'custom'] as const)" :key="p" :class="{ active: period === p }" @click="setPeriod(p)">
            {{ { day: 'День', week: 'Неделя', month: 'Месяц', quarter: 'Квартал', year: 'Год', custom: 'Период' }[p] }}
          </button>
        </div>
      </div>
    </div>

    <div class="stack">
      <div v-if="period === 'custom'" class="card card-tight row wrap">
        <label class="small secondary" for="stats-from">С</label>
        <input id="stats-from" v-model="from" type="date" class="input input-sm" style="width: auto" />
        <label class="small secondary" for="stats-to">по</label>
        <input id="stats-to" v-model="to" type="date" class="input input-sm" style="width: auto" />
        <button class="btn btn-sm" @click="loadStats">Показать</button>
      </div>

      <div v-if="weeklyCheck?.triggered" class="banner warn">
        <div class="flex-1">
          <div style="color: var(--text); font-weight: 500">Стоит пересмотреть недельные нормы</div>
          <p class="small secondary mt-4">{{ weeklyCheck.message }}</p>
        </div>
      </div>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div v-if="loading" class="page-loader"><span class="spinner" /> Расчёт…</div>

      <template v-if="stats && !loading">
        <div class="stat-row">
          <div class="card card-tight">
            <div class="metric-label">Выполнение плана</div>
            <div class="metric">{{ stats.planCompletionPercent === null ? '—' : `${stats.planCompletionPercent}%` }}</div>
            <div class="metric-note">Задач и занятий: {{ stats.planDoneTasks + stats.planSessionsDone }} из {{ stats.tasksPlanned + stats.sessionsPlanned }}</div>
          </div>
          <div class="card card-tight">
            <div class="metric-label">Выполнено задач</div>
            <div class="metric">{{ stats.tasksCompleted }}</div>
            <div class="metric-note">С отметкой о выполнении за период</div>
          </div>
          <div class="card card-tight">
            <div class="metric-label">Переносов</div>
            <div class="metric">{{ stats.deferredCount }}</div>
            <div class="metric-note">Отложено и возвращено в план</div>
          </div>
          <div class="card card-tight">
            <div class="metric-label">Пропущено занятий</div>
            <div class="metric">{{ stats.missedSessions + stats.skippedSessions }}</div>
            <div class="metric-note">{{ stats.missedSessions }} неявка · {{ stats.skippedSessions }} пропуск</div>
          </div>
        </div>

        <div class="gap-grid grid" style="grid-template-columns: minmax(0, 1.7fr) minmax(280px, 1fr); align-items: start">
          <section class="card">
            <div class="card-head">
              <div>
                <div class="card-title">Динамика выполнения</div>
                <div class="card-sub">{{ fmtDate(from) }} — {{ fmtDate(to) }} · запланировано и выполнено</div>
              </div>
              <div class="row small muted">
                <span class="row" style="gap: 4px"><span class="dot" style="background: var(--text-3)" /> план</span>
                <span class="row" style="gap: 4px"><span class="dot green" /> выполнено</span>
              </div>
            </div>
            <div v-if="chart.points.length" style="overflow-x: auto">
              <svg :viewBox="`0 0 ${chart.width} ${chart.height + 24}`" style="width: 100%; min-width: 420px; display: block" role="img" aria-label="График плановых и выполненных дел">
                <line v-for="i in 4" :key="i" :x1="0" :x2="chart.width" :y1="10 + ((chart.height - 20) * (i - 1)) / 3" :y2="10 + ((chart.height - 20) * (i - 1)) / 3" stroke="rgba(255,255,255,.06)" stroke-width="1" />
                <polyline v-if="chart.points.length > 1" :points="chart.lines.planned" fill="none" stroke="var(--text-3)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
                <polyline v-if="chart.points.length > 1" :points="chart.lines.done" fill="none" stroke="#4cc38a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
                <circle
                  v-for="(d, i) in chart.points"
                  :key="d.date"
                  :cx="chart.points.length > 1 ? i * chart.step : chart.width / 2"
                  :cy="chart.height - ((d.doneTasks + d.doneSessions) / chart.max) * (chart.height - 20) - 10"
                  r="2.5"
                  fill="#4cc38a"
                />
                <text
                  v-for="(d, i) in chart.points"
                  :key="'t' + d.date"
                  :x="chart.points.length > 1 ? i * chart.step : chart.width / 2"
                  :y="chart.height + 16"
                  font-family="Geist Mono, monospace"
                  font-size="9"
                  fill="#7f7f86"
                  text-anchor="middle"
                >
                  <template v-if="chart.points.length <= 14 || i % Math.ceil(chart.points.length / 8) === 0">{{ fmtDateShort(d.date) }}</template>
                </text>
              </svg>
            </div>
            <div v-else class="small muted">Нет данных за период</div>
          </section>

          <section class="card">
            <div class="card-head">
              <div class="card-title">Время по направлениям</div>
              <span class="card-sub mono">{{ fmtMinutes(stats.plannedMinutes) }} / {{ fmtMinutes(stats.actualMinutes) }}</span>
            </div>
            <div class="small muted mb-8">План · факт</div>
            <div v-if="stats.byCategory.length" class="stack-sm">
              <div v-for="c in stats.byCategory" :key="c.category" class="bar-row">
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap" :title="c.category">{{ c.category }}</span>
                <div class="bar-track">
                  <div class="bar-fill" :style="{ width: (c.plannedMinutes / maxCat) * 100 + '%' }" :title="`План: ${fmtMinutes(c.plannedMinutes)}`" />
                </div>
                <span class="mono small text-right">{{ fmtMinutes(c.actualMinutes) }}</span>
              </div>
            </div>
            <div v-else class="small muted">Нет данных</div>
          </section>
        </div>

        <section class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Календарь активности</div>
              <div class="card-sub">{{ calendarYear }} · чем насыщеннее, тем больше выполнено дел</div>
            </div>
            <select v-model.number="calendarYear" class="select select-sm" style="width: auto" aria-label="Год">
              <option v-for="y in calendarYears" :key="y" :value="y">{{ y }}</option>
            </select>
          </div>
          <div class="heatmap">
            <template v-for="(c, i) in heatmapCells" :key="i">
              <div v-if="c" class="heat-cell" :class="'l' + c.level" :title="`${fmtDate(c.date)}: ${c.done} выполнено`" />
              <div v-else class="heat-cell" style="background: transparent" />
            </template>
          </div>
          <div class="row small muted mt-8" style="justify-content: flex-end; gap: 4px">
            <span>меньше</span>
            <span class="heat-cell" /><span class="heat-cell l1" /><span class="heat-cell l2" /><span class="heat-cell l3" /><span class="heat-cell l4" />
            <span>больше</span>
          </div>
        </section>

        <div class="grid grid-2">
          <section class="card">
            <div class="card-head"><div class="card-title">Прогресс целей и прогноз</div></div>
            <div class="stack-sm">
              <div v-for="g in stats.goals.filter((x: any) => x.status === 'active').slice(0, 10)" :key="g.id" class="progress-row">
                <div class="progress-meta">
                  <span>{{ g.title }}</span>
                  <span class="mono">{{ g.percent }}% · {{ FORECAST_LABELS[g.forecast?.status] ?? g.forecast?.status }}</span>
                </div>
                <div class="progress"><span :style="{ width: Math.min(100, g.percent) + '%' }" /></div>
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-head"><div class="card-title">Стабильность привычек</div></div>
            <div v-if="stats.habitStability.length" class="stack-sm">
              <div v-for="h in stats.habitStability" :key="h.templateId" class="progress-row">
                <div class="progress-meta">
                  <span>{{ h.title }}</span>
                  <span class="mono">{{ h.done }}/{{ h.norm }} · {{ h.rate }}%</span>
                </div>
                <div class="progress" :class="{ warn: h.rate < 70 }"><span :style="{ width: Math.min(100, h.rate) + '%' }" /></div>
              </div>
            </div>
            <div v-else class="small muted">Нет регулярных занятий</div>
          </section>

          <section class="card">
            <div class="card-head"><div class="card-title">Наиболее продуктивные дни</div></div>
            <div class="stack-sm">
              <div v-for="d in stats.productiveDays" :key="d.weekday" class="bar-row" style="grid-template-columns: 40px minmax(0, 1fr) 80px">
                <span class="mono">{{ d.label }}</span>
                <div class="bar-track"><div class="bar-fill neutral" :style="{ width: (d.completed / Math.max(1, ...stats.productiveDays.map((x: any) => x.completed))) * 100 + '%' }" /></div>
                <span class="mono small text-right">{{ d.completed }} · {{ fmtMinutes(d.minutes) }}</span>
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-head"><div class="card-title">Часто откладываемые задачи</div></div>
            <div v-if="stats.frequentlyDeferred.length" class="stack-sm">
              <div v-for="t in stats.frequentlyDeferred" :key="t.id" class="row-between small">
                <span style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ t.title }}</span>
                <span class="mono muted">{{ t.deferCount }}×</span>
              </div>
            </div>
            <div v-else class="small muted">Нет задач с переносами</div>
          </section>
        </div>

        <section class="card">
          <div class="card-head"><div class="card-title">История режимов нагрузки</div></div>
          <div v-if="stats.modes.length" class="list">
            <div v-for="m in stats.modes" :key="m.id" class="row-between" style="padding: 8px 0; border-bottom: 1px solid var(--line)">
              <span>{{ m.mode_name }} <span class="muted small">· {{ m.reason }}</span></span>
              <span class="mono small muted">{{ fmtDate(m.started_at) }} — {{ m.ended_at ? fmtDate(m.ended_at) : 'сейчас' }}</span>
            </div>
          </div>
          <div v-else class="small muted">Переключений режимов не было</div>
        </section>
      </template>
    </div>
  </div>
</template>

import type Database from 'better-sqlite3';
import { nowISO } from './dates.js';

export interface GoalRow {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: string;
  type: string;
  start_value: number | null;
  current_value: number | null;
  target_value: number | null;
  unit: string;
  start_date: string | null;
  end_date: string | null;
  status: string;
  parent_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  deleted_at: string | null;
}

export function getGoal(sqlite: Database.Database, id: string): GoalRow | undefined {
  return sqlite.prepare('SELECT * FROM goals WHERE id = ? AND deleted_at IS NULL').get(id) as GoalRow | undefined;
}

export function listGoals(sqlite: Database.Database, includeArchived = false): GoalRow[] {
  const where = includeArchived
    ? 'deleted_at IS NULL'
    : "deleted_at IS NULL AND status != 'archived'";
  return sqlite.prepare(`SELECT * FROM goals WHERE ${where} ORDER BY category, sort_order, created_at`).all() as GoalRow[];
}

export function goalProgress(sqlite: Database.Database, goal: GoalRow) {
  const stages = sqlite
    .prepare('SELECT * FROM goal_stages WHERE goal_id = ? ORDER BY sort_order, created_at')
    .all(goal.id) as Array<{ status: string }>;
  const metrics = sqlite
    .prepare('SELECT * FROM goal_metrics WHERE goal_id = ? ORDER BY recorded_at')
    .all(goal.id) as Array<{ value: number; recorded_at: string }>;

  let percent: number | null = null;
  const start = goal.start_value ?? 0;
  const current = goal.current_value ?? start;
  const target = goal.target_value;

  if (goal.type === 'stages' || goal.type === 'qualitative') {
    if (stages.length > 0) {
      const done = stages.filter((s) => s.status === 'done').length;
      percent = (done / stages.length) * 100;
    } else if (goal.status === 'completed') {
      percent = 100;
    } else if (goal.current_value !== null && target !== null && target !== 0) {
      percent = (current / target) * 100;
    }
  } else if (goal.type === 'increase' && target !== null) {
    const denom = target - start;
    percent = denom === 0 ? 100 : ((current - start) / denom) * 100;
  } else if (goal.type === 'decrease' && target !== null) {
    const denom = start - target;
    percent = denom === 0 ? 100 : ((start - current) / denom) * 100;
  } else if (goal.type === 'accumulate' && target !== null && target > 0) {
    percent = (current / target) * 100;
  } else if (goal.type === 'maintain') {
    // Maintain: progress measured by elapsed holding time relative to end date when value is in range.
    if (goal.start_date && goal.end_date) {
      const startMs = new Date(goal.start_date).getTime();
      const endMs = new Date(goal.end_date).getTime();
      const now = Date.now();
      percent = Math.max(0, Math.min(100, ((now - startMs) / Math.max(1, endMs - startMs)) * 100));
      if (target !== null && Math.abs(current - target) > 0) {
        // still measured by time held; deviation reported in forecast
      }
    } else if (goal.status === 'completed') {
      percent = 100;
    }
  }
  if (percent === null) percent = 0;
  percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));

  const forecast = forecastGoal(goal, metrics);
  return {
    percent,
    stagesTotal: stages.length,
    stagesDone: stages.filter((s) => s.status === 'done').length,
    metricsCount: metrics.length,
    latestMetric: metrics.length ? metrics[metrics.length - 1] : null,
    forecast,
  };
}

export function forecastGoal(goal: GoalRow, metrics: Array<{ value: number; recorded_at: string }>) {
  if (goal.status !== 'active') return { status: 'inactive', forecastDate: null, reason: 'Цель не активна' };
  if (goal.type === 'qualitative' || goal.type === 'stages') {
    const stages = goalProgressStages(goal.id, metrics);
    void stages;
    return { status: 'insufficient_data', forecastDate: null, reason: 'Прогноз по этапам не рассчитывается линейно' };
  }
  if (goal.type === 'maintain') {
    const target = goal.target_value;
    if (target === null) return { status: 'insufficient_data', forecastDate: null, reason: 'Не задано целевое значение' };
    // Need at least 3 weekly checks within tolerance to confirm holding.
    if (metrics.length < 3) return { status: 'insufficient_data', forecastDate: null, reason: 'Мало точек для прогноза' };
    const tol = Math.max(0.5, Math.abs(target) * 0.02);
    const inRange = metrics.every((m) => Math.abs(m.value - target) <= tol);
    return {
      status: inRange ? 'on_track' : 'behind',
      forecastDate: goal.end_date ?? null,
      reason: inRange ? 'Показатель удерживается в пределах цели' : 'Показатель выходит за пределы удержания',
    };
  }
  if (goal.target_value === null) {
    return { status: 'insufficient_data', forecastDate: null, reason: 'Не задано целевое значение' };
  }
  if (metrics.length < 3) {
    return { status: 'insufficient_data', forecastDate: null, reason: 'Нужно минимум 3 измерения' };
  }
  const first = metrics[0];
  const last = metrics[metrics.length - 1];
  const spanDays = (new Date(last.recorded_at).getTime() - new Date(first.recorded_at).getTime()) / 86400000;
  if (spanDays < 7) {
    return { status: 'insufficient_data', forecastDate: null, reason: 'Нужно минимум 7 дней наблюдений' };
  }
  // least squares slope per day
  const t0 = new Date(first.recorded_at).getTime();
  const xs = metrics.map((m) => (new Date(m.recorded_at).getTime() - t0) / 86400000);
  const ys = metrics.map((m) => m.value);
  const n = xs.length;
  const sumX = xs.reduce((a, b) => a + b, 0);
  const sumY = ys.reduce((a, b) => a + b, 0);
  const sumXY = xs.reduce((a, x, i) => a + x * ys[i], 0);
  const sumXX = xs.reduce((a, x) => a + x * x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-9) {
    return { status: 'insufficient_data', forecastDate: null, reason: 'Недостаточно разброса данных' };
  }
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const target = goal.target_value;
  const currentX = (Date.now() - t0) / 86400000;
  const need = target - (intercept + slope * currentX);
  let forecastDate: string | null = null;
  let status: 'on_track' | 'behind' | 'ahead' | 'unreachable' = 'on_track';
  const increasing = goal.type === 'increase' || goal.type === 'accumulate';
  const movingRightWay = increasing ? slope > 0 : slope < 0;
  if (!movingRightWay) {
    status = 'unreachable';
  } else {
    const daysNeeded = need / slope;
    if (daysNeeded <= 0) {
      forecastDate = new Date().toISOString().slice(0, 10);
      status = 'on_track';
    } else if (daysNeeded > 3650) {
      status = 'unreachable';
    } else {
      const forecast = new Date(Date.now() + daysNeeded * 86400000);
      forecastDate = forecast.toISOString().slice(0, 10);
      if (goal.end_date) {
        status = forecastDate <= goal.end_date ? 'on_track' : 'behind';
      }
    }
  }
  return {
    status,
    forecastDate,
    ratePerWeek: Math.round(slope * 7 * 100) / 100,
    reason:
      status === 'unreachable'
        ? 'Фактическая динамика не ведёт к цели'
        : status === 'behind'
          ? 'При текущем темпе цель достигнута позже срока'
          : 'Темп соответствует сроку',
  };
}

function goalProgressStages(_id: string, _metrics: unknown) {
  return [];
}

export function computeGoalWithRelations(sqlite: Database.Database, goal: GoalRow) {
  const stages = sqlite
    .prepare('SELECT * FROM goal_stages WHERE goal_id = ? ORDER BY sort_order, created_at')
    .all(goal.id);
  const subgoals = sqlite
    .prepare("SELECT * FROM goals WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order")
    .all(goal.id);
  const tasks = sqlite
    .prepare("SELECT id, title, status, planned_date, estimated_minutes, actual_minutes FROM tasks WHERE goal_id = ? AND deleted_at IS NULL ORDER BY created_at DESC")
    .all(goal.id);
  const metrics = sqlite
    .prepare('SELECT * FROM goal_metrics WHERE goal_id = ? ORDER BY recorded_at DESC LIMIT 100')
    .all(goal.id);
  const habits = sqlite
    .prepare('SELECT id, title, norm_type, norm_count, standard_minutes, paused_until FROM recurring_templates WHERE goal_id = ? AND archived_at IS NULL ORDER BY created_at')
    .all(goal.id);
  const progress = goalProgress(sqlite, goal);
  return { ...goal, stages, subgoals, tasks, metrics, habits, progress };
}

export function recordGoalMetric(
  sqlite: Database.Database,
  goalId: string,
  value: number,
  note = '',
  recordedAt: string = nowISO(),
) {
  const goal = getGoal(sqlite, goalId);
  if (!goal) throw new Error('NOT_FOUND');
  const id = crypto.randomUUID();
  sqlite
    .prepare('INSERT INTO goal_metrics (id, goal_id, value, recorded_at, note) VALUES (?, ?, ?, ?, ?)')
    .run(id, goalId, value, recordedAt, note);
  sqlite
    .prepare('UPDATE goals SET current_value = ?, updated_at = ? WHERE id = ?')
    .run(value, nowISO(), goalId);
  return sqlite.prepare('SELECT * FROM goal_metrics WHERE id = ?').get(id);
}

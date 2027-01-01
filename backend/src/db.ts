import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface AppDb {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  close(): void;
}

const MIGRATION_0001 = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, csrf_token TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, renewed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_failures (id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, failed_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_login_failures_ip ON login_failures(ip, failed_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'p2', type TEXT NOT NULL DEFAULT 'qualitative', start_value REAL, current_value REAL,
  target_value REAL, unit TEXT NOT NULL DEFAULT '', start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT 'active',
  parent_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  archived_at TEXT, deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_goals_parent ON goals(parent_id);
CREATE TABLE IF NOT EXISTS goal_stages (
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE, title TEXT NOT NULL,
  period_label TEXT NOT NULL DEFAULT '', due_date TEXT, status TEXT NOT NULL DEFAULT 'planned',
  sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_stages_goal ON goal_stages(goal_id);
CREATE TABLE IF NOT EXISTS goal_metrics (
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE, value REAL NOT NULL,
  recorded_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_goal_metrics_goal ON goal_metrics(goal_id, recorded_at);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', goal_id TEXT, parent_id TEXT,
  category TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'p2', type TEXT NOT NULL DEFAULT 'oneoff',
  status TEXT NOT NULL DEFAULT 'inbox', estimated_minutes INTEGER NOT NULL DEFAULT 30, actual_minutes INTEGER NOT NULL DEFAULT 0,
  difficulty INTEGER NOT NULL DEFAULT 3, planned_date TEXT, planned_start TEXT, planned_end TEXT, deadline TEXT,
  defer_until TEXT, defer_count INTEGER NOT NULL DEFAULT 0, recurrence_rule TEXT, reminder_settings TEXT,
  pinned INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual', completed_at TEXT, cancelled_at TEXT,
  timer_started_at TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_planned ON tasks(planned_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_goal ON tasks(goal_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_defer ON tasks(defer_until);
CREATE TABLE IF NOT EXISTS task_history (
  id TEXT PRIMARY KEY, task_id TEXT, change_type TEXT NOT NULL, field TEXT NOT NULL DEFAULT '',
  old_value TEXT, new_value TEXT, summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_history_created ON task_history(created_at);
CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
  converted_task_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS recurring_templates (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
  goal_id TEXT, norm_type TEXT NOT NULL DEFAULT 'weekly', norm_count INTEGER NOT NULL DEFAULT 1,
  weekdays TEXT NOT NULL DEFAULT '[]', interval_days INTEGER NOT NULL DEFAULT 2, target_minutes INTEGER NOT NULL DEFAULT 0,
  min_minutes INTEGER NOT NULL DEFAULT 15, standard_minutes INTEGER NOT NULL DEFAULT 45, active INTEGER NOT NULL DEFAULT 1,
  paused_until TEXT, mandatory INTEGER NOT NULL DEFAULT 0, auto_distribute INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
);
CREATE TABLE IF NOT EXISTS recurring_periods (
  id TEXT PRIMARY KEY, template_id TEXT NOT NULL REFERENCES recurring_templates(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL, period_end TEXT NOT NULL, norm_count INTEGER NOT NULL,
  target_minutes INTEGER NOT NULL DEFAULT 0, mode_id TEXT, created_at TEXT NOT NULL,
  UNIQUE(template_id, period_start)
);
CREATE INDEX IF NOT EXISTS idx_recurring_periods_start ON recurring_periods(period_start);
CREATE TABLE IF NOT EXISTS recurring_sessions (
  id TEXT PRIMARY KEY, template_id TEXT NOT NULL REFERENCES recurring_templates(id) ON DELETE CASCADE,
  period_id TEXT NOT NULL REFERENCES recurring_periods(id) ON DELETE CASCADE, planned_date TEXT NOT NULL,
  planned_start TEXT, planned_end TEXT, status TEXT NOT NULL DEFAULT 'planned', actual_minutes INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurring_sessions_date ON recurring_sessions(planned_date, status);
CREATE INDEX IF NOT EXISTS idx_recurring_sessions_period ON recurring_sessions(period_id);
CREATE TABLE IF NOT EXISTS load_modes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', builtin INTEGER NOT NULL DEFAULT 0,
  items TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mode_schedules (
  id TEXT PRIMARY KEY, mode_id TEXT NOT NULL, previous_mode_id TEXT, starts_on TEXT NOT NULL, ends_on TEXT NOT NULL,
  created_at TEXT NOT NULL, ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mode_schedules_end ON mode_schedules(ends_on, ended_at);
CREATE TABLE IF NOT EXISTS mode_history (
  id TEXT PRIMARY KEY, mode_id TEXT NOT NULL, mode_name TEXT NOT NULL, started_at TEXT NOT NULL,
  ended_at TEXT, reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS replan_snapshots (id TEXT PRIMARY KEY, reason TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_thread ON ai_messages(thread_id, created_at);
CREATE TABLE IF NOT EXISTS ai_proposals (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, message_id TEXT, summary TEXT NOT NULL DEFAULT '',
  actions TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created_at TEXT NOT NULL, last_used_at TEXT, failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS notifications_log (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, type TEXT NOT NULL, sent_at TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_notifications_sent ON notifications_log(sent_at);
CREATE TABLE IF NOT EXISTS weekly_reviews (
  id TEXT PRIMARY KEY, week_start TEXT NOT NULL UNIQUE, answers TEXT NOT NULL DEFAULT '{}',
  plan_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_operations (op_id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS goal_weekly_notes (
  id TEXT PRIMARY KEY, week_start TEXT NOT NULL, goal_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
`;

export function createDatabase(databasePath: string): AppDb {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const sqlite = new Database(databasePath);
  if (databasePath !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.exec(MIGRATION_0001);
  const db = drizzle(sqlite, { schema });
  initDefaults(sqlite);
  return {
    sqlite,
    db,
    close() {
      try {
        if (databasePath !== ':memory:') sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        /* ignore */
      }
      sqlite.close();
    },
  };
}

export const DEFAULT_PLANNING = {
  timezone: 'Europe/Moscow',
  reservePercent: 30,
  maxFlexPerDay: 3,
  maxDeepEvening: 1,
  minFreeDaysPerWeek: 1,
  maxDailyMinutes: 420,
  days: {
    mon: { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '10:00', workEnd: '19:00' },
    tue: { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '10:00', workEnd: '19:00' },
    wed: { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '10:00', workEnd: '19:00' },
    thu: { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '10:00', workEnd: '19:00' },
    fri: { available: true, weekend: false, start: '09:00', end: '22:00', workStart: '10:00', workEnd: '19:00' },
    sat: { available: true, weekend: true, start: '10:00', end: '22:00', workStart: '', workEnd: '' },
    sun: { available: true, weekend: true, start: '10:00', end: '22:00', workStart: '', workEnd: '' },
  },
  sleepStart: '23:30',
  sleepEnd: '08:00',
};

export const DEFAULT_NOTIFICATIONS = {
  enabled: true,
  morningEnabled: true,
  morningTime: '09:00',
  eveningEnabled: true,
  eveningTime: '20:30',
  quietStart: '21:30',
  quietEnd: '08:30',
  maxOptionalPerDay: 2,
  timezone: 'Europe/Moscow',
  deadlineEnabled: true,
  deadlineHoursBefore: 24,
  sessionReminderEnabled: true,
  sessionReminderMinutesBefore: 15,
  weeklyReviewEnabled: true,
  weeklyReviewDay: 6,
  weeklyReviewTime: '18:00',
  privacy: 'full' as 'full' | 'generic',
  returnEnabled: true,
  idleReduceAfterDays: 5,
};

export const DEFAULT_AI_LIMITS = {
  dailyTokens: 200000,
  monthlyTokens: 2000000,
};

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  planning: DEFAULT_PLANNING,
  notifications: DEFAULT_NOTIFICATIONS,
  aiLimits: DEFAULT_AI_LIMITS,
  pausedPeriods: [],
  activeModeId: 'normal',
  syncEnabled: true,
};

function initDefaults(sqlite: Database.Database): void {
  const now = new Date().toISOString();
  const insSetting = sqlite.prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insSetting.run(key, JSON.stringify(value), now);
  }
  const insMeta = sqlite.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)');
  insMeta.run('initial_goals_imported', 'false');
  insMeta.run('created_at', now);
  insMeta.run('last_active_at', now);

  const countModes = sqlite.prepare('SELECT COUNT(*) as c FROM load_modes').get() as { c: number };
  if (countModes.c === 0) {
    const insMode = sqlite.prepare(
      'INSERT INTO load_modes (id, name, description, builtin, items, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insMode.run(
      'normal',
      'Обычный',
      'Базовая нагрузка на неделю',
      1,
      JSON.stringify([
        { title: 'Английский', category: 'Английский язык', count: 5, minutes: 30, normType: 'weekly' },
        { title: 'Спорт', category: 'Здоровье', count: 3, minutes: 45, normType: 'weekly' },
        { title: 'Разработка OpenDeploy', category: 'OpenDeploy', count: 2, minutes: 60, normType: 'weekly' },
        { title: 'Маркетинг и контент', category: 'OpenDeploy', count: 3, minutes: 45, normType: 'weekly' },
        { title: 'Backend', category: 'Профессиональное развитие', count: 2, minutes: 45, normType: 'weekly' },
        { title: 'Недельный обзор', category: 'Личное развитие', count: 1, minutes: 15, normType: 'weekly' },
      ]),
      now,
      now,
    );
    insMode.run(
      'loaded',
      'Загруженный',
      'Минимальный поддерживающий темп',
      1,
      JSON.stringify([
        { title: 'Английский', category: 'Английский язык', count: 2, minutes: 30, normType: 'weekly' },
        { title: 'Спорт', category: 'Здоровье', count: 1, minutes: 45, normType: 'weekly' },
        { title: 'Разработка OpenDeploy', category: 'OpenDeploy', count: 1, minutes: 60, normType: 'weekly' },
        { title: 'Маркетинг и контент', category: 'OpenDeploy', count: 1, minutes: 45, normType: 'weekly' },
        { title: 'Backend', category: 'Профессиональное развитие', count: 1, minutes: 45, normType: 'weekly' },
        { title: 'Недельный обзор', category: 'Личное развитие', count: 1, minutes: 15, normType: 'weekly' },
      ]),
      now,
      now,
    );
    insMode.run(
      'crisis',
      'Кризисный',
      'Только обязательства с дедлайнами и закреплённые задачи',
      1,
      JSON.stringify([]),
      now,
      now,
    );
  }
}

export function readSetting<T>(sqlite: Database.Database, key: string, fallback: T): T {
  const row = sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function writeSetting(sqlite: Database.Database, key: string, value: unknown): void {
  sqlite
    .prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    )
    .run(key, JSON.stringify(value), new Date().toISOString());
}

export function getMeta(sqlite: Database.Database, key: string): string | null {
  const row = sqlite.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(sqlite: Database.Database, key: string, value: string): void {
  sqlite.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function hasColumn(sqlite: Database.Database, table: string, column: string): boolean {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

export { __dirname };

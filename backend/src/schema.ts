import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull(),
  csrfToken: text('csrf_token').notNull(),
  device: text('device').notNull(),
  userAgent: text('user_agent').notNull(),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  renewedAt: text('renewed_at').notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const goals = sqliteTable('goals', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(),
  priority: text('priority').notNull(),
  type: text('type').notNull(),
  startValue: real('start_value'),
  currentValue: real('current_value'),
  targetValue: real('target_value'),
  unit: text('unit').notNull(),
  startDate: text('start_date'),
  endDate: text('end_date'),
  status: text('status').notNull(),
  parentId: text('parent_id'),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  archivedAt: text('archived_at'),
  deletedAt: text('deleted_at'),
});

export const goalStages = sqliteTable('goal_stages', {
  id: text('id').primaryKey(),
  goalId: text('goal_id').notNull(),
  title: text('title').notNull(),
  periodLabel: text('period_label').notNull(),
  dueDate: text('due_date'),
  status: text('status').notNull(),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const goalMetrics = sqliteTable('goal_metrics', {
  id: text('id').primaryKey(),
  goalId: text('goal_id').notNull(),
  value: real('value').notNull(),
  recordedAt: text('recorded_at').notNull(),
  note: text('note').notNull(),
});

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  goalId: text('goal_id'),
  parentId: text('parent_id'),
  category: text('category').notNull(),
  priority: text('priority').notNull(),
  type: text('type').notNull(),
  status: text('status').notNull(),
  estimatedMinutes: integer('estimated_minutes').notNull(),
  actualMinutes: integer('actual_minutes').notNull(),
  difficulty: integer('difficulty').notNull(),
  plannedDate: text('planned_date'),
  plannedStart: text('planned_start'),
  plannedEnd: text('planned_end'),
  deadline: text('deadline'),
  deferUntil: text('defer_until'),
  deferCount: integer('defer_count').notNull(),
  recurrenceRule: text('recurrence_rule'),
  reminderSettings: text('reminder_settings'),
  pinned: integer('pinned').notNull(),
  source: text('source').notNull(),
  completedAt: text('completed_at'),
  cancelledAt: text('cancelled_at'),
  timerStartedAt: text('timer_started_at'),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
});

export const taskHistory = sqliteTable('task_history', {
  id: text('id').primaryKey(),
  taskId: text('task_id'),
  changeType: text('change_type').notNull(),
  field: text('field').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  summary: text('summary').notNull(),
  createdAt: text('created_at').notNull(),
});

export const ideas = sqliteTable('ideas', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(),
  convertedTaskId: text('converted_task_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
});

export const recurringTemplates = sqliteTable('recurring_templates', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(),
  goalId: text('goal_id'),
  normType: text('norm_type').notNull(),
  normCount: integer('norm_count').notNull(),
  weekdays: text('weekdays').notNull(),
  intervalDays: integer('interval_days').notNull(),
  targetMinutes: integer('target_minutes').notNull(),
  minMinutes: integer('min_minutes').notNull(),
  standardMinutes: integer('standard_minutes').notNull(),
  active: integer('active').notNull(),
  pausedUntil: text('paused_until'),
  mandatory: integer('mandatory').notNull(),
  autoDistribute: integer('auto_distribute').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  archivedAt: text('archived_at'),
});

export const recurringPeriods = sqliteTable('recurring_periods', {
  id: text('id').primaryKey(),
  templateId: text('template_id').notNull(),
  periodStart: text('period_start').notNull(),
  periodEnd: text('period_end').notNull(),
  normCount: integer('norm_count').notNull(),
  targetMinutes: integer('target_minutes').notNull(),
  modeId: text('mode_id'),
  createdAt: text('created_at').notNull(),
});

export const recurringSessions = sqliteTable('recurring_sessions', {
  id: text('id').primaryKey(),
  templateId: text('template_id').notNull(),
  periodId: text('period_id').notNull(),
  plannedDate: text('planned_date').notNull(),
  plannedStart: text('planned_start'),
  plannedEnd: text('planned_end'),
  status: text('status').notNull(),
  actualMinutes: integer('actual_minutes').notNull(),
  completedAt: text('completed_at'),
  note: text('note').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const loadModes = sqliteTable('load_modes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  builtin: integer('builtin').notNull(),
  items: text('items').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const modeSchedules = sqliteTable('mode_schedules', {
  id: text('id').primaryKey(),
  modeId: text('mode_id').notNull(),
  previousModeId: text('previous_mode_id'),
  startsOn: text('starts_on').notNull(),
  endsOn: text('ends_on').notNull(),
  createdAt: text('created_at').notNull(),
  endedAt: text('ended_at'),
});

export const modeHistory = sqliteTable('mode_history', {
  id: text('id').primaryKey(),
  modeId: text('mode_id').notNull(),
  modeName: text('mode_name').notNull(),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at'),
  reason: text('reason').notNull(),
});

export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: text('id').primaryKey(),
  endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  failures: integer('failures').notNull(),
});

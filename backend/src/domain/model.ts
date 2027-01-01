import { z } from 'zod';

export const Priority = z.enum(['p0', 'p1', 'p2', 'p3']);
export const TaskStatus = z.enum([
  'inbox',
  'queued',
  'scheduled',
  'today',
  'in_progress',
  'deferred',
  'done',
  'cancelled',
]);
export const TaskType = z.enum(['oneoff', 'recurring', 'project', 'urgent', 'fixed', 'habit', 'idea']);

export const TaskInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  goalId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  category: z.string().max(100).optional(),
  priority: Priority.optional(),
  type: TaskType.optional(),
  status: TaskStatus.optional(),
  estimatedMinutes: z.number().int().min(1).max(1440).optional(),
  actualMinutes: z.number().int().min(0).max(100000).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
  plannedDate: z.string().nullable().optional(),
  plannedStart: z.string().nullable().optional(),
  plannedEnd: z.string().nullable().optional(),
  deadline: z.string().nullable().optional(),
  deferUntil: z.string().nullable().optional(),
  recurrenceRule: z.union([z.string(), z.record(z.unknown())]).nullable().optional(),
  reminderSettings: z.union([z.string(), z.record(z.unknown())]).nullable().optional(),
  pinned: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  source: z.string().max(30).optional(),
});

export const TaskPatchSchema = TaskInputSchema.partial();

export const GoalInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  category: z.string().max(100).optional(),
  priority: Priority.optional(),
  type: z
    .enum(['increase', 'decrease', 'qualitative', 'stages', 'maintain', 'accumulate'])
    .optional(),
  startValue: z.number().nullable().optional(),
  currentValue: z.number().nullable().optional(),
  targetValue: z.number().nullable().optional(),
  unit: z.string().max(30).optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  status: z.enum(['active', 'paused', 'completed', 'archived']).optional(),
  parentId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
});

export const RecurringInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  description: z.string().max(3000).optional(),
  category: z.string().max(100).optional(),
  goalId: z.string().nullable().optional(),
  normType: z.enum(['weekly', 'monthly', 'daily', 'weekdays', 'interval']).optional(),
  normCount: z.number().int().min(1).max(60).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).optional(),
  intervalDays: z.number().int().min(1).max(90).optional(),
  targetMinutes: z.number().int().min(0).max(10000).optional(),
  minMinutes: z.number().int().min(0).max(1440).optional(),
  standardMinutes: z.number().int().min(1).max(1440).optional(),
  active: z.boolean().optional(),
  pausedUntil: z.string().nullable().optional(),
  mandatory: z.boolean().optional(),
  autoDistribute: z.boolean().optional(),
});

export const ModeInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  items: z.array(
    z.object({
      templateId: z.string().nullable().optional(),
      title: z.string().min(1),
      category: z.string().optional(),
      count: z.number().int().min(0).max(60),
      minutes: z.number().int().min(0).max(1440).optional(),
      normType: z.enum(['weekly', 'monthly', 'daily', 'weekdays', 'interval']).optional(),
    }),
  ),
});

export const IdeaInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  category: z.string().max(100).optional(),
});

export interface TaskRow {
  id: string;
  title: string;
  description: string;
  goal_id: string | null;
  parent_id: string | null;
  category: string;
  priority: string;
  type: string;
  status: string;
  estimated_minutes: number;
  actual_minutes: number;
  difficulty: number;
  planned_date: string | null;
  planned_start: string | null;
  planned_end: string | null;
  deadline: string | null;
  defer_until: string | null;
  defer_count: number;
  recurrence_rule: string | null;
  reminder_settings: string | null;
  pinned: number;
  source: string;
  completed_at: string | null;
  cancelled_at: string | null;
  timer_started_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

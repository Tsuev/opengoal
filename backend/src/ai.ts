import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readSetting } from './db.js';
import type { AppConfig } from './config.js';
import { getLogger } from './logger.js';
import { computePeriodStats } from './domain/stats.js';
import { listGoals, goalProgress } from './domain/goals.js';
import { addDays, nowISO, todayInTZ } from './domain/dates.js';
import { activeModeInfo } from './domain/modes.js';
import { createTask, updateTask, deferTask, deleteTask, type DeferOption } from './domain/tasks.js';
import { createTemplate } from './domain/recurring.js';
import { autoPlan } from './domain/planner.js';
import { applyRescue } from './domain/rescue.js';
import { activateMode } from './domain/modes.js';

export const ActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_task'),
    title: z.string().min(1).max(300),
    description: z.string().max(3000).optional(),
    category: z.string().max(100).optional(),
    priority: z.enum(['p0', 'p1', 'p2', 'p3']).optional(),
    estimatedMinutes: z.number().int().min(5).max(1440).optional(),
    plannedDate: z.string().nullable().optional(),
    deadline: z.string().nullable().optional(),
    goalId: z.string().nullable().optional(),
    taskType: z.enum(['oneoff', 'project', 'urgent', 'fixed']).optional(),
  }),
  z.object({
    type: z.literal('update_task'),
    taskId: z.string().min(1),
    patch: z.record(z.unknown()),
  }),
  z.object({ type: z.literal('delete_task'), taskId: z.string().min(1) }),
  z.object({
    type: z.literal('create_goal'),
    title: z.string().min(1).max(300),
    description: z.string().max(3000).optional(),
    category: z.string().max(100).optional(),
    goalType: z.enum(['increase', 'decrease', 'qualitative', 'stages', 'maintain', 'accumulate']).optional(),
    startValue: z.number().nullable().optional(),
    currentValue: z.number().nullable().optional(),
    targetValue: z.number().nullable().optional(),
    unit: z.string().max(30).optional(),
    endDate: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('create_recurring'),
    title: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    category: z.string().max(100).optional(),
    normType: z.enum(['weekly', 'monthly', 'daily', 'weekdays', 'interval']).optional(),
    normCount: z.number().int().min(1).max(60).optional(),
    standardMinutes: z.number().int().min(5).max(1440).optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).optional(),
    goalId: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('switch_mode'),
    modeId: z.string().min(1),
    until: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('defer_task'),
    taskId: z.string().min(1),
    option: z.enum(['tomorrow', 'next_week', 'queue', 'next_free_day', 'hours', 'until', 'skip']),
    hours: z.number().min(1).max(240).optional(),
    date: z.string().optional(),
  }),
  z.object({
    type: z.literal('create_idea'),
    title: z.string().min(1).max(300),
    description: z.string().max(3000).optional(),
    category: z.string().max(100).optional(),
  }),
  z.object({
    type: z.literal('apply_auto_plan'),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
  }),
  z.object({
    type: z.literal('rescue_action'),
    action: z.enum(['free_today', 'free_days', 'lighten_week', 'pause_regular', 'replan_week', 'minutes_left']),
    days: z.number().int().min(1).max(30).optional(),
    minutes: z.number().int().min(5).max(720).optional(),
    until: z.string().optional(),
  }),
  z.object({
    type: z.literal('resolve_delayed_task'),
    taskId: z.string().min(1),
    resolution: z.enum(['subtract_parts', 'reduce_scope', 'change_priority', 'snooze_indefinitely', 'drop']),
    subtasks: z.array(z.object({ title: z.string().min(1), estimatedMinutes: z.number().int().min(5).max(1440).optional() })).optional(),
    newPriority: z.enum(['p0', 'p1', 'p2', 'p3']).optional(),
  }),
]);

export const ProposalSchema = z.object({
  summary: z.string().min(1).max(2000),
  actions: z.array(ActionSchema).min(1).max(30),
});

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'propose_actions',
      description:
        'Return a structured proposal of actions for the user to confirm. Never claim actions were executed; they require confirmation.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Краткое понятное описание предложения на русском' },
          actions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'create_task',
                    'update_task',
                    'delete_task',
                    'create_goal',
                    'create_recurring',
                    'switch_mode',
                    'defer_task',
                    'create_idea',
                    'apply_auto_plan',
                    'rescue_action',
                    'resolve_delayed_task',
                  ],
                },
                title: { type: 'string' },
                description: { type: 'string' },
                category: { type: 'string' },
                priority: { type: 'string', enum: ['p0', 'p1', 'p2', 'p3'] },
                estimatedMinutes: { type: 'integer' },
                plannedDate: { type: 'string', description: 'YYYY-MM-DD или null' },
                deadline: { type: 'string', description: 'ISO или YYYY-MM-DD или null' },
                goalId: { type: 'string' },
                taskType: { type: 'string', enum: ['oneoff', 'project', 'urgent', 'fixed'] },
                taskId: { type: 'string' },
                patch: { type: 'object', additionalProperties: true },
                goalType: { type: 'string', enum: ['increase', 'decrease', 'qualitative', 'stages', 'maintain', 'accumulate'] },
                startValue: { type: 'number' },
                currentValue: { type: 'number' },
                targetValue: { type: 'number' },
                unit: { type: 'string' },
                endDate: { type: 'string' },
                normType: { type: 'string', enum: ['weekly', 'monthly', 'daily', 'weekdays', 'interval'] },
                normCount: { type: 'integer' },
                standardMinutes: { type: 'integer' },
                weekdays: { type: 'array', items: { type: 'integer' } },
                modeId: { type: 'string' },
                until: { type: 'string' },
                option: { type: 'string', enum: ['tomorrow', 'next_week', 'queue', 'next_free_day', 'hours', 'until', 'skip'] },
                hours: { type: 'number' },
                date: { type: 'string' },
                startDate: { type: 'string' },
                action: { type: 'string', enum: ['free_today', 'free_days', 'lighten_week', 'pause_regular', 'replan_week', 'minutes_left'] },
                days: { type: 'integer' },
                minutes: { type: 'integer' },
                resolution: { type: 'string', enum: ['subtract_parts', 'reduce_scope', 'change_priority', 'snooze_indefinitely', 'drop'] },
                subtasks: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, estimatedMinutes: { type: 'integer' } } } },
                newPriority: { type: 'string', enum: ['p0', 'p1', 'p2', 'p3'] },
              },
              required: ['type'],
            },
          },
        },
        required: ['summary', 'actions'],
      },
    },
  },
];

function buildCompactContext(sqlite: Database.Database, tz: string, now: Date): string {
  const today = todayInTZ(tz, now);
  const goals = listGoals(sqlite)
    .map((g) => {
      const p = goalProgress(sqlite, g);
      return { id: g.id, title: g.title, category: g.category, percent: p.percent, forecast: p.forecast.status, forecastDate: p.forecast.forecastDate };
    });
  const tasks = sqlite
    .prepare(
      "SELECT id, title, status, priority, type, planned_date, deadline, defer_count, estimated_minutes, category FROM tasks WHERE deleted_at IS NULL AND status NOT IN ('done','cancelled','deleted') ORDER BY planned_date IS NULL, planned_date, priority LIMIT 40",
    )
    .all();
  const weekStats = computePeriodStats(sqlite, addDays(today, -6), today, tz);
  const mode = activeModeInfo(sqlite);
  const templates = sqlite
    .prepare('SELECT id, title, norm_type, norm_count, standard_minutes, mandatory FROM recurring_templates WHERE archived_at IS NULL')
    .all();
  const periods = sqlite
    .prepare('SELECT template_id, period_start, period_end, norm_count FROM recurring_periods WHERE period_start <= ? AND period_end >= ?')
    .all(today, today);
  const sessions = sqlite
    .prepare(
      "SELECT template_id, planned_date, status FROM recurring_sessions WHERE planned_date BETWEEN ? AND ?",
    )
    .all(addDays(today, -7), addDays(today, 7));
  const modes = sqlite.prepare('SELECT id, name, description FROM load_modes').all();
  return JSON.stringify({
    today,
    timezone: tz,
    activeMode: { id: (mode.mode as any)?.id, name: (mode.mode as any)?.name, until: (mode.schedule as any)?.ends_on ?? null },
    goals,
    openTasks: tasks,
    last7days: {
      completionPercent: weekStats.planCompletionPercent,
      done: weekStats.tasksCompleted,
      missedSessions: weekStats.missedSessions,
      deferred: weekStats.deferredCount,
      actualMinutes: weekStats.actualMinutes,
      byCategory: weekStats.byCategory.slice(0, 6),
    },
    recurring: { templates, periods, sessions },
    modes,
  });
}

export interface AiResult {
  unavailable?: boolean;
  error?: string;
  detail?: string;
  message?: Record<string, unknown>;
  proposal?: Record<string, unknown>;
}

export async function chatWithDeepSeek(
  sqlite: Database.Database,
  config: AppConfig,
  params: { threadId: string; content: string; tz: string; now?: Date },
): Promise<AiResult> {
  const now = params.now ?? new Date();
  const logger = getLogger();
  if (!config.deepseekApiKey) {
    return {
      unavailable: true,
      error: 'DEEPSEEK_UNAVAILABLE',
      message: {
        id: randomUUID(),
        thread_id: params.threadId,
        role: 'assistant',
        content:
          'ИИ-помощник недоступен: не задан DEEPSEEK_API_KEY. Все остальные разделы приложения работают без него.',
        created_at: now.toISOString(),
      },
    };
  }
  const limits = readSetting(sqlite, 'aiLimits', { dailyTokens: 200000, monthlyTokens: 2000000 }) as {
    dailyTokens: number;
    monthlyTokens: number;
  };
  const usageDay = sqlite
    .prepare('SELECT COALESCE(SUM(total_tokens),0) as t FROM ai_usage WHERE substr(created_at,1,10) = ?')
    .get(now.toISOString().slice(0, 10)) as { t: number };
  const usageMonth = sqlite
    .prepare('SELECT COALESCE(SUM(total_tokens),0) as t FROM ai_usage WHERE substr(created_at,1,7) = ?')
    .get(now.toISOString().slice(0, 7)) as { t: number };
  if (usageDay.t >= limits.dailyTokens || usageMonth.t >= limits.monthlyTokens) {
    return {
      unavailable: true,
      error: 'AI_LIMIT_REACHED',
      message: {
        id: randomUUID(),
        thread_id: params.threadId,
        role: 'assistant',
        content: 'Достигнут настроенный лимит токенов DeepSeek. Увеличьте лимит в настройках или подождите следующего периода.',
        created_at: now.toISOString(),
      },
    };
  }
  const historyRows = sqlite
    .prepare('SELECT role, content FROM ai_messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(params.threadId) as Array<{ role: string; content: string }>;
  const history = historyRows.reverse().map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content.slice(0, 1500),
  }));
  const context = buildCompactContext(sqlite, params.tz, now);
  const system = `Ты — личный помощник приложения OpenGoal. Отвечай по-русски, коротко и по делу.
Сегодня: ${todayInTZ(params.tz, now)}. Часовой пояс: ${params.tz}.
Правила: любые изменения данных возвращай ТОЛЬКО через инструмент propose_actions; они требуют подтверждения пользователя. Никогда не выдумывай факты о данных, используй только переданный контекст. Не давай советов, противоречащих правилам нагрузки: резерв 30% не занимать без согласия, максимум 3 гибкие задачи в день, минимум 1 свободный день в неделю, дедлайны не менять.
Контекст (агрегированный, JSON): ${context}`;
  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: system }, ...history, { role: 'user', content: params.content.slice(0, 4000) }];

  let responseJson: any;
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const body: Record<string, unknown> = {
      model: config.deepseekModel,
      messages,
      tools: TOOLS,
      tool_choice: 'auto',
      stream: false,
      temperature: 0.3,
    };
    if (config.deepseekDisableThinking && attempt === 0) body.thinking = { type: 'disabled' };
    try {
      const res = await fetch(`${config.deepseekBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.deepseekApiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        lastError = `HTTP ${res.status}`;
        if (attempt === 0 && res.status === 400 && /thinking/i.test(text)) continue;
        logger.warn('DeepSeek request failed', { status: res.status });
        break;
      }
      responseJson = await res.json();
      break;
    } catch (e) {
      lastError = e instanceof Error ? e.name : 'network';
      logger.warn('DeepSeek request error', { error: lastError });
      // retry once on network error without thinking param
      if (attempt === 1) break;
    }
  }
  if (!responseJson) {
    return {
      unavailable: true,
      error: 'DEEPSEEK_ERROR',
      detail: lastError ?? undefined,
      message: {
        id: randomUUID(),
        thread_id: params.threadId,
        role: 'assistant',
        content: 'Не удалось связаться с DeepSeek. Повторите попытку позже — приложение продолжает работать без ИИ.',
        created_at: now.toISOString(),
      },
    };
  }
  const usage = responseJson.usage ?? {};
  const promptTokens = Number(usage.prompt_tokens ?? 0);
  const completionTokens = Number(usage.completion_tokens ?? 0);
  const totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens);
  sqlite
    .prepare('INSERT INTO ai_usage (id, created_at, prompt_tokens, completion_tokens, total_tokens) VALUES (?, ?, ?, ?, ?)')
    .run(randomUUID(), now.toISOString(), promptTokens, completionTokens, totalTokens);

  const choice = responseJson.choices?.[0]?.message;
  const text: string = choice?.content?.trim() || '';
  const toolCall = choice?.tool_calls?.find((c: any) => c.function?.name === 'propose_actions');
  let proposal: Record<string, unknown> | undefined;
  if (toolCall) {
    try {
      const args = JSON.parse(toolCall.function.arguments);
      const parsed = ProposalSchema.safeParse(args);
      if (parsed.success) {
        const proposalId = randomUUID();
        const messageId = randomUUID();
        const summary = parsed.data.summary;
        sqlite
          .prepare(
            'INSERT INTO ai_proposals (id, thread_id, message_id, summary, actions, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(proposalId, params.threadId, messageId, summary, JSON.stringify(parsed.data.actions), 'pending', now.toISOString());
        proposal = {
          id: proposalId,
          thread_id: params.threadId,
          message_id: messageId,
          summary,
          actions: parsed.data.actions,
          status: 'pending',
          created_at: now.toISOString(),
        };
        const assistantMessage = {
          id: messageId,
          thread_id: params.threadId,
          role: 'assistant',
          content: text || summary,
          meta: JSON.stringify({ proposalId }),
          created_at: now.toISOString(),
        };
        sqlite
          .prepare('INSERT INTO ai_messages (id, thread_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(assistantMessage.id, params.threadId, 'assistant', assistantMessage.content, assistantMessage.meta, assistantMessage.created_at);
        sqlite.prepare('UPDATE ai_threads SET updated_at = ? WHERE id = ?').run(now.toISOString(), params.threadId);
        return { message: assistantMessage, proposal };
      } else {
        logger.warn('DeepSeek proposal failed validation', { issues: parsed.error.issues.length });
      }
    } catch {
      logger.warn('DeepSeek tool call parse failed');
    }
  }
  const assistantMessage = {
    id: randomUUID(),
    thread_id: params.threadId,
    role: 'assistant',
    content: text || 'Готово. Уточните запрос, если нужно предложить изменения в плане.',
    meta: '{}',
    created_at: now.toISOString(),
  };
  sqlite
    .prepare('INSERT INTO ai_messages (id, thread_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(assistantMessage.id, params.threadId, 'assistant', assistantMessage.content, assistantMessage.meta, assistantMessage.created_at);
  sqlite.prepare('UPDATE ai_threads SET updated_at = ? WHERE id = ?').run(now.toISOString(), params.threadId);
  return { message: assistantMessage };
}

export function confirmProposal(
  sqlite: Database.Database,
  proposalId: string,
  confirm: boolean,
  tz: string,
  now: Date = new Date(),
) {
  const row = sqlite.prepare('SELECT * FROM ai_proposals WHERE id = ?').get(proposalId) as
    | { id: string; thread_id: string; summary: string; actions: string; status: string }
    | undefined;
  if (!row) throw new Error('NOT_FOUND');
  if (row.status !== 'pending') throw new Error('ALREADY_RESOLVED');
  if (!confirm) {
    sqlite.prepare("UPDATE ai_proposals SET status = 'rejected', resolved_at = ? WHERE id = ?").run(now.toISOString(), proposalId);
    return { ok: true, status: 'rejected' };
  }
  const actions = ActionSchema.array().parse(JSON.parse(row.actions));
  const applied: string[] = [];
  const run = sqlite.transaction(() => {
    for (const action of actions) {
      applied.push(executeAction(sqlite, action, tz, now));
    }
    sqlite.prepare("UPDATE ai_proposals SET status = 'confirmed', resolved_at = ? WHERE id = ?").run(now.toISOString(), proposalId);
  });
  run();
  return { ok: true, status: 'confirmed', applied };
}

function executeAction(sqlite: Database.Database, action: z.infer<typeof ActionSchema>, tz: string, now: Date): string {
  const ctx = { tz, now };
  switch (action.type) {
    case 'create_task': {
      const t = createTask(
        sqlite,
        {
          title: action.title,
          description: action.description ?? '',
          category: action.category ?? '',
          priority: action.priority ?? 'p2',
          type: action.taskType ?? 'oneoff',
          estimatedMinutes: action.estimatedMinutes ?? 30,
          plannedDate: action.plannedDate ?? null,
          deadline: action.deadline ?? null,
          goalId: action.goalId ?? null,
          status: action.plannedDate ? 'scheduled' : 'inbox',
          source: 'ai',
        },
        ctx,
      );
      return `Создана задача «${t.title as string}»`;
    }
    case 'update_task': {
      const allowed = ['title', 'description', 'category', 'priority', 'estimatedMinutes', 'plannedDate', 'plannedStart', 'plannedEnd', 'deadline', 'status', 'goalId', 'difficulty', 'pinned'];
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(action.patch)) if (allowed.includes(k)) patch[k] = v;
      const t = updateTask(sqlite, action.taskId, patch, ctx);
      return `Изменена задача «${t.title as string}»`;
    }
    case 'delete_task': {
      deleteTask(sqlite, action.taskId, ctx);
      return 'Удалена задача';
    }
    case 'create_goal': {
      const id = randomUUID();
      sqlite
        .prepare(
          `INSERT INTO goals (id, title, description, category, priority, type, start_value, current_value, target_value, unit, start_date, end_date, status, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'p2', ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`,
        )
        .run(
          id,
          action.title,
          action.description ?? '',
          action.category ?? '',
          action.goalType ?? 'qualitative',
          action.startValue ?? null,
          action.currentValue ?? null,
          action.targetValue ?? null,
          action.unit ?? '',
          todayInTZ(tz, now),
          action.endDate ?? null,
          now.toISOString(),
          now.toISOString(),
        );
      return `Создана цель «${action.title}»`;
    }
    case 'create_recurring': {
      const t = createTemplate(
        sqlite,
        {
          title: action.title,
          description: action.description ?? '',
          category: action.category ?? '',
          normType: action.normType ?? 'weekly',
          normCount: action.normCount ?? 1,
          standardMinutes: action.standardMinutes ?? 45,
          weekdays: action.weekdays ?? [],
          goalId: action.goalId ?? null,
        },
        now,
      );
      return `Создано регулярное занятие «${t.title}»`;
    }
    case 'switch_mode': {
      activateMode(sqlite, action.modeId, { reason: 'ai', until: action.until ?? undefined, tz }, tz, now);
      return `Переключён режим нагрузки`;
    }
    case 'defer_task': {
      let option: DeferOption;
      if (action.option === 'hours') option = { kind: 'hours', hours: action.hours ?? 2 };
      else if (action.option === 'until') {
        if (!action.date) throw new Error('INVALID_DATE');
        option = { kind: 'until', date: action.date };
      } else option = { kind: action.option } as DeferOption;
      deferTask(sqlite, action.taskId, option, ctx);
      return 'Задача отложена';
    }
    case 'create_idea': {
      sqlite
        .prepare('INSERT INTO ideas (id, title, description, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), action.title, action.description ?? '', action.category ?? '', now.toISOString(), now.toISOString());
      return `Добавлена идея «${action.title}»`;
    }
    case 'apply_auto_plan': {
      const r = autoPlan(sqlite, {
        startDate: action.startDate,
        endDate: action.endDate,
        includeExisting: true,
        tz,
        now,
      });
      return `Перепланировано задач: ${r.scheduled.length}${r.unscheduled.length ? `, не поместилось: ${r.unscheduled.length}` : ''}`;
    }
    case 'rescue_action': {
      if (action.action === 'minutes_left') {
        applyRescue(sqlite, { action: 'minutes_left', minutes: action.minutes ?? 30 }, tz, now);
      } else if (action.action === 'free_days') {
        applyRescue(sqlite, { action: 'free_days', days: action.days ?? 1 }, tz, now);
      } else if (action.action === 'pause_regular') {
        if (!action.until) throw new Error('INVALID_DATE');
        applyRescue(sqlite, { action: 'pause_regular', until: action.until }, tz, now);
      } else {
        applyRescue(sqlite, { action: action.action } as any, tz, now);
      }
      return 'Применено изменение плана';
    }
    case 'resolve_delayed_task': {
      const task = sqlite.prepare('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL').get(action.taskId) as any;
      if (!task) throw new Error('NOT_FOUND');
      if (action.resolution === 'subtract_parts' && action.subtasks?.length) {
        for (const st of action.subtasks) {
          createTask(
            sqlite,
            {
              title: st.title,
              parentId: task.id,
              goalId: task.goal_id,
              category: task.category,
              priority: task.priority,
              status: 'queued',
              estimatedMinutes: st.estimatedMinutes ?? 15,
            },
            ctx,
          );
        }
        updateTask(sqlite, task.id, { status: 'cancelled', cancelledAt: now.toISOString() }, ctx);
        return `Задача разбита на ${action.subtasks.length} подзадач`;
      }
      if (action.resolution === 'reduce_scope') {
        updateTask(sqlite, task.id, { estimatedMinutes: Math.max(5, Math.round((task.estimated_minutes ?? 30) / 2)) }, ctx);
        return 'Объём задачи уменьшен';
      }
      if (action.resolution === 'change_priority') {
        updateTask(sqlite, task.id, { priority: action.newPriority ?? 'p1' }, ctx);
        return 'Приоритет изменён';
      }
      if (action.resolution === 'snooze_indefinitely') {
        updateTask(sqlite, task.id, { status: 'scheduled', deferUntil: null, plannedDate: null }, ctx);
        return 'Задача убрана из активного плана';
      }
      updateTask(sqlite, task.id, { status: 'cancelled', cancelledAt: now.toISOString() }, ctx);
      return 'Задача отменена';
    }
  }
}

export function aiUsageSummary(sqlite: Database.Database, now: Date = new Date()) {
  const limits = readSetting(sqlite, 'aiLimits', { dailyTokens: 200000, monthlyTokens: 2000000 });
  const day = sqlite
    .prepare('SELECT COALESCE(SUM(total_tokens),0) as t FROM ai_usage WHERE substr(created_at,1,10) = ?')
    .get(now.toISOString().slice(0, 10)) as { t: number };
  const month = sqlite
    .prepare('SELECT COALESCE(SUM(total_tokens),0) as t FROM ai_usage WHERE substr(created_at,1,7) = ?')
    .get(now.toISOString().slice(0, 7)) as { t: number };
  return { todayTokens: day.t, monthTokens: month.t, limits };
}

export { nowISO };

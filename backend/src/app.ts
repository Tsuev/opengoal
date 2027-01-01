import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import { z } from 'zod';
import type { AppDb } from './db.js';
import { readSetting, writeSetting, DEFAULT_PLANNING, DEFAULT_NOTIFICATIONS, DEFAULT_AI_LIMITS, getMeta, setMeta } from './db.js';
import { createHash } from 'node:crypto';
import type { AppConfig } from './config.js';
import { getLogger } from './logger.js';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  checkLoginThrottle,
  clearLoginFailures,
  createSession,
  csrfMatches,
  findSessionByToken,
  listSessions,
  recordLoginFailure,
  revokeSession,
  verifyPassword,
  type SessionRow,
} from './auth.js';
import {
  GoalInputSchema,
  IdeaInputSchema,
  ModeInputSchema,
  RecurringInputSchema,
  TaskInputSchema,
  TaskPatchSchema,
} from './domain/model.js';
import {
  bulkTasks,
  completeTask,
  createTask,
  deferTask,
  deleteTask,
  duplicateTask,
  getTask,
  listTasks,
  parseQuickAdd,
  returnDeferredTask,
  startTimer,
  stopTimer,
  uncompleteTask,
  updateTask,
  uid,
  logHistory,
  type DeferOption,
} from './domain/tasks.js';
import {
  computeGoalWithRelations,
  getGoal,
  goalProgress,
  listGoals,
  recordGoalMetric,
  type GoalRow,
} from './domain/goals.js';
import {
  completeSession,
  createTemplate,
  ensureAllCurrentPeriods,
  getTemplate,
  listTemplates,
  skipSession,
  uncompleteSession,
  updateTemplate,
  type PeriodRow,
} from './domain/recurring.js';
import {
  activateMode,
  activeModeInfo,
  createMode,
  deleteMode,
  getMode,
  listModes,
  modeHistory,
  updateMode,
} from './domain/modes.js';
import { autoPlan, capacityOverview, getPlanning, plannedCapacity, todayCapacity } from './domain/planner.js';
import { applyRescue, previewRescue, undoLastRescue, type RescueRequest } from './domain/rescue.js';
import { calendarActivity, computePeriodStats, weeklyEfficiencyCheck } from './domain/stats.js';
import { seedInitialData, seedStatus } from './domain/seed.js';
import { applyRecovery, recoverAfterBreak, touchLastActive } from './scheduler.js';
import { applySyncOps, type SyncOp } from './domain/sync.js';
import { aiUsageSummary, chatWithDeepSeek, confirmProposal } from './ai.js';
import { isPushConfigured, listSubscriptions, removeSubscriptionByEndpoint, saveSubscription, sendPushToAll } from './push.js';
import {
  addDays,
  dateInTZ,
  endOfMonth,
  endOfQuarter,
  endOfWeek,
  endOfYear,
  nowISO,
  startOfMonth,
  startOfQuarter,
  startOfWeek,
  startOfYear,
  todayInTZ,
} from './domain/dates.js';

export interface AppOptions {
  config: AppConfig;
  appDb: AppDb;
}

const PUBLIC_ROUTES = new Set(['GET /api/health', 'POST /api/auth/login', 'GET /api/auth/me']);

function sendError(reply: FastifyReply, status: number, code: string, message: string, extra?: Record<string, unknown>) {
  return reply.code(status).send({ error: code, message, ...(extra ?? {}) });
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { config, appDb } = options;
  const sqlite = appDb.sqlite;
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cookie);
  const logger = getLogger();

  // Changing the password hash in server .env invalidates all existing sessions on restart.
  if (config.authPasswordHash) {
    const fingerprint = createHash('sha256').update(config.authPasswordHash).digest('hex').slice(0, 16);
    const stored = getMeta(sqlite, 'auth_hash_fingerprint');
    if (stored && stored !== fingerprint) {
      sqlite.prepare('DELETE FROM sessions').run();
    }
    setMeta(sqlite, 'auth_hash_fingerprint', fingerprint);
  }

  const secureCookies = config.nodeEnv === 'production';
  const setSessionCookies = (reply: FastifyReply, token: string, csrfToken: string) => {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
    reply.setCookie(CSRF_COOKIE, csrfToken, {
      httpOnly: false,
      secure: secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
  };

  const tzOf = () => readSetting(sqlite, 'planning', DEFAULT_PLANNING).timezone || config.tz || 'Europe/Moscow';

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    const key = `${req.method} ${path}`;
    if (!path.startsWith('/api')) return;
    // Private API responses must never be stored in shared HTTP caches.
    reply.header('Cache-Control', 'no-store');
    if (PUBLIC_ROUTES.has(key) || path === '/api/health') {
      return;
    }
    const token = req.cookies[SESSION_COOKIE];
    const session = findSessionByToken(sqlite, token);
    if (!session) {
      return sendError(reply, 401, 'UNAUTHORIZED', 'Требуется авторизация');
    }
    (req as any).session = session;
    // CSRF protection for state-changing requests.
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (mutating) {
      const origin = req.headers.origin;
      if (origin && config.appUrl && !origin.startsWith(config.appUrl)) {
        const host = req.headers.host;
        const allowed = origin.endsWith(`://${host}`);
        if (!allowed) return sendError(reply, 403, 'CSRF_ORIGIN', 'Недопустимый источник запроса');
      }
      const header = (req.headers[CSRF_HEADER] as string | undefined) ?? '';
      if (!csrfMatches(session, header)) {
        return sendError(reply, 403, 'CSRF', 'Неверный CSRF-токен');
      }
    }
    // Sliding persistent cookie: refresh max-age on authenticated requests.
    setSessionCookies(reply, token!, session.csrf_token);
  });

  const handleError = (reply: FastifyReply, e: unknown) => {
    if (e instanceof z.ZodError) {
      return sendError(reply, 400, 'VALIDATION_ERROR', 'Проверьте правильность полей', { issues: e.issues.slice(0, 10) });
    }
    const msg = e instanceof Error ? e.message : 'ERROR';
    if (msg === 'NOT_FOUND') return sendError(reply, 404, 'NOT_FOUND', 'Не найдено');
    if (msg === 'BUILTIN_MODE') return sendError(reply, 400, 'BUILTIN_MODE', 'Встроенный режим нельзя удалить');
    if (msg === 'ALREADY_RESOLVED') return sendError(reply, 409, 'ALREADY_RESOLVED', 'Предложение уже обработано');
    if (msg === 'INVALID_UNTIL') return sendError(reply, 400, 'INVALID_UNTIL', 'Выберите корректную дату');
    logger.error('Route error', { error: msg.slice(0, 200) });
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
  };

  // ---------- Health & auth ----------
  app.get('/api/health', async () => ({ ok: true, service: 'opengoal', time: nowISO() }));

  const LoginSchema = z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(500), device: z.string().max(120).optional() });
  app.post('/api/auth/login', async (req, reply) => {
    if (!config.authUsername || !config.authPasswordHash) {
      return sendError(reply, 503, 'AUTH_NOT_CONFIGURED', 'Авторизация не настроена на сервере: задайте AUTH_USERNAME и AUTH_PASSWORD_HASH');
    }
    const ip = req.ip || 'unknown';
    const throttle = checkLoginThrottle(sqlite, ip);
    if (throttle.blocked) {
      return sendError(reply, 429, 'TOO_MANY_ATTEMPTS', `Слишком много попыток. Повторите через ${throttle.retryAfterSeconds} с`, {
        retryAfterSeconds: throttle.retryAfterSeconds,
      });
    }
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) return sendError(reply, 400, 'VALIDATION_ERROR', 'Введите логин и пароль');
    const usernameOk = parsed.data.username === config.authUsername;
    const passwordOk = await verifyPassword(config.authPasswordHash, parsed.data.password);
    if (!usernameOk || !passwordOk) {
      recordLoginFailure(sqlite, ip);
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
    }
    clearLoginFailures(sqlite, ip);
    const session = createSession(sqlite, {
      device: parsed.data.device ?? '',
      userAgent: req.headers['user-agent'] ?? '',
      now: new Date(),
    });
    setSessionCookies(reply, session.token, session.csrfToken);
    return { authenticated: true, username: config.authUsername, csrfToken: session.csrfToken };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const session = findSessionByToken(sqlite, token);
    if (!session) return { authenticated: false };
    setSessionCookies(reply, token!, session.csrf_token);
    return { authenticated: true, username: config.authUsername, csrfToken: session.csrf_token };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const session = (req as any).session as SessionRow;
    revokeSession(sqlite, session.id);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(CSRF_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/sessions', async (req) => {
    const current = (req as any).session as SessionRow;
    return { sessions: listSessions(sqlite), currentSessionId: current.id };
  });

  app.delete('/api/auth/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const current = (req as any).session as SessionRow;
    const ok = revokeSession(sqlite, id);
    if (id === current.id) {
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      reply.clearCookie(CSRF_COOKIE, { path: '/' });
    }
    return { ok };
  });

  // ---------- Bootstrap & settings ----------
  app.get('/api/bootstrap', async () => {
    const now = new Date();
    const tz = tzOf();
    const recovery = recoverAfterBreak(sqlite, config, now);
    ensureAllCurrentPeriods(sqlite, tz, now);
    touchLastActive(sqlite, now);
    const planning = getPlanning(sqlite);
    return {
      seed: seedStatus(sqlite),
      recovery,
      activeMode: activeModeInfo(sqlite),
      modes: listModes(sqlite),
      settings: {
        planning,
        notifications: readSetting(sqlite, 'notifications', DEFAULT_NOTIFICATIONS),
        aiLimits: readSetting(sqlite, 'aiLimits', DEFAULT_AI_LIMITS),
        pausedPeriods: readSetting(sqlite, 'pausedPeriods', []),
      },
      today: todayCapacity(sqlite, recovery.today, planning, tz, now),
      serverTime: now.toISOString(),
      timezone: tz,
      ai: { configured: Boolean(config.deepseekApiKey), model: config.deepseekModel },
      push: { configured: isPushConfigured(config), publicKey: config.vapidPublicKey || null },
      auth: { username: config.authUsername },
    };
  });

  app.post('/api/seed/initial-goals', async () => {
    const tz = tzOf();
    const result = seedInitialData(sqlite, tz, new Date());
    ensureAllCurrentPeriods(sqlite, tz, new Date());
    return result;
  });

  app.get('/api/settings', async () => ({
    planning: getPlanning(sqlite),
    notifications: readSetting(sqlite, 'notifications', DEFAULT_NOTIFICATIONS),
    aiLimits: readSetting(sqlite, 'aiLimits', DEFAULT_AI_LIMITS),
    pausedPeriods: readSetting(sqlite, 'pausedPeriods', []),
    activeModeId: readSetting(sqlite, 'activeModeId', 'normal'),
  }));

  const PlanningPatch = z.object({
    timezone: z.string().max(60).optional(),
    reservePercent: z.number().int().min(0).max(90).optional(),
    maxFlexPerDay: z.number().int().min(1).max(12).optional(),
    maxDeepEvening: z.number().int().min(0).max(5).optional(),
    minFreeDaysPerWeek: z.number().int().min(0).max(6).optional(),
    maxDailyMinutes: z.number().int().min(0).max(960).optional(),
    sleepStart: z.string().optional(),
    sleepEnd: z.string().optional(),
    days: z.record(
      z.string(),
      z.object({
        available: z.boolean(),
        weekend: z.boolean(),
        start: z.string(),
        end: z.string(),
        workStart: z.string(),
        workEnd: z.string(),
      }),
    ).optional(),
  });
  const NotificationPatch = z.object({
    enabled: z.boolean().optional(),
    morningEnabled: z.boolean().optional(),
    morningTime: z.string().optional(),
    eveningEnabled: z.boolean().optional(),
    eveningTime: z.string().optional(),
    quietStart: z.string().optional(),
    quietEnd: z.string().optional(),
    maxOptionalPerDay: z.number().int().min(0).max(10).optional(),
    timezone: z.string().optional(),
    deadlineEnabled: z.boolean().optional(),
    deadlineHoursBefore: z.number().int().min(1).max(168).optional(),
    sessionReminderEnabled: z.boolean().optional(),
    sessionReminderMinutesBefore: z.number().int().min(1).max(180).optional(),
    weeklyReviewEnabled: z.boolean().optional(),
    weeklyReviewDay: z.number().int().min(0).max(6).optional(),
    weeklyReviewTime: z.string().optional(),
    privacy: z.enum(['full', 'generic']).optional(),
    returnEnabled: z.boolean().optional(),
    idleReduceAfterDays: z.number().int().min(1).max(60).optional(),
  });
  const AiLimitsPatch = z.object({
    dailyTokens: z.number().int().min(0).max(10000000).optional(),
    monthlyTokens: z.number().int().min(0).max(100000000).optional(),
  });
  app.put('/api/settings/:key', async (req, reply) => {
    const { key } = req.params as { key: string };
    const body = req.body as any;
    try {
      if (key === 'planning') {
        const patch = PlanningPatch.parse(body);
        const current = getPlanning(sqlite);
        writeSetting(sqlite, 'planning', { ...current, ...patch, days: { ...current.days, ...(patch.days ?? {}) } });
      } else if (key === 'notifications') {
        const patch = NotificationPatch.parse(body);
        const current = readSetting(sqlite, 'notifications', DEFAULT_NOTIFICATIONS) as Record<string, unknown>;
        writeSetting(sqlite, 'notifications', { ...current, ...patch });
      } else if (key === 'aiLimits') {
        const patch = AiLimitsPatch.parse(body);
        const current = readSetting(sqlite, 'aiLimits', DEFAULT_AI_LIMITS) as Record<string, unknown>;
        writeSetting(sqlite, 'aiLimits', { ...current, ...patch });
      } else if (key === 'pausedPeriods' && Array.isArray(body)) {
        writeSetting(sqlite, 'pausedPeriods', body);
      } else {
        return sendError(reply, 400, 'INVALID_KEY', 'Неизвестный раздел настроек');
      }
      return { ok: true };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- Tasks ----------
  app.get('/api/tasks', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    return { tasks: listTasks(sqlite, q) };
  });

  app.post('/api/tasks', async (req, reply) => {
    try {
      const input = TaskInputSchema.parse(req.body);
      const ctx = { tz: tzOf(), now: new Date() };
      const today = todayInTZ(ctx.tz, ctx.now);
      const status =
        input.status ??
        (input.plannedDate ? (input.plannedDate === today ? 'today' : 'scheduled') : input.plannedStart ? 'today' : 'inbox');
      const task = createTask(sqlite, { ...input, status, plannedDate: input.plannedDate ?? (input.plannedStart ? today : null) }, ctx);
      return reply.code(201).send(task);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post('/api/tasks/quick', async (req, reply) => {
    try {
      const body = z.object({ text: z.string().min(1).max(500), id: z.string().min(1).optional() }).parse(req.body);
      const ctx = { tz: tzOf(), now: new Date() };
      const parsed = parseQuickAdd(body.text, ctx);
      if (!parsed.title) return sendError(reply, 400, 'EMPTY_TITLE', 'Введите название задачи');
      if (body.id && getTask(sqlite, body.id)) return reply.code(201).send(getTask(sqlite, body.id));
      const task = createTask(sqlite, { ...parsed, id: body.id, source: 'quick' }, ctx);
      return reply.code(201).send(task);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get('/api/tasks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const task = getTask(sqlite, id);
    if (!task) return sendError(reply, 404, 'NOT_FOUND', 'Задача не найдена');
    const subtasks = sqlite.prepare('SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at').all(id);
    const history = sqlite.prepare('SELECT * FROM task_history WHERE task_id = ? ORDER BY created_at DESC LIMIT 50').all(id);
    return { ...task, subtasks, history };
  });

  app.patch('/api/tasks/:id', async (req, reply) => {
    try {
      const { id } = req.params as { id: string };
      const patch = TaskPatchSchema.parse(req.body);
      const ctx = { tz: tzOf(), now: new Date() };
      const data: Record<string, unknown> = { ...patch };
      if (patch.plannedDate !== undefined && patch.status === undefined) {
        const today = todayInTZ(ctx.tz, ctx.now);
        if (patch.plannedDate === today) data.status = 'today';
        else if (patch.plannedDate) data.status = 'scheduled';
        else if (patch.plannedDate === null) data.status = 'queued';
      }
      return updateTask(sqlite, id, data, ctx);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.delete('/api/tasks/:id', async (req, reply) => {
    try {
      return deleteTask(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post('/api/tasks/:id/complete', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { actualMinutes?: number };
      return completeTask(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() }, body.actualMinutes);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/:id/uncomplete', async (req, reply) => {
    try {
      return uncompleteTask(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/:id/duplicate', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { newId?: string };
      return reply.code(201).send(duplicateTask(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() }, body.newId));
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/:id/timer/start', async (req, reply) => {
    try {
      return startTimer(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/:id/timer/stop', async (req, reply) => {
    try {
      return stopTimer(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });

  const DeferSchema = z.object({
    option: z.union([
      z.object({ kind: z.literal('hours'), hours: z.number().min(0.5).max(240) }),
      z.object({ kind: z.literal('tomorrow') }),
      z.object({ kind: z.literal('next_free_day') }),
      z.object({ kind: z.literal('next_week') }),
      z.object({ kind: z.literal('until'), date: z.string().min(10) }),
      z.object({ kind: z.literal('queue') }),
      z.object({ kind: z.literal('skip') }),
    ]),
  });
  app.post('/api/tasks/:id/defer', async (req, reply) => {
    try {
      const { option } = DeferSchema.parse(req.body);
      return deferTask(sqlite, (req.params as any).id, option as DeferOption, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/:id/return', async (req, reply) => {
    try {
      return returnDeferredTask(sqlite, (req.params as any).id, { tz: tzOf(), now: new Date() });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/tasks/bulk', async (req, reply) => {
    try {
      const body = z
        .object({
          kind: z.enum(['complete', 'delete', 'queue', 'today', 'inbox', 'defer', 'update']),
          ids: z.array(z.string()).min(1).max(200),
          payload: z.record(z.unknown()).optional(),
        })
        .parse(req.body);
      return { tasks: bulkTasks(sqlite, body, { tz: tzOf(), now: new Date() }) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- Goals ----------
  app.get('/api/goals', async (req) => {
    const includeArchived = (req.query as any).includeArchived === 'true';
    const goals = listGoals(sqlite, includeArchived).map((g) => {
      const p = goalProgress(sqlite, g);
      return { ...g, progress: p };
    });
    return { goals };
  });
  app.post('/api/goals', async (req, reply) => {
    try {
      const input = GoalInputSchema.parse(req.body);
      const id = input.id ?? uid();
      const iso = nowISO();
      sqlite
        .prepare(
          `INSERT INTO goals (id, title, description, category, priority, type, start_value, current_value, target_value, unit, start_date, end_date, status, parent_id, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.title,
          input.description ?? '',
          input.category ?? '',
          input.priority ?? 'p2',
          input.type ?? 'qualitative',
          input.startValue ?? null,
          input.currentValue ?? null,
          input.targetValue ?? null,
          input.unit ?? '',
          input.startDate ?? null,
          input.endDate ?? null,
          input.status ?? 'active',
          input.parentId ?? null,
          input.sortOrder ?? 0,
          iso,
          iso,
        );
      const goal = getGoal(sqlite, id)!;
      return reply.code(201).send({ ...goal, progress: goalProgress(sqlite, goal) });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get('/api/goals/:id', async (req, reply) => {
    const goal = getGoal(sqlite, (req.params as any).id);
    if (!goal) return sendError(reply, 404, 'NOT_FOUND', 'Цель не найдена');
    return computeGoalWithRelations(sqlite, goal);
  });
  app.patch('/api/goals/:id', async (req, reply) => {
    try {
      const id = (req.params as any).id;
      const goal = getGoal(sqlite, id);
      if (!goal) return sendError(reply, 404, 'NOT_FOUND', 'Цель не найдена');
      const patch = GoalInputSchema.partial().parse(req.body);
      const map: Record<string, string> = {
        title: 'title',
        description: 'description',
        category: 'category',
        priority: 'priority',
        type: 'type',
        startValue: 'start_value',
        currentValue: 'current_value',
        targetValue: 'target_value',
        unit: 'unit',
        startDate: 'start_date',
        endDate: 'end_date',
        status: 'status',
        parentId: 'parent_id',
        sortOrder: 'sort_order',
      };
      const sets: string[] = ['updated_at = ?'];
      const params: unknown[] = [nowISO()];
      for (const [k, v] of Object.entries(patch)) {
        if (map[k] && v !== undefined) {
          sets.push(`${map[k]} = ?`);
          params.push(v);
        }
      }
      if (patch.status === 'archived') {
        sets.push('archived_at = ?');
        params.push(nowISO());
      }
      params.push(id);
      sqlite.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      const updated = getGoal(sqlite, id)!;
      return { ...updated, progress: goalProgress(sqlite, updated) };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete('/api/goals/:id', async (req, reply) => {
    const id = (req.params as any).id;
    const iso = nowISO();
    sqlite.prepare('UPDATE goals SET deleted_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, id);
    return { ok: true };
  });
  app.post('/api/goals/:id/metrics', async (req, reply) => {
    try {
      const body = z.object({ value: z.number(), note: z.string().max(1000).optional(), recordedAt: z.string().optional() }).parse(req.body);
      const goal = getGoal(sqlite, (req.params as any).id);
      if (!goal) return sendError(reply, 404, 'NOT_FOUND', 'Цель не найдена');
      const metric = recordGoalMetric(sqlite, goal.id, body.value, body.note ?? '', body.recordedAt ?? nowISO());
      const updated = getGoal(sqlite, goal.id)!;
      return reply.code(201).send({ metric, goal: { ...updated, progress: goalProgress(sqlite, updated) } });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/goals/:id/stages', async (req, reply) => {
    try {
      const body = z
        .object({ title: z.string().min(1).max(300), periodLabel: z.string().max(100).optional(), dueDate: z.string().nullable().optional(), status: z.enum(['planned', 'active', 'done']).optional() })
        .parse(req.body);
      const goal = getGoal(sqlite, (req.params as any).id);
      if (!goal) return sendError(reply, 404, 'NOT_FOUND', 'Цель не найдена');
      const id = uid();
      const iso = nowISO();
      const order = (sqlite.prepare('SELECT COALESCE(MAX(sort_order),0) as m FROM goal_stages WHERE goal_id = ?').get(goal.id) as { m: number }).m + 1;
      sqlite
        .prepare('INSERT INTO goal_stages (id, goal_id, title, period_label, due_date, status, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, goal.id, body.title, body.periodLabel ?? '', body.dueDate ?? null, body.status ?? 'planned', order, iso, iso);
      return reply.code(201).send(sqlite.prepare('SELECT * FROM goal_stages WHERE id = ?').get(id));
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.patch('/api/goals/:id/stages/:stageId', async (req, reply) => {
    const { id, stageId } = req.params as { id: string; stageId: string };
    const body = req.body as any;
    const existing = sqlite.prepare('SELECT * FROM goal_stages WHERE id = ? AND goal_id = ?').get(stageId, id) as any;
    if (!existing) return sendError(reply, 404, 'NOT_FOUND', 'Этап не найден');
    sqlite
      .prepare('UPDATE goal_stages SET title = ?, period_label = ?, due_date = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(body.title ?? existing.title, body.periodLabel ?? existing.period_label, body.dueDate ?? existing.due_date, body.status ?? existing.status, nowISO(), stageId);
    return sqlite.prepare('SELECT * FROM goal_stages WHERE id = ?').get(stageId);
  });
  app.delete('/api/goals/:id/stages/:stageId', async (req, reply) => {
    const { id, stageId } = req.params as { id: string; stageId: string };
    sqlite.prepare('DELETE FROM goal_stages WHERE id = ? AND goal_id = ?').run(stageId, id);
    return { ok: true };
  });

  // ---------- Recurring ----------
  app.get('/api/recurring', async () => {
    const tz = tzOf();
    const now = new Date();
    const today = todayInTZ(tz, now);
    ensureAllCurrentPeriods(sqlite, tz, now);
    const templates = listTemplates(sqlite).map((t) => {
      const current = sqlite
        .prepare('SELECT * FROM recurring_periods WHERE template_id = ? AND period_start <= ? AND period_end >= ? ORDER BY period_start DESC LIMIT 1')
        .get(t.id, today, today) as PeriodRow | undefined;
      const sessions = current
        ? sqlite.prepare('SELECT * FROM recurring_sessions WHERE period_id = ? ORDER BY planned_date, planned_start').all(current.id)
        : [];
      const done = (sessions as any[]).filter((s) => s.status === 'done').length;
      const history = sqlite
        .prepare(
          `SELECT p.*, (SELECT COUNT(*) FROM recurring_sessions s WHERE s.period_id = p.id AND s.status = 'done') as done
           FROM recurring_periods p WHERE p.template_id = ? ORDER BY p.period_start DESC LIMIT 12`,
        )
        .all(t.id);
      return { ...t, weekdays: JSON.parse(t.weekdays || '[]'), currentPeriod: current ?? null, sessions, doneCount: done, history };
    });
    return { templates, today };
  });
  app.post('/api/recurring', async (req, reply) => {
    try {
      const input = RecurringInputSchema.parse(req.body);
      const now = new Date();
      const template = createTemplate(sqlite, input, now);
      ensureAllCurrentPeriods(sqlite, tzOf(), now);
      return reply.code(201).send(template);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.patch('/api/recurring/:id', async (req, reply) => {
    try {
      const patch = RecurringInputSchema.partial().parse(req.body);
      return updateTemplate(sqlite, (req.params as any).id, patch, new Date(), tzOf());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete('/api/recurring/:id', async (req, reply) => {
    const id = (req.params as any).id;
    const iso = nowISO();
    sqlite.prepare('UPDATE recurring_templates SET archived_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, id);
    sqlite.prepare("UPDATE recurring_sessions SET status = 'cancelled', updated_at = ? WHERE template_id = ? AND status = 'planned'").run(iso, id);
    return { ok: true };
  });
  app.post('/api/recurring/:id/pause', async (req, reply) => {
    try {
      const body = z.object({ until: z.string().min(10) }).parse(req.body);
      return updateTemplate(sqlite, (req.params as any).id, { pausedUntil: body.until }, new Date(), tzOf());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/recurring/:id/resume', async (req, reply) => {
    try {
      return updateTemplate(sqlite, (req.params as any).id, { pausedUntil: null }, new Date(), tzOf());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/recurring/sessions/:id/complete', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { actualMinutes?: number; note?: string };
      return completeSession(sqlite, (req.params as any).id, body.actualMinutes, body.note ?? '', new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/recurring/sessions/:id/skip', async (req, reply) => {
    try {
      return skipSession(sqlite, (req.params as any).id, new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/recurring/sessions/:id/uncomplete', async (req, reply) => {
    try {
      return uncompleteSession(sqlite, (req.params as any).id, new Date(), tzOf());
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- Modes ----------
  app.get('/api/modes', async () => ({ modes: listModes(sqlite), active: activeModeInfo(sqlite) }));
  app.post('/api/modes', async (req, reply) => {
    try {
      return reply.code(201).send(createMode(sqlite, ModeInputSchema.parse(req.body), new Date()));
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.patch('/api/modes/:id', async (req, reply) => {
    try {
      const patch = ModeInputSchema.partial().parse(req.body);
      return updateMode(sqlite, (req.params as any).id, patch, new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete('/api/modes/:id', async (req, reply) => {
    try {
      const now = new Date();
      return deleteMode(sqlite, (req.params as any).id, tzOf(), now);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/modes/:id/activate', async (req, reply) => {
    try {
      const body = z.object({ until: z.string().nullable().optional(), reason: z.string().optional() }).parse(req.body ?? {});
      const now = new Date();
      const tz = tzOf();
      return activateMode(sqlite, (req.params as any).id, { reason: body.reason ?? 'manual', until: body.until ?? undefined, tz }, tz, now);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get('/api/modes/history/list', async () => ({ history: modeHistory(sqlite) }));

  // ---------- Planner & rescue ----------
  app.get('/api/planner/capacity', async () => {
    const tz = tzOf();
    return capacityOverview(sqlite, tz, new Date());
  });
  app.post('/api/planner/auto', async (req, reply) => {
    try {
      const body = z
        .object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          includeExisting: z.boolean().optional(),
          allowReserve: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      const now = new Date();
      const result = autoPlan(sqlite, { ...body, tz: tzOf(), now });
      return result;
    } catch (e) {
      return handleError(reply, e);
    }
  });
  const RescueSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('minutes_left'), minutes: z.number().int().min(5).max(720) }),
    z.object({ action: z.literal('free_today') }),
    z.object({ action: z.literal('free_days'), days: z.number().int().min(1).max(30) }),
    z.object({ action: z.literal('lighten_week') }),
    z.object({ action: z.literal('pause_regular'), until: z.string().min(10) }),
    z.object({ action: z.literal('replan_week') }),
  ]);
  app.post('/api/rescue/preview', async (req, reply) => {
    try {
      const body = RescueSchema.parse(req.body) as RescueRequest;
      return previewRescue(sqlite, body, tzOf(), new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/rescue/apply', async (req, reply) => {
    try {
      const body = RescueSchema.parse(req.body) as RescueRequest;
      const result = applyRescue(sqlite, body, tzOf(), new Date());
      logHistory(sqlite, { changeType: 'rescue', summary: `Перепланирование: ${body.action}`, createdAt: nowISO() });
      return result;
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/rescue/undo', async () => {
    return undoLastRescue(sqlite);
  });

  app.post('/api/recovery/apply', async (req, reply) => {
    try {
      const body = z.object({ lighten: z.boolean().optional() }).parse(req.body ?? {});
      return applyRecovery(sqlite, config, body, new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- Stats & history ----------
  app.get('/api/stats', async (req, reply) => {
    try {
      const q = req.query as Record<string, string | undefined>;
      const tz = tzOf();
      const today = todayInTZ(tz, new Date());
      let from = q.from;
      let to = q.to;
      if (q.period && !from) {
        if (q.period === 'day') {
          from = today;
          to = today;
        } else if (q.period === 'week') {
          from = startOfWeek(today);
          to = endOfWeek(today);
        } else if (q.period === 'month') {
          from = startOfMonth(today);
          to = endOfMonth(today);
        } else if (q.period === 'quarter') {
          from = startOfQuarter(today);
          to = endOfQuarter(today);
        } else if (q.period === 'year') {
          from = startOfYear(today);
          to = endOfYear(today);
        }
      }
      if (!from || !to) return sendError(reply, 400, 'INVALID_RANGE', 'Укажите период');
      return computePeriodStats(sqlite, from, to, tz);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get('/api/stats/calendar', async (req) => {
    const year = Number((req.query as any).year) || new Date().getFullYear();
    return { year, days: calendarActivity(sqlite, year, tzOf()) };
  });
  app.get('/api/stats/weekly-check', async () => weeklyEfficiencyCheck(sqlite, tzOf(), new Date()));
  app.get('/api/stats/history', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.min(500, Number(q.limit) || 100);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.from) {
      where.push('substr(h.created_at,1,10) >= ?');
      params.push(q.from);
    }
    if (q.to) {
      where.push('substr(h.created_at,1,10) <= ?');
      params.push(q.to);
    }
    if (q.type) {
      where.push('h.change_type = ?');
      params.push(q.type);
    }
    const sql = `SELECT h.*, COALESCE(t.title, '') as task_title FROM task_history h LEFT JOIN tasks t ON t.id = h.task_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY h.created_at DESC LIMIT ?`;
    return { events: sqlite.prepare(sql).all(...params, limit) };
  });

  // ---------- Ideas ----------
  app.get('/api/ideas', async () => ({
    ideas: sqlite.prepare('SELECT * FROM ideas WHERE deleted_at IS NULL ORDER BY created_at DESC').all(),
  }));
  app.post('/api/ideas', async (req, reply) => {
    try {
      const input = IdeaInputSchema.parse(req.body);
      const id = input.id ?? uid();
      const iso = nowISO();
      sqlite
        .prepare('INSERT INTO ideas (id, title, description, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.title, input.description ?? '', input.category ?? '', iso, iso);
      return reply.code(201).send(sqlite.prepare('SELECT * FROM ideas WHERE id = ?').get(id));
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.patch('/api/ideas/:id', async (req, reply) => {
    try {
      const id = (req.params as any).id;
      const existing = sqlite.prepare('SELECT * FROM ideas WHERE id = ? AND deleted_at IS NULL').get(id) as any;
      if (!existing) return sendError(reply, 404, 'NOT_FOUND', 'Идея не найдена');
      const patch = IdeaInputSchema.partial().parse(req.body);
      sqlite
        .prepare('UPDATE ideas SET title = ?, description = ?, category = ?, updated_at = ? WHERE id = ?')
        .run(patch.title ?? existing.title, patch.description ?? existing.description, patch.category ?? existing.category, nowISO(), id);
      return sqlite.prepare('SELECT * FROM ideas WHERE id = ?').get(id);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete('/api/ideas/:id', async (req, reply) => {
    const iso = nowISO();
    sqlite.prepare('UPDATE ideas SET deleted_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, (req.params as any).id);
    return { ok: true };
  });
  app.post('/api/ideas/:id/convert', async (req, reply) => {
    try {
      const id = (req.params as any).id;
      const idea = sqlite.prepare('SELECT * FROM ideas WHERE id = ? AND deleted_at IS NULL').get(id) as any;
      if (!idea) return sendError(reply, 404, 'NOT_FOUND', 'Идея не найдена');
      const ctx = { tz: tzOf(), now: new Date() };
      if (idea.converted_task_id) {
        const existing = getTask(sqlite, idea.converted_task_id);
        if (existing) return existing;
      }
      const status = (req.body as any)?.status ?? 'inbox';
      const taskId = (req.body as any)?.taskId;
      const task = createTask(
        sqlite,
        {
          id: typeof taskId === 'string' && taskId ? taskId : undefined,
          title: idea.title,
          description: idea.description,
          category: idea.category,
          status,
          plannedDate: status === 'today' ? todayInTZ(ctx.tz, ctx.now) : null,
          source: 'idea',
        },
        ctx,
      );
      sqlite.prepare('UPDATE ideas SET converted_task_id = ?, updated_at = ? WHERE id = ?').run(task.id, nowISO(), id);
      return reply.code(201).send(task);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- Weekly review ----------
  app.get('/api/weekly-review', async (req) => {
    const tz = tzOf();
    const q = req.query as any;
    const today = todayInTZ(tz, new Date());
    const weekStart = q.weekStart ?? startOfWeek(today);
    const weekEnd = endOfWeek(weekStart);
    const stats = computePeriodStats(sqlite, weekStart, weekEnd, tz);
    const review = sqlite.prepare('SELECT * FROM weekly_reviews WHERE week_start = ?').get(weekStart) ?? null;
    const nextWeekStart = addDays(weekStart, 7);
    const planning = getPlanning(sqlite);
    let availableNextWeekMinutes = 0;
    for (let i = 0; i < 7; i++) availableNextWeekMinutes += plannedCapacity(planning, addDays(nextWeekStart, i));
    return {
      weekStart,
      weekEnd,
      nextWeekStart,
      stats,
      review,
      availableNextWeekMinutes,
      suggestions: stats.planCompletionPercent !== null && stats.planCompletionPercent < 70 ? ['Снизить недельные нормы или включить облегчённый режим'] : [],
    };
  });
  app.post('/api/weekly-review', async (req, reply) => {
    try {
      const body = z
        .object({
          weekStart: z.string().optional(),
          answers: z.record(z.unknown()).optional(),
          generatePlan: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      const tz = tzOf();
      const now = new Date();
      const today = todayInTZ(tz, now);
      const weekStart = body.weekStart ?? startOfWeek(today);
      const answers = body.answers ?? {};
      const id = uid();
      let planSummary = 'План на следующую неделю не сформирован';
      if (body.generatePlan !== false) {
        const nextStart = addDays(weekStart, 7);
        const plan = autoPlan(sqlite, {
          startDate: nextStart,
          endDate: addDays(nextStart, 6),
          includeExisting: false,
          tz,
          now,
        });
        planSummary = `Запланировано задач: ${plan.scheduled.length}${plan.unscheduled.length ? `, не поместилось: ${plan.unscheduled.length}` : ''}`;
      }
      sqlite
        .prepare(
          `INSERT INTO weekly_reviews (id, week_start, answers, plan_summary, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(week_start) DO UPDATE SET answers = excluded.answers, plan_summary = excluded.plan_summary, created_at = excluded.created_at`,
        )
        .run(id, weekStart, JSON.stringify(answers), planSummary, now.toISOString());
      return { ok: true, planSummary, review: sqlite.prepare('SELECT * FROM weekly_reviews WHERE week_start = ?').get(weekStart) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // ---------- AI ----------
  app.get('/api/ai/threads', async () => ({
    threads: sqlite.prepare('SELECT * FROM ai_threads ORDER BY updated_at DESC').all(),
    usage: aiUsageSummary(sqlite),
    configured: Boolean(config.deepseekApiKey),
    model: config.deepseekModel,
  }));
  app.post('/api/ai/threads', async (req, reply) => {
    const body = (req.body ?? {}) as { title?: string };
    const id = uid();
    const iso = nowISO();
    sqlite
      .prepare('INSERT INTO ai_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, (body.title ?? 'Новый диалог').slice(0, 120), iso, iso);
    return reply.code(201).send(sqlite.prepare('SELECT * FROM ai_threads WHERE id = ?').get(id));
  });
  app.delete('/api/ai/threads/:id', async (req, reply) => {
    sqlite.prepare('DELETE FROM ai_threads WHERE id = ?').run((req.params as any).id);
    return { ok: true };
  });
  app.get('/api/ai/threads/:id/messages', async (req, reply) => {
    const id = (req.params as any).id;
    const thread = sqlite.prepare('SELECT * FROM ai_threads WHERE id = ?').get(id);
    if (!thread) return sendError(reply, 404, 'NOT_FOUND', 'Диалог не найден');
    const messages = sqlite.prepare('SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY created_at').all(id) as any[];
    const proposals = sqlite.prepare('SELECT * FROM ai_proposals WHERE thread_id = ? ORDER BY created_at').all(id) as any[];
    const proposalsById = new Map(proposals.map((p) => [p.id, { ...p, actions: JSON.parse(p.actions) }]));
    return {
      thread,
      messages: messages.map((m) => {
        let proposal = null;
        try {
          const meta = JSON.parse(m.meta || '{}');
          if (meta.proposalId && proposalsById.has(meta.proposalId)) proposal = proposalsById.get(meta.proposalId);
        } catch {
          /* ignore */
        }
        return { ...m, meta: undefined, proposal };
      }),
    };
  });
  app.post('/api/ai/chat', async (req, reply) => {
    try {
      const body = z.object({ threadId: z.string().optional(), content: z.string().min(1).max(4000) }).parse(req.body);
      const tz = tzOf();
      const now = new Date();
      let threadId = body.threadId;
      if (!threadId) {
        threadId = uid();
        const iso = now.toISOString();
        sqlite.prepare('INSERT INTO ai_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
          threadId,
          body.content.slice(0, 80),
          iso,
          iso,
        );
      } else if (!sqlite.prepare('SELECT id FROM ai_threads WHERE id = ?').get(threadId)) {
        return sendError(reply, 404, 'NOT_FOUND', 'Диалог не найден');
      }
      const userMessage = {
        id: uid(),
        thread_id: threadId,
        role: 'user',
        content: body.content,
        created_at: now.toISOString(),
      };
      sqlite
        .prepare('INSERT INTO ai_messages (id, thread_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userMessage.id, threadId, 'user', userMessage.content, '{}', userMessage.created_at);
      const result = await chatWithDeepSeek(sqlite, config, { threadId, content: body.content, tz, now });
      if (result.message && !result.proposal) {
        const msg = result.message as Record<string, any>;
        const exists = sqlite.prepare('SELECT id FROM ai_messages WHERE id = ?').get(msg.id);
        if (!exists) {
          sqlite
            .prepare('INSERT INTO ai_messages (id, thread_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(msg.id, threadId, 'assistant', String(msg.content ?? ''), '{}', msg.created_at ?? now.toISOString());
          sqlite.prepare('UPDATE ai_threads SET updated_at = ? WHERE id = ?').run(now.toISOString(), threadId);
        }
      }
      return { threadId, userMessage, ...result };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post('/api/ai/proposals/:id/confirm', async (req, reply) => {
    try {
      const body = z.object({ confirm: z.boolean() }).parse(req.body);
      const result = confirmProposal(sqlite, (req.params as any).id, body.confirm, tzOf(), new Date());
      return result;
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get('/api/ai/usage', async () => aiUsageSummary(sqlite));

  // ---------- Push ----------
  app.get('/api/push/vapid', async () => ({
    configured: isPushConfigured(config),
    publicKey: config.vapidPublicKey || null,
  }));
  app.post('/api/push/subscribe', async (req, reply) => {
    try {
      const body = z
        .object({
          endpoint: z.string().url(),
          keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
        })
        .parse(req.body);
      return saveSubscription(sqlite, body, new Date());
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete('/api/push/subscribe', async (req) => {
    const endpoint = (req.body as any)?.endpoint as string | undefined;
    if (endpoint) removeSubscriptionByEndpoint(sqlite, endpoint);
    return { ok: true };
  });
  app.get('/api/push/status', async () => ({
    configured: isPushConfigured(config),
    subscriptions: listSubscriptions(sqlite).map((s) => ({ id: s.id, created_at: s.created_at, last_used_at: s.last_used_at })),
  }));
  app.post('/api/push/test', async (req, reply) => {
    if (!isPushConfigured(config)) {
      return sendError(reply, 503, 'PUSH_NOT_CONFIGURED', 'Push-уведомления не настроены: нужны VAPID-ключи на сервере');
    }
    const result = await sendPushToAll(sqlite, config, {
      title: 'OpenGoal',
      body: 'Тестовое уведомление. Всё работает.',
      url: '/today',
      tag: 'test',
    });
    return result;
  });

  // ---------- Sync ----------
  app.post('/api/sync', async (req, reply) => {
    try {
      const body = z.object({ ops: z.array(z.object({ opId: z.string().min(1).max(100), type: z.string().min(1), payload: z.record(z.unknown()), clientUpdatedAt: z.string().optional() })).max(500) }).parse(req.body);
      const results = applySyncOps(sqlite, body.ops as unknown as SyncOp[], tzOf(), new Date());
      return { results, serverTime: nowISO() };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api')) return sendError(reply, 404, 'NOT_FOUND', 'Метод не найден');
    return reply.code(404).send({ error: 'NOT_FOUND' });
  });

  return app;
}

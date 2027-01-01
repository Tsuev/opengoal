import { kvGet, kvSet, outboxAdd } from './idb';

let csrfToken = '';

export class ApiError extends Error {
  status: number;
  code: string;
  issues?: unknown;
  constructor(status: number, code: string, message: string, issues?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

export function setCsrfToken(token: string) {
  csrfToken = token;
  try {
    document.cookie = `og_csrf=${token}; path=/; max-age=${10 * 365 * 24 * 3600}; samesite=lax`;
  } catch {
    /* ignore */
  }
}

export function readCsrfFromCookie(): string {
  try {
    const match = document.cookie.match(/(?:^|;\s*)og_csrf=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

function getCsrf(): string {
  return csrfToken || readCsrfFromCookie();
}

function networkError(e: unknown): boolean {
  return e instanceof TypeError || (e instanceof Error && /fetch|network|load failed/i.test(e.message));
}

interface MutationOffline {
  type: string;
  payload: Record<string, unknown>;
  optimistic?: () => unknown;
}

async function parseResponse(res: Response): Promise<any> {
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const code = data?.error ?? `HTTP_${res.status}`;
    const message = data?.message ?? 'Ошибка запроса';
    if (res.status === 401) window.dispatchEvent(new CustomEvent('og:unauthorized'));
    throw new ApiError(res.status, code, message, data?.issues);
  }
  return data;
}

export async function apiGet<T>(url: string, opts: { cache?: boolean } = {}): Promise<T> {
  const cacheKey = `cache:${url}`;
  try {
    const res = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
    const data = await parseResponse(res);
    if (opts.cache !== false) void kvSet(cacheKey, data);
    return data as T;
  } catch (e) {
    if (networkError(e)) {
      const cached = await kvGet<T>(cacheKey);
      if (cached !== undefined) return cached;
    }
    throw e;
  }
}

export async function apiSend<T>(method: string, url: string, body?: unknown, offline?: MutationOffline): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const csrf = getCsrf();
  if (csrf) headers['x-csrf-token'] = csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';

  if (typeof navigator !== 'undefined' && navigator.onLine === false && offline) {
    await enqueue(offline);
    return markOffline(offline.optimistic ? offline.optimistic() : { offline: true }) as T;
  }
  try {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return (await parseResponse(res)) as T;
  } catch (e) {
    if (networkError(e) && offline) {
      await enqueue(offline);
      return markOffline(offline.optimistic ? offline.optimistic() : { offline: true }) as T;
    }
    if (networkError(e)) {
      throw new ApiError(0, 'OFFLINE', 'Нет соединения с сервером. Действие станет доступно после подключения к интернету.');
    }
    throw e;
  }
}

function markOffline<T>(result: T): T {
  if (result && typeof result === 'object') {
    try {
      Object.defineProperty(result as object, 'offline', { value: true, enumerable: false, configurable: true });
    } catch {
      /* ignore */
    }
  }
  return result;
}

async function enqueue(offline: MutationOffline) {
  const opId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  await outboxAdd({
    opId,
    type: offline.type,
    payload: offline.payload,
    clientUpdatedAt: new Date().toISOString(),
  });
  window.dispatchEvent(new CustomEvent('og:offline-queued'));
}

export const api = {
  get: apiGet,
  post: <T>(url: string, body?: unknown, offline?: MutationOffline) => apiSend<T>('POST', url, body ?? {}, offline),
  put: <T>(url: string, body?: unknown, offline?: MutationOffline) => apiSend<T>('PUT', url, body ?? {}, offline),
  patch: <T>(url: string, body?: unknown, offline?: MutationOffline) => apiSend<T>('PATCH', url, body ?? {}, offline),
  delete: <T>(url: string, body?: unknown, offline?: MutationOffline) => apiSend<T>('DELETE', url, body, offline),
};

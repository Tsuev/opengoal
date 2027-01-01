import { reactive } from 'vue';
import { outboxAll, outboxDelete } from './idb';
import { ApiError, setCsrfToken, readCsrfFromCookie } from './api';

export const syncState = reactive({
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  pending: 0,
  syncing: false,
  lastSyncAt: null as string | null,
  conflicts: 0,
  error: '' as string,
});

let flushing = false;

export async function refreshPending() {
  const ops = await outboxAll();
  syncState.pending = ops.length;
}

export async function flushOutbox(): Promise<void> {
  if (flushing) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    syncState.online = false;
    await refreshPending();
    return;
  }
  flushing = true;
  syncState.syncing = true;
  syncState.error = '';
  try {
    const ops = await outboxAll();
    if (!ops.length) {
      syncState.pending = 0;
      syncState.lastSyncAt = new Date().toISOString();
      return;
    }
    const res = await fetch('/api/sync', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'x-csrf-token': readCsrfFromCookie(),
      },
      body: JSON.stringify({
        ops: ops.map((o) => ({
          opId: o.opId,
          type: o.type,
          payload: o.payload,
          clientUpdatedAt: o.clientUpdatedAt,
        })),
      }),
    });
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent('og:unauthorized'));
      return;
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!res.ok || !data?.results) {
      syncState.error = data?.message ?? 'Не удалось синхронизировать изменения';
      return;
    }
    const doneIds: number[] = [];
    let conflicts = 0;
    const byOp = new Map<string, any>();
    for (const r of data.results as any[]) byOp.set(r.opId, r);
    for (const op of ops) {
      const result = byOp.get(op.opId);
      if (!result) continue;
      if (result.status === 'applied' || result.status === 'duplicate') doneIds.push(op.id!);
      else if (result.status === 'conflict') {
        conflicts++;
        doneIds.push(op.id!);
      } else if (result.status === 'error') {
        // Validation/logic error: drop the op to avoid blocking the queue forever.
        doneIds.push(op.id!);
        syncState.error = result.error ?? 'Операция отклонена сервером';
      }
    }
    await outboxDelete(doneIds);
    syncState.conflicts += conflicts;
    syncState.lastSyncAt = new Date().toISOString();
    await refreshPending();
    if (doneIds.length) window.dispatchEvent(new CustomEvent('og:synced'));
  } catch (e) {
    if (e instanceof ApiError) syncState.error = e.message;
    else syncState.error = 'Нет связи с сервером';
  } finally {
    flushing = false;
    syncState.syncing = false;
  }
}

export function initSync() {
  if (typeof window === 'undefined') return;
  window.addEventListener('online', () => {
    syncState.online = true;
    void flushOutbox();
  });
  window.addEventListener('offline', () => {
    syncState.online = false;
  });
  window.addEventListener('og:offline-queued', () => {
    void refreshPending();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && syncState.pending > 0) void flushOutbox();
  });
  void refreshPending();
}

export async function manualSync() {
  await flushOutbox();
  if (!syncState.error) window.dispatchEvent(new CustomEvent('og:synced'));
}

export function setSyncCsrf(token: string) {
  setCsrfToken(token);
}

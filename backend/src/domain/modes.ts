import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readSetting, writeSetting } from '../db.js';
import { todayInTZ } from './dates.js';
import { applyModeToTemplates, type RecurringTemplateRow } from './recurring.js';

export interface LoadModeRow {
  id: string;
  name: string;
  description: string;
  builtin: number;
  items: string;
  created_at: string;
  updated_at: string;
}

export function parseModeItems(mode: LoadModeRow) {
  try {
    return JSON.parse(mode.items) as Array<{
      templateId?: string | null;
      title: string;
      category?: string;
      count: number;
      minutes?: number;
      normType?: string;
    }>;
  } catch {
    return [];
  }
}

export function listModes(sqlite: Database.Database) {
  return (sqlite.prepare('SELECT * FROM load_modes ORDER BY builtin DESC, created_at').all() as LoadModeRow[]).map((m) => ({
    ...m,
    items: parseModeItems(m),
  }));
}

export function getMode(sqlite: Database.Database, id: string) {
  const m = sqlite.prepare('SELECT * FROM load_modes WHERE id = ?').get(id) as LoadModeRow | undefined;
  if (!m) return undefined;
  return { ...m, items: parseModeItems(m) };
}

export function createMode(
  sqlite: Database.Database,
  input: { id?: string; name: string; description?: string; items: any[] },
  now: Date,
) {
  const id = input.id ?? randomUUID();
  const iso = now.toISOString();
  sqlite
    .prepare('INSERT INTO load_modes (id, name, description, builtin, items, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)')
    .run(id, input.name, input.description ?? '', JSON.stringify(input.items ?? []), iso, iso);
  return getMode(sqlite, id)!;
}

export function updateMode(sqlite: Database.Database, id: string, patch: Record<string, any>, now: Date) {
  const existing = sqlite.prepare('SELECT * FROM load_modes WHERE id = ?').get(id) as LoadModeRow | undefined;
  if (!existing) throw new Error('NOT_FOUND');
  const iso = now.toISOString();
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [iso];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(patch.name);
  }
  if (patch.description !== undefined) {
    sets.push('description = ?');
    params.push(patch.description);
  }
  if (patch.items !== undefined) {
    sets.push('items = ?');
    params.push(JSON.stringify(patch.items));
  }
  params.push(id);
  sqlite.prepare(`UPDATE load_modes SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return getMode(sqlite, id)!;
}

export function deleteMode(sqlite: Database.Database, id: string, tz: string, now: Date) {
  const existing = sqlite.prepare('SELECT * FROM load_modes WHERE id = ?').get(id) as LoadModeRow | undefined;
  if (!existing) throw new Error('NOT_FOUND');
  if (existing.builtin) throw new Error('BUILTIN_MODE');
  const active = readSetting(sqlite, 'activeModeId', 'normal') as string;
  if (active === id) activateMode(sqlite, 'normal', { reason: 'mode_deleted' }, tz, now);
  sqlite.prepare('DELETE FROM load_modes WHERE id = ?').run(id);
  return { ok: true };
}

export function activateMode(
  sqlite: Database.Database,
  modeId: string,
  options: { reason?: string; until?: string; tz?: string; now?: Date },
  tz: string,
  now: Date,
) {
  const target = getMode(sqlite, modeId);
  if (!target) throw new Error('NOT_FOUND');
  const today = todayInTZ(options.tz ?? tz, now);
  const currentId = readSetting(sqlite, 'activeModeId', 'normal') as string;
  const iso = now.toISOString();

  // close open history entries
  sqlite.prepare('UPDATE mode_history SET ended_at = ? WHERE ended_at IS NULL').run(iso);

  if (options.until && options.until >= today) {
    sqlite.prepare('UPDATE mode_schedules SET ended_at = ? WHERE ended_at IS NULL').run(iso);
    sqlite
      .prepare(
        'INSERT INTO mode_schedules (id, mode_id, previous_mode_id, starts_on, ends_on, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      )
      .run(randomUUID(), modeId, currentId, today, options.until, iso);
  } else {
    // Permanent switch cancels pending temporary windows.
    sqlite.prepare('UPDATE mode_schedules SET ended_at = ? WHERE ended_at IS NULL').run(iso);
  }

  writeSetting(sqlite, 'activeModeId', modeId);
  sqlite
    .prepare('INSERT INTO mode_history (id, mode_id, mode_name, started_at, ended_at, reason) VALUES (?, ?, ?, ?, NULL, ?)')
    .run(randomUUID(), target.id, target.name, iso, options.reason ?? 'manual');
  applyModeToTemplates(
    sqlite,
    {
      id: target.id,
      name: target.name,
      builtin: target.builtin,
      items: target.items,
    },
    today,
    now,
  );
  if (modeId === 'crisis') {
    // Crisis mode leaves only real deadlines and manually pinned tasks in the plan.
    const planTasks = sqlite
      .prepare(
        "SELECT id, title FROM tasks WHERE deleted_at IS NULL AND pinned = 0 AND (deadline IS NULL OR deadline = '') AND status IN ('today','scheduled','in_progress')",
      )
      .all() as Array<{ id: string; title: string }>;
    for (const t of planTasks) {
      sqlite
        .prepare("UPDATE tasks SET status = 'queued', planned_date = NULL, planned_start = NULL, planned_end = NULL, updated_at = ? WHERE id = ?")
        .run(iso, t.id);
      sqlite
        .prepare(
          "INSERT INTO task_history (id, task_id, change_type, field, old_value, new_value, summary, created_at) VALUES (?, ?, 'crisis_unplanned', '', NULL, NULL, ?, ?)",
        )
        .run(randomUUID(), t.id, `Убрана из плана в кризисном режиме: «${t.title}»`, iso);
    }
  }
  return { activeModeId: modeId, until: options.until ?? null, previousModeId: options.until ? currentId : null };
}

export function processModeSchedules(sqlite: Database.Database, tz: string, now: Date) {
  const today = todayInTZ(tz, now);
  const due = sqlite
    .prepare('SELECT * FROM mode_schedules WHERE ended_at IS NULL AND ends_on < ? AND starts_on <= ?')
    .all(today, today) as Array<{ id: string; mode_id: string; previous_mode_id: string | null; ends_on: string }>;
  for (const row of due) {
    const previous = row.previous_mode_id && getMode(sqlite, row.previous_mode_id) ? row.previous_mode_id : 'normal';
    sqlite.prepare('UPDATE mode_schedules SET ended_at = ? WHERE id = ?').run(now.toISOString(), row.id);
    activateMode(sqlite, previous, { reason: 'auto_return' }, tz, now);
  }
  return due.length;
}

export function activeModeInfo(sqlite: Database.Database) {
  const activeId = readSetting(sqlite, 'activeModeId', 'normal') as string;
  const mode = getMode(sqlite, activeId) ?? getMode(sqlite, 'normal');
  const schedule = sqlite
    .prepare('SELECT * FROM mode_schedules WHERE mode_id = ? AND ended_at IS NULL ORDER BY ends_on DESC LIMIT 1')
    .get(activeId);
  return { mode, schedule: schedule ?? null };
}

export function modeHistory(sqlite: Database.Database, limit = 100) {
  return sqlite.prepare('SELECT * FROM mode_history ORDER BY started_at DESC LIMIT ?').all(limit);
}

export function templatesForMode(sqlite: Database.Database): RecurringTemplateRow[] {
  return sqlite.prepare('SELECT * FROM recurring_templates WHERE archived_at IS NULL').all() as RecurringTemplateRow[];
}

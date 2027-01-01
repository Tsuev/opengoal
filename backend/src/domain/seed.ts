import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { getMeta, setMeta, readSetting } from '../db.js';
import { createTemplate, ensureAllCurrentPeriods, updateTemplate } from './recurring.js';
import { getMode } from './modes.js';

interface SeedGoal {
  title: string;
  category: string;
  type: 'increase' | 'decrease' | 'qualitative' | 'stages' | 'maintain' | 'accumulate';
  startValue?: number | null;
  currentValue?: number | null;
  targetValue?: number | null;
  unit?: string;
  priority?: string;
  description?: string;
}

export const INITIAL_GOALS_2027: SeedGoal[] = [
  // Здоровье
  { title: 'Достичь веса 95 кг', category: 'Здоровье', type: 'decrease', startValue: 110, currentValue: 110, targetValue: 95, unit: 'кг', priority: 'p1' },
  { title: 'Удерживать вес минимум два месяца', category: 'Здоровье', type: 'maintain', targetValue: 95, unit: 'кг', priority: 'p2' },
  { title: 'Регулярно заниматься спортом', category: 'Здоровье', type: 'qualitative', priority: 'p1' },
  { title: 'Вести историю изменения веса', category: 'Здоровье', type: 'qualitative', priority: 'p3' },
  { title: 'Наладить режим сна', category: 'Здоровье', type: 'qualitative', priority: 'p2' },
  // OpenDeploy
  { title: 'Достичь 50 000 ₽ MRR', category: 'OpenDeploy', type: 'increase', startValue: 0, currentValue: 0, targetValue: 50000, unit: '₽', priority: 'p0' },
  { title: 'Удерживать MRR минимум три месяца', category: 'OpenDeploy', type: 'maintain', targetValue: 50000, unit: '₽', priority: 'p1' },
  { title: 'Достичь 30 000 ₽ чистой ежемесячной прибыли', category: 'OpenDeploy', type: 'increase', startValue: 0, currentValue: 0, targetValue: 30000, unit: '₽', priority: 'p1' },
  { title: 'Получить 150–200 платящих клиентов', category: 'OpenDeploy', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 200, unit: 'клиентов', priority: 'p1' },
  { title: 'Достичь 5000 регистраций', category: 'OpenDeploy', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 5000, unit: 'регистраций', priority: 'p1' },
  { title: 'Достичь 1000 опубликованных сайтов', category: 'OpenDeploy', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 1000, unit: 'сайтов', priority: 'p1' },
  { title: 'Развить узнаваемость бренда', category: 'OpenDeploy', type: 'qualitative', priority: 'p2' },
  { title: 'Наладить стабильное привлечение пользователей', category: 'OpenDeploy', type: 'qualitative', priority: 'p1' },
  { title: 'Найти три стабильных канала продвижения', category: 'OpenDeploy', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 3, unit: 'канала', priority: 'p1' },
  // Профессиональное развитие
  { title: 'Стать полноценным Fullstack-разработчиком', category: 'Профессиональное развитие', type: 'stages', priority: 'p1' },
  { title: 'Изучить Node.js и NestJS', category: 'Профессиональное развитие', type: 'qualitative', priority: 'p1' },
  { title: 'Углубиться в PostgreSQL', category: 'Профессиональное развитие', type: 'qualitative', priority: 'p2' },
  { title: 'Изучить Redis и очереди задач', category: 'Профессиональное развитие', type: 'qualitative', priority: 'p2' },
  { title: 'Изучить системный дизайн', category: 'Профессиональное развитие', type: 'qualitative', priority: 'p2' },
  { title: 'Изучить Go', category: 'Профессиональное развитие', type: 'stages', priority: 'p1' },
  { title: 'Разработать полноценный production-сервис на Go', category: 'Профессиональное развитие', type: 'qualitative', priority: 'p1' },
  // Английский
  { title: 'Определить первоначальный уровень английского', category: 'Английский язык', type: 'qualitative', priority: 'p1' },
  { title: 'Достичь уровня B2', category: 'Английский язык', type: 'stages', priority: 'p1' },
  { title: 'Регулярно заниматься разговорной практикой', category: 'Английский язык', type: 'qualitative', priority: 'p1' },
  { title: 'Пройти техническое собеседование на английском', category: 'Английский язык', type: 'qualitative', priority: 'p2' },
  { title: 'Научиться читать техническую документацию без переводчика', category: 'Английский язык', type: 'qualitative', priority: 'p2' },
  // Финансы
  { title: 'Создать финансовую подушку на 6 месяцев', category: 'Финансы', type: 'stages', priority: 'p1' },
  { title: 'Иметь два источника дохода', category: 'Финансы', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 2, unit: 'источника', priority: 'p2' },
  { title: 'Достичь совокупного дохода 200 000 ₽ в месяц', category: 'Финансы', type: 'increase', startValue: 0, currentValue: 0, targetValue: 200000, unit: '₽', priority: 'p2' },
  // Личный бренд
  { title: 'Достичь 10 000 подписчиков', category: 'Личный бренд', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 10000, unit: 'подписчиков', priority: 'p2' },
  { title: 'Опубликовать 100 экспертных роликов', category: 'Личный бренд', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 100, unit: 'роликов', priority: 'p2' },
  { title: 'Написать 12 технических статей', category: 'Личный бренд', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 12, unit: 'статей', priority: 'p2' },
  { title: 'Выступить на трёх мероприятиях', category: 'Личный бренд', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 3, unit: 'выступления', priority: 'p3' },
  // Семья и личное развитие
  { title: 'Один свободный день в неделю', category: 'Семья и личное развитие', type: 'maintain', targetValue: 1, unit: 'день', priority: 'p1' },
  { title: 'Регулярное чтение', category: 'Семья и личное развитие', type: 'qualitative', priority: 'p3' },
  { title: 'Прочитать 12 книг', category: 'Семья и личное развитие', type: 'accumulate', startValue: 0, currentValue: 0, targetValue: 12, unit: 'книг', priority: 'p3' },
  { title: 'Время с семьёй', category: 'Семья и личное развитие', type: 'qualitative', priority: 'p2' },
  { title: 'Духовное развитие', category: 'Семья и личное развитие', type: 'qualitative', priority: 'p2' },
  { title: 'Регулярное чтение Корана', category: 'Семья и личное развитие', type: 'qualitative', priority: 'p2' },
];

export function seedInitialData(sqlite: Database.Database, tz: string, now: Date = new Date()) {
  if (getMeta(sqlite, 'initial_goals_imported') === 'true') {
    return { imported: false, alreadyImported: true, goalsCreated: 0, templatesCreated: 0 };
  }
  const run = sqlite.transaction(() => {
    const iso = now.toISOString();
    const year = now.getFullYear();
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;
    let order = 0;
    const goalIds: Record<string, string> = {};
    const insGoal = sqlite.prepare(
      `INSERT INTO goals (id, title, description, category, priority, type, start_value, current_value, target_value, unit, start_date, end_date, status, parent_id, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?)`,
    );
    for (const g of INITIAL_GOALS_2027) {
      const id = randomUUID();
      goalIds[g.title] = id;
      insGoal.run(
        id,
        g.title,
        g.description ?? '',
        g.category,
        g.priority ?? 'p2',
        g.type,
        g.startValue ?? null,
        g.currentValue ?? null,
        g.targetValue ?? null,
        g.unit ?? '',
        startDate,
        endDate,
        order++,
        iso,
        iso,
      );
    }

    const templates = [
      { title: 'Английский', category: 'Английский язык', normCount: 5, standardMinutes: 30, goalTitle: 'Достичь уровня B2' },
      { title: 'Спорт', category: 'Здоровье', normCount: 3, standardMinutes: 45, goalTitle: 'Регулярно заниматься спортом' },
      { title: 'Разработка OpenDeploy', category: 'OpenDeploy', normCount: 2, standardMinutes: 60, goalTitle: 'Достичь 50 000 ₽ MRR' },
      { title: 'Маркетинг и контент', category: 'OpenDeploy', normCount: 3, standardMinutes: 45, goalTitle: 'Наладить стабильное привлечение пользователей' },
      { title: 'Backend', category: 'Профессиональное развитие', normCount: 2, standardMinutes: 45, goalTitle: 'Изучить Node.js и NestJS' },
      { title: 'Недельный обзор', category: 'Личное развитие', normCount: 1, standardMinutes: 15, goalTitle: 'Один свободный день в неделю' },
    ];
    let templatesCreated = 0;
    for (const t of templates) {
      const existing = sqlite.prepare('SELECT id FROM recurring_templates WHERE title = ? AND archived_at IS NULL').get(t.title);
      if (existing) continue;
      createTemplate(
        sqlite,
        {
          title: t.title,
          description: '',
          category: t.category,
          goalId: goalIds[t.goalTitle] ?? null,
          normType: 'weekly',
          normCount: t.normCount,
          targetMinutes: t.normCount * t.standardMinutes,
          standardMinutes: t.standardMinutes,
          minMinutes: Math.min(15, t.standardMinutes),
        },
        now,
      );
      templatesCreated++;
    }
    setMeta(sqlite, 'initial_goals_imported', 'true');
    return { imported: true, alreadyImported: false, goalsCreated: INITIAL_GOALS_2027.length, templatesCreated };
  });
  const result = run();
  // Ensure current week and plug mode item template IDs.
  const templates = sqlite.prepare('SELECT * FROM recurring_templates WHERE archived_at IS NULL').all() as any[];
  const normal = getMode(sqlite, 'normal');
  if (normal) {
    const items = normal.items.map((it: any) => {
      const match = templates.find((t) => t.title.toLowerCase() === it.title.toLowerCase());
      return { ...it, templateId: match?.id ?? null };
    });
    for (const modeId of ['normal', 'loaded']) {
      const mode = getMode(sqlite, modeId);
      if (!mode) continue;
      const updatedItems = mode.items.map((it: any) => {
        const match = templates.find((t) => t.title.toLowerCase() === it.title.toLowerCase());
        return { ...it, templateId: match?.id ?? null };
      });
      sqlite.prepare('UPDATE load_modes SET items = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(updatedItems), now.toISOString(), modeId);
    }
  }
  const activeModeId = readSetting(sqlite, 'activeModeId', 'normal') as string;
  void activeModeId;
  ensureAllCurrentPeriods(sqlite, tz, now);
  // Apply normal mode counts (already default) so mode timeline starts with a recorded mode.
  return result;
}

export function seedStatus(sqlite: Database.Database): { imported: boolean } {
  return { imported: getMeta(sqlite, 'initial_goals_imported') === 'true' };
}

export function resetTemplateHelper(sqlite: Database.Database, id: string, tz: string, now: Date) {
  updateTemplate(sqlite, id, {}, now, tz);
}

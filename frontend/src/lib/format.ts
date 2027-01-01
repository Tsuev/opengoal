export const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const WEEKDAYS_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
export const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];
export const MONTHS_NOM = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function fmtDate(date: string | null | undefined): string {
  if (!date) return '—';
  const d = parseDate(date.slice(0, 10));
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function fmtDateShort(date: string | null | undefined): string {
  if (!date) return '—';
  const d = parseDate(date.slice(0, 10));
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function fmtDateFull(date: string): string {
  const d = parseDate(date);
  return `${WEEKDAYS_FULL[(d.getDay() + 6) % 7]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function weekdayIdx(date: string): number {
  return (parseDate(date).getDay() + 6) % 7;
}

export function addDays(date: string, days: number): string {
  const d = parseDate(date);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfWeek(date: string): string {
  return addDays(date, -weekdayIdx(date));
}

export function endOfWeek(date: string): string {
  return addDays(startOfWeek(date), 6);
}

export function fmtMinutes(min: number | null | undefined): string {
  if (min === null || min === undefined) return '—';
  const m = Math.round(min);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} ч ${rest} мин` : `${h} ч`;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${fmtTime(iso)}`;
}

export function deadlineLabel(deadline: string | null | undefined): string {
  if (!deadline) return '';
  const datePart = deadline.slice(0, 10);
  const isDateOnly = deadline.length === 10;
  const d = parseDate(datePart);
  const now = parseDate(todayISO());
  const diff = Math.round((d.getTime() - now.getTime()) / 86400000);
  const when = diff === 0 ? 'сегодня' : diff === 1 ? 'завтра' : diff === -1 ? 'вчера' : fmtDate(datePart);
  return isDateOnly ? when : `${when}, ${fmtTime(deadline)}`;
}

export const PRIORITY_LABELS: Record<string, string> = { p0: 'P0', p1: 'P1', p2: 'P2', p3: 'P3' };

export const STATUS_LABELS: Record<string, string> = {
  inbox: 'Входящие',
  queued: 'В очереди',
  scheduled: 'Запланировано',
  today: 'Сегодня',
  in_progress: 'В процессе',
  deferred: 'Отложено',
  done: 'Выполнено',
  cancelled: 'Отменено',
};

export const TASK_TYPE_LABELS: Record<string, string> = {
  oneoff: 'Разовая',
  recurring: 'Регулярная',
  project: 'Проектная',
  urgent: 'Срочная',
  fixed: 'С фиксированным сроком',
  habit: 'Привычка',
  idea: 'Идея',
};

export const GOAL_TYPE_LABELS: Record<string, string> = {
  increase: 'Увеличение значения',
  decrease: 'Уменьшение значения',
  qualitative: 'Качественный результат',
  stages: 'Последовательность этапов',
  maintain: 'Удержание показателя',
  accumulate: 'Накопление выполнений',
};

export const GOAL_STATUS_LABELS: Record<string, string> = {
  active: 'Активна',
  paused: 'На паузе',
  completed: 'Достигнута',
  archived: 'В архиве',
};

export const FORECAST_LABELS: Record<string, string> = {
  on_track: 'В графике',
  behind: 'Отставание',
  ahead: 'Опережение',
  unreachable: 'Темп не ведёт к цели',
  insufficient_data: 'Мало данных',
  inactive: 'Не активна',
};

export function declOfNum(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(n) % 100;
  const n1 = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (n1 > 1 && n1 < 5) return forms[1];
  if (n1 === 1) return forms[0];
  return forms[2];
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export function nowISO(): string {
  return new Date().toISOString();
}

export function dateInTZ(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function timeInTZ(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}:${m}`;
}

export function todayInTZ(tz: string, now: Date = new Date()): string {
  return dateInTZ(now, tz);
}

export function parseDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00Z`);
}

export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(dateStr: string, days: number): string {
  const d = parseDate(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDate(d);
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(a).getTime() - parseDate(b).getTime()) / DAY_MS);
}

/** 0 = Monday ... 6 = Sunday */
export function weekdayIndex(dateStr: string): number {
  const jsDay = parseDate(dateStr).getUTCDay(); // 0 Sun..6 Sat
  return (jsDay + 6) % 7;
}

export function weekdayKey(dateStr: string): string {
  return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][weekdayIndex(dateStr)];
}

export function startOfWeek(dateStr: string): string {
  return addDays(dateStr, -weekdayIndex(dateStr));
}

export function endOfWeek(dateStr: string): string {
  return addDays(startOfWeek(dateStr), 6);
}

export function startOfMonth(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function endOfMonth(dateStr: string): string {
  const d = parseDate(startOfMonth(dateStr));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return formatDate(d);
}

export function startOfQuarter(dateStr: string): string {
  const month = Number(dateStr.slice(5, 7));
  const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return `${dateStr.slice(0, 4)}-${String(qStartMonth).padStart(2, '0')}-01`;
}

export function endOfQuarter(dateStr: string): string {
  const start = startOfQuarter(dateStr);
  const d = parseDate(start);
  d.setUTCMonth(d.getUTCMonth() + 3);
  d.setUTCDate(0);
  return formatDate(d);
}

export function startOfYear(dateStr: string): string {
  return `${dateStr.slice(0, 4)}-01-01`;
}

export function endOfYear(dateStr: string): string {
  return `${dateStr.slice(0, 4)}-12-31`;
}

export function minutesFromTime(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

export function timeFromMinutes(mins: number): string {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Convert local wall-clock date+time in a zone to UTC Date, robust enough for Europe/Moscow. */
export function zonedDateTimeToUTC(dateStr: string, timeStr: string, tz: string): Date {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi));
  const tzDate = new Date(guess.toLocaleString('en-US', { timeZone: tz }));
  const utcDate = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  const offset = tzDate.getTime() - utcDate.getTime();
  return new Date(guess.getTime() - offset);
}

export function localTimeInTZ(iso: string, tz: string): string {
  return timeInTZ(new Date(iso), tz);
}

export function isPastISO(iso: string, now: Date = new Date()): boolean {
  return new Date(iso).getTime() < now.getTime();
}

export function daysBetweenISO(a: string, b: string): number {
  return (new Date(a).getTime() - new Date(b).getTime()) / DAY_MS;
}

export function eachDate(start: string, end: string): string[] {
  const out: string[] = [];
  let cur = start;
  if (cur > end) return out;
  let guard = 0;
  while (cur <= end && guard < 3700) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard++;
  }
  return out;
}

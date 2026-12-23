// Local calendar dates as "YYYY-MM-DD" keys. All planning works on these.

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(key: string, n: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}

export function todayKey(): string {
  return dateKey(new Date());
}

export function weekdayOf(key: string): Weekday {
  return WEEKDAYS[parseKey(key).getDay()];
}

export const isWeekend = (key: string) => ["saturday", "sunday"].includes(weekdayOf(key));

/** The Monday of that day's week. */
export const mondayOf = (key: string) => addDays(key, -((parseKey(key).getDay() + 6) % 7));

export function nextDays(start: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addDays(start, i));
}

const fmt = (key: string, opts: Intl.DateTimeFormatOptions) => parseKey(key).toLocaleDateString(undefined, opts);

/** "Mon 30" */
export const shortDay = (key: string) => `${fmt(key, { weekday: "short" })} ${parseKey(key).getDate()}`;
/** "Mon 30 Nov" */
export const shortDate = (key: string) => `${fmt(key, { weekday: "short" })} ${parseKey(key).getDate()} ${fmt(key, { month: "short" })}`;
/** "Monday" */
export const longWeekday = (key: string) => fmt(key, { weekday: "long" });
/** "30 Nov" */
export const dayMonth = (key: string, month: "short" | "long" = "short") =>
  `${parseKey(key).getDate()} ${fmt(key, { month })}`;

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// /app/src/lib/weekOverWeek.ts
//
// Week-over-week date math for the Weekly Summary report. Pure, no I/O. Weeks run Sunday to
// Saturday on the store's calendar (AppSettings.timezone): a week is a set of day keys
// (YYYY-MM-DD), and its sales are those whose instant falls between its Sunday's start and the
// next Sunday's in that zone, half-open, so a Saturday evening sale is in its own week. "Same week
// last year" is 52 weeks (364 days) back, NOT the same calendar date: it keeps the weekday aligned
// (Sun to Sun), so weekend counts match and weekday holidays (Memorial Day, Labor Day,
// Thanksgiving) land in the same relative week.

import { addDays, businessDayStart } from "@/lib/reports/businessDay";

const WEEK_DAYS = 7;
const YEAR_BACK_DAYS = 364; // 52 weeks: preserves day-of-week alignment

/** The Sunday on or before day `day` (YYYY-MM-DD). */
export function startOfRetailWeek(day: string): string {
  const dow = new Date(`${day}T00:00:00.000Z`).getUTCDay(); // 0 = Sunday … 6 = Saturday
  return addDays(day, -dow);
}

/**
 * The Sunday that began the most recent COMPLETE week before day `today`, i.e. the week before the
 * one containing it. This is the report's default ("start of last week").
 */
export function lastCompleteWeekStart(today: string): string {
  return addDays(startOfRetailWeek(today), -WEEK_DAYS);
}

/** The Saturday that ends the week starting `weekStart`. */
export function weekEnd(weekStart: string): string {
  return addDays(weekStart, WEEK_DAYS - 1);
}

/** The week starting `weekStart` as instants: `{ gte, lt }` for a Prisma date filter. */
export function weekRange(weekStart: string, timeZone: string): { gte: Date; lt: Date } {
  return {
    gte: businessDayStart(weekStart, timeZone),
    lt: businessDayStart(addDays(weekStart, WEEK_DAYS), timeZone),
  };
}

/** Same week one year back: 52 weeks (364 days) earlier, weekday-aligned. */
export function sameWeekLastYear(weekStart: string): string {
  return addDays(weekStart, -YEAR_BACK_DAYS);
}

/** "May 17 – May 23, 2026" for the week starting `weekStart`. */
export function formatWeekRange(weekStart: string): string {
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };
  const startStr = new Date(`${weekStart}T00:00:00.000Z`).toLocaleDateString("en-US", opts);
  const endStr = new Date(`${weekEnd(weekStart)}T00:00:00.000Z`).toLocaleDateString("en-US", {
    ...opts,
    year: "numeric",
  });
  return `${startStr} – ${endStr}`;
}

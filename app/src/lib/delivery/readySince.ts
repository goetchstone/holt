// /app/src/lib/delivery/readySince.ts
//
// When an order on Ready to Deliver became ready to go, for its Days Waiting: when
// its last goods were received, or its order date when it needed no purchase order.
// Pure, so the screen and its tests read one rule.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `lastReceipts` holds each of the order's purchase orders' latest receipt, null for
 * one with none recorded. Answers null when the day isn't known: a PO counted as
 * received with no receipt on record, as an imported one can be.
 */
export function readySince(orderDate: Date | null, lastReceipts: (Date | null)[]): Date | null {
  if (lastReceipts.length === 0) return orderDate;
  if (lastReceipts.some((d) => d === null)) return null;
  const times = (lastReceipts as Date[]).map((d) => d.getTime());
  if (orderDate) times.push(orderDate.getTime());
  return new Date(Math.max(...times));
}

/** Whole days from `since` to `now`, never below 0; null when `since` isn't known. */
export function daysWaiting(since: Date | null, now: Date): number | null {
  if (!since) return null;
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));
}

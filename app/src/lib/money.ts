// /app/src/lib/money.ts
//
// The one place a money amount is rounded or read from a Prisma Decimal. Only a
// Prisma type crosses this file's boundary, so client components import it too.
// __tests__/roundingHome.test.ts fails on a rounding copy anywhere else.

import type { Prisma } from "@prisma/client";

type DecimalLike = Prisma.Decimal | number | string | null | undefined;

// Converts any Prisma Decimal (or null/undefined) to a plain number.
// Safe to call on values that are already numbers.
export function toNumber(value: DecimalLike): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  const n = Number(value);
  return Number.isNaN(n) ? 0 : n;
}

/**
 * Rounds to two decimal places, half away from zero: the way Postgres rounds a
 * numeric, so an amount figured here and the same amount figured in SQL, or
 * written unrounded to a Decimal column, agree to the cent.
 *
 * `Math.round(n * 100) / 100` does not. 1.005 is stored as 1.00499…, so it
 * gives 1.00, and Math.round takes a negative half toward zero (-0.125 gives
 * -0.12). Fifteen significant digits drop the noise that multiplying by 100
 * adds and keep every cent of any amount below a trillion.
 */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return n;
  const rounded = Math.round(Number((Math.abs(n) * 100).toPrecision(15))) / 100;
  if (rounded === 0) return 0; // never -0
  return n < 0 ? -rounded : rounded;
}

// Formats a number as USD currency string for display.
// Guards against null/undefined/NaN to prevent bare "$" rendering.
export function formatUSD(value: DecimalLike): string {
  const num = toNumber(value);
  return num.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * A money amount as it should be written to a Decimal column: exact cents, as
 * text. A plain number written to a Decimal with no scale is stored at 17
 * significant digits, so 904.56 lands as 904.5599999999999
 * (purchaseJournal.integration.test.ts pins it; ROADMAP "money columns").
 */
export function moneyText(n: number): string {
  return round2(n).toFixed(2);
}

// Converts a Decimal field to a rounded number in one step.
// Typical usage in API responses: `netPrice: toMoney(item.netPrice)`
export function toMoney(value: DecimalLike): number {
  return round2(toNumber(value));
}

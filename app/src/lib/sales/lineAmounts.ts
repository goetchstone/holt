// /app/src/lib/sales/lineAmounts.ts
//
// What a sale line's quantity and unit price may be when a line is added,
// edited or replaced. The discount check measures a line by its size, so a
// negative line would put a credit on the order with no manager PIN (rule 42:
// every path that writes one calls this).

/** Why this quantity and unit price can't go on a line, or null. */
export function lineAmountProblem(quantity: number, unitPrice: number): string | null {
  if (!Number.isFinite(quantity) || quantity <= 0) return "Quantity must be positive.";
  if (!Number.isFinite(unitPrice) || unitPrice < 0) return "Unit price must be zero or more.";
  return null;
}

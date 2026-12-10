// /app/src/lib/buyerDraftBuyLinkCutoff.ts
//
// Pure helper: compute the orderDate cutoff for "real POs that could
// plausibly belong to a given Buy."
//
// THE PROBLEM
// -----------
// Real POs join a buyer-draft Buy via `BuyerDraftItem.fulfilledProductId
// === PurchaseOrderItem.productId` (docs/domains/buyer-drafts.md, "Linked
// Real POs"). The match is empirically the right signal at the draft
// level — the buyer set it explicitly when they resolved the draft to a
// Product.
//
// But products live for years. A product first stocked years ago keeps
// the same `Product.id` when reordered for a new Buy, so the productId
// match drags in every PO that ever carried it. Unbounded, a seasonal
// buy's performance page showed years of prior sales and an all-time
// receiving qty: the earliest receivedDate of those old POs became the
// salesWindow.start, opening the gate for every later sale of any
// matched product.
//
// THE FIX
// -------
// Bound the productId match by `PurchaseOrder.orderDate`. Real POs
// placed BEFORE this buy's window can't have been driven by this buy
// — they belong to prior buys. Cutoff = earliest expectedShipMonth
// across the buy's draft POs MINUS `monthsBefore` months.
//
// How far back: a Spring buy (ship months Jan-Apr) is placed at fall
// market, about three months before its earliest ship month, so 3
// keeps those POs and drops prior-summer stocking POs; pass 3 for a
// seasonal buy (docs/domains/buyer-drafts.md, "Linked-PO scoping"). The
// 12-month default is the looser bound. A buy with an unusually long
// lead time uses the explicit historical-import path instead.
//
// Falls back to `buy.created - monthsBefore` if no draft PO has
// expectedShipMonth set yet.
//
// No upper bound: a real PO placed after the buy's latest
// expectedShipMonth can legitimately fulfill a slipped/reordered
// draft. Only the lower bound stops the historical-noise problem.

export interface DraftPoForCutoff {
  expectedShipMonth: Date | null;
}

/**
 * Compute the orderDate cutoff for "real POs that could plausibly
 * belong to this Buy": the earliest expectedShipMonth across the buy's
 * draft POs, else the buy's `created` timestamp, minus `monthsBefore`
 * months. Always returns a date; the `| null` in the signature is
 * unused. Callers choose the window (both pass 3).
 */
export function computeBuyLinkCutoff(
  draftPos: readonly DraftPoForCutoff[],
  buyCreated: Date,
  monthsBefore = 12,
): Date | null {
  let earliestShip: Date | null = null;
  for (const p of draftPos) {
    if (p.expectedShipMonth === null) continue;
    if (earliestShip === null || p.expectedShipMonth < earliestShip) {
      earliestShip = p.expectedShipMonth;
    }
  }
  const anchor = earliestShip ?? buyCreated;
  const cutoff = new Date(anchor);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - monthsBefore);
  return cutoff;
}

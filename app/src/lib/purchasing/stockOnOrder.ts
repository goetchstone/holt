// /app/src/lib/purchasing/stockOnOrder.ts
//
// Stock on order: what's still to come on purchase orders for stock, the one
// definition the Buyers Report and Low Stock count (rule 6). Which lines count
// (rule 2):
//
//   ordered    sent and not finished: SUBMITTED, CONFIRMED, RECEIVED_PARTIAL.
//   a draft    DRAFT: being ordered, not sent yet. Each caller says whether it
//              counts drafts: Low Stock shows them apart, the Buyers Report adds
//              them in.
//   for stock  not a return to the vendor, not a PO for a sale, and not a line
//              ordered for a sale's line: those units are spoken for.
//   left       ordered less received, per line, never below zero: a line
//              received over its order can't cancel what another still owes.

import type { Prisma, PurchaseOrderStatus } from "@prisma/client";
import { roundQty } from "@/lib/inventory/quantity";

export const ORDERED_PO_STATUSES = [
  "SUBMITTED",
  "CONFIRMED",
  "RECEIVED_PARTIAL",
] as const satisfies readonly PurchaseOrderStatus[];

export const DRAFT_PO_STATUS = "DRAFT" satisfies PurchaseOrderStatus;

export interface StockOnOrderScope {
  /** Count lines on a draft as well as on POs that were sent. */
  drafts: boolean;
}

function statusesFor(scope: StockOnOrderScope): PurchaseOrderStatus[] {
  return scope.drafts ? [DRAFT_PO_STATUS, ...ORDERED_PO_STATUSES] : [...ORDERED_PO_STATUSES];
}

/** A PO line of stock on order. */
export function stockOnOrderLineWhere(
  scope: StockOnOrderScope,
): Prisma.PurchaseOrderItemWhereInput {
  return {
    orderLineItemId: null,
    purchaseOrder: { status: { in: statusesFor(scope) }, isReturn: false, salesOrderId: null },
  };
}

/** The SQL twin of stockOnOrderLineWhere, for a line `poi` joined to its PO `po`.
 *  Constant text built from the enum, never from caller input. */
export function stockOnOrderLineSql(poi: string, po: string, scope: StockOnOrderScope): string {
  const statuses = statusesFor(scope)
    .map((s) => `'${s}'`)
    .join(", ");
  return (
    `${po}.status IN (${statuses}) AND ${po}."isReturn" = false` +
    ` AND ${po}."salesOrderId" IS NULL AND ${poi}."orderLineItemId" IS NULL`
  );
}

/** What's left to come on one line. */
export function leftToCome(ordered: number, received: number): number {
  return Math.max(0, roundQty(ordered - received));
}

/** The SQL twin of leftToCome. `received` is the line's summed receipts, NULL for none. */
export function leftToComeSql(poi: string, received: string): string {
  return `GREATEST(${poi}."orderedQuantity" - COALESCE(${received}, 0), 0)`;
}

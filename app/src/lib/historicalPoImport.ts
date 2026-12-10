// /app/src/lib/historicalPoImport.ts
//
// Pure helper for importing an existing real `PurchaseOrder` into a
// `BuyerDraftBuy` as a `BuyerDraftPurchaseOrder` + N `BuyerDraftItem`
// rows, so the Buy performance reports (sell-through, dead stock,
// future-buy budgeting) can run against historical buys without the
// buyer having to recreate them by hand (docs/domains/buyer-drafts.md,
// "Historical PO import").
//
// Why this exists: the buyer-drafts workbench was designed forward-flow
// (draft items pre-the POS → CSV export → the POS imports → Stock-by-Item
// auto-link → reports). To run the reports against historical buys, we
// need a backward-flow path: take a real PO + its line items and
// synthesize the draft graph that would have produced it. The Linked
// Real POs panel + the per-frame sales window then just work, because
// they key off `BuyerDraftItem.fulfilledProductId` — which we set at
// import time from `PurchaseOrderItem.productId`.
//
// Pure — no I/O. The API handler does the DB read of the real PO + the
// transactional write of the draft graph.

import type { BuyerDraftSource } from "@prisma/client";
import { parseQty } from "./inventory/qtyInput";

/** Subset of PurchaseOrder we read for the import. */
export interface PurchaseOrderForImport {
  id: number;
  poNumber: string;
  vendorId: number;
  vendor: { name: string };
  orderDate: Date;
  expectedDelivery: Date | null;
  estimatedShipDate: Date | null;
  status: string;
  notes: string | null;
  lineItems: ReadonlyArray<PurchaseOrderItemForImport>;
}

/** Subset of PurchaseOrderItem we read for the import. */
export interface PurchaseOrderItemForImport {
  id: number;
  productId: number | null;
  orderedQuantity: { toString(): string };
  unitCost: { toString(): string };
  partNo: string | null;
  productName: string | null;
  product: {
    id: number;
    productNumber: string;
    name: string;
    baseRetail: { toString(): string } | null;
  } | null;
}

/** Create-shape for `BuyerDraftPurchaseOrder` row. The handler creates
 *  the row from this shape AND separately writes a row into
 *  `BuyerDraftPoRealPoLink` (using `realPoIdForLink` from the helper's
 *  return value) — the linkage is M:N (docs/domains/buyer-drafts.md,
 *  "Forward-flow auto-link"). */
export interface DraftPoCreateShape {
  vendorId: number;
  vendorName: string;
  referenceNumber: string;
  expectedShipMonth: Date | null;
  expectedDeliveryDate: Date | null;
  notes: string;
  status: "FULFILLED";
}

/** Create-shape for one `BuyerDraftItem` row. All field types match the
 *  Prisma create-input shape — strings for the Decimal fields (Prisma
 *  accepts string for Decimal inputs), a number for `qty`. */
export interface DraftItemCreateShape {
  vendorId: number;
  vendorName: string;
  partNumber: string;
  productName: string;
  cost: string;
  retail: string;
  qty: number;
  fulfilledProductId: number | null;
  fulfilledAt: Date | null;
  status: "FULFILLED";
  source: Extract<BuyerDraftSource, "HISTORICAL_PO_IMPORT">;
  notes: string;
}

/** Combined output of the helper — the draft PO shape + the draft item
 *  shapes + a per-line skip log so the handler can surface "5 items
 *  skipped, no Product link" warnings to the UI. */
export interface BuildImportResult {
  draftPo: DraftPoCreateShape;
  draftItems: DraftItemCreateShape[];
  /** The real PO id that should be written to BuyerDraftPoRealPoLink
   *  as `linkSource = HISTORICAL_IMPORT` alongside the draft PO insert.
   *  M:N rationale: docs/domains/buyer-drafts.md, "Forward-flow auto-link". */
  realPoIdForLink: number;
  skipped: Array<{
    purchaseOrderItemId: number;
    reason: "no-product-link" | "zero-quantity";
    partNo: string | null;
  }>;
}

/**
 * Given a hydrated real PurchaseOrder, produce the create-shapes for the
 * draft PO + its items.
 *
 * Rules:
 *  - The draft PO inherits vendorId / vendorName, ETA fields, status
 *    `FULFILLED` (the items already exist + ship/receive history is on
 *    the real PO). The link to the real PO is written separately by
 *    the handler into `BuyerDraftPoRealPoLink` with
 *    `linkSource = HISTORICAL_IMPORT` — see `realPoIdForLink` on the
 *    return value.
 *  - One draft item per real PurchaseOrderItem WHERE `productId IS NOT NULL`.
 *    Items without a productId are skipped + reported (the buyer can fix
 *    those via Categorize Products, but re-import is blocked by the
 *    unique `realPoId` on BuyerDraftPoRealPoLink once a real PO has been
 *    imported, so skipped items remain a known gap, never blocking).
 *  - Item fields:
 *      * partNumber = PurchaseOrderItem.partNo, fallback to product.productNumber
 *      * productName = PurchaseOrderItem.productName, fallback to product.name
 *      * cost = PurchaseOrderItem.unitCost (line-level cost the buyer paid)
 *      * retail = product.baseRetail, fallback to cost (so the report's
 *                 margin math doesn't divide by zero; the linked-Product
 *                 display fallback will surface the catalog value if the
 *                 buyer's draft is blank — but Decimal columns aren't
 *                 nullable on items so we must seed SOMETHING)
 *      * qty = orderedQuantity to the stock precision. A real PO for
 *              fabric orders yards, and the draft keeps them: 12.5 yards
 *              drafts as 12.5, never truncated to 12. Lines
 *              with qty <= 0 are SKIPPED + logged in `skipped` per
 *              CLAUDE.md rule 31 (zero-quantity POS rows are cancelled
 *              lines — see the partial-receive notes in
 *              docs/domains/buyer-drafts.md).
 *      * fulfilledProductId = product.id (the linkage the Buy performance
 *                             and Linked Real POs reports key off)
 *      * fulfilledAt = the real PO's orderDate (best-available proxy for
 *                      "when did the buyer commit to this product?")
 *      * status = FULFILLED — the real PO/products already exist
 *      * source = HISTORICAL_PO_IMPORT — distinguishes from forward-flow drafts
 *  - `referenceNumber` on the draft PO is the real PON, so the workbench
 *    display + the linked-POs panel both render the real PO number even
 *    before the report's join recomputes.
 */
export function buildImportFromPurchaseOrder(po: PurchaseOrderForImport): BuildImportResult {
  const draftPo: DraftPoCreateShape = {
    vendorId: po.vendorId,
    vendorName: po.vendor.name,
    referenceNumber: po.poNumber,
    expectedShipMonth: firstOfMonthUtc(po.estimatedShipDate ?? po.expectedDelivery ?? po.orderDate),
    expectedDeliveryDate: po.expectedDelivery,
    notes: po.notes
      ? `Imported from PON ${po.poNumber} (2026-05-22 historical import).\n${po.notes}`
      : `Imported from PON ${po.poNumber} (2026-05-22 historical import).`,
    status: "FULFILLED",
  };

  const draftItems: DraftItemCreateShape[] = [];
  const skipped: BuildImportResult["skipped"] = [];

  for (const li of po.lineItems) {
    if (li.productId === null || li.product === null) {
      skipped.push({
        purchaseOrderItemId: li.id,
        reason: "no-product-link",
        partNo: li.partNo,
      });
      continue;
    }
    // CLAUDE.md rule 31: zero-quantity POS rows are CANCELLED lines.
    // Importing them as qty=1 would inflate "qty ordered" in the Buy
    // performance report — phantom items the customer never bought. Same
    // applies to negative quantities (returns from another order chain).
    // Skip + log. Worked example: when a PO partial-receives, the
    // remainder gets cancelled on the original PO (qty=0) and a NEW PO is
    // created for the missing items. Without this skip, the cancelled
    // remainders would clutter every historical-import as ghost qty=1
    // lines.
    const qty = parseQty(li.orderedQuantity.toString());
    if (qty === null) {
      skipped.push({
        purchaseOrderItemId: li.id,
        reason: "zero-quantity",
        partNo: li.partNo,
      });
      continue;
    }
    const costStr = li.unitCost.toString();
    const retailStr = li.product.baseRetail ? li.product.baseRetail.toString() : costStr;
    draftItems.push({
      vendorId: po.vendorId,
      vendorName: po.vendor.name,
      partNumber: li.partNo ?? li.product.productNumber,
      productName: li.productName ?? li.product.name,
      cost: costStr,
      retail: retailStr,
      qty,
      fulfilledProductId: li.product.id,
      fulfilledAt: po.orderDate,
      status: "FULFILLED",
      source: "HISTORICAL_PO_IMPORT",
      notes: `Imported from PON ${po.poNumber} line ${li.id}`,
    });
  }

  return { draftPo, draftItems, realPoIdForLink: po.id, skipped };
}

/** Floor a Date to the first-of-month UTC. Used for `expectedShipMonth`
 *  which is a `DateTime?` column holding first-of-month UTC. */
function firstOfMonthUtc(d: Date | null): Date | null {
  if (!d) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

// ─────────────────────────────────────────────────────────────────────
// Forward-flow double-count guard (docs/domains/buyer-drafts.md,
// "Linked-PO scoping").
//
// A Buy that already has forward-flow drafts AND gets explicit
// historical imports would have its budget rollup count BOTH sets of
// draft items. This guard refuses such an import when the buy already
// has overlapping `fulfilledProductId` drafts; the operator's fix is to
// cancel the forward-flow drafts, or not mix the paths on one Buy.
//
// Mechanism: `GET /buys/[id]` (and the client `buyRollup` memo) sum
// `qty × cost` across every BuyerDraftItem under the buy with no
// status filter. If a product is already represented by a
// forward-flow item (the buyer drafted it, and it got linked to a
// catalog Product via barcode-lookup / catalog-picker / Stock-by-Item
// auto-link) AND a historical import ALSO creates a brand-new
// BuyerDraftItem row for that same product (because the historical
// import target PO was never itself auto-linked/imported), the buy
// now has two rows counting the same purchase.
//
// Scope of the check — deliberately NARROW:
//   - Only compares against EXISTING items whose `source` is NOT
//     `HISTORICAL_PO_IMPORT`. Two different historical imports
//     legitimately sharing a productId is normal and load-bearing —
//     it's exactly the "sibling PO" partial-receive-split workflow
//     (`lib/historicalPoSiblings.ts`): a POS partial-receive can split
//     one order across 2-3 real PONs that share line items, and the
//     buyer is expected to import ALL of them into the same buy. That
//     is real total spend across separate real POs, not a double
//     count. Only forward-flow rows are "the same purchase, told
//     twice."
//   - Only compares against EXISTING items whose `status` is NOT
//     `CANCELLED` — the doc's own resolution recipe is "cancel the
//     forward-flow drafts" to unblock a re-import, so a cancelled row
//     must not keep tripping the guard.
//   - Only rows with a non-null `fulfilledProductId` participate —
//     unlinked forward-flow drafts (`fulfilledProductId IS NULL`)
//     can't be proven to represent the same product.
//
// Pure — no I/O. The handler hydrates `existingBuyItems` from
// `prisma.buyerDraftItem.findMany({ where: { draftPo: { buyId } } })`
// and `incomingLines` from the real PO's line items being imported.

/** Existing `BuyerDraftItem` row already in the target buy — the
 *  candidate set the guard checks the incoming import against. */
export interface ExistingBuyDraftItemForOverlapCheck {
  id: number;
  draftPoId: number | null;
  partNumber: string;
  productName: string;
  fulfilledProductId: number | null;
  source: string;
  status: string;
}

/** One real-PO line item's identity, as needed for the overlap check.
 *  Subset of `PurchaseOrderItemForImport`. */
export interface IncomingLineForOverlapCheck {
  productId: number | null;
  partNo: string | null;
  productName: string | null;
}

/** An existing forward-flow draft item that collides with a product on
 *  the PO being imported. */
export interface OverlappingProductDraft {
  id: number;
  draftPoId: number | null;
  partNumber: string;
  productName: string;
}

/** One product that appears BOTH on the incoming real PO AND on an
 *  existing forward-flow draft in the target buy. */
export interface OverlappingProduct {
  productId: number;
  /** partNo / productName as they appear on the INCOMING real PO line
   *  (may differ cosmetically from the existing draft's values). */
  partNo: string | null;
  productName: string | null;
  existingDrafts: OverlappingProductDraft[];
}

/**
 * Finds products that are on the incoming real PO's line items AND
 * already represented by a forward-flow (non-historical-import),
 * non-cancelled draft item in the target buy.
 *
 * Returns an empty array when the import is safe to proceed (no
 * forward-flow drafts in the buy at all, or none of them overlap with
 * this PO's products). A non-empty result means the caller should
 * refuse the import — see `import-purchase-order.ts`.
 *
 * Dedupes by productId: if the incoming PO has two lines for the same
 * product (rare but possible — e.g. two colorways sharing a catalog
 * row), it still surfaces once, with every colliding existing draft
 * item listed under `existingDrafts`.
 */
export function findForwardFlowOverlap(
  incomingLines: ReadonlyArray<IncomingLineForOverlapCheck>,
  existingBuyItems: ReadonlyArray<ExistingBuyDraftItemForOverlapCheck>,
): OverlappingProduct[] {
  const forwardFlowByProduct = new Map<number, OverlappingProductDraft[]>();
  for (const item of existingBuyItems) {
    if (item.source === "HISTORICAL_PO_IMPORT") continue;
    if (item.status === "CANCELLED") continue;
    if (item.fulfilledProductId === null) continue;
    const bucket = forwardFlowByProduct.get(item.fulfilledProductId) ?? [];
    bucket.push({
      id: item.id,
      draftPoId: item.draftPoId,
      partNumber: item.partNumber,
      productName: item.productName,
    });
    forwardFlowByProduct.set(item.fulfilledProductId, bucket);
  }

  if (forwardFlowByProduct.size === 0) return [];

  const seenProductIds = new Set<number>();
  const out: OverlappingProduct[] = [];
  for (const line of incomingLines) {
    if (line.productId === null) continue;
    if (seenProductIds.has(line.productId)) continue;
    const existingDrafts = forwardFlowByProduct.get(line.productId);
    if (!existingDrafts) continue;
    seenProductIds.add(line.productId);
    out.push({
      productId: line.productId,
      partNo: line.partNo,
      productName: line.productName,
      existingDrafts,
    });
  }
  out.sort((a, b) => a.productId - b.productId);
  return out;
}

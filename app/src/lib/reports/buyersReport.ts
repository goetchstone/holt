// /app/src/lib/reports/buyersReport.ts
//
// Buyers Report data layer: the on-hand + on-order + sold-in-range merchant
// pivot (getBuyersSummary) and the per-product location breakdown
// (getBuyersPositions), shared by the page and its tRPC procedures.
// buyersSummaryForCaller drops the cost fields (BUYERS_COST_FIELDS) for a viewer
// without "View cost"; the positions carry no cost.
//
// The customer-stock and stock-vs-special SQL is load-bearing: the counted-line
// filter (rule 33), the same-SO gates (#168) and the cost waterfall each fixed a
// wrong figure, so change one only with a test that shows the new number.
// Committed stock is a flagged place (StockLocation.holdsCommittedStock), never a
// place's name (rule 61). On order is lib/purchasing/stockOnOrder.ts.

import type { PrismaClient } from "@prisma/client";
import {
  BUYERS_COST_FIELDS,
  buildBuyersRollup,
  type BuyersCostField,
  type BuyersNode,
  type BuyersNodeForCaller,
  type BuyersPivot,
  type BuyersRollupResult,
  type ProductFact,
} from "@/lib/buyersRollup";
import { buildFrameDecisions, type FrameInput } from "@/lib/frameRollup";
import { freePositionSql } from "@/lib/inventory/allocation";
import { productCostSql } from "@/lib/purchasing/landedCost";
import { leftToComeSql, stockOnOrderLineSql } from "@/lib/purchasing/stockOnOrder";
import { countedItemLineSqlText } from "@/lib/reports/revenueScope";

export type { BuyersPivot } from "@/lib/buyersRollup";

// The Buyers Report's on order adds drafts in: a draft is stock the buyer has
// started ordering. Constant fragments, never caller input.
const ON_ORDER_LINE = stockOnOrderLineSql("poi", "po", { drafts: true });
const LEFT_TO_COME = leftToComeSql("poi", "rcv.qty");
const UNIT_COST = productCostSql("p");

interface OnHandRow {
  productId: number;
  floorQty: number;
  floorCost: number;
  floorUncosted: number;
  customerQty: number;
}
interface SoldRow {
  productId: number;
  soldQty: number;
  soldTotal: number;
  stockSoldQty: number;
  stockSoldTotal: number;
  specialSoldQty: number;
  specialSoldTotal: number;
  soldCost: number;
  costEstimated: boolean;
  lastSold: Date | null;
}

export interface BuyersSummaryParams {
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  pivot?: BuyersPivot;
  storeId?: number | null;
  rollupFrames?: boolean;
}

export class BuyersSummaryInputError extends Error {}

/** The summary as getBuyersSummary builds it: the rollup, cost included. */
export type BuyersSummary = BuyersRollupResult & { frameRollupActive: boolean };

export interface PositionRow {
  storeName: string | null;
  locationCode: string | null;
  locationName: string | null;
  floorQty: number;
  customerQty: number;
}

export interface PositionsResponse {
  productId: number;
  productNumber: string | null;
  productName: string | null;
  vendorName: string | null;
  totalFloor: number;
  totalCustomer: number;
  totalOnOrder: number;
  earliestEsd: string | null;
  positions: PositionRow[];
}

export class BuyersPositionsNotFound extends Error {}

function parseDate(v: string | undefined | null): Date | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Raw row shapes returned by the four parallel queries below.
interface RawOnHandRow {
  productId: number;
  floor_qty: string;
  floor_cost: string;
  floor_uncosted: string;
  customer_loc_qty: string;
}
interface RawCustomerStockRow {
  productId: number;
  customer_qty: string;
}
interface RawOnOrderRow {
  productId: number | null;
  on_order: string;
}
interface RawSoldRow {
  productId: number | null;
  sold_qty: string;
  sold_total: string;
  stock_sold_qty: string;
  stock_sold_total: string;
  special_sold_qty: string;
  special_sold_total: string;
  sold_cost: string;
  cost_estimated: boolean;
  last_sold: Date | null;
}

// Merge all three "sources of customer stock" by productId:
//   - floor_qty           = InventoryPosition NOT at a customer-hold
//                           stock location (actual floor inventory)
//   - customer_loc_qty    = InventoryPosition AT a customer-hold
//                           stock location (e.g. "Customer Sofas")
//   - customer stock rows = received-but-not-delivered special orders
//                           (derived from PO -> order chain)
// The latter two feed the customerStock column. The first feeds onHand.
// A product can appear in any subset of the three.
function mergeOnHand(
  onHandRows: RawOnHandRow[],
  customerStockRows: RawCustomerStockRow[],
): OnHandRow[] {
  const floorMap = new Map<number, number>();
  const floorCostMap = new Map<number, { cost: number; uncosted: number }>();
  const customerMap = new Map<number, number>();
  for (const r of onHandRows) {
    floorMap.set(r.productId, Number(r.floor_qty));
    floorCostMap.set(r.productId, {
      cost: Number(r.floor_cost),
      uncosted: Number(r.floor_uncosted),
    });
    const loc = Number(r.customer_loc_qty);
    if (loc > 0) customerMap.set(r.productId, loc);
  }
  for (const r of customerStockRows) {
    customerMap.set(r.productId, (customerMap.get(r.productId) ?? 0) + Number(r.customer_qty));
  }
  const onHandProductIds = new Set<number>([...floorMap.keys(), ...customerMap.keys()]);
  return Array.from(onHandProductIds).map((productId) => ({
    productId,
    floorQty: floorMap.get(productId) ?? 0,
    floorCost: floorCostMap.get(productId)?.cost ?? 0,
    floorUncosted: floorCostMap.get(productId)?.uncosted ?? 0,
    customerQty: customerMap.get(productId) ?? 0,
  }));
}

function mergeOnOrder(onOrderRows: RawOnOrderRow[]): Map<number, number> {
  const onOrderMap = new Map<number, number>();
  for (const row of onOrderRows) {
    if (row.productId == null) continue;
    const net = Number(row.on_order);
    if (net <= 0) continue;
    onOrderMap.set(row.productId, net);
  }
  return onOrderMap;
}

function mapSoldRows(soldRows: RawSoldRow[]): SoldRow[] {
  return soldRows
    .filter((r) => r.productId !== null)
    .map((r) => ({
      productId: r.productId as number,
      soldQty: Number(r.sold_qty),
      soldTotal: Number(r.sold_total),
      stockSoldQty: Number(r.stock_sold_qty),
      stockSoldTotal: Number(r.stock_sold_total),
      specialSoldQty: Number(r.special_sold_qty),
      specialSoldTotal: Number(r.special_sold_total),
      soldCost: Number(r.sold_cost),
      costEstimated: !!r.cost_estimated,
      lastSold: r.last_sold,
    }));
}

type ProductMeta = {
  id: number;
  productNumber: string | null;
  name: string | null;
  department: { id: number; name: string } | null;
  category: { id: number; name: string } | null;
  type: { id: number; name: string } | null;
  vendor: { id: number; name: string } | null;
};

// Assemble the per-product fact rows the rollup consumes. Skips orphan
// product references (a productId with no metadata row).
function buildFacts(
  productIds: Set<number>,
  productMeta: Map<number, ProductMeta>,
  floorStock: Map<number, OnHandRow>,
  onOrderMap: Map<number, number>,
  soldMap: Map<number, SoldRow>,
): ProductFact[] {
  const facts: ProductFact[] = [];
  for (const pid of productIds) {
    const meta = productMeta.get(pid);
    if (!meta) continue; // orphan product reference; skip
    const s = soldMap.get(pid);
    const stock = floorStock.get(pid);
    facts.push({
      productId: pid,
      productNumber: meta.productNumber ?? null,
      productName: meta.name ?? null,
      departmentId: meta.department?.id ?? null,
      departmentName: meta.department?.name ?? null,
      categoryId: meta.category?.id ?? null,
      categoryName: meta.category?.name ?? null,
      typeId: meta.type?.id ?? null,
      typeName: meta.type?.name ?? null,
      vendorId: meta.vendor?.id ?? null,
      vendorName: meta.vendor?.name ?? null,
      onHand: stock?.floorQty ?? 0,
      customerStock: stock?.customerQty ?? 0,
      onOrder: onOrderMap.get(pid) ?? 0,
      onHandCost: stock?.floorCost ?? 0,
      uncostedOnHand: stock?.floorUncosted ?? 0,
      soldQty: s?.soldQty ?? 0,
      soldTotal: s?.soldTotal ?? 0,
      stockSoldQty: s?.stockSoldQty ?? 0,
      stockSoldTotal: s?.stockSoldTotal ?? 0,
      specialSoldQty: s?.specialSoldQty ?? 0,
      specialSoldTotal: s?.specialSoldTotal ?? 0,
      soldCost: s?.soldCost ?? 0,
      costEstimated: s?.costEstimated ?? false,
      lastSold: s?.lastSold ?? null,
    });
  }
  return facts;
}

export async function getBuyersSummary(
  prisma: PrismaClient,
  params: BuyersSummaryParams,
): Promise<BuyersSummary> {
  const now = new Date();
  const defaultStart = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const startDate = parseDate(params.startDate) ?? defaultStart;
  const endDate = parseDate(params.endDate) ?? now;
  if (endDate < startDate) {
    throw new BuyersSummaryInputError("endDate must be on or after startDate");
  }
  const pivot: BuyersPivot = params.pivot === "vendor" ? "vendor" : "department";
  const storeId = typeof params.storeId === "number" && params.storeId > 0 ? params.storeId : null;
  const rollupFrames = params.rollupFrames === true;

  const rangeMs = endDate.getTime() - startDate.getTime();
  const weeksInRange = Math.max(1, Math.round(rangeMs / (7 * 24 * 60 * 60 * 1000)));

  // The four raw queries below are independent -- run them in parallel.
  // On a 365-day range this is a significant wall-clock win over the
  // previous sequential await chain.
  //
  // Relies on these indexes (schema.prisma):
  //   SalesOrder(status, orderDate)          -- sold query range filter
  //   PurchaseOrderItem(orderLineItemId)     -- sold LATERAL + customer-stock derivation
  //   ReceivingRecord(purchaseOrderItemId)   -- on-order received subquery
  //   OrderLineItem(productId)               -- sold GROUP BY target
  const [onHandRows, customerStockRows, onOrderRows, soldRows] = (await Promise.all([
    // 1) Floor stock per product, AND stock-at-a-customer-hold-location.
    //    Splits InventoryPosition on StockLocation.holdsCommittedStock:
    //    stock sitting in a flagged location is already spoken for and
    //    should NOT count as available-to-sell. In POS-fed data
    //    those are the locations named "Customer ..." (the adapter sets
    //    the flag from that name); a deployment with different naming
    //    sets the flag from the admin UI instead.
    //
    //    Floor stock is exactly what the allocator would sell
    //    (freePositionSql, the SQL twin of freePositionWhere): not committed
    //    to an order, not in a flagged location, and in a sellable place.
    //    Stock committed to an order by a native sale is the customer's,
    //    like stock in a flagged location. Stock in quarantine or in transit
    //    is neither: owned, not available. Every position has a place, so
    //    this is an inner join.
    //
    //    Sums are sent as text, not ::bigint: a bigint cast rounds, so a
    //    12.625-yard roll read 13 and a 0.375-yard remnant read 0.
    //
    //    Floor stock at cost, valued as Inventory Health values it; a unit
    //    with no cost is left out of the cost and counted in floor_uncosted.
    prisma.$queryRawUnsafe(
      `
          SELECT ip."productId" AS "productId",
                 COALESCE(SUM(CASE WHEN ${freePositionSql("ip", "sl")} THEN ip.quantity ELSE 0 END), 0)::text AS floor_qty,
                 COALESCE(SUM(CASE WHEN ${freePositionSql("ip", "sl")} THEN ip.quantity * ${UNIT_COST} END), 0)::text AS floor_cost,
                 COALESCE(SUM(CASE WHEN ${freePositionSql("ip", "sl")} AND COALESCE(${UNIT_COST}, 0) = 0 THEN ip.quantity ELSE 0 END), 0)::text AS floor_uncosted,
                 COALESCE(SUM(CASE WHEN sl."holdsCommittedStock" OR ip."salesOrderId" IS NOT NULL THEN ip.quantity ELSE 0 END), 0)::text AS customer_loc_qty
          FROM "InventoryPosition" ip
          JOIN "StockLocation" sl ON sl.id = ip."stockLocationId"
          JOIN "Product" p ON p.id = ip."productId"
          WHERE 1=1
            AND ($1::int IS NULL OR ip."storeLocationId" = $1)
          GROUP BY ip."productId"
        `,
      storeId,
    ),
    // 2) Customer-allocated stock per product, derived from the PO
    //    receiving chain (since InventoryPosition.salesOrderId is
    //    unpopulated). A PO item's received units count as customer
    //    stock if any of THREE linkages place it on an open order:
    //      (a) PurchaseOrder.salesOrderId = open-order id  (whole PO)
    //      (b) PurchaseOrderItem.orderLineItemId = open line  (single line)
    //      (c) PurchaseOrderItem.externalPorNo = OrderLineItem.porNumber
    //          on an open line  (the POS's POR-chain linkage --
    //          sometimes only this is populated)
    //    The POR-chain leg adds a small but real share of POIs in a
    //    restored dataset. `DISTINCT ON` picks a single row per POI so
    //    we don't double-count when multiple linkages apply.
    prisma.$queryRawUnsafe(
      `
          WITH received AS (
            SELECT "purchaseOrderItemId", SUM("quantityReceived") AS qty
            FROM "ReceivingRecord"
            GROUP BY "purchaseOrderItemId"
          ),
          allocated_pois AS (
            -- Issue #168 hardening (2026-05-15): paths (b) and (c) now
            -- require the matched OrderLineItem to be ON the same
            -- SalesOrder as the PurchaseOrder's allocation (po.salesOrderId).
            -- Previously a line and a PO could false-match on porNumber
            -- across totally unrelated orders — same root cause as the
            -- stock-vs-special classifier bug below. Path (a) is
            -- whole-PO-level so it already implies the link.
            SELECT DISTINCT ON (poi.id) poi.id, poi."productId", rcv.qty, po."salesOrderId" AS so_id
            FROM "PurchaseOrderItem" poi
            JOIN received rcv ON rcv."purchaseOrderItemId" = poi.id
            JOIN "PurchaseOrder" po ON po.id = poi."purchaseOrderId"
            LEFT JOIN "OrderLineItem" li_direct
              ON li_direct.id = poi."orderLineItemId"
              AND li_direct."salesOrderId" = po."salesOrderId"
            LEFT JOIN "OrderLineItem" li_por
              ON li_por."porNumber" = poi."externalPorNo"
              AND poi."externalPorNo" IS NOT NULL
              AND poi."externalPorNo" != ''
              AND li_por."salesOrderId" = po."salesOrderId"
            WHERE poi."productId" IS NOT NULL
              AND rcv.qty > 0
              AND (
                -- (a) Whole PO allocated to an open order
                EXISTS (SELECT 1 FROM "SalesOrder" WHERE id = po."salesOrderId" AND status = 'ORDER')
                -- (b) Specific PO item allocated to an open line
                OR (li_direct.id IS NOT NULL
                    AND ${countedItemLineSqlText("li_direct")}
                    AND EXISTS (SELECT 1 FROM "SalesOrder" WHERE id = li_direct."salesOrderId" AND status = 'ORDER'))
                -- (c) Linked via the POS POR number
                OR (li_por.id IS NOT NULL
                    AND ${countedItemLineSqlText("li_por")}
                    AND EXISTS (SELECT 1 FROM "SalesOrder" WHERE id = li_por."salesOrderId" AND status = 'ORDER'))
              )
          ),
          -- A receipt for an order now arrives committed to it (ledger plan
          -- phase 7), so query 1 already counts those units as customer stock.
          -- Per order and product, this half counts only what the ledger does
          -- not already hold as committed: the received special orders the
          -- POS import knows about and the ledger has never seen.
          by_order AS (
            SELECT so_id, "productId", SUM(qty) AS qty
            FROM allocated_pois
            GROUP BY so_id, "productId"
          ),
          held AS (
            SELECT "salesOrderId", "productId", SUM(quantity) AS qty
            FROM "InventoryPosition"
            WHERE "salesOrderId" IS NOT NULL
            GROUP BY "salesOrderId", "productId"
          )
          SELECT b."productId",
                 SUM(GREATEST(b.qty - COALESCE(h.qty, 0), 0))::text AS customer_qty
          FROM by_order b
          LEFT JOIN held h ON h."salesOrderId" = b.so_id AND h."productId" = b."productId"
          GROUP BY b."productId"
        `,
    ),
    // 3) On order per product: what's left to come on stock POs
    //    (lib/purchasing/stockOnOrder.ts). Company-wide whichever store is
    //    picked: a PO imported from a POS names no ship-to store.
    prisma.$queryRawUnsafe(
      `
          WITH received AS (
            SELECT "purchaseOrderItemId", SUM("quantityReceived") AS qty
            FROM "ReceivingRecord"
            GROUP BY "purchaseOrderItemId"
          )
          SELECT poi."productId" AS "productId",
                 SUM(${LEFT_TO_COME})::text AS on_order
          FROM "PurchaseOrderItem" poi
          JOIN "PurchaseOrder" po ON po.id = poi."purchaseOrderId"
          LEFT JOIN received rcv ON rcv."purchaseOrderItemId" = poi.id
          WHERE ${ON_ORDER_LINE}
            AND poi."productId" IS NOT NULL
          GROUP BY poi."productId"
        `,
    ),
    // 4) Sold qty + $ per product in date range. Respects CLAUDE.md rule
    //    33 (exclude CANCELLED). netPrice and cost are LINE TOTALS --
    //    do not multiply by orderedQuantity (netPrice invariant,
    //    docs/domains/reporting.md).
    //
    //    Cost waterfall per line:
    //      1) li.cost > 0         -- actual line cost from the POS
    //      2) p.baseCost * qty    -- product-level cost set at receiving
    //      3) li.netPrice / 2     -- ESTIMATE when nothing else is known
    //
    //    Stock vs Special classification (Issue #168):
    //    a line is "special" if there's a PurchaseOrderItem whose
    //    parent PurchaseOrder is allocated to THIS line's SalesOrder
    //    (same-SO requirement) AND either:
    //      (a) PurchaseOrderItem.orderLineItemId = li.id  (direct link)
    //      (b) PurchaseOrderItem.externalPorNo = li.porNumber
    //          (POR-chain link, non-empty strings only)
    //
    //    Never drop the same-SO gate: (a) OR (b) alone false-matches
    //    heavily on apparel, because the POS assigns POR numbers as
    //    tracking IDs even for stock-floor sales, so unrelated POs with
    //    a matching POR match. Measured on a restored production
    //    backup: most apparel lines read "special" under the loose rule
    //    while only a small fraction were, and few direct links had
    //    the parent PO truly allocated to the same SO.
    prisma.$queryRawUnsafe(
      `
          SELECT li."productId" AS "productId",
                 COALESCE(SUM(li."orderedQuantity"), 0)::text AS sold_qty,
                 COALESCE(SUM(li."netPrice"), 0)::text        AS sold_total,
                 COALESCE(SUM(
                   CASE WHEN poi_link.has_po THEN 0 ELSE li."orderedQuantity" END
                 ), 0)::text AS stock_sold_qty,
                 COALESCE(SUM(
                   CASE WHEN poi_link.has_po THEN 0 ELSE li."netPrice" END
                 ), 0)::text AS stock_sold_total,
                 COALESCE(SUM(
                   CASE WHEN poi_link.has_po THEN li."orderedQuantity" ELSE 0 END
                 ), 0)::text AS special_sold_qty,
                 COALESCE(SUM(
                   CASE WHEN poi_link.has_po THEN li."netPrice" ELSE 0 END
                 ), 0)::text AS special_sold_total,
                 COALESCE(SUM(
                   CASE
                     WHEN COALESCE(li."cost", 0) > 0 THEN li."cost"
                     WHEN COALESCE(p."baseCost", 0) > 0 THEN p."baseCost" * li."orderedQuantity"
                     ELSE li."netPrice" / 2.0
                   END
                 ), 0)::text AS sold_cost,
                 BOOL_OR(
                   COALESCE(li."cost", 0) <= 0
                   AND COALESCE(p."baseCost", 0) <= 0
                 ) AS cost_estimated,
                 MAX(so."orderDate") AS last_sold
          FROM "OrderLineItem" li
          JOIN "SalesOrder" so ON so.id = li."salesOrderId"
          LEFT JOIN "Product" p ON p.id = li."productId"
          LEFT JOIN LATERAL (
            SELECT TRUE AS has_po
            FROM "PurchaseOrderItem" poi
            JOIN "PurchaseOrder" po2 ON po2.id = poi."purchaseOrderId"
            WHERE po2."salesOrderId" = li."salesOrderId"
              AND po2."salesOrderId" IS NOT NULL
              AND (
                poi."orderLineItemId" = li.id
                OR (
                  poi."externalPorNo" IS NOT NULL
                  AND poi."externalPorNo" != ''
                  AND poi."externalPorNo" = li."porNumber"
                )
              )
            LIMIT 1
          ) poi_link ON TRUE
          WHERE so.status IN ('ORDER','FULFILLED','RETURNED')
            AND ${countedItemLineSqlText("li")}
            AND so."orderDate" >= $1
            AND so."orderDate" <= $2
            AND ($3::int IS NULL OR so."storeLocationId" = $3)
            AND li."productId" IS NOT NULL
          GROUP BY li."productId"
        `,
      startDate,
      endDate,
      storeId,
    ),
  ])) as [RawOnHandRow[], RawCustomerStockRow[], RawOnOrderRow[], RawSoldRow[]];

  const onHand = mergeOnHand(onHandRows, customerStockRows);
  const onOrderMap = mergeOnOrder(onOrderRows);
  const sold = mapSoldRows(soldRows);

  // Union of productIds across all three sources.
  const productIds = new Set<number>();
  for (const r of onHand) productIds.add(r.productId);
  for (const pid of onOrderMap.keys()) productIds.add(pid);
  for (const r of sold) productIds.add(r.productId);

  if (productIds.size === 0) {
    return {
      ...buildBuyersRollup([], pivot, weeksInRange),
      frameRollupActive: rollupFrames,
    };
  }

  // Load product metadata (dept/cat/vendor + leaf identifiers) for the
  // touched set. Leaf identifiers (productNumber + name) are used at the
  // deepest level of the 5-level drill-down tree.
  const products = await prisma.product.findMany({
    where: { id: { in: [...productIds] } },
    select: {
      id: true,
      productNumber: true,
      name: true,
      department: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
      type: { select: { id: true, name: true } },
      vendor: { select: { id: true, name: true } },
    },
  });
  const productMeta = new Map(products.map((p) => [p.id, p]));
  const floorStock = new Map(onHand.map((r) => [r.productId, r]));
  const soldMap = new Map(sold.map((r) => [r.productId, r]));

  const facts = buildFacts(productIds, productMeta, floorStock, onOrderMap, soldMap);

  // Frame rollup is data-driven (see lib/frameRollup.ts): each vendor is
  // classified by whether its SKUs share roots, and siblings that share a frame
  // collapse under one leaf. Without it, no decisions: each leaf is a product,
  // with the id its row opens its stock by place with.
  const frameInputs: FrameInput[] = facts.map((f) => ({
    productId: f.productId,
    productNumber: f.productNumber,
    vendorId: f.vendorId,
  }));
  const frameDecisions = rollupFrames ? buildFrameDecisions(frameInputs) : undefined;

  return {
    ...buildBuyersRollup(facts, pivot, weeksInRange, frameDecisions),
    frameRollupActive: rollupFrames,
  };
}

/** The summary as any viewer receives it: the cost fields, in every node and
 *  the totals, present only for a holder of "View cost". One type for both, as
 *  for the nodes (BuyersNodeForCaller). */
export interface BuyersSummaryForCaller extends Omit<BuyersSummary, "totals" | "groups"> {
  totals: Omit<BuyersSummary["totals"], BuyersCostField> &
    Partial<Pick<BuyersSummary["totals"], BuyersCostField>>;
  groups: BuyersNodeForCaller[];
}

function nodeForCaller(node: BuyersNode): BuyersNodeForCaller {
  const copy: BuyersNodeForCaller = { ...node, children: node.children.map(nodeForCaller) };
  for (const field of BUYERS_COST_FIELDS) delete copy[field];
  return copy;
}

/**
 * The summary for one viewer: whole for a holder of "View cost"; without the
 * cost fields (at every depth of the tree and in the totals) for anyone else.
 * The screen never reads the totals, but they are on the wire. Nodes are
 * ordered by sold $ either way (buildBuyersRollup), so the order gives nothing
 * away. The response says which (`costVisible`).
 */
export function buyersSummaryForCaller(
  result: BuyersSummary,
  showCost: boolean,
): BuyersSummaryForCaller & { costVisible: boolean } {
  if (showCost) return { ...result, costVisible: true };
  const totals: BuyersSummaryForCaller["totals"] = { ...result.totals };
  for (const field of BUYERS_COST_FIELDS) delete totals[field];
  return {
    ...result,
    totals,
    groups: result.groups.map(nodeForCaller),
    costVisible: false,
  };
}

export async function getBuyersPositions(
  prisma: PrismaClient,
  productId: number,
): Promise<PositionsResponse> {
  const [product, rawPositions, onOrderAgg] = await Promise.all([
    prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        productNumber: true,
        name: true,
        vendor: { select: { name: true } },
      },
    }),
    // Per-location breakdown with the same customer test the main summary
    // query uses: a flagged location, or committed to an order.
    //
    // `holdsCommittedStock` is added to the GROUP BY, not just the SELECT.
    // The old form was an expression OVER a grouped column (sl.name), so
    // Postgres accepted it; a bare column reference is not functionally
    // dependent on `sl.name` (which is not sl's primary key) and would
    // fail with "must appear in the GROUP BY clause". Grouping by it
    // cannot split a row either -- it is single-valued per StockLocation.
    prisma.$queryRawUnsafe<
      Array<{
        store_name: string | null;
        loc_code: string | null;
        loc_name: string | null;
        is_customer: boolean;
        qty: string;
      }>
    >(
      `
          SELECT
            store.name AS store_name,
            sl.code AS loc_code,
            sl.name AS loc_name,
            (sl."holdsCommittedStock" OR ip."salesOrderId" IS NOT NULL) AS is_customer,
            COALESCE(SUM(ip.quantity), 0)::text AS qty
          FROM "InventoryPosition" ip
          JOIN "StoreLocation" store ON store.id = ip."storeLocationId"
          JOIN "StockLocation" sl ON sl.id = ip."stockLocationId"
          WHERE ip."productId" = $1
          GROUP BY store.name, sl.code, sl.name, (sl."holdsCommittedStock" OR ip."salesOrderId" IS NOT NULL)
          ORDER BY store.name NULLS LAST, sl.code NULLS LAST
        `,
      productId,
    ),
    // On order, counted as the summary counts it, and the soonest ship date
    // among the lines still owed: "first arrival is X weeks out". The ship
    // date is the PO's; PurchaseOrderItem has none.
    prisma.$queryRawUnsafe<Array<{ on_order: string; earliest_esd: Date | null }>>(
      `
          WITH received AS (
            SELECT "purchaseOrderItemId", SUM("quantityReceived") AS qty
            FROM "ReceivingRecord" GROUP BY "purchaseOrderItemId"
          ),
          owed AS (
            SELECT ${LEFT_TO_COME} AS qty, po."estimatedShipDate" AS esd
            FROM "PurchaseOrderItem" poi
            JOIN "PurchaseOrder" po ON po.id = poi."purchaseOrderId"
            LEFT JOIN received rcv ON rcv."purchaseOrderItemId" = poi.id
            WHERE poi."productId" = $1
              AND ${ON_ORDER_LINE}
          )
          SELECT COALESCE(SUM(qty), 0)::text AS on_order,
                 MIN(esd) FILTER (WHERE qty > 0) AS earliest_esd
          FROM owed
        `,
      productId,
    ),
  ]);

  if (!product) throw new BuyersPositionsNotFound("Product not found");

  let totalFloor = 0;
  let totalCustomer = 0;
  const positions: PositionRow[] = [];
  for (const r of rawPositions) {
    const qty = Number(r.qty);
    if (qty <= 0) continue;
    if (r.is_customer) totalCustomer += qty;
    else totalFloor += qty;
    positions.push({
      storeName: r.store_name,
      locationCode: r.loc_code,
      locationName: r.loc_name,
      floorQty: r.is_customer ? 0 : qty,
      customerQty: r.is_customer ? qty : 0,
    });
  }

  const onOrderNum = Number(onOrderAgg[0]?.on_order ?? 0);
  const earliestEsd = onOrderAgg[0]?.earliest_esd ?? null;

  return {
    productId: product.id,
    productNumber: product.productNumber,
    productName: product.name,
    vendorName: product.vendor?.name ?? null,
    totalFloor,
    totalCustomer,
    totalOnOrder: onOrderNum,
    earliestEsd: earliestEsd ? earliestEsd.toISOString() : null,
    positions,
  };
}

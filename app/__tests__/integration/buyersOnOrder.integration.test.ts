// /app/__tests__/integration/buyersOnOrder.integration.test.ts
//
// The Buyers Report's on order, dead-money cost and item rows, against real
// Postgres: the figures are raw SQL, so only a database exercises them. On order
// is lib/purchasing/stockOnOrder.ts, which Low Stock counts too.

import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { lowStockRows } from "@/lib/purchasing/lowStock";
import {
  getBuyersPositions,
  getBuyersSummary,
  type BuyersSummary,
} from "@/lib/reports/buyersReport";
import type { BuyersNode } from "@/lib/buyersRollup";
import { itemsUnder } from "@/lib/buyersAttention";
import { stockAt } from "../helpers/stock";

const RANGE = { startDate: "2026-01-01", endDate: "2026-12-31" };

async function world() {
  const vendor = await prisma.vendor.create({ data: { name: "V", pricingModel: "FLAT" } });
  const department = await prisma.department.create({ data: { name: "Living" } });
  const category = await prisma.category.create({
    data: { name: "Sofas", departmentId: department.id, trackInventory: true },
  });
  const store = await prisma.storeLocation.create({
    data: { name: "Mill", code: "MILL", type: "STORE" },
  });
  await prisma.user.create({ data: { id: "r", email: "r@example.com" } });
  let n = 0;
  const product = (data: Record<string, unknown> = {}) => {
    n += 1;
    return prisma.product.create({
      data: {
        productNumber: `P${n}`,
        name: `Item ${n}`,
        vendorId: vendor.id,
        departmentId: department.id,
        categoryId: category.id,
        ...data,
      },
    });
  };
  const po = (
    lines: { productId: number; ordered: number; received?: number }[],
    status: string,
    data: Record<string, unknown> = {},
    lineData: Record<string, unknown> = {},
  ) => {
    n += 1;
    return prisma.purchaseOrder
      .create({
        data: {
          poNumber: `PO-${n}`,
          vendorId: vendor.id,
          status: status as never,
          shipToLocationId: store.id,
          ...data,
          lineItems: {
            create: lines.map((l) => ({
              productId: l.productId,
              orderedQuantity: l.ordered,
              unitCost: 10,
              ...lineData,
            })),
          },
        },
        include: { lineItems: true },
      })
      .then(async (created) => {
        for (const [i, l] of lines.entries()) {
          if (!l.received) continue;
          await prisma.receivingRecord.create({
            data: {
              purchaseOrderId: created.id,
              purchaseOrderItemId: created.lineItems[i].id,
              quantityReceived: l.received,
              receiverUserId: "r",
            },
          });
        }
        return created;
      });
  };
  return { vendor, store, product, po };
}

function leaf(summary: BuyersSummary, productId: number): BuyersNode | undefined {
  const walk = (nodes: BuyersNode[]): BuyersNode | undefined => {
    for (const node of nodes) {
      if (node.productId === productId) return node;
      const found = walk(node.children);
      if (found) return found;
    }
    return undefined;
  };
  return walk(summary.groups);
}

async function onOrderOf(productId: number) {
  const summary = await getBuyersSummary(prisma, RANGE);
  const positions = await getBuyersPositions(prisma, productId);
  return { summary: leaf(summary, productId)?.onOrder ?? 0, drillDown: positions.totalOnOrder };
}

let w: Awaited<ReturnType<typeof world>>;

beforeEach(async () => {
  await resetTestDb();
  w = await world();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the Buyers Report's on order (real DB)", () => {
  it("doesn't let a line received over its order cancel what another line owes", async () => {
    const item = await w.product();
    await w.po([{ productId: item.id, ordered: 2, received: 5 }], "RECEIVED_PARTIAL");
    await w.po([{ productId: item.id, ordered: 4 }], "SUBMITTED");
    expect(await onOrderOf(item.id)).toEqual({ summary: 4, drillDown: 4 });
  });

  it("counts what's left on stock POs, drafts in, and nothing else", async () => {
    const item = await w.product();
    const order = await prisma.salesOrder.create({
      data: { orderno: "SO-1", status: "ORDER", orderDate: new Date() },
    });
    const line = await prisma.orderLineItem.create({
      data: {
        salesOrderId: order.id,
        productId: item.id,
        orderedQuantity: 9,
        netPrice: 1,
        cost: 1,
      },
    });
    await w.po([{ productId: item.id, ordered: 3, received: 1 }], "CONFIRMED");
    await w.po([{ productId: item.id, ordered: 1 }], "DRAFT");
    await w.po([{ productId: item.id, ordered: 9 }], "SUBMITTED", { isReturn: true });
    await w.po([{ productId: item.id, ordered: 9 }], "SUBMITTED", { salesOrderId: order.id });
    await w.po([{ productId: item.id, ordered: 9 }], "SUBMITTED", {}, { orderLineItemId: line.id });
    for (const closed of ["CANCELLED", "RECEIVED_FULL", "SHORT_CLOSED"]) {
      await w.po([{ productId: item.id, ordered: 9 }], closed);
    }
    expect(await onOrderOf(item.id)).toEqual({ summary: 3, drillDown: 3 });
  });

  it("gives the first arrival from a PO still owing this item", async () => {
    const item = await w.product();
    const other = await w.product();
    const soon = new Date("2027-01-10T15:00:00Z");
    const later = new Date("2027-02-20T15:00:00Z");
    // Still open for the other item, but this one's line is in.
    await w.po(
      [
        { productId: item.id, ordered: 2, received: 2 },
        { productId: other.id, ordered: 2 },
      ],
      "RECEIVED_PARTIAL",
      { estimatedShipDate: soon },
    );
    await w.po([{ productId: item.id, ordered: 1 }], "CONFIRMED", { estimatedShipDate: later });
    const positions = await getBuyersPositions(prisma, item.id);
    expect(positions).toMatchObject({ totalOnOrder: 1, earliestEsd: later.toISOString() });
  });

  it("agrees with Low Stock, which shows the drafts apart", async () => {
    const item = await w.product({ baseCost: 10 });
    await prisma.reorderPoint.create({
      data: { productId: item.id, storeLocationId: w.store.id, minQuantity: 20 },
    });
    await w.po([{ productId: item.id, ordered: 2, received: 3 }], "CONFIRMED");
    await w.po([{ productId: item.id, ordered: 5, received: 1 }], "RECEIVED_PARTIAL");
    await w.po([{ productId: item.id, ordered: 2 }], "DRAFT");

    const [row] = await lowStockRows(prisma);
    expect(row).toMatchObject({ onOrder: 4, onDraft: 2 });
    expect(await onOrderOf(item.id)).toEqual({ summary: 6, drillDown: 6 });
  });
});

describe("the Buyers Report's dead-money cost (real DB)", () => {
  it("values floor stock at its landed cost, else its catalog cost, and counts what has none", async () => {
    const landed = await w.product({ landedCost: 30, baseCost: 25 });
    const catalog = await w.product({ baseCost: 12 });
    const uncosted = await w.product();
    const hold = await prisma.stockLocation.create({
      data: { storeLocationId: w.store.id, code: "HOLD", name: "Hold", holdsCommittedStock: true },
    });
    await stockAt({ productId: landed.id, storeLocationId: w.store.id, quantity: 2 });
    // Committed stock is the customer's: not on the floor, not tied up.
    await stockAt({
      productId: landed.id,
      storeLocationId: w.store.id,
      stockLocationId: hold.id,
      quantity: 5,
    });
    await stockAt({ productId: catalog.id, storeLocationId: w.store.id, quantity: 3 });
    await stockAt({ productId: uncosted.id, storeLocationId: w.store.id, quantity: 4 });

    const summary = await getBuyersSummary(prisma, RANGE);
    expect(leaf(summary, landed.id)).toMatchObject({
      onHand: 2,
      customerStock: 5,
      onHandCost: 60,
      uncostedOnHand: 0,
    });
    expect(leaf(summary, catalog.id)).toMatchObject({ onHand: 3, onHandCost: 36 });
    expect(leaf(summary, uncosted.id)).toMatchObject({
      onHand: 4,
      onHandCost: 0,
      uncostedOnHand: 4,
    });
    expect(summary.totals).toMatchObject({ onHandCost: 96, uncostedOnHand: 4 });
  });
});

describe("the Buyers Report's item rows (real DB)", () => {
  it("are products with frames off, each with the id it opens its stock with", async () => {
    const skus = ["AB-SO-F1-XL", "AB-SO-F1-L", "AB-SO-F1-S", "AB-SO-F2-XL", "AB-SO-F2-L"];
    const ids: number[] = [];
    for (const productNumber of skus) {
      const item = await w.product({ productNumber });
      await stockAt({ productId: item.id, storeLocationId: w.store.id, quantity: 1 });
      ids.push(item.id);
    }
    const byId = (a: number | null, b: number | null) => (a ?? 0) - (b ?? 0);

    const off = await getBuyersSummary(prisma, RANGE);
    expect(
      itemsUnder(off.groups)
        .map((l) => l.productId)
        .sort(byId),
    ).toEqual(ids);

    // Rolled up, the sizes of a frame share one row, which has no single product.
    const on = await getBuyersSummary(prisma, { ...RANGE, rollupFrames: true });
    const frames = itemsUnder(on.groups);
    expect(frames.map((l) => l.productId)).toEqual([null, null]);
    expect(frames.map((l) => l.productCount).sort()).toEqual([2, 3]);
  });
});

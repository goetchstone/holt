// /app/__tests__/integration/consignmentSales.integration.test.ts
//
// A consignment rug follows its sale: SOLD when the sale goes ahead, back
// ON_FLOOR when the sale comes back as a return. The vendor's prefix rules read
// a product number ("TST-1000-01") back to the rug's tag ("T1000-01") or to the
// vendor's own number ("1000-01"). Real database.

import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { syncConsignmentReturns, syncConsignmentSales } from "@/lib/consignmentSales";
import { onSaleWentAhead } from "@/lib/paymentService";

let vendorId: number;
let departmentId: number;
let categoryId: number;
let orderCount = 0;

beforeEach(async () => {
  await resetTestDb();
  const vendor = await prisma.vendor.create({
    data: { name: "Test Consignor", code: "TST", isConsignment: true },
  });
  vendorId = vendor.id;
  await prisma.vendorNumberPrefix.create({
    data: { vendorId, prefix: "TST-", barcodePrefix: "T" },
  });
  departmentId = (await prisma.department.create({ data: { name: "Rugs" } })).id;
  categoryId = (await prisma.category.create({ data: { name: "Area rugs", departmentId } })).id;
});

type RugStatus = "ON_FLOOR" | "SOLD" | "PAID";

function rug(
  barcode: string,
  status: RugStatus,
  extra: { creditOwed?: boolean; customerNumber?: string; salesOrderId?: number } = {},
) {
  return prisma.consignmentItem.create({
    data: { vendorId, barcode, cost: 100, status, ...extra },
  });
}

async function orderFor(productNumber: string) {
  orderCount += 1;
  const product = await prisma.product.create({
    data: { productNumber, name: `Rug ${productNumber}`, vendorId, departmentId, categoryId },
  });
  const order = await prisma.salesOrder.create({
    data: {
      orderno: `SO-RUG-${orderCount}`,
      status: "ORDER",
      orderDate: new Date("2026-11-02T15:00:00Z"),
      lineItems: {
        create: [
          {
            lineNumber: 1,
            productId: product.id,
            productName: product.name,
            orderedQuantity: 1,
            netPrice: 900,
            cost: 100,
            vatRate: 0,
            vatAmount: 0,
          },
        ],
      },
    },
  });
  return { order, product };
}

const read = (id: number) => prisma.consignmentItem.findUniqueOrThrow({ where: { id } });

describe("a sale going ahead", () => {
  it("marks the rug on the line SOLD to that order, from the line's product number", async () => {
    const item = await rug("T1000-01", "ON_FLOOR");
    const { order, product } = await orderFor("TST-1000-01");
    await syncConsignmentSales(order.id, [{ product }], order.orderDate!);
    expect(await read(item.id)).toMatchObject({
      status: "SOLD",
      salesOrderId: order.id,
      saleDate: order.orderDate,
    });
  });

  it("does it through the sale's own follow-ups", async () => {
    const item = await rug("T1000-02", "ON_FLOOR");
    const { order } = await orderFor("TST-1000-02");
    await onSaleWentAhead(order.id);
    expect(await read(item.id)).toMatchObject({ status: "SOLD", salesOrderId: order.id });
  });

  it("clears a returned rug's credit when it sells again", async () => {
    const item = await rug("T1000-03", "ON_FLOOR", { creditOwed: true });
    const { order, product } = await orderFor("TST-1000-03");
    await syncConsignmentSales(order.id, [{ product }], order.orderDate!);
    expect(await read(item.id)).toMatchObject({ status: "SOLD", creditOwed: false });
  });

  it("keeps a rug the vendor was paid for PAID, cancelling the credit it was owed", async () => {
    const item = await rug("T1000-04", "PAID", { creditOwed: true });
    const { order, product } = await orderFor("TST-1000-04");
    await syncConsignmentSales(order.id, [{ product }], order.orderDate!);
    expect(await read(item.id)).toMatchObject({ status: "PAID", creditOwed: false });
  });

  it("leaves a rug already sold to another order alone", async () => {
    const first = await orderFor("TST-1000-05");
    const item = await rug("T1000-05", "SOLD", { salesOrderId: first.order.id });
    const second = await orderFor("TST-1000-05-B");
    await syncConsignmentSales(second.order.id, [{ product: first.product }], new Date());
    expect(await read(item.id)).toMatchObject({ status: "SOLD", salesOrderId: first.order.id });
  });

  it("does nothing for a line that is no vendor's number", async () => {
    const item = await rug("1000-06", "ON_FLOOR");
    const { order, product } = await orderFor("1000-06");
    await syncConsignmentSales(order.id, [{ product }, { product: null }], new Date());
    expect((await read(item.id)).status).toBe("ON_FLOOR");
  });
});

describe("a sale coming back as a return", () => {
  it("puts a SOLD rug back on the floor with its sale cleared", async () => {
    const { order } = await orderFor("TST-2000-01");
    const item = await rug("T2000-01", "SOLD", { salesOrderId: order.id });
    await syncConsignmentReturns([{ productNumber: "TST-2000-01" }]);
    expect(await read(item.id)).toMatchObject({
      status: "ON_FLOOR",
      salesOrderId: null,
      saleDate: null,
      creditOwed: false,
    });
  });

  it("puts a PAID rug back on the floor and notes the vendor owes the credit", async () => {
    const item = await rug("T2000-02", "PAID");
    await syncConsignmentReturns([{ productNumber: "TST-2000-02" }]);
    expect(await read(item.id)).toMatchObject({ status: "ON_FLOOR", creditOwed: true });
  });

  it("finds the rug by the vendor's own number when the tag doesn't match", async () => {
    const item = await rug("OLD-TAG-7", "SOLD", { customerNumber: "2000-03" });
    await syncConsignmentReturns([{ productNumber: "TST-2000-03" }]);
    expect((await read(item.id)).status).toBe("ON_FLOOR");
  });

  it("leaves a rug that never sold, and lines that are no vendor's number", async () => {
    const item = await rug("T2000-04", "ON_FLOOR", { creditOwed: false });
    await syncConsignmentReturns([
      { productNumber: "TST-2000-04" },
      { productNumber: null },
      { productNumber: "2000-04" },
    ]);
    expect(await read(item.id)).toMatchObject({ status: "ON_FLOOR", creditOwed: false });
  });
});

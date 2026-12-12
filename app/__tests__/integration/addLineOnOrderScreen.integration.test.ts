// /app/__tests__/integration/addLineOnOrderScreen.integration.test.ts
//
// The order screen's Add Item puts a catalog product on THIS quote or order
// (POST /api/sales/orders/[id]/line-items). It used to open New Quote, which
// ignored the order and started another, so an exchange quote could never get
// its lines.
//
// Each test drives what the screen does: the product search, the order's
// customer tier from the order GET, the line built by lib/sales/addLineShared.ts,
// and the route. Real routes, real database; next-auth's session is the only mock.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));

import type { NextApiRequest, NextApiResponse } from "next";
import type { SalesOrderStatus } from "@prisma/client";
import type { Session } from "next-auth";
import { getServerSession } from "next-auth";
import { getServerSession as getServerSessionNext } from "next-auth/next";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID, invalidateAppSettingsCache } from "@/lib/appSettings";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { APPROVAL_REQUIRED } from "@/lib/sales/discountPolicyShared";
import {
  type CatalogProductLookup,
  type NewOrderLine,
  addLineBody,
  newOrderLine,
} from "@/lib/sales/addLineShared";
import { handler as addLine } from "@/pages/api/sales/orders/[id]/line-items";
import { handler as orderRoute } from "@/pages/api/sales/orders/[id]";
import productsRoute from "@/pages/api/products/index";
import exchangeRoute from "@/pages/api/returns/[id]/exchange";

const seller = { user: { email: "seller@example.com" } } as unknown as Session;
/** The store's default policy: staff give no discount on their own. */
const NO_DISCOUNT = { holds: {} };

interface TestRes {
  statusCode: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    setHeader() {
      return this;
    },
    end() {
      return this;
    },
  };
}

type Handler = (
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  access: { holds: Record<string, boolean> },
) => unknown;
type Route = (req: NextApiRequest, res: NextApiResponse) => unknown;

function request(method: string, query: Record<string, string>, body: unknown) {
  return { method, query, body, cookies: {}, headers: {} } as unknown as NextApiRequest;
}

async function call(
  handler: Handler,
  method: string,
  query: Record<string, string>,
  body: unknown = {},
): Promise<TestRes> {
  const res = makeRes();
  await handler(
    request(method, query, body),
    res as unknown as NextApiResponse,
    seller,
    NO_DISCOUNT,
  );
  return res as TestRes;
}

/** A gated route's default export, as the signed-in administrator. */
async function asAdmin(
  route: Route,
  method: string,
  query: Record<string, string> = {},
): Promise<TestRes> {
  const session = { user: { id: "boss", email: "boss@example.com" } };
  (getServerSession as jest.Mock).mockResolvedValue(session);
  (getServerSessionNext as jest.Mock).mockResolvedValue(session);
  const res = makeRes();
  await route(request(method, query, {}), res as unknown as NextApiResponse);
  return res as TestRes;
}

/**
 * A store taxed at 6%, a $1,000 sofa that cost $400 from a vendor that allows
 * trade discounts, a walk-in, a trade customer on a 20% tier, and an admin.
 */
async function world() {
  const district = await prisma.taxDistrict.create({
    data: { shortName: "ST", state: "MI", name: "State Sales Tax", isActive: true },
  });
  const standard = await prisma.taxGroup.create({ data: { name: "Standard" } });
  await prisma.taxRule.create({
    data: { districtId: district.id, groupId: standard.id, taxRate: 0.06, sortOrder: 0 },
  });
  const store = await prisma.storeLocation.create({
    data: { name: "Test Store", code: "TS", type: "STORE", taxDistrictId: district.id },
  });
  const vendor = await prisma.vendor.create({ data: { name: "Harbor Works" } });
  const department = await prisma.department.create({ data: { name: "Furniture" } });
  const category = await prisma.category.create({
    data: { name: "Sofas", departmentId: department.id },
  });
  const sofa = await prisma.product.create({
    data: {
      productNumber: "SOFA-1",
      name: "Camelback Sofa",
      vendorId: vendor.id,
      departmentId: department.id,
      categoryId: category.id,
      baseRetail: 1000,
      baseCost: 400,
    },
  });
  const walkIn = await prisma.customer.create({ data: { firstName: "Ada", lastName: "Lane" } });
  const designer = await prisma.tradeTier.create({
    data: { name: "Designer", discountPercent: 20 },
  });
  const trade = await prisma.customer.create({
    data: { firstName: "Tess", lastName: "Trade", isTradeAccount: true, tradeTierId: designer.id },
  });

  await prisma.user.create({ data: { id: "boss", email: "boss@example.com" } });
  const admin = await prisma.role.findUniqueOrThrow({ where: { key: "ADMIN" } });
  await prisma.staffMember.create({
    data: { userId: "boss", displayName: "boss", role: "ADMIN", roleId: admin.id },
  });
  return { store, vendor, sofa, walkIn, trade, designer };
}

type World = Awaited<ReturnType<typeof world>>;

let orderSeq = 0;
function order(w: World, status: SalesOrderStatus, customerId: number | null) {
  orderSeq += 1;
  return prisma.salesOrder.create({
    data: {
      orderno: `SO-${orderSeq}`,
      status,
      orderDate: new Date(),
      customerId,
      storeLocation: w.store.name,
      storeLocationId: w.store.id,
    },
  });
}

/** What Add Item builds: the product as the search answers it, priced for the order's customer. */
async function screenLine(orderId: number): Promise<NewOrderLine> {
  const found = await asAdmin(productsRoute, "GET", { search: "SOFA-1" });
  expect(found.statusCode).toBe(200);
  const product = found.body.products[0] as CatalogProductLookup;
  const shown = await call(orderRoute, "GET", { id: String(orderId) });
  expect(shown.statusCode).toBe(200);
  const line = newOrderLine(product, shown.body.customer?.tradeTier ?? null);
  expect(line).not.toBeNull();
  return line!;
}

function add(orderId: number, line: NewOrderLine) {
  return call(addLine, "POST", { id: String(orderId) }, addLineBody(line));
}

beforeEach(async () => {
  await resetTestDb();
  invalidateRoleGrantCache();
  orderSeq = 0;
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Org", slug: "test-org" },
  });
  await prisma.appSettings.create({
    data: { organizationId: DEFAULT_ORG_ID, orderNumberPrefix: "TST", timezone: "UTC" },
  });
  invalidateAppSettingsCache();
  await syncBuiltInRoles({ prisma });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Add Item puts the product on this order", () => {
  it("gives an exchange quote its line: retail, taxed and costed by the server, and logged", async () => {
    const w = await world();
    const sale = await order(w, "FULFILLED", w.walkIn.id);
    const ret = await prisma.return.create({
      data: {
        returnNumber: "RET-1",
        reason: "CUSTOMER_CHANGED_MIND",
        salesOrderId: sale.id,
        customerId: w.walkIn.id,
      },
    });
    expect((await asAdmin(exchangeRoute, "POST", { id: String(ret.id) })).statusCode).toBe(201);
    const exchange = await prisma.salesOrder.findFirstOrThrow({
      where: { exchangeReturns: { some: { id: ret.id } } },
    });
    expect(exchange.status).toBe("QUOTE");

    const line = await screenLine(exchange.id);
    expect(line.price).toBe(1000);
    const res = await add(exchange.id, line);
    expect(res.statusCode).toBe(201);

    const written = await prisma.orderLineItem.findUniqueOrThrow({ where: { id: res.body.id } });
    expect({
      lineNumber: written.lineNumber,
      productId: written.productId,
      partNo: written.partNo,
      productName: written.productName,
      quantity: Number(written.orderedQuantity),
      netPrice: Number(written.netPrice),
      listPrice: Number(written.listPrice),
      cost: Number(written.cost),
      vatRate: Number(written.vatRate),
      vatAmount: Number(written.vatAmount),
      source: written.source,
      fulfillment: written.fulfillment,
      status: written.lineItemStatus,
    }).toEqual({
      lineNumber: 1,
      productId: w.sofa.id,
      partNo: "SOFA-1",
      productName: "Camelback Sofa",
      quantity: 1,
      netPrice: 1000,
      listPrice: 1000,
      cost: 400,
      vatRate: 0.06,
      vatAmount: 60,
      source: "FLOOR",
      fulfillment: "TAKE",
      status: "ACTIVE",
    });
    const log = await prisma.orderChangeLog.findMany({
      where: { salesOrderId: exchange.id, changeType: "LINE_ADDED" },
    });
    expect(log.map((l) => l.lineItemId)).toEqual([written.id]);

    // The order page reloads it: the line counts in the totals.
    const shown = await call(orderRoute, "GET", { id: String(exchange.id) });
    expect(shown.body.totalAmount).toBe(1060);
  });

  it("numbers a second line after the first", async () => {
    const w = await world();
    const quote = await order(w, "QUOTE", w.walkIn.id);
    const line = await screenLine(quote.id);
    await add(quote.id, line);
    const second = await add(quote.id, { ...line, quantity: 2 });
    expect(second.statusCode).toBe(201);
    expect(second.body).toMatchObject({ lineNumber: 2, orderedQuantity: 2, netPrice: 2000 });
  });

  it("starts a trade customer's line at their tier, which needs no PIN, and asks below it", async () => {
    const w = await world();
    const quote = await order(w, "QUOTE", w.trade.id);
    const shown = await call(orderRoute, "GET", { id: String(quote.id) });
    expect(shown.body.customer.tradeTier).toEqual({
      id: w.designer.id,
      name: "Designer",
      discountPercent: 20,
    });

    const line = await screenLine(quote.id);
    expect(line).toMatchObject({ price: 800, tradePercent: 20 });
    const res = await add(quote.id, line);
    expect(res.statusCode).toBe(201);
    const written = await prisma.orderLineItem.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(Number(written.listPrice)).toBe(1000);
    expect(Number(written.tradeDiscountPercent)).toBe(20);

    const typed = await add(quote.id, {
      ...line,
      price: 700,
      priceTyped: true,
      tradePercent: null,
    });
    expect(typed.statusCode).toBe(403);
    expect(typed.body.code).toBe(APPROVAL_REQUIRED);
    expect(await prisma.orderLineItem.count({ where: { salesOrderId: quote.id } })).toBe(1);
  });

  it("raises a special order's PO when the line goes on an order, at one piece's cost", async () => {
    const w = await world();
    const sale = await order(w, "ORDER", w.walkIn.id);
    const line = await screenLine(sale.id);
    const res = await add(sale.id, {
      ...line,
      quantity: 2,
      source: "ORDER",
      fulfillment: "DELIVERY",
    });
    expect(res.statusCode).toBe(201);
    const po = await prisma.purchaseOrder.findFirstOrThrow({
      where: { salesOrderId: sale.id },
      include: { lineItems: true },
    });
    expect(po.vendorId).toBe(w.vendor.id);
    // The sale line's cost is the line's (800); the PO's is the piece's.
    expect(
      po.lineItems.map((l) => [l.orderLineItemId, Number(l.orderedQuantity), Number(l.unitCost)]),
    ).toEqual([[res.body.id, 2, 400]]);
  });
});

describe("Add Item is refused where the order can't change", () => {
  it.each(["CANCELLED", "FULFILLED"] as const)("a %s order, writing nothing", async (status) => {
    const w = await world();
    const closed = await order(w, status, w.walkIn.id);
    const res = await add(closed.id, await screenLine(closed.id));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe(`Cannot add items to a ${status} order.`);
    expect(await prisma.orderLineItem.count({ where: { salesOrderId: closed.id } })).toBe(0);
  });

  it("a return's own order, which changes only through the return", async () => {
    const w = await world();
    const sale = await order(w, "FULFILLED", w.walkIn.id);
    const returnOrder = await order(w, "ORDER", w.walkIn.id);
    await prisma.return.create({
      data: {
        returnNumber: "RET-2",
        reason: "CUSTOMER_CHANGED_MIND",
        salesOrderId: sale.id,
        customerId: w.walkIn.id,
        returnOrderId: returnOrder.id,
      },
    });
    const res = await add(returnOrder.id, await screenLine(returnOrder.id));
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain("RET-2");
    expect(await prisma.orderLineItem.count({ where: { salesOrderId: returnOrder.id } })).toBe(0);
  });

  // Sent around the screen: the discount check sizes a line by its absolute
  // value, so a negative one would be a credit with no manager PIN.
  it.each([
    [{ quantity: -1 }, "Quantity must be positive."],
    [{ price: -500 }, "Unit price must be zero or more."],
  ])("a negative line (%o), writing nothing", async (change, why) => {
    const w = await world();
    const quote = await order(w, "QUOTE", w.walkIn.id);
    const res = await add(quote.id, { ...(await screenLine(quote.id)), ...change });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe(why);
    expect(await prisma.orderLineItem.count({ where: { salesOrderId: quote.id } })).toBe(0);
  });
});

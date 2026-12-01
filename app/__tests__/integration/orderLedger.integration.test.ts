// __tests__/integration/orderLedger.integration.test.ts
//
// An order's place on its customer's account (lib/sales/orderLedger.ts),
// through the real routes and database. Owner, 2026-11-13: an order is owed on
// the customer's account from the moment a quote becomes one.
//
// Until this, nothing posted a sale to the ledger: a payment went on, the sale
// it paid for did not, and every customer who bought something read as in
// credit by what they had paid.
//
// Every case ends at the daily balance check (runCustomerArDriftCheck), which
// works out what each customer owes from their orders and payments and holds
// it against what the ledger stored. It reads the orders and not the ledger,
// so it can disagree with what was posted.
//
// Only the session readers are stood in for.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));
jest.mock("next/headers", () => ({ cookies: jest.fn(), headers: jest.fn() }));

import { Prisma } from "@prisma/client";
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { getServerSession as getServerSessionNext } from "next-auth/next";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID, invalidateAppSettingsCache } from "@/lib/appSettings";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { getBalance } from "@/lib/customerCredit";
import { runCustomerArDriftCheck } from "@/lib/customerArDriftRunner";
import { backfillCustomerLedger } from "@/lib/customerLedgerBackfill";
import { DELIVERY_FEE_MAPPING_LABEL, POS_TRANSACTIONS_SECTION } from "@/lib/glMapping";
import { onPaymentReceived, recordPayment } from "@/lib/paymentService";
import { refundReturn } from "@/lib/returns/refundReturn";
import { syncOrderLedger } from "@/lib/sales/orderLedger";
import { holdRows, waitForLockWaits } from "../helpers/locks";
import settingsRoute from "@/pages/api/admin/settings/index";
import convertRoute from "@/pages/api/proposals/[id]/convert-to-order";
import orderRoute from "@/pages/api/sales/orders/[id]";
import cancelRoute from "@/pages/api/sales/orders/[id]/cancel";
import feeRoute from "@/pages/api/sales/orders/[id]/delivery-fee";
import dispatchRoute from "@/pages/api/sales/orders/[id]/dispatch";
import addLineRoute from "@/pages/api/sales/orders/[id]/line-items";
import lineRoute from "@/pages/api/sales/orders/[id]/line-items/[lineItemId]";

type Route = (req: NextApiRequest, res: NextApiResponse) => unknown;

async function call(
  route: Route,
  {
    method = "PUT",
    query = {},
    body = {},
    who = "boss",
  }: { method?: string; query?: Record<string, string>; body?: object; who?: string } = {},
) {
  const session = { user: { id: who, email: `${who}@example.com` } };
  (getServerSession as jest.Mock).mockResolvedValue(session);
  (getServerSessionNext as jest.Mock).mockResolvedValue(session);
  let status = 200;
  let payload: unknown;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      payload = value;
      return this;
    },
    setHeader() {
      return this;
    },
    end() {
      return this;
    },
  };
  await route(
    { method, query, body, cookies: {}, headers: {} } as unknown as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status, body: payload as Record<string, any> };
}

async function makeStaff(who: string, roleKey: string) {
  await prisma.user.create({ data: { id: who, email: `${who}@example.com` } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  return prisma.staffMember.create({
    data: {
      userId: who,
      email: `${who}@example.com`,
      displayName: who,
      role: roleKey as never,
      roleId: role.id,
      defaultStore: "Main Street",
    },
  });
}

let world: Awaited<ReturnType<typeof makeWorld>>;

async function makeWorld() {
  const vendor = await prisma.vendor.create({ data: { name: "Northfield" } });
  const department = await prisma.department.create({ data: { name: "Living Room" } });
  const category = await prisma.category.create({
    data: { name: "Sofas", departmentId: department.id },
  });
  const product = await prisma.product.create({
    data: {
      productNumber: "S-1",
      name: "Sofa",
      vendorId: vendor.id,
      departmentId: department.id,
      categoryId: category.id,
    },
  });
  const store = await prisma.storeLocation.create({
    data: { name: "Main Street", code: "MS", type: "STORE" },
  });
  return { product, store };
}

const makeCustomer = (lastName: string) =>
  prisma.customer.create({ data: { firstName: "Ada", lastName } });

let orderCount = 0;

/**
 * An order as a fixture: lines of these amounts (each with `tax` on it), for
 * this customer or nobody. A quote unless told otherwise. Written straight to
 * the database, so one made an ORDER here has nothing on the ledger: the state
 * of a sale made before orders were posted.
 */
async function makeOrder({
  customerId = null,
  lines = [1000],
  tax = 0,
  status = "QUOTE",
}: {
  customerId?: number | null;
  lines?: number[];
  tax?: number;
  status?: "QUOTE" | "ORDER" | "FULFILLED";
} = {}) {
  orderCount += 1;
  return prisma.salesOrder.create({
    data: {
      orderno: `SO-${orderCount}`,
      status,
      customerId,
      storeLocation: world.store.name,
      storeLocationId: world.store.id,
      lineItems: {
        create: lines.map((netPrice, i) => ({
          lineNumber: i + 1,
          productId: world.product.id,
          productName: "Sofa",
          orderedQuantity: 1,
          netPrice,
          cost: 400,
          vatRate: 0,
          vatAmount: tax,
        })),
      },
    },
    include: { lineItems: true },
  });
}

/** A payment at the register and what follows it: a quote becomes an order. */
async function pay(orderId: number, amount: number) {
  const payment = await recordPayment(orderId, {
    amount,
    method: "CASH",
    createdBy: "till@example.com",
  });
  await onPaymentReceived(orderId);
  return payment;
}

/** The customer's ledger, oldest first, as "TYPE amount". */
async function ledgerOf(customerId: number): Promise<string[]> {
  const entries = await prisma.customerLedgerEntry.findMany({
    where: { customerId },
    orderBy: { id: "asc" },
  });
  return entries.map((e) => `${e.type} ${Number(e.amount)}`);
}

const owes = async (customerId: number) =>
  Number((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).openArBalance);

/** The daily balance check, for these customers: each one checked, none out of line. */
async function expectBalanced(...customerIds: number[]) {
  const report = await runCustomerArDriftCheck({ customerIds });
  expect(report.drifted).toEqual([]);
  expect(report.checked).toBe(customerIds.length);
}

const statusOf = async (id: number) =>
  (await prisma.salesOrder.findUniqueOrThrow({ where: { id } })).status;

const putOrder = (id: number, body: object) =>
  call(orderRoute, { query: { id: String(id) }, body });

const putLine = (orderId: number, lineItemId: number, body: object) =>
  call(lineRoute, { query: { id: String(orderId), lineItemId: String(lineItemId) }, body });

async function allowSaleWithoutPayment() {
  const res = await call(settingsRoute, { who: "owner", body: { allowSaleWithoutPayment: true } });
  expect(res.status).toBe(200);
  invalidateAppSettingsCache();
}

beforeEach(async () => {
  await resetTestDb();
  await syncBuiltInRoles({ prisma });
  invalidateRoleGrantCache();
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Org", slug: "test-org" },
  });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, appName: "Holt" } });
  invalidateAppSettingsCache();
  await makeStaff("owner", "SUPER_ADMIN");
  await makeStaff("boss", "ADMIN");
  world = await makeWorld();
  jest.restoreAllMocks();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("a quote becomes an order", () => {
  it("puts what it comes to, tax included, on the customer's account at its first payment", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id, tax: 60 });

    await pay(quote.id, 300);

    expect(await statusOf(quote.id)).toBe("ORDER");
    expect(await ledgerOf(ada.id)).toEqual(["PAYMENT -300", "SALE 1060"]);
    expect(await owes(ada.id)).toBe(760);
    const sale = await prisma.customerLedgerEntry.findFirstOrThrow({ where: { type: "SALE" } });
    expect(sale).toMatchObject({ salesOrderId: quote.id, reference: quote.orderno });
    await expectBalanced(ada.id);
  });

  it("puts it there once, however many payments follow", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });

    await pay(quote.id, 300);
    await pay(quote.id, 200);

    expect(await ledgerOf(ada.id)).toEqual(["PAYMENT -300", "SALE 1000", "PAYMENT -200"]);
    expect(await owes(ada.id)).toBe(500);
    await expectBalanced(ada.id);
  });

  it("puts it there when the store lets a sale go ahead with nothing paid", async () => {
    await allowSaleWithoutPayment();
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });

    expect((await putOrder(quote.id, { status: "ORDER" })).status).toBe(200);

    expect(await ledgerOf(ada.id)).toEqual(["SALE 1000"]);
    expect(await owes(ada.id)).toBe(1000);
    await expectBalanced(ada.id);
  });

  it("puts it there when a quote is handed over without ever being made an order", async () => {
    await allowSaleWithoutPayment();
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });

    const res = await call(dispatchRoute, {
      query: { id: String(quote.id) },
      body: { dispatchStatus: "FULFILLED" },
    });

    expect(res.status).toBe(200);
    expect(await statusOf(quote.id)).toBe("FULFILLED");
    expect(await ledgerOf(ada.id)).toEqual(["SALE 1000"]);
    await expectBalanced(ada.id);
  });

  it("puts a proposal's order there when it is made an order outright", async () => {
    const ada = await makeCustomer("Lane");
    const proposal = await prisma.proposal.create({
      data: {
        proposalNumber: "PR-0001",
        customerId: ada.id,
        lineItems: {
          create: [{ itemName: "Belgian Linen", cost: 8, retailPrice: 30, quantity: 10 }],
        },
      },
    });

    const res = await call(convertRoute, {
      method: "POST",
      who: "owner",
      query: { id: String(proposal.id) },
    });

    expect(res.status).toBe(201);
    expect(await statusOf(res.body.orderId)).toBe("ORDER");
    expect(await ledgerOf(ada.id)).toEqual(["SALE 300"]);
    await expectBalanced(ada.id);
  });

  it("ties out for a customer whose history was ledgered by the backfill", async () => {
    const ada = await makeCustomer("Lane");
    const old = await makeOrder({ customerId: ada.id, lines: [500], status: "FULFILLED" });
    await prisma.payment.create({
      data: {
        salesOrderId: old.id,
        paymentDate: new Date(),
        paymentType: "Cash",
        method: "CASH",
        paymentAmount: 500,
        status: "COMPLETED",
      } as never,
    });
    expect((await backfillCustomerLedger(ada.id)).status).toBe("backfilled");

    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 400);

    expect(await owes(ada.id)).toBe(600);
    // The old sale keeps the one entry the backfill gave it.
    expect(
      await prisma.customerLedgerEntry.count({ where: { salesOrderId: old.id, type: "SALE" } }),
    ).toBe(1);
    await expectBalanced(ada.id);
  });

  it("posts nothing for a sale with no customer", async () => {
    const quote = await makeOrder();

    await pay(quote.id, 1000);

    expect(await statusOf(quote.id)).toBe("ORDER");
    expect(await prisma.customerLedgerEntry.count()).toBe(0);
  });

  it("posts nothing while it is still a quote", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });

    const res = await call(addLineRoute, {
      method: "POST",
      query: { id: String(quote.id) },
      body: { productName: "Ottoman", quantity: 1, unitPrice: 250 },
    });

    expect(res.status).toBe(201);
    expect(await ledgerOf(ada.id)).toEqual([]);
    await expectBalanced(ada.id);
  });
});

describe("an order whose lines change", () => {
  async function soldTo(lastName: string, lines: number[], paid = 0) {
    const customer = await makeCustomer(lastName);
    const quote = await makeOrder({ customerId: customer.id, lines });
    if (paid > 0) {
      await pay(quote.id, paid);
    } else {
      await allowSaleWithoutPayment();
      expect((await putOrder(quote.id, { status: "ORDER" })).status).toBe(200);
    }
    return { customer, order: quote };
  }

  it("owes more when a line is added", async () => {
    const { customer, order } = await soldTo("Lane", [1000]);

    const res = await call(addLineRoute, {
      method: "POST",
      query: { id: String(order.id) },
      body: { productName: "Ottoman", quantity: 1, unitPrice: 250 },
    });

    expect(res.status).toBe(201);
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE 250"]);
    expect(await owes(customer.id)).toBe(1250);
    await expectBalanced(customer.id);
  });

  it("follows a price change", async () => {
    const { customer, order } = await soldTo("Lane", [1000]);

    const res = await putLine(order.id, order.lineItems[0].id, {
      action: "update",
      unitPrice: 1200,
    });

    expect(res.status).toBe(200);
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE 200"]);
    await expectBalanced(customer.id);
  });

  it("owes less when a line is cancelled", async () => {
    const { customer, order } = await soldTo("Lane", [600, 400]);

    const res = await putLine(order.id, order.lineItems[1].id, {
      action: "cancel",
      reason: "Changed their mind",
    });

    expect(res.status).toBe(200);
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE -400"]);
    expect(await owes(customer.id)).toBe(600);
    await expectBalanced(customer.id);
  });

  it("counts a replacement once: the line it replaced comes off", async () => {
    const { customer, order } = await soldTo("Lane", [600, 400]);

    const res = await putLine(order.id, order.lineItems[1].id, {
      action: "replace",
      reason: "Fabric discontinued",
      replacement: { productName: "Sofa in linen", unitPrice: 450 },
    });

    expect(res.status).toBe(200);
    // 600 + 450, not 600 + 400 + 450.
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE 50"]);
    expect(await owes(customer.id)).toBe(1050);
    await expectBalanced(customer.id);
  });

  it("comes out even when a cancelled line's money goes onto the account", async () => {
    const { customer, order } = await soldTo("Lane", [600, 400], 1000);

    const res = await putLine(order.id, order.lineItems[1].id, {
      action: "cancel",
      reason: "Changed their mind",
      destination: "STORE_CREDIT",
    });

    expect(res.status).toBe(200);
    expect(await ledgerOf(customer.id)).toEqual([
      "PAYMENT -1000",
      "SALE 1000",
      "REFUND_ISSUED 400",
      "SALE -400",
    ]);
    // Nothing owed either way on the order; the $400 is theirs to spend.
    expect(await owes(customer.id)).toBe(0);
    expect(await getBalance(customer.id)).toBe(400);
    await expectBalanced(customer.id);
  });

  it("comes out even when a cancelled line's money goes back the way it was paid", async () => {
    const { customer, order } = await soldTo("Lane", [600, 400], 1000);

    const res = await putLine(order.id, order.lineItems[1].id, {
      action: "cancel",
      reason: "Changed their mind",
      destination: "ORIGINAL_PAYMENT",
    });

    expect(res.status).toBe(200);
    expect(await owes(customer.id)).toBe(0);
    expect(await ledgerOf(customer.id)).toEqual([
      "PAYMENT -1000",
      "SALE 1000",
      "REFUND_ISSUED 400",
      "SALE -400",
    ]);
    await expectBalanced(customer.id);
  });

  it("follows a delivery fee charged, and taken off again", async () => {
    const income = await prisma.gLAccount.create({
      data: { code: "4-4960", name: "Delivery Fees", accountType: "REVENUE" },
    });
    await prisma.systemGLMapping.create({
      data: {
        section: POS_TRANSACTIONS_SECTION,
        label: DELIVERY_FEE_MAPPING_LABEL,
        glAccountId: income.id,
      },
    });
    const { customer, order } = await soldTo("Lane", [1000]);
    const fee = (amount: number | null) =>
      call(feeRoute, { query: { id: String(order.id) }, body: { amount } });

    expect((await fee(79)).status).toBe(200);
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE 79"]);
    await expectBalanced(customer.id);

    expect((await fee(null)).status).toBe(200);
    expect(await ledgerOf(customer.id)).toEqual(["SALE 1000", "SALE 79", "SALE -79"]);
    expect(await owes(customer.id)).toBe(1000);
    await expectBalanced(customer.id);
  });

  it("puts a sale made before orders were posted right, the first time it changes", async () => {
    const ada = await makeCustomer("Lane");
    const order = await makeOrder({ customerId: ada.id, lines: [600, 400], status: "ORDER" });
    await prisma.payment.create({
      data: {
        salesOrderId: order.id,
        paymentDate: new Date(),
        paymentType: "Cash",
        method: "CASH",
        paymentAmount: 300,
        status: "COMPLETED",
      } as never,
    });
    expect(await ledgerOf(ada.id)).toEqual([]);

    const res = await putLine(order.id, order.lineItems[1].id, {
      action: "cancel",
      reason: "Changed their mind",
    });

    expect(res.status).toBe(200);
    // What it comes to now, and the payment that never reached the ledger.
    expect(await ledgerOf(ada.id)).toEqual(["SALE 600", "PAYMENT -300"]);
    expect(await owes(ada.id)).toBe(300);
    await expectBalanced(ada.id);
  });
});

describe("an order that is cancelled, or goes back to a quote", () => {
  const cancel = (id: number, body: object) =>
    call(cancelRoute, { method: "POST", query: { id: String(id) }, body });

  it("comes off the account when it is cancelled with nothing paid", async () => {
    await allowSaleWithoutPayment();
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await putOrder(quote.id, { status: "ORDER" });

    expect((await cancel(quote.id, { reason: "Changed their mind" })).status).toBe(200);

    expect(await statusOf(quote.id)).toBe("CANCELLED");
    expect(await ledgerOf(ada.id)).toEqual(["SALE 1000", "SALE -1000"]);
    expect(await owes(ada.id)).toBe(0);
    await expectBalanced(ada.id);
  });

  it("comes out even when the deposit goes back the way it was paid", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    const res = await cancel(quote.id, {
      reason: "Changed their mind",
      destination: "ORIGINAL_PAYMENT",
    });

    expect(res.status).toBe(200);
    expect(await ledgerOf(ada.id)).toEqual([
      "PAYMENT -300",
      "SALE 1000",
      "REFUND_ISSUED 300",
      "SALE -1000",
    ]);
    expect(await owes(ada.id)).toBe(0);
    await expectBalanced(ada.id);
  });

  it("comes out even when the deposit goes onto the account", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    const res = await cancel(quote.id, {
      reason: "Changed their mind",
      destination: "STORE_CREDIT",
    });

    expect(res.status).toBe(200);
    expect(await owes(ada.id)).toBe(0);
    expect(await getBalance(ada.id)).toBe(300);
    expect((await ledgerOf(ada.id)).sort()).toEqual(
      ["PAYMENT -300", "SALE 1000", "SALE -1000", "REFUND_ISSUED 300"].sort(),
    );
    await expectBalanced(ada.id);
  });

  it("is not owed back as a quote, keeps its deposit, and is owed again as an order", async () => {
    await allowSaleWithoutPayment();
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    expect((await putOrder(quote.id, { status: "QUOTE" })).status).toBe(200);

    expect(await ledgerOf(ada.id)).toEqual(["PAYMENT -300", "SALE 1000", "SALE -1000"]);
    // The deposit is still theirs: a credit until the quote goes ahead again.
    expect(await owes(ada.id)).toBe(-300);
    await expectBalanced(ada.id);

    expect((await putOrder(quote.id, { status: "ORDER" })).status).toBe(200);

    expect(await owes(ada.id)).toBe(700);
    await expectBalanced(ada.id);
  });
});

describe("an order that changes hands", () => {
  it("takes its sale and its payments from one customer's account to the other's", async () => {
    const ada = await makeCustomer("Lane");
    const ben = await makeCustomer("Marsh");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    expect((await putOrder(quote.id, { customerId: String(ben.id) })).status).toBe(200);

    expect(await ledgerOf(ada.id)).toEqual([
      "PAYMENT -300",
      "SALE 1000",
      "SALE -1000",
      "PAYMENT 300",
    ]);
    expect(await owes(ada.id)).toBe(0);
    expect(await ledgerOf(ben.id)).toEqual(["SALE 1000", "PAYMENT -300"]);
    expect(await owes(ben.id)).toBe(700);
    await expectBalanced(ada.id, ben.id);
  });

  it("puts a walk-in's sale, and what was paid on it, on the customer it is given", async () => {
    const quote = await makeOrder();
    await pay(quote.id, 400);
    const ada = await makeCustomer("Lane");

    expect((await putOrder(quote.id, { customerId: String(ada.id) })).status).toBe(200);

    expect(await ledgerOf(ada.id)).toEqual(["SALE 1000", "PAYMENT -400"]);
    expect(await owes(ada.id)).toBe(600);
    await expectBalanced(ada.id);
  });

  it("puts a deposit on the customer a quote is given, and no sale", async () => {
    // A quote with money on it and no customer: nothing is on any ledger yet.
    const quote = await makeOrder();
    await recordPayment(quote.id, { amount: 200, method: "CASH" });
    const ada = await makeCustomer("Lane");

    expect((await putOrder(quote.id, { customerId: String(ada.id) })).status).toBe(200);

    expect(await statusOf(quote.id)).toBe("QUOTE");
    expect(await ledgerOf(ada.id)).toEqual(["PAYMENT -200"]);
    expect(await owes(ada.id)).toBe(-200);
    await expectBalanced(ada.id);
  });

  it("comes off the account when the customer is taken off the order", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    expect((await putOrder(quote.id, { customerId: null })).status).toBe(200);

    expect(await owes(ada.id)).toBe(0);
    expect(await ledgerOf(ada.id)).toEqual([
      "PAYMENT -300",
      "SALE 1000",
      "SALE -1000",
      "PAYMENT 300",
    ]);
    await expectBalanced(ada.id);
  });

  it("takes a later payment to the customer the order has by then", async () => {
    const ada = await makeCustomer("Lane");
    const ben = await makeCustomer("Marsh");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);
    await putOrder(quote.id, { customerId: String(ben.id) });

    await pay(quote.id, 700);

    expect(await owes(ada.id)).toBe(0);
    expect(await owes(ben.id)).toBe(0);
    await expectBalanced(ada.id, ben.id);
  });
});

describe("with a return", () => {
  it("agrees with the entry a return posts for its own order", async () => {
    const ada = await makeCustomer("Lane");
    const order = await makeOrder({ customerId: ada.id, tax: 63.5 });
    const payment = await pay(order.id, 1063.5);
    await prisma.salesOrder.update({
      where: { id: order.id },
      data: { status: "FULFILLED", deliveredAt: new Date() },
    });
    const ret = await prisma.return.create({
      data: {
        returnNumber: "RET-TEST-001",
        reason: "CUSTOMER_CHANGED_MIND",
        status: "RECEIVED",
        salesOrderId: order.id,
        lineItemId: order.lineItems[0].id,
        customerId: ada.id,
        productId: world.product.id,
        quantity: 1,
      },
    });

    await refundReturn(ret.id, {
      destination: "ORIGINAL_PAYMENT",
      paymentId: payment.id,
      amount: 1063.5,
    });

    const booked = await prisma.return.findUniqueOrThrow({ where: { id: ret.id } });
    expect(await ledgerOf(ada.id)).toEqual([
      "PAYMENT -1063.5",
      "SALE 1063.5",
      "SALE -1063.5",
      "REFUND_ISSUED 1063.5",
    ]);
    // Asked about the return's order, and about the sale it came from, it has nothing to add.
    for (const id of [booked.returnOrderId!, order.id]) {
      expect(await prisma.$transaction((tx) => syncOrderLedger(tx, id))).toEqual([]);
    }
    expect(await owes(ada.id)).toBe(0);
    await expectBalanced(ada.id);
  });
});

describe("asked twice, or twice at once", () => {
  it("posts nothing the second time", async () => {
    const ada = await makeCustomer("Lane");
    const quote = await makeOrder({ customerId: ada.id });
    await pay(quote.id, 300);

    expect(await prisma.$transaction((tx) => syncOrderLedger(tx, quote.id))).toEqual([]);
    expect(await prisma.$transaction((tx) => syncOrderLedger(tx, quote.id))).toEqual([]);
    expect(await ledgerOf(ada.id)).toEqual(["PAYMENT -300", "SALE 1000"]);
  });

  it("posts once when two changes to one order land together", async () => {
    const ada = await makeCustomer("Lane");
    // A sale with nothing on the ledger yet, so whichever goes first has a SALE to post.
    const order = await makeOrder({ customerId: ada.id, status: "ORDER" });

    const held = await holdRows(
      Prisma.sql`SELECT id FROM "Customer" WHERE id = ${ada.id} FOR UPDATE`,
    );
    const both = [
      prisma.$transaction((tx) => syncOrderLedger(tx, order.id, "first")),
      prisma.$transaction((tx) => syncOrderLedger(tx, order.id, "second")),
    ];
    // One waits on the order's row behind the other, which waits on the customer's.
    const waiting = await waitForLockWaits(2);
    await held.release();
    const posted = await Promise.all(both);

    expect(waiting).toBe(2);
    expect(posted.flat()).toHaveLength(1);
    expect(await ledgerOf(ada.id)).toEqual(["SALE 1000"]);
    expect(await owes(ada.id)).toBe(1000);
    await expectBalanced(ada.id);
  });
});

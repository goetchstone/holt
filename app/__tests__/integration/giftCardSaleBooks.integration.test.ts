// /app/__tests__/integration/giftCardSaleBooks.integration.test.ts
//
// A gift card sold on a sale, in the books and back out again (owner, 2026-11-11: every money
// change is transactional and on a ledger, nothing appears or vanishes, and a card's value is a
// liability until it's spent). The sales journal moves the money paid for a card line from the
// deposit (or receivable) it was paid into to 2-2127 on the day the card is issued, from the
// card's own ledger row, and the daily reconciliation agrees. A live card is never refunded
// (owner, 2026-12-11: "I don't think anyone would ever refund a gift card"): cancelling its line,
// cancelling the whole sale and returning it are each refused, and neither the card nor the money
// moves. Real routes, real database.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID, getBusinessTimeZone, invalidateAppSettingsCache } from "@/lib/appSettings";
import {
  completePayment,
  onPaymentReceived,
  recordPayment,
  recordPendingPayment,
} from "@/lib/paymentService";
import { issueCard, replaceCard } from "@/lib/giftCardLedger";
import { cancelOrder, overpaidAfterLineChange, refundOverpayment } from "@/lib/sales/cancelOrder";
import { markHandedOver } from "@/lib/fulfilment/handover";
import { refundReturn } from "@/lib/returns/refundReturn";
import { generateSalesJournal } from "@/lib/journalEntry";
import { computeDailyReconciliation } from "@/lib/dailyReconciliation";
import { addDays, businessDayKey } from "@/lib/reports/businessDay";
import { handler as createFromCart } from "@/pages/api/sales/orders/create-from-cart";
import { handler as lineRoute } from "@/pages/api/sales/orders/[id]/line-items/[lineItemId]";
import { handler as returnsRoute } from "@/pages/api/returns/index";
import { handler as refundsRoute } from "@/pages/api/sales/orders/[id]/refunds";
import { posted } from "../helpers/postedJournal";

const session = { user: { email: "register@example.com" } } as unknown as Session;
const ACTOR = "register@example.com";

interface TestRes extends NextApiResponse {
  statusCode: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function makeRes(): TestRes {
  const res = {
    statusCode: 0,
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
  return res as unknown as TestRes;
}

let store: { id: number; name: string };
let sofa: { id: number };
let gl: Record<"cash" | "deposits" | "giftCards" | "ar" | "sales" | "tax", number>;

const card = (giftCardNumber: string, amount: number) => ({
  type: "GIFT_CARD",
  giftCardNumber,
  amount,
});
/** $1,000, taxed at 6%, costing $400. */
const sofaLine = () => ({ productId: sofa.id, quantity: 1, unitPrice: 1000 });

async function sold(items: object[]): Promise<{ id: number; orderno: string }> {
  const res = makeRes();
  await createFromCart(
    { method: "POST", query: {}, body: { storeLocation: store.name, items } } as NextApiRequest,
    res,
    session,
  );
  expect(res.statusCode).toBe(201);
  return res.body;
}

/** Paid at the register: the payment, then what the payment route does after it. */
async function cash(orderId: number, amount: number) {
  const payment = await recordPayment(orderId, { method: "CASH", amount, createdBy: ACTOR });
  await onPaymentReceived(orderId);
  return payment;
}

const cardLineOf = (orderId: number) =>
  prisma.orderLineItem.findFirstOrThrow({
    where: { salesOrderId: orderId, giftCardNumber: { not: null } },
  });

/** Its history adds up to its balance, and each row's before + amount = after. */
async function expectHistoryAddsUp(barcode: string) {
  const found = await prisma.giftCard.findUniqueOrThrow({
    where: { barcode },
    include: { transactions: { orderBy: { id: "asc" } } },
  });
  const sum = found.transactions.reduce((s, t) => s + Number(t.amount), 0);
  expect(Math.round(sum * 100) / 100).toBe(Number(found.currentBalance));
  for (const t of found.transactions) {
    expect(Number(t.balanceBefore) + Number(t.amount)).toBeCloseTo(Number(t.balanceAfter), 2);
  }
  return found;
}

async function cancelLine(orderId: number, lineId: number, body: object) {
  const res = makeRes();
  await lineRoute(
    {
      method: "PUT",
      query: { id: String(orderId), lineItemId: String(lineId) },
      body,
    } as unknown as NextApiRequest,
    res,
    session,
    { holds: { "payment.refund": true } },
  );
  return res;
}

async function startReturn(orderId: number, lineId: number) {
  const res = makeRes();
  await returnsRoute(
    {
      method: "POST",
      query: {},
      body: { salesOrderId: orderId, lineItemId: lineId, reason: "CUSTOMER_CHANGED_MIND" },
    } as unknown as NextApiRequest,
    res,
    session,
  );
  return res;
}

// ─── The books ───────────────────────────────────────────────────────

/** The journal's date marker for the business day `offset` days from today. */
async function dayMarker(offset = 0): Promise<{ marker: Date; key: string }> {
  const key = addDays(businessDayKey(new Date(), await getBusinessTimeZone()), offset);
  return { marker: new Date(`${key}T00:00:00Z`), key };
}

/** Generate, check it balanced on its own, and post it so the reconciliation reads it. */
async function journalFor(marker: Date) {
  const result = await generateSalesJournal(marker, ACTOR);
  const je = posted(result);
  expect(result.overShort).toBe(0);
  expect(je.totalDebits).toBeCloseTo(je.totalCredits, 2);
  expect(result.warnings.filter((w) => !w.includes("No AccountGroup"))).toEqual([]);
  await prisma.journalEntry.update({ where: { id: je.id }, data: { status: "POSTED" } });
  return je;
}

/** credits - debits on one account, across entries. */
function creditsOn(
  entries: { lines: { glAccount: { id: number }; debit: number; credit: number }[] }[],
  accountId: number,
): number {
  const net = entries
    .flatMap((e) => e.lines)
    .filter((l) => l.glAccount.id === accountId)
    .reduce((s, l) => s + l.credit - l.debit, 0);
  return Math.round(net * 100) / 100;
}

async function reconcile(marker: Date) {
  return computeDailyReconciliation({
    date: marker,
    timeZone: await getBusinessTimeZone(),
    client: prisma,
  });
}

beforeEach(async () => {
  await resetTestDb();
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Org", slug: "test-org" },
  });
  await prisma.appSettings.create({
    data: { organizationId: DEFAULT_ORG_ID, appName: "Holt", allowSaleWithoutPayment: true },
  });
  invalidateAppSettingsCache();

  const account = (code: string, name: string, accountType: string) =>
    prisma.gLAccount.create({ data: { code, name, accountType } });
  const cashGl = await account("1-1006", "Cash", "ASSET");
  const deposits = await account("1-1200", "Customer Deposits", "LIABILITY");
  const giftCards = await account("2-2127", "Gift Card Liability", "LIABILITY");
  const ar = await account("1-1100", "Accounts Receivable", "ASSET");
  const sales = await account("4-4080", "Furniture Sales", "REVENUE");
  const cogs = await account("5-5280", "Furniture COGS", "EXPENSE");
  const inventory = await account("1-1380", "Furniture Inventory", "ASSET");
  const tax = await account("2-2120", "Sales Tax Payable", "LIABILITY");
  const overShort = await account("5-5900", "Cash Over/Short", "EXPENSE");
  gl = {
    cash: cashGl.id,
    deposits: deposits.id,
    giftCards: giftCards.id,
    ar: ar.id,
    sales: sales.id,
    tax: tax.id,
  };
  await prisma.systemGLMapping.createMany({
    data: [
      { section: "POS_PAYMENTS", label: "Cash", glAccountId: cashGl.id },
      { section: "POS_PAYMENTS", label: "On Account", glAccountId: deposits.id },
      { section: "POS_PAYMENTS", label: "Gift Card", glAccountId: giftCards.id },
      { section: "AR_TRANSACTIONS", label: "Accounts Receivable", glAccountId: ar.id },
      { section: "POS_TRANSACTIONS", label: "Sales Tax", glAccountId: tax.id },
      { section: "POS_TRANSACTIONS", label: "Over/Short", glAccountId: overShort.id },
    ],
  });
  const group = await prisma.accountGroup.create({
    data: {
      name: "Furniture",
      salesAccountId: sales.id,
      cogsAccountId: cogs.id,
      inventoryAccountId: inventory.id,
    },
  });

  const vendor = await prisma.vendor.create({ data: { name: "Sofa Maker", pricingModel: "FLAT" } });
  const dept = await prisma.department.create({ data: { name: "Furniture" } });
  const cat = await prisma.category.create({
    data: { name: "Sofas", departmentId: dept.id, accountGroupId: group.id },
  });
  const district = await prisma.taxDistrict.create({
    data: { shortName: "ST", state: "MI", name: "State Sales Tax", isActive: true },
  });
  const taxGroup = await prisma.taxGroup.create({ data: { name: "Standard Retail" } });
  await prisma.taxRule.create({
    data: { districtId: district.id, groupId: taxGroup.id, taxRate: 0.06, sortOrder: 0 },
  });
  store = await prisma.storeLocation.create({
    data: { name: "Main Store", code: "MS", type: "STORE", taxDistrictId: district.id },
  });
  sofa = await prisma.product.create({
    data: {
      productNumber: "SOFA-1",
      name: "Sofa",
      vendorId: vendor.id,
      departmentId: dept.id,
      categoryId: cat.id,
      baseRetail: 1000,
      baseCost: 400,
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the sales journal moves a card sold on a sale into the gift card liability", () => {
  it("a $100 card sold for cash: the day balances, 2-2127 is credited 100, nothing is left in deposits", async () => {
    const order = await sold([card("GC-J1", 100)]);
    await cash(order.id, 100);
    expect((await cardLineOf(order.id)).giftCardId).not.toBeNull();

    const { marker } = await dayMarker();
    const je = await journalFor(marker);

    expect(creditsOn([je], gl.giftCards)).toBe(100);
    expect(creditsOn([je], gl.deposits)).toBe(0);
    expect(creditsOn([je], gl.ar)).toBe(0);
    expect(creditsOn([je], gl.cash)).toBe(-100);
    expect(creditsOn([je], gl.sales)).toBe(0);
    expect(je.lines.find((l) => l.glAccount.id === gl.giftCards)?.memo).toBe("Gift cards sold");

    const recon = await reconcile(marker);
    expect(recon.drift).toEqual({ revenue: 0, tax: 0, cost: 0, cash: 0 });
    expect(recon.warnings).toEqual([]);
    expect(recon.balanced).toBe(true);
  });

  it("a card and a sofa paid in full: the card's 100 reaches 2-2127 the day it's issued, and the sofa is recognised when it's delivered", async () => {
    const order = await sold([sofaLine(), card("GC-J2", 100)]);
    await cash(order.id, 1160);
    const today = await dayMarker();
    const tomorrow = await dayMarker(1);

    const saleDay = await journalFor(today.marker);
    expect(creditsOn([saleDay], gl.giftCards)).toBe(100);
    // The sofa's 1,060 waits in deposits until it's delivered.
    expect(creditsOn([saleDay], gl.deposits)).toBe(1060);
    expect(creditsOn([saleDay], gl.sales)).toBe(0);

    // Delivered tomorrow: its invoice is dated then.
    await prisma.invoice.create({
      data: {
        invoiceNo: `INV-${order.id}`,
        invoiceDate: new Date(`${tomorrow.key}T16:00:00Z`),
        taxAmount: 60,
        salesOrderId: order.id,
      },
    });
    const deliveryDay = await journalFor(tomorrow.marker);
    expect(creditsOn([deliveryDay], gl.sales)).toBe(1000);
    expect(creditsOn([deliveryDay], gl.tax)).toBe(60);
    expect(creditsOn([deliveryDay], gl.giftCards)).toBe(0);
    // The deposit relieved is the sofa's, not the card's: it went to 2-2127 yesterday.
    expect(creditsOn([deliveryDay], gl.deposits)).toBe(-1060);
    expect(creditsOn([deliveryDay], gl.ar)).toBe(0);

    // Across both days: the card is a liability of 100, and deposits and AR are clear.
    expect(creditsOn([saleDay, deliveryDay], gl.giftCards)).toBe(100);
    expect(creditsOn([saleDay, deliveryDay], gl.deposits)).toBe(0);
    expect(creditsOn([saleDay, deliveryDay], gl.ar)).toBe(0);

    // The card's money reconciles on both days: no cash drift. The sofa's revenue is counted on
    // its order day by the reconciliation and on its delivery day by the journal, which reads as
    // revenue drift on both days whatever the card does (accounting.md, gaps).
    const saleRecon = await reconcile(today.marker);
    expect(saleRecon.drift).toEqual({ revenue: 1000, tax: 60, cost: 400, cash: 0 });
    const deliveryRecon = await reconcile(tomorrow.marker);
    expect(deliveryRecon.drift).toEqual({ revenue: -1000, tax: -60, cost: -400, cash: 0 });
  });
});

describe("a live card is never refunded", () => {
  /** A sofa and a $100 card, paid in full: the card is live. */
  async function liveCardSale(number: string) {
    const order = await sold([sofaLine(), card(number, 100)]);
    await cash(order.id, 1160);
    const line = await cardLineOf(order.id);
    expect(line.giftCardId).not.toBeNull();
    return { order, line };
  }

  /** The card holds what was paid for it, with only its ISSUANCE row, and no money went back. */
  async function expectNothingMoved(number: string, orderId: number) {
    const card = await expectHistoryAddsUp(number);
    expect(Number(card.currentBalance)).toBe(100);
    expect(card.status).toBe("ACTIVE");
    expect(card.transactions.map((t) => [t.transactionType, Number(t.amount)])).toEqual([
      ["ISSUANCE", 100],
    ]);
    expect(await prisma.giftCardTransaction.count({ where: { transactionType: "REFUND" } })).toBe(
      0,
    );
    expect(await prisma.payment.count({ where: { isRefund: true } })).toBe(0);
    expect(await prisma.customerCreditTransaction.count()).toBe(0);
    expect((await cardLineOf(orderId)).lineItemStatus).toBe("ACTIVE");
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).not.toBe(
      "CANCELLED",
    );
  }

  it("cancelling its line is refused, and nothing moves", async () => {
    const { order, line } = await liveCardSale("GC-LINE");

    const res = await cancelLine(order.id, line.id, {
      action: "cancel",
      reason: "Changed mind",
      destination: "ORIGINAL_PAYMENT",
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain("GC-LINE is live");
    expect(res.body.error).toContain("gift cards aren't refunded");

    await expectNothingMoved("GC-LINE", order.id);
  });

  it("cancelling the whole sale is refused, and nothing moves", async () => {
    const { order } = await liveCardSale("GC-WHOLE");

    await expect(
      cancelOrder(order.id, {
        reason: "Changed mind",
        destination: "ORIGINAL_PAYMENT",
        actor: ACTOR,
      }),
    ).rejects.toThrow("gift cards aren't refunded");

    await expectNothingMoved("GC-WHOLE", order.id);
  });

  it("returning it is refused on an invoiced sale, and nothing moves", async () => {
    const { order, line } = await liveCardSale("GC-RETURN");
    await prisma.invoice.create({
      data: {
        invoiceNo: `INV-${order.id}`,
        invoiceDate: new Date(),
        taxAmount: 60,
        salesOrderId: order.id,
      },
    });

    const res = await startReturn(order.id, line.id);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain("gift cards aren't refunded");
    expect(await prisma.return.count()).toBe(0);

    await expectNothingMoved("GC-RETURN", order.id);
  });

  it("a return already on its line is refused when it's paid out, and nothing moves", async () => {
    const { order, line } = await liveCardSale("GC-BOOK");
    const payment = await prisma.payment.findFirstOrThrow({ where: { salesOrderId: order.id } });
    // Written straight to the table: no route starts a return on a card line.
    const ret = await prisma.return.create({
      data: {
        returnNumber: "RET-GC-BOOK",
        reason: "CUSTOMER_CHANGED_MIND",
        salesOrderId: order.id,
        lineItemId: line.id,
      },
    });

    await expect(
      refundReturn(ret.id, {
        destination: "ORIGINAL_PAYMENT",
        paymentId: payment.id,
        amount: 100,
        createdBy: ACTOR,
      }),
    ).rejects.toThrow("gift cards aren't refunded");

    expect((await prisma.return.findUniqueOrThrow({ where: { id: ret.id } })).returnOrderId).toBe(
      null,
    );
    expect(await prisma.salesOrder.count({ where: { status: "RETURNED" } })).toBe(0);
    await expectNothingMoved("GC-BOOK", order.id);
  });

  it("a line cancel worked out before its card went live is refused inside the refund's transaction", async () => {
    const order = await sold([card("GC-LATE", 100)]);
    await cash(order.id, 50);
    const asRead = await cardLineOf(order.id);
    expect(asRead.giftCardId).toBeNull();
    // The cancel read the sale while half was paid: cancelling the line leaves 50 to give back.
    const over = await overpaidAfterLineChange(order.id, asRead.id, 0);
    expect(over?.toSettle).toBe(50);

    // The rest is paid meanwhile, and the card goes live.
    await cash(order.id, 50);
    expect((await cardLineOf(order.id)).giftCardId).not.toBeNull();

    await expect(
      refundOverpayment(
        order.id,
        asRead.id,
        asRead,
        over!,
        "ORIGINAL_PAYMENT",
        "Changed mind",
        ACTOR,
      ),
    ).rejects.toThrow("GC-LATE is live");

    expect(await prisma.payment.count({ where: { isRefund: true } })).toBe(0);
    const after = await expectHistoryAddsUp("GC-LATE");
    expect(Number(after.currentBalance)).toBe(100);
    expect(after.transactions.map((t) => t.transactionType)).toEqual(["ISSUANCE"]);
  });
});

describe("money for a card moves only with the card", () => {
  it("a direct refund of a payment that paid for a live card is refused", async () => {
    const order = await sold([card("GC-DIRECT", 50)]);
    const payment = await cash(order.id, 50);

    const res = makeRes();
    await refundsRoute(
      {
        method: "POST",
        query: { id: String(order.id) },
        body: { paymentId: payment.id, amount: 50 },
      } as unknown as NextApiRequest,
      res,
      session,
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("GC-DIRECT on this sale is live");
    expect(res.body.error).toContain("cancel or return that line");
    expect(await prisma.payment.count({ where: { isRefund: true } })).toBe(0);
    expect(Number((await expectHistoryAddsUp("GC-DIRECT")).currentBalance)).toBe(50);
  });

  it("a cancel sent twice of a card line not yet issued refunds once: the second is refused inside the lock", async () => {
    const order = await sold([sofaLine(), card("GC-TWICE", 50)]);
    // Short of the $1,110 owed, so the card waits; cancelling its line leaves $40 over.
    await cash(order.id, 1100);
    const line = await cardLineOf(order.id);
    expect(line.giftCardId).toBeNull();
    // The second request read the order before the first refunded anything.
    const stale = await overpaidAfterLineChange(order.id, line.id, 0);
    expect(stale?.toSettle).toBe(40);

    const first = await cancelLine(order.id, line.id, {
      action: "cancel",
      reason: "Changed mind",
      destination: "ORIGINAL_PAYMENT",
    });
    expect(first.statusCode).toBe(200);
    // Refused by the refund's own guard, under the order's lock: the line is no longer as the
    // second request read it.
    await expect(
      refundOverpayment(order.id, line.id, line, stale!, "ORIGINAL_PAYMENT", "Changed mind", ACTOR),
    ).rejects.toThrow("This line changed while this was on its way");

    const refunds = await prisma.payment.findMany({ where: { isRefund: true } });
    expect(refunds.map((r) => Number(r.paymentAmount))).toEqual([40]);
    expect(await prisma.giftCard.count({ where: { barcode: "GC-TWICE" } })).toBe(0);
  });

  it("a handed-over sale's card line isn't marked fulfilled, and can be cancelled before its card is issued", async () => {
    const order = await sold([sofaLine(), card("GC-HANDED", 100)]);
    // Short of the $1,160 owed, so the card waits.
    await cash(order.id, 1100);
    await prisma.$transaction((tx) =>
      markHandedOver(tx, { salesOrderId: order.id, at: new Date(), method: "TAKEN", actor: ACTOR }),
    );
    const line = await cardLineOf(order.id);
    expect(line.giftCardId).toBeNull();
    expect(Number(line.fulfilledQty)).toBe(0);

    const res = await cancelLine(order.id, line.id, {
      action: "cancel",
      reason: "Changed mind",
      destination: "ORIGINAL_PAYMENT",
    });
    expect(res.statusCode).toBe(200);
    expect((await cardLineOf(order.id)).lineItemStatus).toBe("CANCELLED");
    const refunds = await prisma.payment.findMany({ where: { isRefund: true } });
    expect(refunds.map((r) => Number(r.paymentAmount))).toEqual([40]);
    expect(await prisma.giftCard.count({ where: { barcode: "GC-HANDED" } })).toBe(0);
  });
});

describe("a sale paid off without a payment issues its card", () => {
  it("cancelling the goods down to what's paid issues the card in the cancel's transaction", async () => {
    const order = await sold([sofaLine(), card("GC-PAIDOFF", 100)]);
    await cash(order.id, 100);
    expect((await cardLineOf(order.id)).giftCardId).toBeNull();
    const sofaRow = await prisma.orderLineItem.findFirstOrThrow({
      where: { salesOrderId: order.id, giftCardNumber: null },
    });

    const res = await cancelLine(order.id, sofaRow.id, {
      action: "cancel",
      reason: "Out of stock",
    });
    expect(res.statusCode).toBe(200);

    expect((await cardLineOf(order.id)).giftCardId).not.toBeNull();
    const issued = await expectHistoryAddsUp("GC-PAIDOFF");
    expect(Number(issued.currentBalance)).toBe(100);
  });

  it("a card can't be sold beside a return: no exchange onto a card", async () => {
    const res = makeRes();
    await createFromCart(
      {
        method: "POST",
        query: {},
        body: {
          storeLocation: store.name,
          items: [
            { productId: sofa.id, quantity: 1, unitPrice: 100, isReturn: true },
            card("GC-SWAP", 100),
          ],
        },
      } as NextApiRequest,
      res,
      session,
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("can't go on a sale with a return");
    expect(await prisma.salesOrder.count()).toBe(0);
  });
});

describe("issuing refuses what it can't do, without losing a processor's money", () => {
  it("a processor's payment completes when its reload card was retired meanwhile, and the line waits unissued", async () => {
    await prisma.$transaction((tx) =>
      issueCard(tx, { barcode: "GC-GONE", amount: 10, createdBy: ACTOR }),
    );
    const order = await sold([card("GC-GONE", 150)]);
    const old = await prisma.giftCard.findUniqueOrThrow({ where: { barcode: "GC-GONE" } });
    await prisma.$transaction((tx) =>
      replaceCard(tx, { cardId: old.id, newBarcode: "GC-GONE-2", createdBy: ACTOR }),
    );
    const pending = await recordPendingPayment(
      { orderId: order.id },
      { method: "CARD", amount: 150, processorType: "STRIPE", processorTxnId: "cs_test_gone" },
    );

    await completePayment(pending.id);

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } });
    expect(payment.status).toBe("COMPLETED");
    expect((await cardLineOf(order.id)).giftCardId).toBeNull();
    const said = await prisma.orderChangeLog.findMany({
      where: { salesOrderId: order.id, changeType: "GIFT_CARD_NOT_ISSUED" },
    });
    expect(said).toHaveLength(1);
    expect(said[0].reason).toContain("moved to card #");
    expect(Number((await expectHistoryAddsUp("GC-GONE-2")).currentBalance)).toBe(10);
  });

  it("a line rung up as a new card never reloads a card another sale issued on its number", async () => {
    const first = await sold([card("GC-1001", 100)]);
    const second = await sold([card("GC-1001", 50)]);
    await cash(second.id, 50);

    // At the register: refused, nothing moves.
    await expect(cash(first.id, 100)).rejects.toThrow("rung up as a new card");
    expect(await prisma.payment.count({ where: { salesOrderId: first.id } })).toBe(0);

    // From a processor: the payment completes and the line waits unissued.
    const pending = await recordPendingPayment(
      { orderId: first.id },
      { method: "CARD", amount: 100, processorType: "STRIPE", processorTxnId: "cs_test_1001" },
    );
    await completePayment(pending.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe(
      "COMPLETED",
    );
    expect((await cardLineOf(first.id)).giftCardId).toBeNull();

    const taken = await expectHistoryAddsUp("GC-1001");
    expect(Number(taken.currentBalance)).toBe(50);
    expect(taken.transactions).toHaveLength(1);
  });
});

describe("a card sold with no gift card account mapped", () => {
  it("gets no journal for its day, and the reconciliation names the mapping", async () => {
    await prisma.systemGLMapping.deleteMany({
      where: { section: "POS_PAYMENTS", label: "Gift Card" },
    });
    const order = await sold([card("GC-NOMAP", 100)]);
    await cash(order.id, 100);
    const { marker } = await dayMarker();

    await expect(generateSalesJournal(marker, ACTOR)).rejects.toThrow('"Gift Card" GL mapping');
    expect(await prisma.journalEntry.count()).toBe(0);

    const recon = await reconcile(marker);
    expect(recon.balanced).toBe(false);
    expect(recon.warnings.some((w) => w.includes('POS_PAYMENTS/"Gift Card" GL mapping'))).toBe(
      true,
    );
  });
});

// /app/src/lib/sales/orderLedger.ts
//
// An order's place on its customer's account.
//
// What a customer owes on an order goes on their account when a quote becomes
// an order (owner decision, DECISIONS 63), and follows the order from then on:
// a line added, changed or cancelled, a delivery fee, the order cancelled or
// put back to a quote, and the order moved to another customer.
//
// One function does all of it, and it never posts "this change". It reads what
// the order comes to now and what the ledger already holds for it, and posts
// the difference. So a second call posts nothing, and an order that got here
// some other way (made a sale before this existed, or by a path that did not
// call it) is put right the next time anything calls it.
//
// Every path that changes an order's status, its customer, or the money on its
// lines calls it in the transaction that makes the change. The list, with the
// writers that need no call and why, is __tests__/orderLedgerCallers.test.ts.
//
// The books are a separate matter: revenue and tax are recognised at delivery
// (docs/domains/revenue-recognition.md). This is the customer's account only.

import type { Prisma } from "@prisma/client";
import { appendEntry, lockCustomerForLedger, owedOnLines, paidOn } from "@/lib/customerLedger";
import { isRevenueStatus } from "@/lib/salesOrderRevenue";

type Tx = Prisma.TransactionClient;

/** What the ledger holds for one order on one customer, in dollars. */
export interface PostedForOrder {
  customerId: number;
  /** Its SALE entries. */
  sale: number;
  /** Its PAYMENT and REFUND_ISSUED entries: negative while money is in hand. */
  paid: number;
}

export interface OrderLedgerPosting {
  customerId: number;
  type: "SALE" | "PAYMENT";
  /** Signed: positive raises what the customer owes. */
  amount: number;
  notes?: string;
}

/** The order as the plan needs it: `owed` and `paid` from customerLedger's owedOnLines / paidOn. */
export interface OrderForLedgerPlan {
  customerId: number | null;
  status: string;
  owed: number;
  paid: number;
}

const NOTE = {
  left: "No longer this customer's order",
  arrived: "Order moved to this customer",
  changed: "Order changed",
  cancelled: "Order cancelled",
  quote: "Back to a quote",
  paid: "Payments already taken on the order",
} as const;

// Whole cents, so a difference is exactly zero or it is not.
const cents = (n: number): number => Math.round(n * 100);

function saleNote(status: string, hadSale: boolean, movedIn: boolean): string | undefined {
  if (!isRevenueStatus(status)) return status === "CANCELLED" ? NOTE.cancelled : NOTE.quote;
  if (hadSale) return NOTE.changed;
  return movedIn ? NOTE.arrived : undefined;
}

/**
 * The entries that bring the ledger into line with one order. Pure.
 *
 * On the order's customer, its SALE entries come to what its counted lines are
 * owed while it is a sale (nothing as a quote or cancelled), and its payment
 * entries to what has been paid on it. On anyone else, both come to nothing:
 * an order that changes hands takes its sale and its payments with it. Nothing
 * is returned when the ledger already agrees.
 */
export function planOrderLedger(
  order: OrderForLedgerPlan,
  posted: ReadonlyArray<PostedForOrder>,
): OrderLedgerPosting[] {
  const postings: OrderLedgerPosting[] = [];
  const post = (
    customerId: number,
    type: OrderLedgerPosting["type"],
    amountCents: number,
    notes: string | undefined,
  ) => {
    if (amountCents !== 0) postings.push({ customerId, type, amount: amountCents / 100, notes });
  };

  const others = posted
    .filter((p) => p.customerId !== order.customerId)
    .sort((a, b) => a.customerId - b.customerId);
  for (const held of others) {
    post(held.customerId, "SALE", -cents(held.sale), NOTE.left);
    post(held.customerId, "PAYMENT", -cents(held.paid), NOTE.left);
  }
  if (order.customerId === null) return postings;

  const mine = posted.find((p) => p.customerId === order.customerId);
  const hadSale = cents(mine?.sale ?? 0) !== 0;
  const movedIn = postings.length > 0;
  post(
    order.customerId,
    "SALE",
    cents(order.owed) - cents(mine?.sale ?? 0),
    saleNote(order.status, hadSale, movedIn),
  );
  post(order.customerId, "PAYMENT", -cents(order.paid) - cents(mine?.paid ?? 0), NOTE.paid);
  return postings;
}

/**
 * Bring the customer ledger into line with one order, in the caller's
 * transaction. Returns what it posted: nothing when the ledger already agreed,
 * or the order has no customer and never had one.
 *
 * Locks, in this order: the order's row, then each customer involved, lowest
 * id first. Under the order's row its customer cannot change and two changes
 * to one order post one after the other. Under a customer's row a payment
 * landing at the same moment is read whole or not at all, its row and its
 * entry together, since every ledger writer takes that row first
 * (lockCustomerForLedger).
 *
 * One window is left open: a payment recorded on an order with no customer, at
 * the moment a customer is being put on it, read the order before the customer
 * was there and so posts nothing; if this has already read the payments, that
 * one is on nobody's ledger until the order is next synced. The daily balance
 * check reports it.
 */
export async function syncOrderLedger(
  tx: Tx,
  orderId: number,
  actor?: string | null,
): Promise<OrderLedgerPosting[]> {
  // NO KEY UPDATE, as the other order locks are (lib/sales/cancelOrder.ts
  // lockOrder): a payment's foreign-key lock on its order doesn't wait on it.
  await tx.$queryRaw`SELECT id FROM "SalesOrder" WHERE id = ${orderId} FOR NO KEY UPDATE`;
  const head = await tx.salesOrder.findUnique({
    where: { id: orderId },
    select: { customerId: true, status: true },
  });
  if (!head) return [];
  const holders = await tx.customerLedgerEntry.findMany({
    where: { salesOrderId: orderId },
    select: { customerId: true },
    distinct: ["customerId"],
  });
  // A quote with no money on it and nothing posted has nothing to say, so no
  // account is locked for it: most changes to a quote end here.
  if (
    holders.length === 0 &&
    !isRevenueStatus(head.status) &&
    (await tx.payment.count({ where: { salesOrderId: orderId } })) === 0
  ) {
    return [];
  }
  const customerIds = [
    ...new Set([
      ...holders.map((h) => h.customerId),
      ...(head.customerId === null ? [] : [head.customerId]),
    ]),
  ].sort((a, b) => a - b);
  // A walk-in's sale has no account to go on.
  if (customerIds.length === 0) return [];
  for (const id of customerIds) await lockCustomerForLedger(tx, id);

  const order = await tx.salesOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      orderno: true,
      status: true,
      customerId: true,
      lineItems: { select: { netPrice: true, vatAmount: true, lineItemStatus: true } },
      payments: { select: { paymentAmount: true, isRefund: true, status: true } },
    },
  });
  const sums = await tx.customerLedgerEntry.groupBy({
    by: ["customerId", "type"],
    where: { salesOrderId: orderId },
    _sum: { amount: true },
  });
  const posted = new Map<number, PostedForOrder>();
  for (const row of sums) {
    const held = posted.get(row.customerId) ?? { customerId: row.customerId, sale: 0, paid: 0 };
    const amount = Number(row._sum.amount ?? 0);
    if (row.type === "SALE") held.sale += amount;
    else if (row.type === "PAYMENT" || row.type === "REFUND_ISSUED") held.paid += amount;
    posted.set(row.customerId, held);
  }

  const postings = planOrderLedger(
    {
      customerId: order.customerId,
      status: order.status,
      owed: owedOnLines(order),
      paid: paidOn(order),
    },
    [...posted.values()],
  );
  for (const posting of postings) {
    await appendEntry(
      {
        ...posting,
        salesOrderId: orderId,
        reference: order.orderno || `order-${orderId}`,
        createdBy: actor ?? undefined,
      },
      tx,
    );
  }
  return postings;
}

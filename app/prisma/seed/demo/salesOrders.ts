// app/prisma/seed/demo/salesOrders.ts
//
// The heart of the seed: SalesOrders + OrderLineItems + Payments, grouped
// into real till sessions (open -> transact -> close with counts and
// variance) per (register, business day). This is what makes
// generateSalesJournal() have something real to chew on, and what proves
// the till-variance escalation discipline (docs/domains/pos.md) end to
// end.
//
// Design notes (see docs/domains/seed-data.md for the full writeup):
//
// - Invoiced vs deposit-only: ~70% of orders get an Invoice row at time of
//   sale (immediate/floor sales) so `generateSalesJournal` recognizes real
//   Sales/COGS/Inventory/Tax that day. The other ~30% stay un-invoiced
//   (special-order deposits awaiting delivery) and book purely to "Pmt On
//   Acct" — matching `docs/domains/accounting.md`'s own worked sample,
//   where deposits dwarf same-day revenue. InvoiceLineItem rows are
//   intentionally NOT created (generateSalesJournal only checks
//   `invoices.length > 0`, never their contents) — skipping them lets line
//   items batch through `createMany` instead of one round trip per line.
// - Refunds are modeled as a same-day mirrored NEGATIVE OrderLineItem
//   (return-shaped, per the B3 "sales-in-reverse" mechanism in
//   lib/journalEntry.ts) plus a second Payment row (isRefund: true,
//   positive paymentAmount — `processRefund`'s real sign convention) on
//   the SAME order. Only invoiced orders get refunds: an un-invoiced
//   order's line items never reach buildJournalLines, so a mirrored line
//   there would be inert. This is what keeps the generated journal
//   genuinely balanced on refund days instead of leaning on the
//   Over/Short line to paper over an un-reversed sale.
// - Gift card / store credit tenders create their own real liability
//   trail (GiftCard + GiftCardTransaction, CustomerCreditTransaction +
//   Customer.creditBalance) — the same rows paymentService.ts's
//   recordPayment()/processRefund() would write, just constructed
//   directly for bulk-seeding throughput.

import type { PrismaClient } from "@prisma/client";
import {
  DEFAULT_TILL_VARIANCE_LIMITS,
  applyRegisterVarianceBlock,
  classifyTillVariance,
} from "@/lib/tillVariance";
import { METHOD_DISPLAY } from "@/lib/paymentMethodDisplay";
import type { Rng } from "./rng";
import { randFloat, randInt, subRng } from "./rng";
import { round2 } from "@/lib/money";
import { breakdownCash, TILL_OPENING_FLOAT } from "./tillCash";
import {
  buildOrderPlans,
  localTime,
  paidAtSale,
  type OrderPlan,
  type PaymentMethodTender,
} from "./orderPlan";
import type { CatalogProduct } from "./catalog";
import { SEED_TAX_RATE } from "./config";
import type { SeededCustomer } from "./customers";
import type { SeededStaffMember, StaffSetup } from "./staff";

const SEED_ACTOR = "seed:demo";

export interface StoreForOrders {
  id: number;
  name: string;
  registerIds: number[];
}

export interface SalesOrdersResult {
  ordersCreated: number;
  invoicesCreated: number;
  paymentsCreated: number;
  refundPaymentsCreated: number;
  returnsCreated: number;
  giftCardsCreated: number;
  tillsClosed: number;
  tillsOpen: number;
  methodCounts: Record<string, number>;
  refundCount: number;
  forcedVariance: { note: number; manager: number; escalation: number };
  blockedRegisterId: number | null;
  openTillId: number;
}

interface PaymentRecord {
  method: PaymentMethodTender;
  amount: number;
  isRefund: boolean;
  time: Date;
}

/** Same business day, 30min-4h later, clamped to 20:30 local so it never
 * spills into the next day's till session. */
function sameDayLaterTime(rng: Rng, date: Date, dayKey: string): Date {
  const addMinutes = randInt(rng, 30, 240);
  const t = new Date(date.getTime() + addMinutes * 60_000);
  const dayEnd = localTime(dayKey, 20, 30);
  return t.getTime() > dayEnd.getTime() ? dayEnd : t;
}

export async function seedSalesOrdersAndTills(
  prisma: PrismaClient,
  rng: Rng,
  window: { start: Date; end: Date },
  orderCount: number,
  stores: readonly StoreForOrders[],
  staff: StaffSetup,
  customers: readonly SeededCustomer[],
  products: readonly CatalogProduct[],
  taxDistrictId: number,
): Promise<SalesOrdersResult> {
  const productById = new Map(products.map((p) => [p.id, p]));
  const registerToStore = new Map<number, number>();
  for (const s of stores) for (const r of s.registerIds) registerToStore.set(r, s.id);

  const plans = buildOrderPlans(
    rng,
    window,
    orderCount,
    stores,
    staff,
    customers,
    products,
    100_000,
  );

  // Group by (registerId, calendar day) -- one till session per group.
  const groups = new Map<string, OrderPlan[]>();
  for (const plan of plans) {
    const key = `${plan.registerId}::${plan.dayKey}`;
    const arr = groups.get(key);
    if (arr) arr.push(plan);
    else groups.set(key, [plan]);
  }
  const groupEntries = [...groups.entries()].sort(
    (a, b) => a[1][0].date.getTime() - b[1][0].date.getTime(),
  );
  const n = groupEntries.length;
  if (n === 0) throw new Error("seedSalesOrdersAndTills: no order groups were generated");

  // Forced till-variance demonstrations (docs/domains/pos.md thresholds:
  // NOTE > $5, MANAGER > $20, ESCALATION > $100). Spread through the
  // timeline; ESCALATION lands near the very end (second-to-last session)
  // so the resulting register block is still "in effect" as of the seed's
  // reference date, and the LAST session of all is left OPEN — a
  // still-in-progress till, as if "today" hasn't closed out yet.
  const noteIdx = Math.max(0, Math.min(n - 4, Math.floor(n * 0.35)));
  const managerIdx = Math.max(noteIdx + 1, Math.min(n - 3, Math.floor(n * 0.65)));
  const escalationIdx = Math.max(managerIdx + 1, n - 2);
  const openIdx = n - 1;

  const varianceRng = subRng(rng, "till-variance");
  const cashFlowRng = subRng(rng, "gift-card-store-credit");

  const result: SalesOrdersResult = {
    ordersCreated: 0,
    invoicesCreated: 0,
    paymentsCreated: 0,
    refundPaymentsCreated: 0,
    returnsCreated: 0,
    giftCardsCreated: 0,
    tillsClosed: 0,
    tillsOpen: 0,
    methodCounts: {},
    refundCount: 0,
    forcedVariance: { note: 0, manager: 0, escalation: 0 },
    blockedRegisterId: null,
    openTillId: 0,
  };

  const customerCreditBalance = new Map<number, number>();
  let giftCardSeq = 700_001;

  function resolveTillStaff(storeId: number): SeededStaffMember {
    const local = staff.registerStaff.find((s) => s.homeStoreId === storeId);
    if (local) return local;
    if (staff.registerStaff.length > 0) return staff.registerStaff[0];
    const manager = staff.managers.find((m) => m.homeStoreId === storeId);
    return manager ?? staff.managers[0] ?? staff.superAdmin;
  }

  async function ensureStoreCredit(customerId: number, needed: number, asOf: Date): Promise<void> {
    const current = customerCreditBalance.get(customerId) ?? 0;
    if (current >= needed) return;
    const grant = Math.max(25, Math.ceil((needed - current) / 25) * 25 + 25);
    const balanceBefore = current;
    const balanceAfter = round2(balanceBefore + grant);
    const grantedAt = new Date(asOf.getTime() - randInt(cashFlowRng, 14, 90) * 86_400_000);
    await prisma.customerCreditTransaction.create({
      data: {
        customerId,
        type: "ADJUSTMENT",
        amount: grant,
        balanceBefore,
        balanceAfter,
        reference: "Opening store-credit balance",
        notes: "Synthetic seed data — store-credit balance established for demo purposes.",
        createdBy: SEED_ACTOR,
        created: grantedAt,
      },
    });
    customerCreditBalance.set(customerId, balanceAfter);
    await prisma.customer.update({
      where: { id: customerId },
      data: { creditBalance: balanceAfter },
    });
  }

  for (let gi = 0; gi < groupEntries.length; gi++) {
    const [, orders] = groupEntries[gi];
    const registerId = orders[0].registerId;
    const storeId = registerToStore.get(registerId)!;
    const openedBy = resolveTillStaff(storeId);
    const firstOrderTime = orders[0].date;

    const till = await prisma.till.create({
      data: {
        registerId,
        status: "OPEN",
        openedAt: new Date(firstOrderTime.getTime() - 20 * 60_000),
        openedById: openedBy.id,
        openingCash: TILL_OPENING_FLOAT,
        createdBy: SEED_ACTOR,
      },
    });
    for (const row of breakdownCash(TILL_OPENING_FLOAT)) {
      await prisma.tillCount.create({
        data: {
          tillId: till.id,
          denomination: row.denomination,
          quantity: row.quantity,
          amount: row.amount,
          isOpening: true,
        },
      });
    }

    const payments: PaymentRecord[] = [];
    let latestTime = firstOrderTime;

    for (const order of orders) {
      const totalDue = round2(order.lines.reduce((s, l) => s + l.netPrice + l.vatAmount, 0));
      const totalTax = round2(order.lines.reduce((s, l) => s + l.vatAmount, 0));
      const paidNow = paidAtSale(order, totalDue);

      const salesOrder = await prisma.salesOrder.create({
        data: {
          orderno: order.orderno,
          orderDate: order.date,
          // Delivered means invoiced: the invoice is what delivery generates. A
          // floor sale is delivered as it is rung; a delivery order once its
          // goods arrived and went out (orderPlan.ts planDelivery). Without
          // deliveredAt the canonical handover fact is empty on a fresh clone,
          // so a DELIVERED-basis commission plan reads zero and nothing can be
          // filtered by "actually gone".
          status: order.deliveredAt ? "FULFILLED" : "ORDER",
          deliveredAt: order.deliveredAt,
          customerId: order.customerId,
          salesperson: order.designer.displayName,
          salesPersonId: order.designer.id,
          // The store's NAME, as the register writes it (create-from-cart.ts),
          // as well as its id. With only the id, every report that groups by
          // the name -- the dashboard's store cards among them -- put the
          // whole seeded history under "Unknown" and showed each store $0.
          storeLocation: order.storeName,
          storeLocationId: storeId,
          taxDistrictId,
          taxExemptReasonId: order.taxExemptReasonId,
          totalTax,
          totalPaid: paidNow,
          // Undelivered orders spread across the REAL dispatch pipeline rather
          // than all sitting at SCHEDULED_DELIVERY. A board where every open
          // order is already scheduled has nothing to schedule, so the one
          // thing dispatch exists to do cannot be demonstrated. Each order's
          // place in it follows from its vendors' lead times and today's date
          // (orderPlan.ts planDelivery), not a draw -- a draw left orders from
          // last spring still waiting on the vendor.
          dispatchStatus: order.dispatch,
          deliveryMethod: order.isInvoiced
            ? "TAKEN"
            : order.dispatch === "READY_FOR_PICKUP"
              ? "PICKUP"
              : "DELIVERY",
          createdBy: SEED_ACTOR,
        },
      });
      result.ordersCreated += 1;

      await prisma.orderLineItem.createMany({
        data: order.lines.map((l, i) => {
          const product = productById.get(l.productId)!;
          return {
            salesOrderId: salesOrder.id,
            lineNumber: i + 1,
            partNo: product.productNumber,
            productName: product.name,
            orderedQuantity: l.quantity,
            netPrice: l.netPrice,
            cost: l.cost,
            vatRate: order.isTaxExempt ? 0 : SEED_TAX_RATE,
            vatAmount: l.vatAmount,
            productId: product.id,
            taxDistrictId,
            source: order.isInvoiced ? "FLOOR" : "ORDER",
            fulfillment: order.isInvoiced ? "TAKE" : "DELIVERY",
            // Handed over in full once delivered, as the handover writes it
            // (lib/fulfilment/handover.ts). These stayed 0 on every delivered
            // order, so a review invite listed no pieces and a delivered stop
            // showed all its goods still to drop off (verify.ts).
            fulfilledQty: order.deliveredAt ? l.quantity : 0,
          };
        }),
      });

      if (order.deliveredAt) {
        // Dated the day it was delivered. For a delivery order that is weeks
        // after the deposit, which is what moves the deposit out of the
        // liability and recognises the sale on that day (lib/journalEntry.ts).
        await prisma.invoice.create({
          data: {
            invoiceNo: `INV-${order.orderno.replace("SO-", "")}`,
            invoiceDate: order.deliveredAt,
            taxAmount: totalTax,
            salesOrderId: salesOrder.id,
            customerId: salesOrder.customerId,
            // A complete invoice record. The importer leaves these unset, which is
            // its own bug -- the seed should not model the bug.
            status: "ISSUED",
            issuedAt: order.deliveredAt,
            organizationId: 1,
          },
        });
        result.invoicesCreated += 1;
      }

      // --- Original payment -------------------------------------------
      const paymentType = METHOD_DISPLAY[order.method];
      let giftCardId: number | undefined;

      if (order.method === "GIFT_CARD") {
        const initialAmount = Math.max(25, Math.ceil(totalDue / 25) * 25);
        giftCardSeq += 1;
        const gc = await prisma.giftCard.create({
          data: {
            barcode: `GC-${giftCardSeq}`,
            initialAmount,
            currentBalance: initialAmount,
            status: "ACTIVE",
            activatedAt: new Date(order.date.getTime() - randInt(cashFlowRng, 1, 20) * 86_400_000),
            createdBy: SEED_ACTOR,
          },
        });
        const balanceAfter = round2(initialAmount - totalDue);
        // The card's history adds up to its balance, as the app writes it (lib/giftCardLedger.ts):
        // its issue, then the spend, and a card spent to $0 is Redeemed.
        await prisma.giftCardTransaction.createMany({
          data: [
            {
              giftCardId: gc.id,
              transactionType: "ISSUANCE",
              amount: initialAmount,
              balanceBefore: 0,
              balanceAfter: initialAmount,
              createdBy: SEED_ACTOR,
            },
            {
              giftCardId: gc.id,
              transactionType: "REDEMPTION",
              amount: -totalDue,
              balanceBefore: initialAmount,
              balanceAfter,
              createdBy: SEED_ACTOR,
            },
          ],
        });
        await prisma.giftCard.update({
          where: { id: gc.id },
          data: { currentBalance: balanceAfter, ...(balanceAfter === 0 && { status: "REDEEMED" }) },
        });
        giftCardId = gc.id;
        result.giftCardsCreated += 1;
      }

      if (order.method === "STORE_CREDIT" && order.customerId) {
        await ensureStoreCredit(order.customerId, totalDue, order.date);
        const before = customerCreditBalance.get(order.customerId)!;
        const after = round2(before - totalDue);
        await prisma.customerCreditTransaction.create({
          data: {
            customerId: order.customerId,
            type: "USAGE",
            amount: -totalDue,
            balanceBefore: before,
            balanceAfter: after,
            salesOrderId: salesOrder.id,
            createdBy: SEED_ACTOR,
            created: order.date,
          },
        });
        customerCreditBalance.set(order.customerId, after);
        await prisma.customer.update({
          where: { id: order.customerId },
          data: { creditBalance: after },
        });
      }

      const salePayment = await prisma.payment.create({
        data: {
          salesOrderId: salesOrder.id,
          paymentDate: order.date,
          paymentType,
          // In full, or the deposit on an order still waiting (paidAtSale).
          paymentAmount: paidNow,
          status: "COMPLETED",
          method: order.method,
          registerId,
          tillId: till.id,
          staffMemberId: order.designer.id,
          customerId: order.customerId,
          giftCardId,
          storeLocationId: storeId,
          createdBy: SEED_ACTOR,
        },
      });
      result.paymentsCreated += 1;
      result.methodCounts[order.method] = (result.methodCounts[order.method] ?? 0) + 1;
      payments.push({ method: order.method, amount: paidNow, isRefund: false, time: order.date });
      if (order.date > latestTime) latestTime = order.date;

      // --- Same-day refund (invoiced orders only) ----------------------
      if (order.hasRefund) {
        const refundLine = order.lines[order.refundLineIndex];
        const refundAmount = round2(refundLine.netPrice + refundLine.vatAmount);
        const refundTime = sameDayLaterTime(cashFlowRng, order.date, order.dayKey);
        const returnNumber = `RET-${salesOrder.orderno}`;

        // The return books as its OWN RETURNED order, the shape production
        // writes (lib/returns/bookReturn.ts): the original order is never
        // rewritten, the return order's negative line and its invoice reverse
        // the sale on the return day, and the refund goes on the return order.
        //
        // The seed used to mirror the negative line onto the ORIGINAL order and
        // hang the refund there, a shape production never writes. The journal
        // skips a refund of a settled sale unless it is on a return order
        // (journalEntry.ts, the reversesPaymentId guard), so every sampled day
        // with a refund took an Over/Short plug of exactly the refund.
        //
        // Not bookReturn itself: it appends to the customer's ledger as it
        // goes, and the seed builds every ledger once, at the end, from the
        // orders and payments (customerLedgers.ts). An entry written here
        // first would make that step hand the customer back for review.
        const returnOrder = await prisma.salesOrder.create({
          data: {
            orderno: returnNumber,
            orderDate: refundTime,
            status: "RETURNED",
            customerId: order.customerId,
            salesperson: order.designer.displayName,
            salesPersonId: order.designer.id,
            storeLocation: order.storeName,
            storeLocationId: storeId,
            taxDistrictId,
            // A return keeps its sale's exemption, as lib/returns/bookReturn.ts does.
            taxExemptReasonId: order.taxExemptReasonId,
            totalTax: -refundLine.vatAmount,
            // Owed -refundAmount, refunded in full below.
            totalPaid: -refundAmount,
            orderNotes: `Return ${returnNumber} of order ${salesOrder.orderno}`,
            createdBy: SEED_ACTOR,
          },
        });
        result.ordersCreated += 1;

        await prisma.orderLineItem.create({
          data: {
            salesOrderId: returnOrder.id,
            lineNumber: 1,
            partNo: productById.get(refundLine.productId)!.productNumber,
            productName: productById.get(refundLine.productId)!.name,
            orderedQuantity: refundLine.quantity,
            netPrice: -refundLine.netPrice,
            cost: -refundLine.cost,
            vatRate: order.isTaxExempt ? 0 : SEED_TAX_RATE,
            vatAmount: -refundLine.vatAmount,
            productId: refundLine.productId,
            taxDistrictId,
            source: "FLOOR",
            fulfillment: "TAKE",
          },
        });
        // Reversed the way it was recognised: the original was invoiced.
        await prisma.invoice.create({
          data: {
            invoiceNo: returnNumber,
            invoiceDate: refundTime,
            taxAmount: -refundLine.vatAmount,
            salesOrderId: returnOrder.id,
            customerId: order.customerId,
            status: "ISSUED",
            issuedAt: refundTime,
            organizationId: 1,
          },
        });
        result.invoicesCreated += 1;

        if (order.method === "GIFT_CARD" && giftCardId) {
          const gc = await prisma.giftCard.findUniqueOrThrow({ where: { id: giftCardId } });
          const before = Number(gc.currentBalance);
          const after = round2(before + refundAmount);
          await prisma.giftCardTransaction.create({
            data: {
              giftCardId,
              transactionType: "REFUND",
              amount: refundAmount,
              balanceBefore: before,
              balanceAfter: after,
              notes: "Seeded same-day return",
              createdBy: SEED_ACTOR,
            },
          });
          await prisma.giftCard.update({
            where: { id: giftCardId },
            data: { currentBalance: after, status: "ACTIVE" },
          });
        } else if (order.method === "STORE_CREDIT" && order.customerId) {
          const before = customerCreditBalance.get(order.customerId) ?? 0;
          const after = round2(before + refundAmount);
          await prisma.customerCreditTransaction.create({
            data: {
              customerId: order.customerId,
              type: "REFUND_CREDIT",
              amount: refundAmount,
              balanceBefore: before,
              balanceAfter: after,
              salesOrderId: salesOrder.id,
              notes: "Seeded same-day return",
              createdBy: SEED_ACTOR,
              created: refundTime,
            },
          });
          customerCreditBalance.set(order.customerId, after);
          await prisma.customer.update({
            where: { id: order.customerId },
            data: { creditBalance: after },
          });
        }

        const refundPayment = await prisma.payment.create({
          data: {
            // On the return order, as refundReturn writes it.
            salesOrderId: returnOrder.id,
            paymentDate: refundTime,
            paymentType,
            paymentAmount: refundAmount,
            status: "COMPLETED",
            method: order.method,
            isRefund: true,
            // The payment it gives money back on, so that payment shows what
            // is left to refund on it.
            originalPaymentId: salePayment.id,
            refundReason: "Customer return — seeded demo data",
            registerId,
            tillId: till.id,
            staffMemberId: order.designer.id,
            customerId: order.customerId,
            giftCardId,
            storeLocationId: storeId,
            createdBy: SEED_ACTOR,
          },
        });

        // The ERP-native Return record behind the refund.
        //
        // Without this the seed produced refund PAYMENTS and negative lines
        // with no Return row at all -- which is the shape of an IMPORTED
        // return (docs/domains/returns.md "the dual reality"), not a native
        // one. The consequence was that the whole returns domain, and the
        // Unclassified Returns exception report built on it, had nothing to
        // show on a freshly seeded database.
        //
        // The classification mix is deliberate, not decorative. B3 books a
        // return by its disposition (lib/journalEntry.ts:classifyReturnDisposition):
        // RESTOCKED and WRITTEN_OFF are decided facts, while a return nobody
        // has inspected falls through to the default-restock ASSUMPTION and is
        // exactly what the exception report exists to surface. Seeding only
        // classified returns would leave that report empty and its default
        // path unexercised.
        const dispositionRoll = randFloat(cashFlowRng, 0, 1);
        const returnStatus =
          dispositionRoll < 0.5 ? "RESTOCKED" : dispositionRoll < 0.7 ? "WRITTEN_OFF" : "RECEIVED";
        const inspected = returnStatus !== "RECEIVED";
        const refundProduct = productById.get(refundLine.productId)!;
        // The line it came back from (lines are numbered from 1, in order).
        const returnedLine = await prisma.orderLineItem.findFirstOrThrow({
          where: { salesOrderId: salesOrder.id, lineNumber: order.refundLineIndex + 1 },
          select: { id: true },
        });

        await prisma.return.create({
          data: {
            returnNumber: `RET-${salesOrder.orderno}`,
            status: returnStatus,
            reason:
              returnStatus === "WRITTEN_OFF" ? "DAMAGED_IN_DELIVERY" : "CUSTOMER_CHANGED_MIND",
            salesOrderId: salesOrder.id,
            lineItemId: returnedLine.id,
            customerId: order.customerId,
            productId: refundLine.productId,
            productName: refundProduct.name,
            partNo: refundProduct.productNumber,
            quantity: refundLine.quantity,
            receivedAt: refundTime,
            receivedById: order.designer.id,
            receivedLocationId: storeId,
            inspectedAt: inspected ? refundTime : null,
            inspectedById: inspected ? order.designer.id : null,
            inspectionCondition: inspected
              ? returnStatus === "RESTOCKED"
                ? "LIKE_NEW"
                : "MAJOR_DAMAGE"
              : null,
            restockedAt: returnStatus === "RESTOCKED" ? refundTime : null,
            // What makes the journal treat the return order as one
            // (journalEntry.ts: isReturnOrder is `returnFor != null`).
            returnOrderId: returnOrder.id,
            // The refund row is the return's payout (Payment.returnId).
            refunds: { connect: { id: refundPayment.id } },
            createdBy: SEED_ACTOR,
          },
        });
        result.returnsCreated++;
        result.paymentsCreated += 1;
        result.refundPaymentsCreated += 1;
        result.refundCount += 1;
        payments.push({
          method: order.method,
          amount: refundAmount,
          isRefund: true,
          time: refundTime,
        });
        if (refundTime > latestTime) latestTime = refundTime;
        // The original order stays paid in full: the refund is on the return
        // order, which it brings to zero.
      }
    }

    // --- Close the till (except the very last session, left OPEN) ------
    const cashDelta = payments.reduce((s, p) => {
      if (p.method !== "CASH") return s;
      return s + (p.isRefund ? -p.amount : p.amount);
    }, 0);
    const expectedCash = round2(TILL_OPENING_FLOAT + cashDelta);

    if (gi === openIdx) {
      result.tillsOpen += 1;
      result.openTillId = till.id;
      continue;
    }

    let variance: number;
    let note: string | null = null;
    if (gi === noteIdx) {
      variance = -12.5;
      note =
        "Drawer $12.50 short at close — recounted twice, could not locate the difference. Logged per policy.";
      result.forcedVariance.note = till.id;
    } else if (gi === managerIdx) {
      variance = 47.2;
      note =
        "Drawer $47.20 over at close. Manager notified and verified the recount before close-out.";
      result.forcedVariance.manager = till.id;
    } else if (gi === escalationIdx) {
      variance = -162.4;
      note =
        "Drawer $162.40 short at close. Escalated to management immediately; register locked pending investigation.";
      result.forcedVariance.escalation = till.id;
    } else {
      variance = round2(randFloat(varianceRng, -3, 3));
    }
    const actualCash = round2(expectedCash + variance);
    const classification = classifyTillVariance(variance, DEFAULT_TILL_VARIANCE_LIMITS);
    if (classification.requiresNote && !note) {
      note = `Variance of $${Math.abs(variance).toFixed(2)} at close — recounted, discrepancy confirmed.`;
    }

    const closedBy =
      staff.managers.find((m) => m.homeStoreId === storeId) ?? staff.managers[0] ?? openedBy;
    const closedAt = new Date(latestTime.getTime() + 20 * 60_000);

    await prisma.till.update({
      where: { id: till.id },
      data: {
        status: "CLOSED",
        closedAt,
        closedById: closedBy.id,
        expectedCash,
        actualCash,
        variance,
        notes: note,
      },
    });
    for (const row of breakdownCash(Math.max(0, actualCash))) {
      await prisma.tillCount.create({
        data: {
          tillId: till.id,
          denomination: row.denomination,
          quantity: row.quantity,
          amount: row.amount,
          isOpening: false,
        },
      });
    }
    result.tillsClosed += 1;

    if (classification.blocksRegister) {
      await applyRegisterVarianceBlock(prisma, {
        registerId,
        tillId: till.id,
        variance,
        classification,
        limits: DEFAULT_TILL_VARIANCE_LIMITS,
      });
      result.blockedRegisterId = registerId;
    }
  }

  return result;
}

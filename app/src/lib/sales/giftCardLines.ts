// /app/src/lib/sales/giftCardLines.ts
//
// A gift card sold or reloaded as a line on a sale (owner decision, DECISIONS 57). The card's
// value is a liability the store holds, not sales revenue, and "the card goes live when the sale
// is paid in full". So a card line is written with the sale (create-from-cart, checked here
// first) and the card is issued, or reloaded, only by issuePaidGiftCards: inside the transaction
// of the payment that pays the sale off, so the money and the card's balance move together or
// not at all.
//
// Every path that can pay an order off calls issuePaidGiftCards (rule 42): recordPaymentTx (the
// register, the order screen's store credit, a return's credit applied to what the original still
// owes), completePayment (a processor's webhook), and each change that lowers what's owed (the
// line route's cancel, update, replace and remove, and a delivery fee changed). See pos.md.
//
// A gift card is never refunded (DECISIONS 57): once its card is issued, a card line isn't
// cancelled or returned, and its value stays on the card for the customer to spend.
// giftCardLineChangeProblem is the one gate.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeBalance } from "@/lib/paymentBalance";
import { round2 } from "@/lib/money";
import { COUNTED_LINE_FILTER, isCountedLine } from "@/lib/salesOrderRevenue";
import { creditToCard, GiftCardError, issueCard, parseCardAmount } from "@/lib/giftCardLedger";
import { isModuleEnabled } from "@/lib/modules/requireModule";
import { logError } from "@/lib/logger";
import {
  GIFT_CARD_LINE_NAME,
  closedCardMessage,
  type GiftCardCartLine,
} from "./giftCardLineShared";

type Tx = Prisma.TransactionClient;

/** A card line that passed checkGiftCardLines: what create-from-cart writes. */
export interface CheckedGiftCardLine {
  giftCardNumber: string;
  amount: number;
  /** "Gift card", or "Gift card reload" when the number is an open card already. */
  productName: string;
}

/**
 * The cart's card lines checked before anything is written, or why they can't be sold: each has a
 * number and an amount in whole cents above zero, no number twice, and none a card that was
 * retired (REPLACED, or VOIDED before Void was removed). A number that's an open card is a reload.
 * No card beside a return (`withReturn`): no exchange onto a card, since the return's credit
 * would pay for it with no payment, and a card is issued by the payment that pays the sale off.
 */
export async function checkGiftCardLines(
  lines: GiftCardCartLine[],
  withReturn = false,
): Promise<{ error: string } | { lines: CheckedGiftCardLine[] }> {
  if (lines.length === 0) return { lines: [] };
  if (withReturn) {
    return {
      error:
        "A gift card can't go on a sale with a return. Do the return on its own, then sell the card.",
    };
  }
  if (!(await isModuleEnabled("giftCards"))) {
    return { error: "Gift cards are switched off for this store (Settings, Modules)." };
  }

  const wanted = readCardLines(lines);
  if ("error" in wanted) return wanted;

  const cards = await prisma.giftCard.findMany({
    where: { barcode: { in: wanted.lines.map((w) => w.giftCardNumber) } },
    select: { barcode: true, status: true, replacedById: true },
  });
  const byNumber = new Map(cards.map((c) => [c.barcode, c]));
  const checked: CheckedGiftCardLine[] = [];
  for (const w of wanted.lines) {
    const card = byNumber.get(w.giftCardNumber);
    const closed = card ? closedCardMessage(card) : null;
    if (closed) return { error: `Gift card ${w.giftCardNumber}: ${closed}` };
    checked.push({
      ...w,
      productName: card ? GIFT_CARD_LINE_NAME.RELOAD : GIFT_CARD_LINE_NAME.NEW,
    });
  }
  return { lines: checked };
}

/** Each line's number and amount as sent, or why one can't be sold: no number, or the same twice. */
function readCardLines(
  lines: GiftCardCartLine[],
): { error: string } | { lines: { giftCardNumber: string; amount: number }[] } {
  const read: { giftCardNumber: string; amount: number }[] = [];
  for (const line of lines) {
    const giftCardNumber =
      typeof line.giftCardNumber === "string" ? line.giftCardNumber.trim() : "";
    if (!giftCardNumber) return { error: "Scan or type the gift card's number." };
    if (read.some((r) => r.giftCardNumber === giftCardNumber)) {
      return { error: `Gift card ${giftCardNumber} is on this sale twice.` };
    }
    const amount = cardLineAmount(line.amount);
    if (typeof amount === "string") return { error: `Gift card ${giftCardNumber}: ${amount}` };
    read.push({ giftCardNumber, amount });
  }
  return { lines: read };
}

/** The amount a card line puts on its card, or why it can't: above zero, in whole cents. */
function cardLineAmount(value: unknown): number | string {
  let amount: number;
  try {
    amount = parseCardAmount(value);
  } catch (err) {
    return err instanceof GiftCardError ? err.message : "Amount must be a number";
  }
  // parseCardAmount rounds to the cent; a line asking for a fraction of one is refused rather
  // than rounded, so the card holds exactly what the sale charged.
  if (Math.abs(amount - Number(value)) > 1e-9) return "Amount must be in whole cents";
  return amount;
}

/**
 * Why a card line can't take this change, or null (a line that isn't a card, or a change that's
 * fine). A card line is a card's number and the money paid for it, so its price, quantity and
 * product don't change, or the card would hold what nobody paid for: before its card is issued
 * it's cancelled (or taken off a quote) and sold again at the register. Once its card is issued,
 * only a note goes on: gift cards aren't refunded, so a live card's line is never cancelled or
 * returned. `action` is the line route's (`cancel`, `update`, `note`...), or `remove` for taking
 * it off a quote, or `return`. The line route, a whole-sale cancel, a new return, booking a
 * return, and the transactions that give a cancel's money back all ask (rule 42).
 */
export function giftCardLineChangeProblem(
  line: { giftCardNumber: string | null; giftCardId: number | null },
  action: string,
): string | null {
  const number = line.giftCardNumber;
  if (!number || action === "note") return null;
  if (line.giftCardId != null) {
    return action === "cancel" || action === "return"
      ? `Gift card ${number} is live, and gift cards aren't refunded: its value stays on the card for the customer to spend.`
      : `Gift card ${number} is live, so its line can't be changed.`;
  }
  if (action === "cancel" || action === "remove") return null;
  return "A gift card line is the card's number and amount, so it can't be changed. Cancel it and sell the card again at the register.";
}

/** giftCardLineChangeProblem for a line by its id; null for a line that isn't there. */
export async function giftCardLineEditProblem(
  db: Tx | typeof prisma,
  lineItemId: number,
  action: string,
): Promise<string | null> {
  const line = await db.orderLineItem.findUnique({
    where: { id: lineItemId },
    select: { giftCardNumber: true, giftCardId: true },
  });
  return line ? giftCardLineChangeProblem(line, action) : null;
}

/**
 * Why money can't go back on this order straight from a payment (the refunds route), or null.
 * Gift cards aren't refunded, so a sale with a live card line gives none of its payments back
 * directly: the customer would have the money and the card. Its other lines' money goes back by
 * cancelling or returning them. A line whose value has come off its card (a negative row tied to
 * it) isn't live. Run inside the refund's transaction (processRefund's guard), so a card issued
 * meanwhile is seen.
 */
export async function directRefundProblem(
  db: Tx | typeof prisma,
  orderId: number,
): Promise<string | null> {
  const live = await db.orderLineItem.findFirst({
    where: {
      salesOrderId: orderId,
      lineItemStatus: COUNTED_LINE_FILTER,
      giftCardId: { not: null },
      giftCardTransactions: { none: { amount: { lt: 0 } } },
    },
    select: { giftCardNumber: true },
  });
  if (!live) return null;
  return `Gift card ${live.giftCardNumber} on this sale is live, and gift cards aren't refunded, so this sale's payments can't be refunded directly. To give back the money for anything else on it, cancel or return that line.`;
}

/** Advisory-lock key space for issuing one card number; see STOCK_LOCK_SPACE in inventory/ledger.ts. */
const CARD_NUMBER_LOCK_SPACE = 5_461_074;

/** What a card line does at issue: a new card, or a reload of the card already on the number. */
export function cardLineIntent(productName: string | null): "NEW" | "RELOAD" {
  return productName === GIFT_CARD_LINE_NAME.RELOAD ? "RELOAD" : "NEW";
}

/**
 * Why a card line can't be issued now, or null. A line rung up as a new card never reloads a
 * card: a number that's a card now was taken by another sale since (two sales, one number), and
 * putting this sale's money on that card would hand it to whoever holds it. A reload needs its
 * card still open.
 */
function issueProblem(
  number: string,
  intent: "NEW" | "RELOAD",
  card: { status: string; replacedById: number | null } | null,
): string | null {
  if (intent === "NEW") {
    return card
      ? `Gift card ${number} was rung up as a new card, but another sale has issued that number since. Cancel the line and sell a card with an unused number.`
      : null;
  }
  if (!card) return `Gift card ${number} was rung up as a reload, but there is no such card.`;
  const closed = closedCardMessage(card);
  return closed ? `Gift card ${number}: ${closed}` : null;
}

/**
 * Issue the order's card lines once the order is paid in full, in the caller's transaction (the
 * payment's, or the line change's that paid it off). Each waiting line (a counted line with a
 * number and no card yet) is issued through the card ledger as it was rung up (cardLineIntent): a
 * reload credits the open card a RELOAD of the line's amount, a new card is issueCard. The line
 * then carries the card, so it's issued once. Before the order is paid in full, nothing happens.
 *
 * A line that can't be issued (issueProblem) is the caller's call. `refuse` (the register's
 * payment) throws, so the payment is refused and staff see why at once. `leave` is for a caller
 * whose money has already moved, a processor's captured payment or a line change after its
 * refund: the line stays unissued with why on the order (GIFT_CARD_NOT_ISSUED) and in the log,
 * and staff cancel it, which gives its money back.
 *
 * "Paid in full" is what the order owes less what was paid, from computeBalance, with no
 * tolerance: its balanceDue treats up to $1.00 owed as paid, and a card is never issued short.
 */
export async function issuePaidGiftCards(
  tx: Tx,
  orderId: number,
  actor: string | null,
  onProblem: "refuse" | "leave" = "refuse",
): Promise<void> {
  // Nothing to do, and no lock taken, on a sale without a card waiting: almost every sale.
  const waiting = await tx.orderLineItem.count({
    where: {
      salesOrderId: orderId,
      lineItemStatus: COUNTED_LINE_FILTER,
      giftCardNumber: { not: null },
      giftCardId: null,
    },
  });
  if (waiting === 0) return;

  // Two payments landing together decide one after the other: the second waits here, then reads
  // the first's payment and the cards it issued. NO KEY UPDATE, so it doesn't wait on the
  // foreign-key share lock a payment row takes on its order.
  await tx.$queryRaw`SELECT id FROM "SalesOrder" WHERE id = ${orderId} FOR NO KEY UPDATE`;
  const order = await tx.salesOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      orderno: true,
      lineItems: {
        select: {
          id: true,
          productName: true,
          netPrice: true,
          orderedQuantity: true,
          vatAmount: true,
          lineItemStatus: true,
          giftCardNumber: true,
          giftCardId: true,
        },
        orderBy: { lineNumber: "asc" },
      },
      payments: { select: { paymentAmount: true, status: true, isRefund: true } },
    },
  });
  const { totalDue, totalPaid } = computeBalance(order.lineItems, order.payments);
  if (round2(totalDue - totalPaid) > 0) return;

  const reference = order.orderno ? `Order ${order.orderno}` : `Order #${orderId}`;
  for (const line of order.lineItems) {
    if (!line.giftCardNumber || line.giftCardId != null) continue;
    if (!isCountedLine(line.lineItemStatus)) continue;
    const problem = await issueLine(tx, { ...line, giftCardNumber: line.giftCardNumber }, actor, {
      reference,
    });
    if (!problem) continue;
    if (onProblem === "refuse") throw new GiftCardError(problem);
    await leaveUnissued(tx, orderId, line.id, problem, actor);
  }
}

/** Issue one waiting card line as it was rung up; why it can't be, or null once it is. */
async function issueLine(
  tx: Tx,
  line: { id: number; productName: string | null; netPrice: unknown; giftCardNumber: string },
  actor: string | null,
  opts: { reference: string },
): Promise<string | null> {
  const number = line.giftCardNumber;
  // Two sales issuing one number decide one after the other, so the second sees the card.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CARD_NUMBER_LOCK_SPACE}::int, hashtext(${number}))`;
  const existing = await tx.giftCard.findUnique({
    where: { barcode: number },
    select: { id: true, status: true, replacedById: true },
  });
  const problem = issueProblem(number, cardLineIntent(line.productName), existing);
  if (problem) return problem;
  const written = { amount: Number(line.netPrice), createdBy: actor, orderLineItemId: line.id };
  let cardId: number;
  if (existing) {
    await creditToCard(tx, { ...written, cardId: existing.id, type: "RELOAD", ...opts });
    cardId = existing.id;
  } else {
    ({ cardId } = await issueCard(tx, { ...written, barcode: number, ...opts }));
  }
  await tx.orderLineItem.update({ where: { id: line.id }, data: { giftCardId: cardId } });
  return null;
}

/** Why a paid card line wasn't issued, on the order once (and in the log), for staff to act on. */
async function leaveUnissued(
  tx: Tx,
  orderId: number,
  lineItemId: number,
  problem: string,
  actor: string | null,
): Promise<void> {
  logError(`Gift card line ${lineItemId} on order ${orderId} paid but not issued`, problem);
  const said = await tx.orderChangeLog.count({
    where: { salesOrderId: orderId, lineItemId, changeType: "GIFT_CARD_NOT_ISSUED" },
  });
  if (said > 0) return;
  await tx.orderChangeLog.create({
    data: {
      salesOrderId: orderId,
      lineItemId,
      changeType: "GIFT_CARD_NOT_ISSUED",
      reason: `${problem} Its money is paid: cancel the line to give it back.`,
      changedBy: actor ?? "system",
    },
  });
}

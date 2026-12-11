// /app/src/lib/paymentBalance.ts
//
// Canonical "which payments count as money received toward a balance" rule,
// shared by every balance computation in the app: computeBalance below
// (order balance), customerLedger.computeSourceBalance (customer AR
// recompute), reports/balanceAging.getBalanceAging (AR aging report), and
// OrderDetailView's client-side total. Before this file existed, each of
// those re-implemented its own exclusion list and they drifted --
// OrderDetailView.tsx summed payments with NO status filter at all. One
// export, four call sites, can't drift again.
//
// Only a Prisma TYPE crosses this file's boundary (`import type`, erased at
// compile time -- no `@prisma/client` runtime code is ever bundled), so this
// is safe to import from a "use client" component without pulling
// server-only code (like @/lib/prisma) into the browser bundle.
//
// PENDING is excluded: a hosted-checkout row isn't money in hand until a
// processor webhook confirms it (see paymentService.recordPendingPayment).
// Counting it let an abandoned or declined checkout permanently zero a real
// balance, with every re-charge path refusing and nothing in the product
// able to clear the row. VOIDED and FAILED are excluded because they never
// settled, for the same reason they always were. REFUNDED stays OUT of this
// list on purpose -- it IS money that was received; the refund is a
// separate isRefund=true row that nets it out, so excluding REFUNDED too
// would double-count the refund. A null status (legacy POS-imported
// rows, CLAUDE.md rule 51) is never in this set either -- every caller must
// use the `status == null || !excluded` shape (or this file's
// `isPaymentExcludedFromBalance`, which already does), never a bare Prisma
// `notIn`, because Postgres's three-valued NULL logic silently drops NULL
// rows under `notIn`.

import type { PaymentStatus } from "@prisma/client";
import { round2 } from "@/lib/money";
import { isCountedLine } from "@/lib/salesOrderRevenue";

export const PAYMENT_STATUSES_EXCLUDED_FROM_BALANCE: readonly PaymentStatus[] = [
  "VOIDED",
  "FAILED",
  "PENDING",
];

const EXCLUDED_AS_STRINGS: readonly string[] = PAYMENT_STATUSES_EXCLUDED_FROM_BALANCE;

/** True for VOIDED/FAILED/PENDING. False for null/undefined (legacy rows,
 *  real money) and for every other status, including REFUNDED. */
export function isPaymentExcludedFromBalance(status: string | null | undefined): boolean {
  return status != null && EXCLUDED_AS_STRINGS.includes(status);
}

interface PaymentForTotal {
  paymentAmount: number;
  status?: string | null;
  isRefund: boolean;
}

/**
 * Sums a payments array the same way computeBalance does: excluded-status
 * rows contribute nothing, everything else is signed by isRefund. Does NOT
 * round -- callers that need round2 apply it themselves, since some (e.g.
 * computeSourceBalance, summing across many orders) round per-step instead
 * of once at the end.
 */
export function computeTotalPaid(payments: readonly PaymentForTotal[]): number {
  return payments.reduce((sum, p) => {
    if (isPaymentExcludedFromBalance(p.status)) return sum;
    return sum + signedPaymentAmount(p);
  }, 0);
}

/**
 * A payment as money toward the order: a refund is negative whatever its stored sign. Holt's
 * own refunds are stored positive with isRefund set; imported ones are stored negative. Use
 * this wherever a payment is shown or summed on its own, so both kinds read the same way.
 */
export function signedPaymentAmount(p: { paymentAmount: number; isRefund: boolean }): number {
  return p.isRefund ? -Math.abs(p.paymentAmount) : p.paymentAmount;
}

/**
 * The same rule as a Prisma filter, for queries that read money straight from
 * the table (the sales journal, the till). NULL-safe by construction (rule 51):
 * a legacy row with no status is money and stays in.
 */
export function countedPaymentWhere(): {
  OR: ({ status: null } | { status: { notIn: PaymentStatus[] } })[];
} {
  return {
    OR: [{ status: null }, { status: { notIn: [...PAYMENT_STATUSES_EXCLUDED_FROM_BALANCE] } }],
  };
}

// Accept Prisma Decimal, string, or number -- Number() handles all three
type Numeric = number | string | { toNumber(): number };

interface LineItemForBalance {
  netPrice: Numeric;
  orderedQuantity: Numeric;
  vatAmount?: Numeric | null;
  /** Required, not optional: a caller that does not select it would silently
   *  count cancelled and replaced lines (see COUNTED_LINE_STATUSES). */
  lineItemStatus: string;
}

interface PaymentForBalance {
  paymentAmount: Numeric;
  status?: string | null;
  isRefund: boolean;
}

// the POS rounding errors create micro-balances ($0.01, $0.02).
// Balances at or below this threshold are treated as paid in full.
const MICRO_BALANCE_THRESHOLD = 1.0;

// Pure computation -- no database access, so the browser can run it too.
//
// REWRITE CHAIN NOTE: when a customer balance query spans a rewrite
// chain (base SO-12345 + accounting return SR-12345 + rewrite SO-12345 - A),
// all three orders stay active. Balance math over the chain works because the
// payments import runner SKIPS the phantom "Gift Card" transfer that the POS
// attaches to the rewrite (it represents a credit-note application of the
// base's deposit, not a real second payment). With the phantom skipped, summing
// the chain yields: base_total - card_deposit - return_total + rewrite_total
// = rewrite_total - card_deposit. See docs/domains/import-pipeline.md
// "Rewrites -- what the payments really mean".
//
// PENDING PAYMENTS: PENDING never counts toward totalPaid. recordPendingPayment
// writes the row BEFORE the customer pays, so counting it reads an abandoned or
// declined checkout as paid (a balance stuck at $0). Don't count it to block a
// second checkout: that protection is `findActivePendingPayment`, an explicit
// pre-checkout check in `startHostedCheckout`, and PENDING rows reach a
// terminal state through the webhook's expiration handling and
// `sweepStalePendingPayments`. The exclusion is isPaymentExcludedFromBalance in
// @/lib/paymentBalance, which every balance computation shares with this
// function so they can't drift apart.
export function computeBalance(
  lineItems: LineItemForBalance[],
  payments: PaymentForBalance[],
): { totalDue: number; totalPaid: number; balanceDue: number } {
  // INVARIANT: OrderLineItem.netPrice stores the LINE TOTAL (unit price × qty),
  // never the unit price. Both the POS imports and POS creation follow this model.
  // Do NOT multiply by orderedQuantity here — that inflates totals for multi-qty
  // line items (e.g. a rug pad sold by the square foot).
  // Only lines the customer still owes. A cancelled or replaced line keeps its
  // price on the row; summing every row charged customers for cancelled lines
  // at checkout, on emailed payment links and in portal Pay, and charged a
  // replaced line twice (the original and its replacement).
  const totalDue = round2(
    lineItems.reduce((sum, li) => {
      if (!isCountedLine(li.lineItemStatus)) return sum;
      const lineTotal = Number(li.netPrice);
      const vat = Number(li.vatAmount ?? 0);
      return sum + lineTotal + vat;
    }, 0),
  );

  const totalPaid = round2(
    payments.reduce((sum, p) => {
      if (isPaymentExcludedFromBalance(p.status)) return sum;
      const amt = Number(p.paymentAmount);
      return sum + (p.isRefund ? -Math.abs(amt) : amt);
    }, 0),
  );

  const rawBalance = round2(totalDue - totalPaid);
  // Snap micro-balances to zero — the POS rounding artifacts
  const balanceDue = Math.abs(rawBalance) <= MICRO_BALANCE_THRESHOLD ? 0 : rawBalance;

  return { totalDue, totalPaid, balanceDue };
}

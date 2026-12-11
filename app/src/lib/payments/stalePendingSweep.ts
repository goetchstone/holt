// /app/src/lib/payments/stalePendingSweep.ts
//
// Closes out PENDING payments nobody finished. Its own module because it calls
// both paymentService and cardReaderPayments, and cardReaderPayments imports
// paymentService: here, nothing imports back (__tests__/importCycles.test.ts).

import { prisma } from "@/lib/prisma";
import { round2 } from "@/lib/money";
import { reportOpsAlert } from "@/lib/opsAlert";
import {
  expirePendingPayment,
  PENDING_SESSION_LIFETIME_MS,
  PROCESSOR_RETRY_WINDOW_MS,
} from "@/lib/paymentService";
import { closeStaleReaderPayment } from "@/lib/payments/cardReaderPayments";

export interface StalePendingSweepResult {
  swept: number;
  totalAmount: number;
  payments: { id: number; salesOrderId: number | null; amount: number; ageHours: number }[];
}

/**
 * Backstop for `expirePendingPayment` — sweeps every PENDING row older than
 * `PENDING_SESSION_LIFETIME_MS` (the webhook's `checkout.session.expired`
 * handling should have already caught most of these; this exists because
 * webhooks get missed, and Square's Payment Links API has no expiry event to
 * miss in the first place — see squareProvider.ts). A payment out on a card
 * reader is settled with the processor before it is closed
 * (`closeStaleReaderPayment`). Called from the
 * `expire-stale-pending-payments` automation, on the same Bearer-token-or-
 * session cron pattern as the other jobs in pages/api/automations/*.
 */
export async function sweepStalePendingPayments(): Promise<StalePendingSweepResult> {
  const cutoff = new Date(Date.now() - PENDING_SESSION_LIFETIME_MS);
  const stale = await prisma.payment.findMany({
    // Never a PENDING refund: it waits on a processor that may have paid it
    // out, and failing it would let the same money be refunded again. Never a
    // checkout the processor has said was paid: failing it would leave the
    // money with no record, and the processor's retry finding nothing to post.
    where: {
      status: "PENDING",
      isRefund: false,
      paymentDate: { lt: cutoff },
      processorConfirmedAt: null,
    },
    select: {
      id: true,
      salesOrderId: true,
      paymentAmount: true,
      paymentDate: true,
      processorData: true,
    },
  });

  const swept: StalePendingSweepResult["payments"] = [];
  for (const p of stale) {
    // A payment sent to a card reader is asked about at the processor first:
    // the card may have gone through after the register stopped asking, and
    // failing that row would leave money taken with no record.
    if ((p.processorData as { cardReader?: unknown } | null)?.cardReader === true) {
      if (!(await closeStaleReaderPayment(p.id))) continue; // recorded as paid, or left for the next sweep
    } else {
      const updated = await expirePendingPayment(p.id);
      if (!updated) continue; // raced with a completion between the query and the update — leave it alone
    }
    swept.push({
      id: p.id,
      salesOrderId: p.salesOrderId,
      amount: Number(p.paymentAmount),
      ageHours: Math.round((Date.now() - p.paymentDate.getTime()) / 3_600_000),
    });
  }

  // A checkout the processor said was paid but Holt couldn't post waits for
  // the processor's retry, then is let go with an alert: no retry is coming,
  // and the money needs recording by hand (or refunding at the processor).
  const retryCutoff = new Date(Date.now() - PROCESSOR_RETRY_WINDOW_MS);
  const unposted = await prisma.payment.findMany({
    where: { status: "PENDING", isRefund: false, processorConfirmedAt: { lt: retryCutoff } },
    select: {
      id: true,
      salesOrderId: true,
      invoiceId: true,
      paymentAmount: true,
      paymentDate: true,
      processorConfirmedAt: true,
      processorType: true,
    },
  });
  for (const p of unposted) {
    const moved = await prisma.payment.updateMany({
      where: { id: p.id, status: "PENDING", processorConfirmedAt: { lt: retryCutoff } },
      data: { status: "FAILED" },
    });
    if (moved.count === 0) continue;
    const amount = Number(p.paymentAmount);
    const on = p.invoiceId !== null ? `invoice ${p.invoiceId}` : `order ${p.salesOrderId}`;
    await reportOpsAlert({
      title: "Card payment taken but never recorded",
      detail:
        `The card processor took $${amount.toFixed(2)} for ${on} and Holt couldn't record it ` +
        `(an earlier alert said why); the processor has stopped retrying. Payment ${p.id} is ` +
        `now marked failed, so ${on} can take a new link. Record the money by hand, or refund ` +
        `it at the processor.`,
      context: {
        paymentId: p.id,
        amount,
        salesOrderId: p.salesOrderId,
        invoiceId: p.invoiceId,
        processorType: p.processorType,
        confirmedAt: p.processorConfirmedAt,
      },
    });
    swept.push({
      id: p.id,
      salesOrderId: p.salesOrderId,
      amount,
      ageHours: Math.round((Date.now() - p.paymentDate.getTime()) / 3_600_000),
    });
  }

  return {
    swept: swept.length,
    totalAmount: round2(swept.reduce((sum, p) => sum + p.amount, 0)),
    payments: swept,
  };
}

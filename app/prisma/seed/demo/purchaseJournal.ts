// app/prisma/seed/demo/purchaseJournal.ts
//
// The purchase journal, written through the production code
// (lib/purchasing/purchaseJournal.ts, lib/purchasing/vendorReturn.ts), never
// as hand-written journal rows:
//
//   - Each seeded delivery becomes a receiving log (RL): the receipts one PO
//     took in on one day at one store. The purchasing seed writes receipts
//     without one, as an import would; this groups them, as the Receive PO
//     screen would have.
//   - Most RLs have their vendor invoice entered, some with freight, which
//     writes each one's journal. The newest few are left awaiting an invoice,
//     so that list has work in it.
//   - One delivery's goods partly go back to the vendor, as a negative PO and
//     RL, and the vendor's credit memo is entered on it.
//   - Journals for invoices older than a fortnight are posted, so the file for
//     the books has something in it and the newest stay correctable.
//
// Its own RNG stream, drawn from nothing else, and run after every other step,
// so no earlier row or id shifts.

import type { PrismaClient } from "@prisma/client";
import { matchInvoice, postPurchaseJournals } from "@/lib/purchasing/purchaseJournal";
import { returnToVendor } from "@/lib/purchasing/vendorReturn";
import { round2 } from "@/lib/money";
import { chance, hashSeedString, makeRng, randInt } from "./rng";

const SEED_ACTOR = "seed:demo";
const DAY = 24 * 60 * 60 * 1000;
/** Deliveries this recent may still be waiting for their invoice. */
const AWAITING_WITHIN_DAYS = 10;
/** Invoices older than this are posted. */
const POST_OLDER_THAN_DAYS = 14;

export interface PurchaseJournalSeedResult {
  receivingLogs: number;
  invoicesEntered: number;
  withFreight: number;
  awaitingInvoice: number;
  vendorReturns: number;
  journalsPosted: number;
}

function utcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function seedPurchaseJournal(
  prisma: PrismaClient,
  now: Date,
): Promise<PurchaseJournalSeedResult> {
  const rng = makeRng(hashSeedString("purchase-journal"));
  const result: PurchaseJournalSeedResult = {
    receivingLogs: 0,
    invoicesEntered: 0,
    withFreight: 0,
    awaitingInvoice: 0,
    vendorReturns: 0,
    journalsPosted: 0,
  };

  // One RL per PO, day and store: what one delivery brought.
  const receipts = await prisma.receivingRecord.findMany({
    where: { receivingLogId: null, externalGipNo: null, externalPorNo: null },
    orderBy: { id: "asc" },
    select: {
      id: true,
      purchaseOrderId: true,
      receivedDate: true,
      destinationLocationId: true,
      receiverUserId: true,
      quantityReceived: true,
      purchaseOrderItem: { select: { unitCost: true } },
    },
  });
  const deliveries = new Map<string, typeof receipts>();
  for (const r of receipts) {
    const key = `${r.purchaseOrderId}|${r.receivedDate.toISOString().slice(0, 10)}|${r.destinationLocationId}`;
    deliveries.set(key, [...(deliveries.get(key) ?? []), r]);
  }
  const logs: { id: number; receivedAt: Date; goods: number }[] = [];
  for (const group of deliveries.values()) {
    const first = group[0];
    const rl = await prisma.receivingLog.create({
      data: {
        purchaseOrderId: first.purchaseOrderId,
        storeLocationId: first.destinationLocationId,
        receivedAt: first.receivedDate,
        receivedByUserId: first.receiverUserId,
      },
      select: { id: true },
    });
    await prisma.receivingRecord.updateMany({
      where: { id: { in: group.map((r) => r.id) } },
      data: { receivingLogId: rl.id },
    });
    logs.push({
      id: rl.id,
      receivedAt: first.receivedDate,
      goods: group.reduce(
        (sum, r) => sum + Number(r.quantityReceived) * Number(r.purchaseOrderItem.unitCost),
        0,
      ),
    });
  }
  result.receivingLogs = logs.length;

  const today = utcDay(now);
  for (const log of logs.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())) {
    const ageDays = (now.getTime() - log.receivedAt.getTime()) / DAY;
    if (ageDays < AWAITING_WITHIN_DAYS && chance(rng, 0.6)) {
      result.awaitingInvoice += 1;
      continue;
    }
    const dated = new Date(utcDay(log.receivedAt).getTime() + randInt(rng, 0, 4) * DAY);
    const invoiceDate = dated > today ? today : dated;
    const freight = chance(rng, 0.35) ? round2(log.goods * (0.02 + rng() * 0.04)) : 0;
    const invoiceReference = chance(rng, 0.1)
      ? "Paid by card"
      : `INV-${String(randInt(rng, 100000, 999999))}`;
    await prisma.$transaction((tx) =>
      matchInvoice(tx, {
        receivingLogId: log.id,
        invoice: { invoiceReference, invoiceDate, freight },
        actor: SEED_ACTOR,
      }),
    );
    result.invoicesEntered += 1;
    if (freight > 0) result.withFreight += 1;
  }

  result.vendorReturns = await seedOneVendorReturn(prisma, today);

  const posted = await postPurchaseJournals(prisma, {
    from: new Date(Date.UTC(2000, 0, 1)),
    to: new Date(today.getTime() - POST_OLDER_THAN_DAYS * DAY),
    actor: SEED_ACTOR,
  });
  result.journalsPosted = posted.posted;
  return result;
}

/**
 * One unit of a fully received PO's product goes back to its vendor from a
 * place that holds it free, and the vendor's credit memo is entered. Returns
 * how many returns were written: none when no received product is free
 * anywhere, which the seed reports rather than forcing.
 */
async function seedOneVendorReturn(prisma: PrismaClient, today: Date): Promise<number> {
  const candidates = await prisma.purchaseOrderItem.findMany({
    where: {
      productId: { not: null },
      purchaseOrder: { status: "RECEIVED_FULL", isReturn: false, dropShipAddressId: null },
      receivingRecords: { some: { receivingLogId: { not: null } } },
    },
    orderBy: { id: "asc" },
    select: { id: true, productId: true, purchaseOrderId: true },
  });
  for (const line of candidates) {
    const free = await prisma.inventoryPosition.findFirst({
      where: { productId: line.productId as number, salesOrderId: null, quantity: { gte: 1 } },
      orderBy: { id: "asc" },
      select: { storeLocationId: true, stockLocationId: true },
    });
    if (!free) continue;
    const user = await prisma.receivingRecord.findFirstOrThrow({
      where: { purchaseOrderId: line.purchaseOrderId },
      select: { receiverUserId: true },
    });
    const sent = await prisma.$transaction((tx) =>
      returnToVendor(tx, {
        poId: line.purchaseOrderId,
        storeLocationId: free.storeLocationId,
        stockLocationId: free.stockLocationId,
        lines: [{ purchaseOrderItemId: line.id, quantity: 1 }],
        vendorReference: "RMA-20418",
        userId: user.receiverUserId,
        actor: SEED_ACTOR,
      }),
    );
    await prisma.$transaction((tx) =>
      matchInvoice(tx, {
        receivingLogId: sent.receivingLog.id,
        invoice: { invoiceReference: "CM-20418", invoiceDate: today, freight: 0 },
        actor: SEED_ACTOR,
      }),
    );
    return 1;
  }
  return 0;
}

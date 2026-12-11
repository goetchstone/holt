// /app/src/lib/purchasing/purchaseJournal.ts
//
// Receiving logs (RLs) and their purchase journals, in the caller's
// transaction. An RL is opened by the first receipt of a delivery
// (receivePurchaseOrder). A buyer matches it to the vendor's invoice, and that
// writes its PURCHASING journal, one line per account
// (purchaseJournalShared.ts).
//
// writePurchaseJournal is the one way an RL's journal is written or rewritten
// (rule 42), so every path that changes what an RL is worth calls it:
// entering the invoice, taking a receipt back (unreceive.ts), and a landed
// charge moving receipts' cost (landedCost.ts). While the journal is a DRAFT
// it is rewritten to match. Once posted it is in the books, and the change is
// refused, as a posted sales journal is never regenerated (journalEntry.ts).

import type { Prisma } from "@prisma/client";
import {
  ACCOUNTS_PAYABLE_MAPPING_LABEL,
  FREIGHT_MAPPING_LABEL,
  INVENTORY_TRANSACTIONS_SECTION,
} from "@/lib/glMapping";
import { moneyText, round2 } from "@/lib/money";
import { transitionJournalEntry } from "@/lib/journalEntry";
import {
  type InvoiceMatch,
  type ReceivingLogRow,
  PAYABLE_SORT_ORDER,
  buildPurchaseJournal,
  parseRlNumber,
  rlNumber,
} from "@/lib/purchasing/purchaseJournalShared";

type Tx = Prisma.TransactionClient;

export class PurchaseJournalError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "PurchaseJournalError";
  }
}

/** A new RL for one delivery against a PO. */
export async function openReceivingLog(
  tx: Tx,
  args: {
    purchaseOrderId: number;
    storeLocationId: number | null;
    receivedByUserId: string;
    isReturn?: boolean;
  },
): Promise<number> {
  const rl = await tx.receivingLog.create({
    data: {
      purchaseOrderId: args.purchaseOrderId,
      storeLocationId: args.storeLocationId,
      receivedByUserId: args.receivedByUserId,
      isReturn: args.isReturn ?? false,
    },
    select: { id: true },
  });
  return rl.id;
}

/** Hold the RL for the rest of the transaction, so two edits of it queue rather than race. */
async function lockReceivingLog(tx: Tx, id: number): Promise<void> {
  const rows = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "ReceivingLog" WHERE id = ${id} FOR UPDATE`;
  if (rows.length === 0) throw new PurchaseJournalError("No such receiving log.", 404);
}

/**
 * Enter (or correct) the vendor's invoice on an RL and write its journal.
 * Returns the journal's id, or null when the delivery has no cost to book.
 */
export async function matchInvoice(
  tx: Tx,
  args: { receivingLogId: number; invoice: InvoiceMatch; actor: string | null },
): Promise<{ journalEntryId: number | null }> {
  await lockReceivingLog(tx, args.receivingLogId);
  await tx.receivingLog.update({
    where: { id: args.receivingLogId },
    data: {
      invoiceReference: args.invoice.invoiceReference,
      invoiceDate: args.invoice.invoiceDate,
      freight: args.invoice.freight,
      invoiceMatchedAt: new Date(),
      invoiceMatchedBy: args.actor,
    },
  });
  return { journalEntryId: await writePurchaseJournal(tx, args.receivingLogId, args.actor) };
}

/**
 * Write the RL's journal from what it holds now, replacing a DRAFT one.
 * Throws a 409 when its journal is already posted, so whatever the caller was
 * changing rolls back with it; a 400 naming what has no account to book to.
 * Does nothing for an RL whose invoice is not entered yet.
 */
export async function writePurchaseJournal(
  tx: Tx,
  receivingLogId: number,
  actor: string | null,
): Promise<number | null> {
  const rl = await tx.receivingLog.findUnique({
    where: { id: receivingLogId },
    select: {
      id: true,
      isReturn: true,
      storeLocationId: true,
      invoiceReference: true,
      invoiceDate: true,
      invoiceMatchedAt: true,
      freight: true,
      purchaseOrder: { select: { poNumber: true, vendor: { select: { name: true } } } },
      journalEntry: { select: { id: true, status: true } },
      receipts: {
        orderBy: { id: "asc" },
        select: {
          quantityReceived: true,
          landedUnitCost: true,
          purchaseOrderItem: {
            select: {
              unitCost: true,
              productName: true,
              partNo: true,
              product: {
                select: {
                  name: true,
                  category: {
                    select: {
                      accountGroup: { select: { name: true, inventoryAccountId: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!rl) throw new PurchaseJournalError("No such receiving log.", 404);
  const number = rlNumber(rl.id);
  if (rl.journalEntry && rl.journalEntry.status !== "DRAFT") {
    throw new PurchaseJournalError(
      `${number}'s purchase journal is ${rl.journalEntry.status.toLowerCase()}, so what came in on it can't change here. ` +
        "Correct it in your accounting system, or return the goods to the vendor.",
      409,
    );
  }
  if (!rl.invoiceMatchedAt || !rl.invoiceDate || !rl.invoiceReference) return null;

  const mappings = await tx.systemGLMapping.findMany({
    where: {
      section: INVENTORY_TRANSACTIONS_SECTION,
      label: { in: [ACCOUNTS_PAYABLE_MAPPING_LABEL, FREIGHT_MAPPING_LABEL] },
    },
    select: { label: true, glAccountId: true },
  });
  const mapped = (label: string) => mappings.find((m) => m.label === label)?.glAccountId ?? null;
  const vendorName = rl.purchaseOrder.vendor.name;

  const built = buildPurchaseJournal({
    isReturn: rl.isReturn,
    vendorName,
    freight: Number(rl.freight),
    payableGlId: mapped(ACCOUNTS_PAYABLE_MAPPING_LABEL),
    freightGlId: mapped(FREIGHT_MAPPING_LABEL),
    receipts: rl.receipts.map((r) => {
      const item = r.purchaseOrderItem;
      return {
        label:
          item.product?.name ??
          item.productName ??
          item.partNo ??
          `A line on ${rl.purchaseOrder.poNumber}`,
        quantity: Number(r.quantityReceived),
        unitCost: Number(r.landedUnitCost ?? item.unitCost),
        accountGroup: item.product?.category.accountGroup
          ? {
              name: item.product.category.accountGroup.name,
              inventoryGlId: item.product.category.accountGroup.inventoryAccountId,
            }
          : null,
      };
    }),
  });
  if (!built.ok) throw new PurchaseJournalError(`${number}: ${built.problems.join(" ")}`);

  if (rl.journalEntry) await tx.journalEntry.delete({ where: { id: rl.journalEntry.id } });
  if (built.lines.length === 0) return null;

  const totalDebits = round2(built.lines.reduce((sum, l) => sum + l.debit, 0));
  const totalCredits = round2(built.lines.reduce((sum, l) => sum + l.credit, 0));
  const entry = await tx.journalEntry.create({
    data: {
      journalNumber: `PJ-${number}`,
      journalDate: rl.invoiceDate,
      journalType: "PURCHASING",
      status: "DRAFT",
      storeLocationId: rl.storeLocationId,
      totalDebits: moneyText(totalDebits),
      totalCredits: moneyText(totalCredits),
      notes: `${vendorName} ${rl.isReturn ? "credit" : "invoice"} ${rl.invoiceReference}, ${number} on ${rl.purchaseOrder.poNumber}`,
      receivingLogId: rl.id,
      createdBy: actor,
      lines: {
        create: built.lines.map((l) => ({
          ...l,
          debit: moneyText(l.debit),
          credit: moneyText(l.credit),
        })),
      },
    },
    select: { id: true },
  });
  return entry.id;
}

/**
 * After a receipt on this RL shrank or went: rewrite its journal (refused once
 * posted), or remove the RL when nothing is left on it and no invoice was
 * entered, so an undone delivery leaves no empty RL waiting for an invoice.
 */
export async function settleReceivingLog(
  tx: Tx,
  receivingLogId: number,
  actor: string | null,
): Promise<void> {
  const rl = await tx.receivingLog.findUnique({
    where: { id: receivingLogId },
    select: { invoiceMatchedAt: true, _count: { select: { receipts: true } } },
  });
  if (!rl) return;
  if (rl._count.receipts === 0 && !rl.invoiceMatchedAt) {
    await tx.receivingLog.delete({ where: { id: receivingLogId } });
    return;
  }
  await writePurchaseJournal(tx, receivingLogId, actor);
}

/** Rewrite the journals of the RLs these receipts belong to (see writePurchaseJournal). */
export async function rewriteJournalsForReceipts(
  tx: Tx,
  receiptIds: readonly number[],
  actor: string | null,
): Promise<void> {
  if (receiptIds.length === 0) return;
  const logs = await tx.receivingRecord.findMany({
    where: { id: { in: [...receiptIds] }, receivingLogId: { not: null } },
    select: { receivingLogId: true },
    distinct: ["receivingLogId"],
    orderBy: { receivingLogId: "asc" },
  });
  for (const { receivingLogId } of logs) {
    await writePurchaseJournal(tx, receivingLogId as number, actor);
  }
}

type Db = Prisma.TransactionClient;

const RL_ROW_SELECT = {
  id: true,
  isReturn: true,
  receivedAt: true,
  invoiceReference: true,
  invoiceDate: true,
  freight: true,
  invoiceMatchedAt: true,
  purchaseOrder: { select: { id: true, poNumber: true, vendor: { select: { name: true } } } },
  storeLocation: { select: { name: true } },
  receivedBy: { select: { name: true, email: true } },
  receipts: {
    select: {
      quantityReceived: true,
      landedUnitCost: true,
      purchaseOrderItem: { select: { unitCost: true } },
    },
  },
  journalEntry: {
    select: {
      id: true,
      journalNumber: true,
      status: true,
      lines: {
        orderBy: { sortOrder: "asc" },
        select: {
          debit: true,
          credit: true,
          sortOrder: true,
          memo: true,
          glAccount: { select: { code: true, name: true } },
        },
      },
    },
  },
} satisfies Prisma.ReceivingLogSelect;

type RlRowData = Prisma.ReceivingLogGetPayload<{ select: typeof RL_ROW_SELECT }>;

function toRow(rl: RlRowData): ReceivingLogRow {
  const sign = rl.isReturn ? -1 : 1;
  const goods = rl.receipts.reduce(
    (sum, r) =>
      sum + Number(r.quantityReceived) * Number(r.landedUnitCost ?? r.purchaseOrderItem.unitCost),
    0,
  );
  return {
    id: rl.id,
    number: rlNumber(rl.id),
    isReturn: rl.isReturn,
    purchaseOrderId: rl.purchaseOrder.id,
    poNumber: rl.purchaseOrder.poNumber,
    vendorName: rl.purchaseOrder.vendor.name,
    storeName: rl.storeLocation?.name ?? null,
    receivedAt: rl.receivedAt.toISOString(),
    receivedBy: rl.receivedBy.name ?? rl.receivedBy.email ?? null,
    lineCount: rl.receipts.length,
    goods: round2(sign * goods),
    invoiceReference: rl.invoiceReference,
    invoiceDate: rl.invoiceDate ? rl.invoiceDate.toISOString().slice(0, 10) : null,
    freight: round2(sign * Number(rl.freight)),
    journal: rl.journalEntry
      ? {
          id: rl.journalEntry.id,
          journalNumber: rl.journalEntry.journalNumber,
          status: rl.journalEntry.status,
          lines: rl.journalEntry.lines
            .filter((l) => l.sortOrder !== PAYABLE_SORT_ORDER)
            .map((l) => ({
              accountCode: l.glAccount.code,
              accountName: l.glAccount.name,
              memo: l.memo,
              amount: round2(Number(l.debit) - Number(l.credit)),
            })),
        }
      : null,
  };
}

/** A search box's words: an RL number, a PO number, a vendor or an invoice reference. */
function searchWhere(search: string): Prisma.ReceivingLogWhereInput {
  const text = search.trim();
  if (!text) return {};
  const id = parseRlNumber(text);
  return {
    OR: [
      ...(id !== null ? [{ id }] : []),
      { invoiceReference: { contains: text, mode: "insensitive" } },
      { purchaseOrder: { poNumber: { contains: text, mode: "insensitive" } } },
      { purchaseOrder: { vendor: { name: { contains: text, mode: "insensitive" } } } },
    ],
  };
}

/** The deliveries whose invoice hasn't been entered, oldest first: the work still to do. */
export async function receivingLogsAwaitingInvoice(
  db: Db,
  args: { search: string; page: number; limit: number },
): Promise<{ rows: ReceivingLogRow[]; total: number }> {
  const where: Prisma.ReceivingLogWhereInput = {
    invoiceMatchedAt: null,
    receipts: { some: {} },
    ...searchWhere(args.search),
  };
  const [logs, total] = await Promise.all([
    db.receivingLog.findMany({
      where,
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      skip: (args.page - 1) * args.limit,
      take: args.limit,
      select: RL_ROW_SELECT,
    }),
    db.receivingLog.count({ where }),
  ]);
  return { rows: logs.map(toRow), total };
}

/** The purchase journal for invoices dated `from` to `to` (YYYY-MM-DD, inclusive), by invoice date. */
export async function purchaseJournalBetween(
  db: Db,
  args: { from: Date; to: Date; search: string },
): Promise<ReceivingLogRow[]> {
  const logs = await db.receivingLog.findMany({
    where: {
      invoiceMatchedAt: { not: null },
      invoiceDate: { gte: args.from, lte: args.to },
      ...searchWhere(args.search),
    },
    orderBy: [{ invoiceDate: "asc" }, { id: "asc" }],
    select: RL_ROW_SELECT,
  });
  return logs.map(toRow);
}

/**
 * Post the draft purchase journals for invoices dated `from` to `to`, each by
 * the journal transition rule (lib/journalEntry.ts), which checks its lines
 * balance. Posted, an RL's journal is in the books and no longer changes.
 */
export async function postPurchaseJournals(
  db: Db,
  args: { from: Date; to: Date; actor: string | null },
): Promise<{ posted: number }> {
  const drafts = await db.journalEntry.findMany({
    where: {
      journalType: "PURCHASING",
      status: "DRAFT",
      receivingLog: { invoiceDate: { gte: args.from, lte: args.to } },
    },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  for (const d of drafts) await transitionJournalEntry(d.id, "POSTED", args.actor);
  return { posted: drafts.length };
}

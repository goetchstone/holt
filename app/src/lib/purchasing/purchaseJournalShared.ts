// /app/src/lib/purchasing/purchaseJournalShared.ts
//
// The purchase journal's arithmetic, pure and shared with the screens: a
// receiving log's (RL's) number, the vendor invoice a buyer enters on it, the
// journal lines written from it, and the vendor-bill file they export as. The
// book-keeping is in lib/purchasing/purchaseJournal.ts; the rules are in
// docs/domains/purchasing.md "The purchase journal".
//
// One line per account: each account group's goods to its inventory account,
// the invoice's freight to the freight account, and what is owed the vendor to
// accounts payable. A return to the vendor books every amount the other way.

import { round2 } from "@/lib/money";

/** An RL's number: `RL` and its id, six digits at least, as staff write it on the paperwork. */
export function rlNumber(id: number): string {
  return `RL${String(id).padStart(6, "0")}`;
}

/** The id an RL number names, or null when it names none. Takes `RL000012`, `rl 12` or `12`. */
export function parseRlNumber(text: string): number | null {
  const match = /^\s*(?:RL\s*)?0*(\d{1,9})\s*$/i.exec(text);
  if (!match) return null;
  const id = Number(match[1]);
  return id > 0 ? id : null;
}

/** A calendar day given as YYYY-MM-DD, as UTC midnight; null for anything else. */
export function parseDay(value: unknown): Date | null {
  const text = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return day.toISOString().slice(0, 10) === text ? day : null;
}

/** The longest invoice number or reference kept, as the vendor printed it. */
export const INVOICE_REFERENCE_MAX = 60;

export interface InvoiceMatch {
  invoiceReference: string;
  /** UTC midnight of the invoice's date: a day, not an instant. */
  invoiceDate: Date;
  freight: number;
}

/**
 * The invoice a buyer entered on an RL, checked: a reference (the invoice
 * number, or how it was paid), the invoice's date as YYYY-MM-DD, and its
 * freight in dollars and cents, none if blank.
 */
export function parseInvoiceMatch(
  body: unknown,
): { ok: true; value: InvoiceMatch } | { ok: false; problem: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const reference = typeof b.invoiceReference === "string" ? b.invoiceReference.trim() : "";
  if (!reference) {
    return { ok: false, problem: "Enter the vendor's invoice number, or a reference for it." };
  }
  if (reference.length > INVOICE_REFERENCE_MAX) {
    return {
      ok: false,
      problem: `The invoice reference is longer than ${INVOICE_REFERENCE_MAX} characters.`,
    };
  }
  const invoiceDate = parseDay(b.invoiceDate);
  if (!invoiceDate) return { ok: false, problem: "Enter the invoice's date." };
  const freightRaw = b.freight;
  const freightText =
    freightRaw === undefined || freightRaw === null ? "" : String(freightRaw).trim();
  const freight = freightText === "" ? 0 : Number(freightText);
  if (!Number.isFinite(freight) || freight < 0 || round2(freight) !== freight) {
    return { ok: false, problem: "Freight is an amount in dollars and cents, zero or more." };
  }
  return { ok: true, value: { invoiceReference: reference, invoiceDate, freight } };
}

/** One received line, as the journal sees it. */
export interface JournalReceipt {
  /** What the receipt names, for a refusal: the product or the PO line. */
  label: string;
  quantity: number;
  /** What each unit came in at: its landed unit cost, else the PO line's unit cost. */
  unitCost: number;
  /** Its product's account group, or null when it has none. */
  accountGroup: { name: string; inventoryGlId: number | null } | null;
}

export interface PurchaseJournalInput {
  isReturn: boolean;
  vendorName: string;
  freight: number;
  receipts: JournalReceipt[];
  payableGlId: number | null;
  freightGlId: number | null;
}

export interface PurchaseJournalLine {
  glAccountId: number;
  memo: string;
  debit: number;
  credit: number;
  sortOrder: number;
}

/**
 * Where each kind of line sorts, and how the vendor-bill export knows the
 * payable from the bill's own lines: the payable is the bill, not a line on it.
 */
export const GOODS_SORT_ORDER = 10;
export const FREIGHT_SORT_ORDER = 80;
export const PAYABLE_SORT_ORDER = 90;

/** Each inventory account's goods, summed and not yet rounded; what has no account goes in `problems`. */
function goodsByAccount(
  receipts: readonly JournalReceipt[],
  problems: string[],
): Map<number, { memo: string; amount: number }> {
  const byAccount = new Map<number, { memo: string; amount: number }>();
  for (const r of receipts) {
    const amount = r.quantity * r.unitCost;
    if (amount === 0) continue;
    if (!r.accountGroup) {
      problems.push(`${r.label} has no account group, so it has no inventory account to book to.`);
      continue;
    }
    if (r.accountGroup.inventoryGlId === null) {
      problems.push(`Account group ${r.accountGroup.name} has no inventory account.`);
      continue;
    }
    const at = byAccount.get(r.accountGroup.inventoryGlId);
    if (at) at.amount += amount;
    else byAccount.set(r.accountGroup.inventoryGlId, { memo: r.accountGroup.name, amount });
  }
  return byAccount;
}

/**
 * The journal for one RL, or what stops it. Goods are summed per inventory
 * account and rounded once, so a delivery of many lines books what its lines
 * add up to. A line with no account to book to is refused by name, as is an
 * unmapped payable or freight account (rule 63: never booked to no account).
 * Lines that come to nothing are left out; a delivery with no cost at all has
 * no journal.
 */
export function buildPurchaseJournal(
  input: PurchaseJournalInput,
): { ok: true; lines: PurchaseJournalLine[]; total: number } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const byAccount = goodsByAccount(input.receipts, problems);
  const freight = round2(input.freight);
  if (freight > 0 && input.freightGlId === null) {
    problems.push("Map the Freight account in Admin > Setup > Accounting before entering freight.");
  }

  const goods = [...byAccount.entries()]
    .map(([glAccountId, { memo, amount }]) => ({ glAccountId, memo, amount: round2(amount) }))
    .filter((g) => g.amount !== 0)
    .sort((a, b) => a.memo.localeCompare(b.memo) || a.glAccountId - b.glAccountId);
  const total = round2(goods.reduce((sum, g) => sum + g.amount, 0) + freight);
  if (total !== 0 && input.payableGlId === null) {
    problems.push(
      "Map the Accounts Payable account in Admin > Setup > Accounting before entering an invoice.",
    );
  }
  if (problems.length > 0) return { ok: false, problems };
  if (total === 0) return { ok: true, lines: [], total: 0 };

  // A delivery debits what came in and credits what is owed; a return, the reverse.
  const side = (amount: number) =>
    input.isReturn ? { debit: 0, credit: amount } : { debit: amount, credit: 0 };
  const lines: PurchaseJournalLine[] = goods.map((g, i) => ({
    glAccountId: g.glAccountId,
    memo: g.memo,
    ...side(g.amount),
    sortOrder: GOODS_SORT_ORDER + i,
  }));
  if (freight > 0) {
    lines.push({
      glAccountId: input.freightGlId as number,
      memo: "Freight",
      ...side(freight),
      sortOrder: FREIGHT_SORT_ORDER,
    });
  }
  const owed = side(total);
  lines.push({
    glAccountId: input.payableGlId as number,
    memo: input.vendorName,
    debit: owed.credit,
    credit: owed.debit,
    sortOrder: PAYABLE_SORT_ORDER,
  });
  return { ok: true, lines, total };
}

/** One RL as the purchase journal screen shows it. Amounts are signed: a return's are negative. */
export interface ReceivingLogRow {
  id: number;
  number: string;
  isReturn: boolean;
  purchaseOrderId: number;
  poNumber: string;
  vendorName: string;
  storeName: string | null;
  receivedAt: string;
  receivedBy: string | null;
  lineCount: number;
  /** What the goods came in at: quantity times landed (else unit) cost, summed. */
  goods: number;
  invoiceReference: string | null;
  invoiceDate: string | null;
  freight: number;
  journal: {
    id: number;
    journalNumber: string;
    status: string;
    /** The bill's own lines: one per account, the payable left out. */
    lines: { accountCode: string; accountName: string; memo: string; amount: number }[];
  } | null;
}

/** One RL's journal, as the vendor-bill file reads it: the bill's own lines, signed. */
export interface VendorBillEntry {
  vendorName: string;
  /** The invoice's date, YYYY-MM-DD. */
  invoiceDate: string;
  invoiceReference: string;
  number: string;
  lines: { accountCode: string; amount: number }[];
}

/**
 * The vendor-bill import layout: vendor, two blanks, the invoice's date
 * (MM/DD/YYYY), the invoice number or reference, `RL# <number>`, a blank, the
 * account, and the amount, signed. One row per account. The payable is not a
 * row, since the bill itself is what the vendor is owed. A return's rows come
 * out negative, as a credit memo's do.
 */
export function vendorBillRows(entries: readonly VendorBillEntry[]): string[][] {
  const rows: string[][] = [];
  for (const e of entries) {
    const [yyyy, mm, dd] = e.invoiceDate.split("-");
    for (const line of e.lines) {
      const amount = round2(line.amount);
      if (amount === 0) continue;
      rows.push([
        e.vendorName,
        "",
        "",
        `${mm}/${dd}/${yyyy}`,
        e.invoiceReference,
        `RL# ${e.number}`,
        "",
        line.accountCode,
        amount.toFixed(2),
      ]);
    }
  }
  return rows;
}

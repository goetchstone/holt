// /app/src/lib/edi/ediShared.ts
//
// EDI with vendors: the parts the screens and the server share (rule 7).
// Client-safe: no Prisma here.
//
// Owner, 2026-11-28: "we probably need to add edi capabilities too, I hate
// middlemen". Holt already sends a purchase order (a PDF by email) and records
// the vendor's acknowledgment (their number and dates). EDI is a second format
// for those same two steps: an X12 850 out, an 855 back, and a 997 receipt each
// way. Holt reads and writes the files itself, so no translator sits in
// between; how a file travels is the store's and the vendor's to agree
// (docs/domains/edi.md).

/**
 * How an EDI id is to be read, as the interchange header says it (ISA05 and
 * ISA07). A store and each vendor have one id each; both sides must use what
 * they told each other. The list is the standard's; these are the ones trading
 * partners in retail use.
 */
export const EDI_QUALIFIERS = [
  { code: "01", label: "01: D-U-N-S number" },
  { code: "08", label: "08: UCC EDI communications id" },
  { code: "12", label: "12: phone number" },
  { code: "14", label: "14: D-U-N-S number plus suffix" },
  { code: "ZZ", label: "ZZ: agreed between the two of you" },
] as const;

export type EdiQualifier = (typeof EDI_QUALIFIERS)[number]["code"];

/** The longest id the interchange header has room for (ISA06 and ISA08). */
export const EDI_ID_MAX = 15;

export function isEdiQualifier(value: unknown): value is EdiQualifier {
  return typeof value === "string" && EDI_QUALIFIERS.some((q) => q.code === value);
}

/**
 * An EDI id as typed, ready to store, or why it can't be one. Upper-cased:
 * the basic character set the header is read in has no lower case. Letters,
 * digits, and the few marks ids are written with; never a character the format
 * uses to split a file (* ~ >).
 */
export function parseEdiId(raw: unknown): { ok: true; id: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "The EDI id must be text." };
  const id = raw.trim().toUpperCase();
  if (id.length === 0 || id.length > EDI_ID_MAX) {
    return { ok: false, error: `An EDI id is 1 to ${EDI_ID_MAX} characters.` };
  }
  if (!/^[A-Z0-9][A-Z0-9 ._-]*$/.test(id)) {
    return {
      error: "An EDI id is letters and digits (a space, dot, dash or underscore inside is fine).",
      ok: false,
    };
  }
  return { ok: true, id };
}

/** One side of an exchange as the header names it. */
export interface EdiParty {
  qualifier: string;
  id: string;
}

/**
 * A qualifier and id as a pair, or what is wrong. Both or neither: half an
 * identity addresses nothing. `null` clears it.
 */
export function parseEdiIdentity(
  qualifier: unknown,
  id: unknown,
): { ok: true; identity: EdiParty | null } | { ok: false; error: string } {
  const noQualifier = qualifier === null || qualifier === undefined || qualifier === "";
  const noId = id === null || id === undefined || (typeof id === "string" && id.trim() === "");
  if (noQualifier && noId) return { ok: true, identity: null };
  if (noQualifier || noId) {
    return { ok: false, error: "An EDI identity is both a kind of id and the id itself." };
  }
  if (!isEdiQualifier(qualifier)) {
    return { ok: false, error: "Choose the kind of EDI id from the list." };
  }
  const parsed = parseEdiId(id);
  if (!parsed.ok) return parsed;
  return { ok: true, identity: { qualifier, id: parsed.id } };
}

/** The documents Holt reads and writes, by their X12 number. */
export const EDI_DOCUMENT_NAMES: Record<string, string> = {
  "850": "Purchase order (850)",
  "855": "Acknowledgment (855)",
  "997": "Receipt (997)",
};

export function ediDocumentName(transactionSet: string): string {
  return EDI_DOCUMENT_NAMES[transactionSet] ?? `Document ${transactionSet}`;
}

/** How a file fared at the other side, by a receipt's own code (a 997's AK901), in words. */
export const EDI_RECEIPT_WORDS: Record<string, string> = {
  A: "read with no errors",
  E: "read, with errors noted",
  P: "partly read: some documents were refused",
  R: "refused",
};

export function ediReceiptWords(code: string | null): string {
  if (!code) return "";
  return EDI_RECEIPT_WORDS[code] ?? `answered with code ${code}`;
}

/** The most text an EDI file sent to the server may hold. Real ones are a few thousand characters. */
export const EDI_MAX_CHARS = 200_000;

/** A file in the PO's EDI history, as its route lists it. */
export interface EdiDocumentRow {
  id: number;
  direction: "OUTBOUND" | "INBOUND";
  transactionSet: string;
  controlNumber: number;
  test: boolean;
  created: string;
  createdBy: string | null;
  /** Outbound: when the vendor's system said it had read the file (their 997), and how. */
  receivedAt: string | null;
  receivedAs: string | null;
  /**
   * A vendor's acknowledgment: what it said, a line each, read again from the
   * kept file. A backorder or a changed date stays on the PO's page after the
   * file is applied, not only in the preview before.
   */
  says: string[];
}

/** What the PO page is told about EDI for this purchase order. */
export interface PurchaseOrderEdi {
  /** Why a file can't be written for this PO yet, in the reader's words; null when it can. */
  setupProblem: string | null;
  /** The vendor is still in test: files are marked as test files. */
  test: boolean;
  documents: EdiDocumentRow[];
}

/** One thing a vendor's file says, as the preview shows it before anything is applied. */
export interface InboundItem {
  /** OTHER: a kind of document Holt does not read yet. */
  kind: "ACKNOWLEDGMENT" | "RECEIPT" | "OTHER";
  /** The purchase order it is about, when it names one of ours. */
  purchaseOrder: { id: number; poNumber: string } | null;
  /** What it says, a line each. */
  says: string[];
  /** What applying it will do, in words; null when it will do nothing. */
  willDo: string | null;
  /** Why it will not be applied, when it will not. */
  problem: string | null;
}

export interface InboundPreview {
  vendor: { id: number; name: string } | null;
  test: boolean;
  items: InboundItem[];
  /** Reasons the whole file can't be applied. */
  problems: string[];
}

export interface InboundApplied extends InboundPreview {
  /** The receipt (997) written for the vendor, to send back. */
  receiptDocumentId: number | null;
}

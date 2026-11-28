// /app/src/lib/edi/ediDocuments.ts
//
// EDI on the purchasing flow Holt already has (docs/domains/edi.md): a purchase
// order written as an X12 850 file, and a vendor's file read back in, with a
// row kept for every document either way (EdiDocument).
//
//   writePurchaseOrder850   the PO as a file for its vendor, numbered and kept
//   previewInbound          what a vendor's file says and would do; writes nothing
//   applyInbound            the same reading, then: an acknowledgment (855)
//                           confirms its PO, a receipt (997) marks our file as
//                           read by their system, and a receipt for THEIR file
//                           is written for the store to send back
//
// Nothing here moves a file anywhere. How a file reaches the vendor, and theirs
// reaches the store, is between the two of them; Holt's part is to write and
// read them correctly and to remember what was said.
//
// Unconfigured fails closed (rule 63): no file is written until the store and
// the vendor each have an EDI identity, and a file that is not addressed to
// this store, or not from a vendor Holt knows by that identity, is not applied.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getAppSettings } from "@/lib/appSettings";
import { getErrorCode } from "@/lib/errorCode";
import { businessDayKey } from "@/lib/reports/businessDay";
import { customerName } from "@/lib/purchasing/dropShip";
import { ACKNOWLEDGEABLE_PO_STATUSES, confirmProblem } from "@/lib/purchasing/purchaseOrderShared";
import {
  ediDocumentName,
  type EdiDocumentRow,
  type EdiParty,
  type InboundApplied,
  type InboundItem,
  type InboundPreview,
  type PurchaseOrderEdi,
} from "@/lib/edi/ediShared";
import {
  readX12,
  writeX12,
  type X12Group,
  type X12Interchange,
  type X12Segment,
} from "@/lib/edi/x12";
import { purchaseOrder850 } from "@/lib/edi/purchaseOrder850";
import {
  acknowledgmentSays,
  readAcknowledgment,
  type Acknowledgment,
} from "@/lib/edi/acknowledgment855";
import { functionalAck, readFunctionalAck } from "@/lib/edi/functionalAck997";

export class EdiError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "EdiError";
  }
}

type Tx = Prisma.TransactionClient;

/** Two writers numbering a file for one vendor at once: the second numbers again. */
const ATTEMPTS = 5;

const STATUS_WORDS: Record<string, string> = {
  DRAFT: "a draft",
  SUBMITTED: "submitted",
  CONFIRMED: "confirmed",
  RECEIVED_PARTIAL: "partly received",
  RECEIVED_FULL: "received",
  SHORT_CLOSED: "closed short",
  CANCELLED: "cancelled",
};

interface VendorIdentity {
  name: string;
  ediQualifier: string | null;
  ediId: string | null;
}

function vendorParty(vendor: VendorIdentity): EdiParty | null {
  return vendor.ediQualifier && vendor.ediId
    ? { qualifier: vendor.ediQualifier, id: vendor.ediId }
    : null;
}

/** Why no EDI file can be written for this vendor yet, saying where to fix it; null when one can. */
export function ediSetupProblem(store: EdiParty | null, vendor: VendorIdentity): string | null {
  if (!store) {
    return "Your store's EDI id isn't set. An admin enters it in Admin → Settings, under EDI with vendors.";
  }
  if (!vendorParty(vendor)) {
    return `${vendor.name} has no EDI id. Enter the one they gave you on the vendor (Inventory → Vendors).`;
  }
  return null;
}

/** A moment as an X12 file dates itself, in the store's own time. */
function stamp(now: Date, timeZone: string): { date: string; time: string } {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return { date: businessDayKey(now, timeZone).replaceAll("-", ""), time: time.replace(":", "") };
}

async function nextControlNumber(db: Pick<Tx, "ediDocument">, vendorId: number): Promise<number> {
  const last = await db.ediDocument.aggregate({
    where: { direction: "OUTBOUND", vendorId },
    _max: { controlNumber: true },
  });
  return (last._max.controlNumber ?? 0) + 1;
}

const ROW_SELECT = {
  id: true,
  direction: true,
  transactionSet: true,
  controlNumber: true,
  setNumber: true,
  content: true,
  test: true,
  created: true,
  createdBy: true,
  receivedAt: true,
  receivedAs: true,
} as const;

type RowRecord = Prisma.EdiDocumentGetPayload<{ select: typeof ROW_SELECT }>;

/** What a kept acknowledgment of theirs said, read again from its file; nothing for any other document. */
function keptAcknowledgmentSays(document: RowRecord): string[] {
  if (document.direction !== "INBOUND" || document.transactionSet !== "855") return [];
  const read = readX12(document.content);
  if (!read.ok) return [];
  const transaction = read.interchange.groups
    .flatMap((group) => group.transactions)
    .find((t) => t.set === "855" && t.controlNumber === document.setNumber);
  const acknowledgment = transaction ? readAcknowledgment(transaction) : null;
  return acknowledgment?.ok ? acknowledgmentSays(acknowledgment.acknowledgment) : [];
}

function row(document: RowRecord): EdiDocumentRow {
  return {
    id: document.id,
    direction: document.direction,
    transactionSet: document.transactionSet,
    controlNumber: document.controlNumber,
    test: document.test,
    created: document.created.toISOString(),
    createdBy: document.createdBy,
    receivedAt: document.receivedAt?.toISOString() ?? null,
    receivedAs: document.receivedAs,
    says: keptAcknowledgmentSays(document),
  };
}

/** What the PO page shows about EDI: whether a file can be written, and what has been exchanged. */
export async function purchaseOrderEdi(poId: number): Promise<PurchaseOrderEdi> {
  const po = await prisma.purchaseOrder.findUnique({
    where: { id: poId },
    select: {
      vendorId: true,
      vendor: { select: { name: true, ediQualifier: true, ediId: true, ediLive: true } },
    },
  });
  if (!po) throw new EdiError("Purchase order not found.", 404);
  const settings = await getAppSettings();
  const own = await prisma.ediDocument.findMany({
    where: { purchaseOrderId: poId },
    orderBy: { id: "asc" },
    select: ROW_SELECT,
  });
  // The receipts written for the vendor's files about this PO. One that answers
  // a file about several POs carries no PO of its own, so it is found by the
  // file it answers.
  const theirFiles = own.filter((d) => d.direction === "INBOUND").map((d) => d.controlNumber);
  const receipts =
    theirFiles.length === 0
      ? []
      : await prisma.ediDocument.findMany({
          where: {
            direction: "OUTBOUND",
            transactionSet: "997",
            vendorId: po.vendorId,
            answers: { in: theirFiles },
          },
          orderBy: { id: "asc" },
          select: ROW_SELECT,
        });
  const seen = new Set(own.map((d) => d.id));
  const documents = [...own, ...receipts.filter((d) => !seen.has(d.id))].sort(
    (a, b) => a.id - b.id,
  );
  return {
    setupProblem: ediSetupProblem(settings.ediIdentity, po.vendor),
    test: !po.vendor.ediLive,
    documents: documents.map(row),
  };
}

const safeName = (text: string) => text.replace(/[^\w.-]+/g, "_");

export interface EdiFile {
  id: number;
  filename: string;
  content: string;
}

/**
 * Write the purchase order as an 850 for its vendor and keep it. Each call is a
 * new file with the next number in the store's count to that vendor: a vendor's
 * system refuses a number it has seen, so a PO changed and sent again must not
 * reuse one. Costs go on the lines only for a holder of "View cost", as on the
 * PDF.
 */
export async function writePurchaseOrder850(
  poId: number,
  actor: string | null,
  showCost: boolean,
  now: Date = new Date(),
): Promise<EdiFile> {
  const po = await prisma.purchaseOrder.findUnique({
    where: { id: poId },
    select: {
      id: true,
      poNumber: true,
      status: true,
      isReturn: true,
      orderDate: true,
      expectedDelivery: true,
      notes: true,
      vendorId: true,
      vendor: {
        select: {
          name: true,
          accountNumber: true,
          ediQualifier: true,
          ediId: true,
          ediLive: true,
        },
      },
      shipTo: { select: { name: true, address: true, city: true, state: true, zip: true } },
      dropShipAddress: {
        select: {
          address1: true,
          address2: true,
          city: true,
          state: true,
          zip: true,
          customer: { select: { firstName: true, lastName: true } },
        },
      },
      lineItems: {
        // Zero-quantity lines are cancelled lines (rule 31): the vendor is not asked for them.
        where: { orderedQuantity: { gt: 0 } },
        orderBy: { id: "asc" },
        select: {
          partNo: true,
          productName: true,
          orderedQuantity: true,
          unitCost: true,
          product: { select: { productNumber: true, name: true } },
        },
      },
    },
  });
  if (!po) throw new EdiError("Purchase order not found.", 404);
  if (po.isReturn) throw new EdiError("A vendor return isn't sent as a purchase order.", 409);
  if (po.status === "CANCELLED") {
    throw new EdiError("A cancelled purchase order can't be sent.", 409);
  }
  if (po.lineItems.length === 0) {
    throw new EdiError("This purchase order has no lines to send.", 409);
  }
  const settings = await getAppSettings();
  const problem = ediSetupProblem(settings.ediIdentity, po.vendor);
  if (problem) throw new EdiError(problem, 409);
  const store = settings.ediIdentity as EdiParty;
  const vendor = vendorParty(po.vendor) as EdiParty;

  const lines = po.lineItems.map((line, index) => {
    // The number this vendor knows the item by is the line's own; the
    // catalog's number goes beside it as ours when the two differ.
    const partNo = line.partNo?.trim() || line.product?.productNumber?.trim() || "";
    if (!partNo) {
      throw new EdiError(
        `Line ${index + 1} (${line.productName ?? line.product?.name ?? "no name"}) has no part ` +
          "number, and a vendor's system can't order an item without one.",
        409,
      );
    }
    return {
      partNo,
      ourNumber: line.product?.productNumber?.trim() || null,
      description: line.productName ?? line.product?.name ?? "",
      quantity: Number(line.orderedQuantity),
      unitCost: showCost ? Number(line.unitCost) : null,
    };
  });

  const drop = po.dropShipAddress;
  let shipTo: Parameters<typeof purchaseOrder850>[0]["shipTo"] = null;
  if (drop) {
    shipTo = {
      name: customerName(drop.customer),
      street: [drop.address1, drop.address2 ?? ""],
      city: drop.city,
      state: drop.state,
      zip: drop.zip,
    };
  } else if (po.shipTo) {
    shipTo = {
      name: po.shipTo.name,
      street: [po.shipTo.address ?? ""],
      city: po.shipTo.city,
      state: po.shipTo.state,
      zip: po.shipTo.zip,
    };
  }

  const segments = purchaseOrder850({
    poNumber: po.poNumber,
    orderDate: businessDayKey(po.orderDate, settings.timezone).replaceAll("-", ""),
    // The expected date is a calendar day stored at UTC midnight.
    expectedDelivery: po.expectedDelivery
      ? po.expectedDelivery.toISOString().slice(0, 10).replaceAll("-", "")
      : null,
    dropShip: drop !== null,
    buyer: {
      name: settings.companyName?.trim() || settings.appName,
      accountNumber: po.vendor.accountNumber,
    },
    shipTo,
    notes: po.notes,
    lines,
  });

  const test = !po.vendor.ediLive;
  for (let attempt = 1; ; attempt++) {
    const controlNumber = await nextControlNumber(prisma, po.vendorId);
    const content = writeX12({
      sender: store,
      receiver: vendor,
      controlNumber,
      test,
      ...stamp(now, settings.timezone),
      functionalId: "PO",
      transactions: [{ set: "850", segments }],
    });
    try {
      const document = await prisma.ediDocument.create({
        data: {
          direction: "OUTBOUND",
          transactionSet: "850",
          vendorId: po.vendorId,
          purchaseOrderId: po.id,
          controlNumber,
          setNumber: "0001",
          test,
          withCost: showCost,
          content,
          createdBy: actor,
        },
        select: { id: true },
      });
      return {
        id: document.id,
        filename: `${safeName(po.poNumber)}-850-${controlNumber}.edi`,
        content,
      };
    } catch (err) {
      if (getErrorCode(err) !== "P2002" || attempt >= ATTEMPTS) throw err;
    }
  }
}

/** A kept document as a file to save. One written with costs is read back only with "View cost". */
export async function ediDocumentFile(documentId: number, showCost: boolean): Promise<EdiFile> {
  const document = await prisma.ediDocument.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      transactionSet: true,
      controlNumber: true,
      withCost: true,
      content: true,
      purchaseOrder: { select: { poNumber: true } },
    },
  });
  if (!document) throw new EdiError("That EDI file was not found.", 404);
  if (document.withCost && !showCost) {
    throw new EdiError(
      "This file carries costs, so it is read back by someone who may view cost. You can write a " +
        "new one for this purchase order: yours will carry quantities and no prices.",
      403,
    );
  }
  const name = document.purchaseOrder ? safeName(document.purchaseOrder.poNumber) : "edi";
  return {
    id: document.id,
    filename: `${name}-${document.transactionSet}-${document.controlNumber}.edi`,
    content: document.content,
  };
}

// ── A vendor's file ────────────────────────────────────────────────────────

interface PoForAck {
  id: number;
  poNumber: string;
  status: string;
  vendorId: number;
  vendorAckNumber: string | null;
}

/** What one document in the file will do, beside what the preview says of it. */
type Step =
  | { kind: "ACKNOWLEDGMENT"; po: PoForAck | null; ack: Acknowledgment; confirm: boolean }
  | { kind: "RECEIPT"; outboundIds: number[]; poId: number | null; code: string; answers: number }
  | { kind: "OTHER" };

interface Planned {
  set: string;
  setNumber: string;
  step: Step;
  item: InboundItem;
}

interface Plan {
  preview: InboundPreview;
  interchange: X12Interchange | null;
  vendorId: number | null;
  planned: Planned[];
}

const sameId = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** What applying an acknowledgment will do to its PO, or why it will only be kept. */
function acknowledgmentStep(
  po: PoForAck | null,
  vendorId: number,
  vendorName: string,
  ack: Acknowledgment,
): { confirm: boolean; willDo: string | null; problem: string | null } {
  if (!po) {
    return {
      confirm: false,
      willDo: null,
      problem: `There is no purchase order ${ack.poNumber} here.`,
    };
  }
  if (po.vendorId !== vendorId) {
    return {
      confirm: false,
      willDo: null,
      problem: `Purchase order ${po.poNumber} is not one of ${vendorName}'s.`,
    };
  }
  if (ack.rejected) {
    return {
      confirm: false,
      willDo:
        "Kept in the purchase order's EDI history. The order itself is not changed: a rejection " +
        "is yours to act on.",
      problem: null,
    };
  }
  if (!ACKNOWLEDGEABLE_PO_STATUSES.includes(po.status)) {
    return {
      confirm: false,
      willDo: null,
      problem: `Purchase order ${po.poNumber} is ${STATUS_WORDS[po.status] ?? po.status}, so an acknowledgment changes nothing on it.`,
    };
  }
  const number = ack.vendorOrderNumber ?? po.vendorAckNumber;
  if (confirmProblem(number)) {
    return {
      confirm: false,
      willDo: null,
      problem:
        "The file gives no order number of the vendor's, and confirming a purchase order records " +
        "one. Enter their number on the PO by hand.",
    };
  }
  const dates = [
    ack.shipDate ? `ship date ${ack.shipDate}` : null,
    ack.deliveryDate ? `expected ${ack.deliveryDate}` : null,
  ].filter(Boolean);
  return {
    confirm: true,
    willDo:
      `Confirms ${po.poNumber} with their order number ${number}` +
      (dates.length > 0 ? `, ${dates.join(", ")}` : "") +
      ".",
    problem: null,
  };
}

/** Read a vendor's file against what Holt holds. Writes nothing. */
async function plan(content: string): Promise<Plan> {
  const none = (problems: string[]): Plan => ({
    preview: { vendor: null, test: false, items: [], problems },
    interchange: null,
    vendorId: null,
    planned: [],
  });
  const read = readX12(content);
  if (!read.ok) return none(read.problems);
  const interchange = read.interchange;

  const settings = await getAppSettings();
  const store = settings.ediIdentity;
  if (!store) {
    return none([
      "Your store's EDI id isn't set, so Holt can't tell whether this file is addressed to you. " +
        "An admin enters it in Admin → Settings, under EDI with vendors.",
    ]);
  }
  const { sender, receiver } = interchange;
  if (receiver.qualifier !== store.qualifier || !sameId(receiver.id, store.id)) {
    return none([
      `This file is addressed to ${receiver.id} (${receiver.qualifier}), not to this store ` +
        `(${store.id}, ${store.qualifier}).`,
    ]);
  }
  const vendors = await prisma.vendor.findMany({
    where: { ediQualifier: sender.qualifier, ediId: { equals: sender.id, mode: "insensitive" } },
    select: { id: true, name: true, ediLive: true },
    orderBy: { id: "asc" },
    take: 2,
  });
  if (vendors.length === 0) {
    return none([
      `No vendor here has the EDI id ${sender.id} (${sender.qualifier}). Enter it on the vendor ` +
        "it belongs to (Inventory → Vendors), then read the file again.",
    ]);
  }
  if (vendors.length > 1) {
    return none([
      `${vendors[0].name} and ${vendors[1].name} both carry the EDI id ${sender.id}. An id names ` +
        "one vendor: take it off the one it isn't.",
    ]);
  }
  const vendor = vendors[0];
  const problems: string[] = [];
  if (interchange.test && vendor.ediLive) {
    problems.push(
      `This is a test file, and ${vendor.name} is set to Live, so it is not applied. Turn Live ` +
        "off on the vendor to read test files.",
    );
  }
  const before = await prisma.ediDocument.findFirst({
    where: { direction: "INBOUND", vendorId: vendor.id, controlNumber: interchange.controlNumber },
    select: { created: true },
  });
  if (before) {
    problems.push(
      `This file (number ${interchange.controlNumber} from ${vendor.name}) was already read on ` +
        `${businessDayKey(before.created, settings.timezone)}.`,
    );
  }

  const planned: Planned[] = [];
  for (const group of interchange.groups) {
    for (const transaction of group.transactions) {
      planned.push(await plannedDocument(transaction, vendor));
    }
  }
  if (planned.length === 0) problems.push("The file holds no documents.");
  return {
    preview: {
      vendor: { id: vendor.id, name: vendor.name },
      test: interchange.test,
      items: planned.map((p) => p.item),
      problems,
    },
    interchange,
    vendorId: vendor.id,
    planned,
  };
}

async function plannedDocument(
  transaction: X12Group["transactions"][number],
  vendor: { id: number; name: string },
): Promise<Planned> {
  const base = { set: transaction.set, setNumber: transaction.controlNumber };
  if (transaction.set === "855") {
    const read = readAcknowledgment(transaction);
    if (!read.ok) {
      return {
        ...base,
        step: { kind: "OTHER" },
        item: {
          kind: "ACKNOWLEDGMENT",
          purchaseOrder: null,
          says: [],
          willDo: null,
          problem: read.problems.join(" "),
        },
      };
    }
    const ack = read.acknowledgment;
    const po = await prisma.purchaseOrder.findUnique({
      where: { poNumber: ack.poNumber },
      select: { id: true, poNumber: true, status: true, vendorId: true, vendorAckNumber: true },
    });
    const outcome = acknowledgmentStep(po, vendor.id, vendor.name, ack);
    const ours = po && po.vendorId === vendor.id ? po : null;
    return {
      ...base,
      step: { kind: "ACKNOWLEDGMENT", po: ours, ack, confirm: outcome.confirm },
      item: {
        kind: "ACKNOWLEDGMENT",
        purchaseOrder: ours ? { id: ours.id, poNumber: ours.poNumber } : null,
        says: [`About purchase order ${ack.poNumber}.`, ...acknowledgmentSays(ack)],
        willDo: outcome.willDo,
        problem: outcome.problem,
      },
    };
  }
  if (transaction.set === "997") {
    const read = readFunctionalAck(transaction);
    if (!read.ok) {
      return {
        ...base,
        step: { kind: "OTHER" },
        item: {
          kind: "RECEIPT",
          purchaseOrder: null,
          says: [],
          willDo: null,
          problem: read.problems.join(" "),
        },
      };
    }
    const receipt = read.receipt;
    const sent = await prisma.ediDocument.findMany({
      where: {
        direction: "OUTBOUND",
        vendorId: vendor.id,
        controlNumber: receipt.groupControlNumber,
      },
      select: {
        id: true,
        transactionSet: true,
        purchaseOrder: { select: { id: true, poNumber: true } },
      },
    });
    const about = sent.find((d) => d.purchaseOrder)?.purchaseOrder ?? null;
    const names = sent.map((d) => ediDocumentName(d.transactionSet)).join(", ");
    return {
      ...base,
      step: {
        kind: "RECEIPT",
        outboundIds: sent.map((d) => d.id),
        poId: about?.id ?? null,
        code: receipt.code,
        answers: receipt.groupControlNumber,
      },
      item: {
        kind: "RECEIPT",
        purchaseOrder: about,
        says: [
          `Their system's receipt for file number ${receipt.groupControlNumber}: ${receipt.result}.`,
        ],
        willDo:
          sent.length > 0 ? `Marks your ${names} as ${receipt.result} by their system.` : null,
        problem:
          sent.length > 0
            ? null
            : `It answers file number ${receipt.groupControlNumber}, which Holt has no record of ` +
              `sending to ${vendor.name}.`,
      },
    };
  }
  return {
    ...base,
    step: { kind: "OTHER" },
    item: {
      kind: "OTHER",
      purchaseOrder: null,
      says: [`${ediDocumentName(transaction.set)}.`],
      willDo: null,
      problem:
        "Holt doesn't read this kind of document yet. It reads acknowledgments (855) and receipts (997).",
    },
  };
}

/** What a vendor's file says and what applying it would do. Writes nothing. */
export async function previewInbound(content: string): Promise<InboundPreview> {
  return (await plan(content)).preview;
}

/** The receipt for their file: one 997 answering each group that held something to answer. */
function receiptSegments(interchange: X12Interchange): X12Segment[][] {
  return interchange.groups
    .filter((group) => group.functionalId !== "FA" && group.transactions.length > 0)
    .map((group) => functionalAck(group));
}

/** What applying one file works with: the transaction, the file, and who and when. */
interface Applying {
  tx: Tx;
  interchange: X12Interchange;
  vendorId: number;
  content: string;
  actor: string | null;
  now: Date;
  timeZone: string;
}

const utcDay = (isoDay: string) => new Date(`${isoDay}T00:00:00Z`);

/**
 * Confirm the purchase order an acknowledgment accepts, with the vendor's order
 * number and dates. One conditional update: a PO received or cancelled since
 * the file was read is not confirmed over, and nothing of this file is kept.
 */
async function confirmFromAcknowledgment(
  ctx: Applying,
  po: PoForAck,
  ack: Acknowledgment,
): Promise<void> {
  const confirmed = await ctx.tx.purchaseOrder.updateMany({
    where: { id: po.id, status: { in: [...ACKNOWLEDGEABLE_PO_STATUSES] as never } },
    data: {
      status: "CONFIRMED",
      vendorAckNumber: ack.vendorOrderNumber ?? po.vendorAckNumber,
      vendorAckDate: utcDay(ack.acknowledgedOn ?? businessDayKey(ctx.now, ctx.timeZone)),
      ...(ack.shipDate ? { estimatedShipDate: utcDay(ack.shipDate) } : {}),
      ...(ack.deliveryDate ? { expectedDelivery: utcDay(ack.deliveryDate) } : {}),
      updatedBy: ctx.actor,
    },
  });
  if (confirmed.count !== 1) {
    throw new EdiError(
      `Purchase order ${po.poNumber} changed while this file was being read. Read the file again.`,
      409,
    );
  }
}

/** The purchase order a document of theirs is about, when it is about one of ours. */
function aboutPurchaseOrder(step: Step): number | null {
  if (step.kind === "ACKNOWLEDGMENT") return step.po?.id ?? null;
  if (step.kind === "RECEIPT") return step.poId;
  return null;
}

/** Keep one document of their file and do what it asks. */
async function applyDocument(ctx: Applying, planned: Planned): Promise<void> {
  const { step } = planned;
  await ctx.tx.ediDocument.create({
    data: {
      direction: "INBOUND",
      transactionSet: planned.set,
      vendorId: ctx.vendorId,
      purchaseOrderId: aboutPurchaseOrder(step),
      controlNumber: ctx.interchange.controlNumber,
      setNumber: planned.setNumber,
      answers: step.kind === "RECEIPT" ? step.answers : null,
      test: ctx.interchange.test,
      content: ctx.content,
      createdBy: ctx.actor,
    },
  });
  if (step.kind === "ACKNOWLEDGMENT" && step.confirm && step.po) {
    await confirmFromAcknowledgment(ctx, step.po, step.ack);
  }
  if (step.kind === "RECEIPT" && step.outboundIds.length > 0) {
    await ctx.tx.ediDocument.updateMany({
      where: { id: { in: step.outboundIds } },
      data: { receivedAt: ctx.now, receivedAs: step.code },
    });
  }
}

/**
 * Their file is answered with a receipt of our own, for the store to send
 * back: one 997 for each group that held something to answer. Returns the kept
 * receipt's id, or null when the file held only receipts (a receipt is not
 * itself answered).
 */
async function writeReceipt(
  ctx: Applying,
  store: EdiParty,
  purchaseOrderIds: Set<number>,
): Promise<number | null> {
  const receipts = receiptSegments(ctx.interchange);
  if (receipts.length === 0) return null;
  const vendor = await ctx.tx.vendor.findUniqueOrThrow({
    where: { id: ctx.vendorId },
    select: { name: true, ediQualifier: true, ediId: true },
  });
  const controlNumber = await nextControlNumber(ctx.tx, ctx.vendorId);
  const content = writeX12({
    sender: store,
    receiver: vendorParty(vendor) as EdiParty,
    controlNumber,
    // A receipt answers in kind: a test file gets a test receipt.
    test: ctx.interchange.test,
    ...stamp(ctx.now, ctx.timeZone),
    functionalId: "FA",
    transactions: receipts.map((segments) => ({ set: "997", segments })),
  });
  let first: number | null = null;
  for (let index = 0; index < receipts.length; index++) {
    const created = await ctx.tx.ediDocument.create({
      data: {
        direction: "OUTBOUND",
        transactionSet: "997",
        vendorId: ctx.vendorId,
        // About one PO when their file was; found by `answers` otherwise.
        purchaseOrderId: purchaseOrderIds.size === 1 ? [...purchaseOrderIds][0] : null,
        controlNumber,
        setNumber: String(index + 1).padStart(4, "0"),
        answers: ctx.interchange.controlNumber,
        test: ctx.interchange.test,
        content,
        createdBy: ctx.actor,
      },
      select: { id: true },
    });
    first ??= created.id;
  }
  return first;
}

/** Everything one file does, inside one transaction. Returns the receipt's id. */
async function applyPlan(
  ctx: Applying,
  planned: Planned[],
  store: EdiParty,
): Promise<number | null> {
  const acknowledged = new Set<number>();
  for (const document of planned) {
    await applyDocument(ctx, document);
    if (document.step.kind === "ACKNOWLEDGMENT" && document.step.po) {
      acknowledged.add(document.step.po.id);
    }
  }
  return writeReceipt(ctx, store, acknowledged);
}

/**
 * Apply a vendor's file: keep every document in it, confirm the purchase orders
 * its acknowledgments accept, mark our files its receipts answer, and write the
 * receipt for the file itself. All of it or none of it. A file with a problem
 * of its own (not for this store, an unknown sender, already read) is refused
 * with that problem and nothing is kept.
 */
export async function applyInbound(
  content: string,
  actor: string | null,
  now: Date = new Date(),
): Promise<InboundApplied> {
  for (let attempt = 1; ; attempt++) {
    const planning = await plan(content);
    if (planning.preview.problems.length > 0) {
      throw new EdiError(planning.preview.problems.join(" "), 409);
    }
    const settings = await getAppSettings();
    try {
      const receiptDocumentId = await prisma.$transaction((tx) =>
        applyPlan(
          {
            tx,
            interchange: planning.interchange as X12Interchange,
            vendorId: planning.vendorId as number,
            content,
            actor,
            now,
            timeZone: settings.timezone,
          },
          planning.planned,
          settings.ediIdentity as EdiParty,
        ),
      );
      return { ...planning.preview, receiptDocumentId };
    } catch (err) {
      // A number taken by another file written at the same moment (ours), or
      // this same file read twice at once (theirs): plan again, which numbers
      // afresh or reports the file as already read.
      if (getErrorCode(err) !== "P2002" || attempt >= ATTEMPTS) throw err;
    }
  }
}

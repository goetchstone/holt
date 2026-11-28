// /app/src/lib/edi/acknowledgment855.ts
//
// A vendor's purchase order acknowledgment, the X12 855: which of our orders it
// answers, whether they took it, their own order number, when it ships and
// arrives, and what they say about each line. Pure: one transaction set in, a
// plain answer out. What is done with it (confirming the purchase order) is
// lib/edi/ediDocuments.ts's.
//
//   BAK   the answer: its kind (AD accepted as sent, AC accepted with changes,
//         AK accepted with no detail, RD / RJ rejected ...), OUR PO number and
//         date, and their own order number (BAK08) and date (BAK09)
//   REF   their order number again as VN, in guides that put it there
//   DTM   dates for the whole order
//   PO1   each line as they have it, followed by
//   ACK   what they say of it: accepted, backordered, quantity or price
//         changed, rejected, with a quantity and a date

import { field, type X12Segment, type X12Transaction } from "@/lib/edi/x12";

/** What a line's status code (ACK01) means, in a buyer's words. */
const LINE_STATUS: Record<string, string> = {
  AC: "accepted and shipped",
  AR: "accepted and released to ship",
  BP: "part shipped, the rest backordered",
  DR: "accepted, date changed",
  IA: "accepted",
  IB: "backordered",
  IC: "accepted with changes",
  ID: "deleted",
  IE: "accepted, price to follow",
  IF: "on hold: the description is incomplete",
  IH: "on hold",
  IP: "accepted, price changed",
  IQ: "accepted, quantity changed",
  IR: "rejected",
  IS: "accepted with a substitute",
  IW: "on hold: a waiver is needed",
  R1: "rejected: not an item on the contract",
  R2: "rejected: they don't know the part number",
  R3: "rejected: wrong unit",
  R4: "rejected: not available",
  SP: "accepted, date to follow",
};

/** Line answers that are the order exactly as sent: nothing for the buyer to read. */
const PLAINLY_ACCEPTED = new Set(["IA", "AC", "AR"]);
/** Kinds of acknowledgment (BAK02) that refuse the order. */
const REJECTED_TYPES = new Set(["RD", "RJ", "RF", "RO"]);

/** Date kinds that say when it ships, and when it arrives, best first. */
const SHIP_DATES = ["068", "079", "011", "010"];
const DELIVERY_DATES = ["067", "069", "017", "002"];

export interface AcknowledgedLineStatus {
  code: string;
  /** In words; the code itself when Holt has no words for it. */
  meaning: string;
  quantity: number | null;
  /** YYYY-MM-DD. */
  date: string | null;
  /** Whether that date is when it ships or when it arrives; null when it says neither. */
  dateIs: "ships" | "arrives" | null;
}

export interface AcknowledgedLine {
  /** Their line number, which echoes ours. */
  lineNumber: string;
  partNo: string | null;
  quantity: number | null;
  unitPrice: number | null;
  statuses: AcknowledgedLineStatus[];
}

export interface Acknowledgment {
  /** OUR purchase order number, as they quote it back. */
  poNumber: string;
  /** BAK02. */
  type: string;
  rejected: boolean;
  /** Their own number for the order. */
  vendorOrderNumber: string | null;
  /** YYYY-MM-DD: when they acknowledged it. */
  acknowledgedOn: string | null;
  shipDate: string | null;
  deliveryDate: string | null;
  lines: AcknowledgedLine[];
}

export type AcknowledgmentRead =
  { ok: true; acknowledgment: Acknowledgment } | { ok: false; problems: string[] };

/** CCYYMMDD as YYYY-MM-DD, or null when it isn't a real day. */
export function isoDay(ccyymmdd: string): string | null {
  if (!/^\d{8}$/.test(ccyymmdd)) return null;
  const iso = `${ccyymmdd.slice(0, 4)}-${ccyymmdd.slice(4, 6)}-${ccyymmdd.slice(6, 8)}`;
  const day = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === iso ? iso : null;
}

/** A plain number from a field, or null: never NaN, never Infinity, never a guess. */
function number(text: string): number | null {
  if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** The vendor's part number among a PO1's id pairs (from field 6 on), or their item number. */
function partNumber(po1: X12Segment): string | null {
  for (const wanted of ["VP", "VN"]) {
    for (let i = 6; i + 1 < po1.length; i += 2) {
      if (field(po1, i) === wanted && field(po1, i + 1)) return field(po1, i + 1);
    }
  }
  return null;
}

function lineStatus(ack: X12Segment): AcknowledgedLineStatus {
  const code = field(ack, 1);
  const kind = field(ack, 4);
  let dateIs: AcknowledgedLineStatus["dateIs"] = null;
  if (SHIP_DATES.includes(kind)) dateIs = "ships";
  else if (DELIVERY_DATES.includes(kind)) dateIs = "arrives";
  return {
    code,
    meaning: LINE_STATUS[code] ?? `status ${code}`,
    quantity: number(field(ack, 2)),
    date: isoDay(field(ack, 5)),
    dateIs,
  };
}

/** The first date of the kinds wanted, in their order of preference. */
function firstDate(dates: Map<string, string>, wanted: string[]): string | null {
  for (const kind of wanted) {
    const day = dates.get(kind);
    if (day) return day;
  }
  return null;
}

/** The latest date the lines give of one kind: when the whole order has shipped, or arrived. */
function latestLineDate(lines: AcknowledgedLine[], dateIs: "ships" | "arrives"): string | null {
  const days = lines
    .flatMap((line) => line.statuses)
    .filter((status) => status.dateIs === dateIs && status.date)
    .map((status) => status.date as string);
  return days.length > 0 ? days.sort((a, b) => a.localeCompare(b)).at(-1)! : null;
}

interface AcknowledgmentBody {
  /** The order's own dates, by kind (DTM01). The first of a kind stands. */
  headerDates: Map<string, string>;
  lines: AcknowledgedLine[];
  /** Their order number from a REF VN, in guides that put it there. */
  refNumber: string | null;
}

/** A segment before the first line: a date for the whole order, or their reference. */
function readHeaderSegment(segment: X12Segment, body: AcknowledgmentBody): void {
  if (segment[0] === "DTM") {
    const kind = field(segment, 1);
    const day = isoDay(field(segment, 2));
    if (day && !body.headerDates.has(kind)) body.headerDates.set(kind, day);
  } else if (segment[0] === "REF" && field(segment, 1) === "VN") {
    body.refNumber ??= field(segment, 2) || null;
  }
}

/** The order's dates and reference, and its lines with what is said of each. */
function readBody(segments: X12Segment[]): AcknowledgmentBody {
  const body: AcknowledgmentBody = { headerDates: new Map(), lines: [], refNumber: null };
  for (const segment of segments) {
    const line = body.lines.at(-1);
    if (segment[0] === "PO1") {
      body.lines.push({
        lineNumber: field(segment, 1),
        partNo: partNumber(segment),
        quantity: number(field(segment, 2)),
        unitPrice: number(field(segment, 4)),
        statuses: [],
      });
    } else if (segment[0] === "ACK") {
      line?.statuses.push(lineStatus(segment));
    } else if (!line) {
      readHeaderSegment(segment, body);
    }
  }
  return body;
}

/** Read one 855. */
export function readAcknowledgment(transaction: X12Transaction): AcknowledgmentRead {
  if (transaction.set !== "855") {
    return {
      ok: false,
      problems: [`This is document ${transaction.set}, not an acknowledgment (855).`],
    };
  }
  const bak = transaction.segments.find((s) => s[0] === "BAK");
  if (!bak)
    return { ok: false, problems: ["The acknowledgment has no BAK line, so it names no order."] };
  const poNumber = field(bak, 3);
  if (!poNumber) {
    return {
      ok: false,
      problems: ["The acknowledgment doesn't say which purchase order it answers."],
    };
  }

  const { headerDates, lines, refNumber } = readBody(transaction.segments);

  const type = field(bak, 2);
  return {
    ok: true,
    acknowledgment: {
      poNumber,
      type,
      rejected: REJECTED_TYPES.has(type),
      vendorOrderNumber: field(bak, 8) || refNumber,
      acknowledgedOn: isoDay(field(bak, 9)),
      shipDate: firstDate(headerDates, SHIP_DATES) ?? latestLineDate(lines, "ships"),
      deliveryDate: firstDate(headerDates, DELIVERY_DATES) ?? latestLineDate(lines, "arrives"),
      lines,
    },
  };
}

/** One line's answer in words, or null when it was accepted exactly as sent. */
function lineSays(line: AcknowledgedLine): string | null {
  const notable = line.statuses.filter((status) => !PLAINLY_ACCEPTED.has(status.code));
  if (notable.length === 0) return null;
  const parts = notable.map((status) => {
    const quantity = status.quantity === null ? "" : ` ${status.quantity}`;
    const date = status.date && status.dateIs ? `, ${status.dateIs} ${status.date}` : "";
    return `${status.meaning}${quantity}${date}`;
  });
  const name = line.partNo ? `Line ${line.lineNumber} (${line.partNo})` : `Line ${line.lineNumber}`;
  return `${name}: ${parts.join("; ")}`;
}

/**
 * What an acknowledgment says, a line each, for the buyer to read before it is
 * applied. Lines accepted exactly as sent are counted, not listed.
 */
export function acknowledgmentSays(ack: Acknowledgment): string[] {
  const says: string[] = [];
  if (ack.rejected) says.push("The vendor REJECTED this order.");
  else if (ack.vendorOrderNumber) says.push(`Accepted as their order ${ack.vendorOrderNumber}.`);
  else says.push("Accepted. They gave no order number of their own.");
  if (ack.shipDate) says.push(`Ships ${ack.shipDate}.`);
  if (ack.deliveryDate) says.push(`Arrives ${ack.deliveryDate}.`);
  const exceptions = ack.lines.map(lineSays).filter((line): line is string => line !== null);
  const plain = ack.lines.length - exceptions.length;
  if (ack.lines.length > 0 && exceptions.length === 0) {
    says.push(`All ${ack.lines.length} lines accepted as sent.`);
  } else if (plain > 0) {
    says.push(`${plain} of ${ack.lines.length} lines accepted as sent.`);
  }
  says.push(...exceptions);
  return says;
}

// /app/src/lib/edi/x12.ts
//
// ANSI X12, the text format EDI files are written in, read and written here so
// no translator sits between the store and its vendor. Pure: text in, text out.
//
// A file is one "interchange": an ISA header naming who sends it to whom, one
// or more groups (GS ... GE) of the same kind of document, each holding
// transaction sets (ST ... SE: one purchase order, one acknowledgment), and an
// IEA trailer. Every piece is a "segment" of fields split by a separator, and
// the header itself says which characters split the file: the ISA segment is
// fixed-width, so the field separator is its 4th character, and the segment
// terminator its 106th.
//
// Reading answers in the reader's words when a file can't be read, and never
// guesses past a count that doesn't add up: a trailer that disagrees with what
// came before it means the file was cut or changed on the way.
//
// Written as version 4010, the one in general use for purchasing documents.

import { EDI_MAX_CHARS, type EdiParty } from "@/lib/edi/ediShared";

/** One segment: its name, then its fields. An empty field is "". */
export type X12Segment = string[];

/** One document in a file: a purchase order, an acknowledgment, a receipt. */
export interface X12Transaction {
  /** Which document it is (ST01): "850", "855", "997". */
  set: string;
  /** Its number within the group (ST02), as written. */
  controlNumber: string;
  /** Everything between its ST and SE. */
  segments: X12Segment[];
}

export interface X12Group {
  /** The kind of document it holds (GS01): "PO", "PR", "FA". */
  functionalId: string;
  senderCode: string;
  receiverCode: string;
  /** GS06, as written: a receipt quotes it back exactly. */
  controlNumber: string;
  /** GS08, such as "004010". */
  version: string;
  transactions: X12Transaction[];
}

export interface X12Interchange {
  sender: EdiParty;
  receiver: EdiParty;
  /** ISA13: the sender's own count of files sent to this receiver. */
  controlNumber: number;
  /** Marked as a test file (ISA15 "T"), not a live one ("P"). */
  test: boolean;
  groups: X12Group[];
}

export type X12Read = { ok: true; interchange: X12Interchange } | { ok: false; problems: string[] };

/** The ISA header's length with its terminator: it is fixed-width. */
const ISA_LENGTH = 106;
/** More segments than any purchasing document holds; a bound on the work a file can ask for. */
const MAX_SEGMENTS = 5000;

const fail = (...problems: string[]): X12Read => ({ ok: false, problems });

/** A field of a segment, trimmed; "" when the segment is shorter. */
export function field(segment: X12Segment, index: number): string {
  return (segment[index] ?? "").trim();
}

const isSplitter = (ch: string | undefined) => ch !== undefined && !/[A-Za-z0-9 ]/.test(ch);

/** The whole file as segments, split by the characters its own header names. */
function splitSegments(text: string): X12Segment[] | string {
  const element = text[3];
  const terminator = text[ISA_LENGTH - 1];
  if (!isSplitter(element) || !isSplitter(terminator) || element === terminator) {
    return "The file's ISA header is not laid out as X12 requires, so its fields can't be told apart.";
  }
  const segments: X12Segment[] = [];
  for (const raw of text.split(terminator)) {
    // A line break after each segment is common and means nothing.
    const segment = raw.replace(/^[\r\n]+|[\r\n]+$/g, "");
    if (segment.trim() === "") continue;
    if (segments.length >= MAX_SEGMENTS) {
      return `The file holds more than ${MAX_SEGMENTS} segments, more than Holt reads in one file.`;
    }
    segments.push(segment.split(element));
  }
  return segments;
}

interface Walk {
  index: number;
  problems: string[];
}

/** One transaction set starting at its ST, or null when it isn't closed properly. */
function readTransaction(segments: X12Segment[], walk: Walk): X12Transaction | null {
  const st = segments[walk.index];
  const set = field(st, 1);
  const controlNumber = field(st, 2);
  const body: X12Segment[] = [];
  let i = walk.index + 1;
  while (i < segments.length && segments[i][0] !== "SE") {
    if (["ST", "GS", "GE", "ISA", "IEA"].includes(segments[i][0])) {
      walk.problems.push(
        `Document ${set} number ${controlNumber} has no end (SE): the file is cut.`,
      );
      return null;
    }
    body.push(segments[i]);
    i += 1;
  }
  if (i >= segments.length) {
    walk.problems.push(`Document ${set} number ${controlNumber} has no end (SE): the file is cut.`);
    return null;
  }
  const se = segments[i];
  if (Number.parseInt(field(se, 1), 10) !== body.length + 2) {
    walk.problems.push(
      `Document ${set} number ${controlNumber} says it has ${field(se, 1)} segments and has ` +
        `${body.length + 2}: part of it is missing or was changed.`,
    );
  }
  if (field(se, 2) !== controlNumber) {
    walk.problems.push(
      `Document ${set} starts as number ${controlNumber} and ends as ${field(se, 2)}.`,
    );
  }
  walk.index = i + 1;
  return { set, controlNumber, segments: body };
}

/** One group starting at its GS. */
function readGroup(segments: X12Segment[], walk: Walk): X12Group | null {
  const gs = segments[walk.index];
  const group: X12Group = {
    functionalId: field(gs, 1),
    senderCode: field(gs, 2),
    receiverCode: field(gs, 3),
    controlNumber: field(gs, 6),
    version: field(gs, 8),
    transactions: [],
  };
  walk.index += 1;
  while (walk.index < segments.length && segments[walk.index][0] === "ST") {
    const transaction = readTransaction(segments, walk);
    if (!transaction) return null;
    group.transactions.push(transaction);
  }
  const ge = segments[walk.index];
  if (ge?.[0] !== "GE") {
    walk.problems.push(`Group ${group.controlNumber} has no end (GE): the file is cut.`);
    return null;
  }
  if (Number.parseInt(field(ge, 1), 10) !== group.transactions.length) {
    walk.problems.push(
      `Group ${group.controlNumber} says it holds ${field(ge, 1)} documents and holds ` +
        `${group.transactions.length}.`,
    );
  }
  if (field(ge, 2) !== group.controlNumber) {
    walk.problems.push(`Group ${group.controlNumber} ends as ${field(ge, 2)}.`);
  }
  walk.index += 1;
  return group;
}

/** A byte-order mark, which some systems put before the text. It means nothing here. */
const BOM = String.fromCodePoint(0xfeff);

/** The text from its ISA on: a byte-order mark and blank space before it are dropped. */
function fromHeader(raw: string): string {
  return (raw.startsWith(BOM) ? raw.slice(1) : raw).replace(/^\s+/, "");
}

/** What the ISA header says of the file, or why it can't be trusted. */
function readHeader(isa: X12Segment): { controlNumber: number; test: boolean } | string {
  if (isa.length !== 17) {
    return "The file's ISA header doesn't have its 16 fields, so it can't be trusted.";
  }
  const controlNumber = Number.parseInt(field(isa, 13), 10);
  if (!/^\d{1,9}$/.test(field(isa, 13)) || !Number.isSafeInteger(controlNumber)) {
    return "The file's ISA header has no control number.";
  }
  const usage = field(isa, 15);
  if (usage !== "T" && usage !== "P") {
    return "The file's ISA header doesn't say whether it is a test file or a live one.";
  }
  return { controlNumber, test: usage === "T" };
}

/** What is wrong with how the file ends, given where its groups stopped. */
function trailerProblems(
  segments: X12Segment[],
  index: number,
  groupCount: number,
  controlNumber: number,
): string[] {
  const iea = segments[index];
  if (iea?.[0] !== "IEA") {
    return [
      iea
        ? `Found ${iea[0]} where a group (GS) or the end of the file (IEA) should be.`
        : "The file has no end (IEA): it is cut.",
    ];
  }
  const problems: string[] = [];
  if (Number.parseInt(field(iea, 1), 10) !== groupCount) {
    problems.push(`The file says it holds ${field(iea, 1)} groups and holds ${groupCount}.`);
  }
  if (Number.parseInt(field(iea, 2), 10) !== controlNumber) {
    problems.push("The file's first and last lines carry different control numbers.");
  }
  if (index + 1 < segments.length) {
    problems.push(
      segments[index + 1][0] === "ISA"
        ? "The file holds more than one exchange. Read them one at a time."
        : "The file goes on after its end (IEA).",
    );
  }
  return problems;
}

/** Read one X12 file. Never throws: a file that can't be read comes back with why. */
export function readX12(raw: string): X12Read {
  if (typeof raw !== "string" || raw.length > EDI_MAX_CHARS) {
    return fail(
      `The file is larger than one EDI exchange should be (${EDI_MAX_CHARS} characters).`,
    );
  }
  const text = fromHeader(raw);
  if (!text.startsWith("ISA")) {
    return fail("The file doesn't start with ISA, so it isn't an X12 EDI file.");
  }
  if (text.length < ISA_LENGTH) return fail("The file's ISA header is cut short.");

  const segments = splitSegments(text);
  if (typeof segments === "string") return fail(segments);
  const isa = segments[0];
  const header = readHeader(isa);
  if (typeof header === "string") return fail(header);

  const walk: Walk = { index: 1, problems: [] };
  const groups: X12Group[] = [];
  while (walk.index < segments.length && segments[walk.index][0] === "GS") {
    const group = readGroup(segments, walk);
    if (!group) return fail(...walk.problems);
    groups.push(group);
  }
  const problems = [
    ...walk.problems,
    ...trailerProblems(segments, walk.index, groups.length, header.controlNumber),
  ];
  if (problems.length > 0) return fail(...problems);

  return {
    ok: true,
    interchange: {
      sender: { qualifier: field(isa, 5), id: field(isa, 6) },
      receiver: { qualifier: field(isa, 7), id: field(isa, 8) },
      controlNumber: header.controlNumber,
      test: header.test,
      groups,
    },
  };
}

// ── Writing ────────────────────────────────────────────────────────────────

const ELEMENT = "*";
const COMPONENT = ">";
const TERMINATOR = "~";

/** The accents NFKD splits off a letter (U+0300 to U+036F), written by code point so the source stays plain. */
const COMBINING_MARKS = new RegExp(
  `[${String.fromCodePoint(0x300)}-${String.fromCodePoint(0x36f)}]`,
  "g",
);

/**
 * Free text made safe for a field: plain ASCII, none of the three characters
 * that split a file, single spaces, cut to the field's length. An accented
 * letter keeps its base letter.
 */
export function x12Text(value: string | null | undefined, max: number): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/[*~>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** A number as a field: plain digits, no exponent, no trailing zeros. */
export function x12Number(value: number, maxDecimals: number): string {
  if (!Number.isFinite(value))
    throw new Error("An EDI field can't hold a number that isn't finite.");
  const fixed = value.toFixed(maxDecimals);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

export interface X12Outgoing {
  sender: EdiParty;
  receiver: EdiParty;
  /** This file's number in the sender's count to this receiver (ISA13, and the group's). */
  controlNumber: number;
  test: boolean;
  /** When it is written, in the store's own time: CCYYMMDD. */
  date: string;
  /** HHMM. */
  time: string;
  /** The kind of document the group holds (GS01): "PO" for 850s, "FA" for 997s. */
  functionalId: string;
  transactions: { set: string; segments: X12Segment[] }[];
}

/** A segment as text. Empty fields at its end are left off, as the format asks. */
function segmentText(segment: X12Segment): string {
  const fields = [...segment];
  while (fields.length > 1 && fields.at(-1) === "") fields.pop();
  // No field may hold a character that splits the file, whatever built it.
  return fields.map((f) => f.replace(/[*~>]/g, " ")).join(ELEMENT);
}

/**
 * Write one X12 file holding one group. Throws only for what a caller must
 * never pass (an identity that doesn't fit the header, a number out of range):
 * those are checked where they are entered.
 */
export function writeX12(out: X12Outgoing): string {
  for (const party of [out.sender, out.receiver]) {
    if (!/^[A-Z0-9]{2}$/.test(party.qualifier) || party.id.length === 0 || party.id.length > 15) {
      throw new Error("An EDI identity doesn't fit the interchange header.");
    }
  }
  if (
    !Number.isSafeInteger(out.controlNumber) ||
    out.controlNumber < 1 ||
    out.controlNumber > 999999999
  ) {
    throw new Error("An EDI control number is 1 to 999999999.");
  }
  if (!/^\d{8}$/.test(out.date) || !/^\d{4}$/.test(out.time)) {
    throw new Error("An EDI file's date is CCYYMMDD and its time HHMM.");
  }
  const control = String(out.controlNumber);
  // The header is fixed-width: every field padded to its length.
  const isa = [
    "ISA",
    "00",
    " ".repeat(10),
    "00",
    " ".repeat(10),
    out.sender.qualifier,
    out.sender.id.padEnd(15, " "),
    out.receiver.qualifier,
    out.receiver.id.padEnd(15, " "),
    out.date.slice(2),
    out.time,
    "U",
    "00401",
    control.padStart(9, "0"),
    "0",
    out.test ? "T" : "P",
    COMPONENT,
  ].join(ELEMENT);

  const lines: string[] = [isa];
  lines.push(
    segmentText([
      "GS",
      out.functionalId,
      out.sender.id,
      out.receiver.id,
      out.date,
      out.time,
      control,
      "X",
      "004010",
    ]),
  );
  out.transactions.forEach((transaction, index) => {
    const number = String(index + 1).padStart(4, "0");
    lines.push(segmentText(["ST", transaction.set, number]));
    for (const segment of transaction.segments) lines.push(segmentText(segment));
    lines.push(segmentText(["SE", String(transaction.segments.length + 2), number]));
  });
  lines.push(segmentText(["GE", String(out.transactions.length), control]));
  lines.push(segmentText(["IEA", "1", control.padStart(9, "0")]));
  return lines.join(TERMINATOR) + TERMINATOR;
}

/** A file one segment to a line, for a person to read. Not for sending. */
export function x12Lines(text: string): string[] {
  const read = fromHeader(text);
  if (!read.startsWith("ISA") || read.length < ISA_LENGTH) return [];
  const terminator = read[ISA_LENGTH - 1];
  return read
    .split(terminator)
    .map((s) => s.replace(/^[\r\n]+|[\r\n]+$/g, ""))
    .filter((s) => s.trim() !== "");
}

// /app/__tests__/fuzz/ediX12.fuzz.test.ts
//
// Property-based fuzzing of the EDI readers (lib/edi/x12.ts,
// acknowledgment855.ts, functionalAck997.ts): a file from outside the store,
// from a vendor's system or from whoever chose it in the file picker. Starting
// from a real acknowledgment, the generator deletes, duplicates and swaps
// segments, replaces fields with hostile numerals and splitters, and cuts the
// file anywhere.
//
// Three generators, because one broad one does not reach every fault (proved by
// breaking the readers: with only the broad generator, a reader that took any
// text as a number and one that skipped a trailer count both passed):
//   - `mutated`: segments deleted, duplicated and swapped, fields replaced with
//     hostile tokens, the file cut anywhere;
//   - `numeralsChanged`: only the fields of the acknowledgment's own lines are
//     replaced, with hostile numerals and dates, so the file still reads and
//     the values reach the document reader;
//   - `trailerChanged`: exactly one count or control number in a trailer is
//     replaced with a different one.
//
// Properties:
//   - the unmutated seed reads, so the readers below are reached;
//   - readX12 never throws, on any string, and answers either a file or at
//     least one reason in words, never neither;
//   - every number the acknowledgment reader returns is finite, and every date
//     is a real calendar day: an Infinity quantity or a 13th month must never
//     reach a purchase order;
//   - a file whose trailer disagrees with what it holds is refused, whichever
//     trailer field it is;
//   - a file of 5,000 segments' worth of text, or one field of 150,000
//     characters, is answered in well under a second.

import fc from "fast-check";
import { readX12 } from "@/lib/edi/x12";
import { readAcknowledgment } from "@/lib/edi/acknowledgment855";
import { readFunctionalAck } from "@/lib/edi/functionalAck997";
import { NASTY_TOKENS, anyString } from "./support";

const SEED = [
  "ISA*00*          *00*          *01*123456789      *ZZ*HOLTHOME       *261130*0915*U*00401*000000777*0*T*>",
  "GS*PR*123456789*HOLTHOME*20261130*0915*777*X*004010",
  "ST*855*0001",
  "BAK*00*AC*PO-261128-001*20261128****SO-55012*20261130",
  "DTM*068*20261210",
  "PO1*1*2*EA*1250**VP*SOFA-88",
  "ACK*IA*2*EA*068*20261210",
  "PO1*2*6*EA*18.5**VP*PIL-20",
  "ACK*IB*4*EA*068*20261220",
  "CTT*2",
  "SE*9*0001",
  "ST*997*0002",
  "AK1*PO*42",
  "AK9*A*1*1*1",
  "SE*4*0002",
  "GE*2*777",
  "IEA*1*000000777",
];
const seedText = SEED.map((s) => `${s}~`).join("");

const HOSTILE_FIELDS = [
  ...NASTY_TOKENS,
  "1e999",
  "-1e999",
  "99999999999999999999999999",
  "20261331",
  "00000000",
  "*",
  "~",
  "ISA",
  "SE",
  "IEA",
];

/** The seed with some segments deleted, duplicated, swapped or with a field replaced. */
const mutated = fc
  .array(
    fc.record({
      at: fc.nat(SEED.length - 1),
      op: fc.constantFrom("delete", "duplicate", "swap", "field", "cut"),
      field: fc.nat(10),
      value: fc.oneof(fc.constantFrom(...HOSTILE_FIELDS), anyString(12)),
    }),
    { maxLength: 6 },
  )
  .map((edits) => {
    const segments = [...SEED];
    let cutAt: number | null = null;
    for (const edit of edits) {
      const at = Math.min(edit.at, segments.length - 1);
      if (segments.length === 0) break;
      if (edit.op === "delete") segments.splice(at, 1);
      else if (edit.op === "duplicate") segments.splice(at, 0, segments[at]);
      else if (edit.op === "swap" && at + 1 < segments.length) {
        [segments[at], segments[at + 1]] = [segments[at + 1], segments[at]];
      } else if (edit.op === "field") {
        const fields = segments[at].split("*");
        fields[Math.min(edit.field, fields.length - 1)] = edit.value;
        segments[at] = fields.join("*");
      } else if (edit.op === "cut") cutAt = edit.field * 37;
    }
    const text = segments.map((s) => `${s}~`).join("");
    return cutAt === null ? text : text.slice(0, cutAt);
  });

const HOSTILE_NUMERALS = [
  "1e999",
  "-1e999",
  "Infinity",
  "-Infinity",
  "NaN",
  "9".repeat(400),
  "12.3456789012345",
  "1.5e3",
  "0x1F",
  "-0",
  "",
  "20261331",
  "20260229",
  "00000000",
  "99999999",
];

/** The acknowledgment's own lines (BAK to CTT): the envelope around them is left alone. */
const BODY = { first: 3, last: 9 };

/** The seed with one to five fields of the acknowledgment's lines replaced by hostile numerals. */
const numeralsChanged = fc
  .array(
    fc.record({
      at: fc.integer({ min: BODY.first, max: BODY.last }),
      field: fc.integer({ min: 1, max: 9 }),
      value: fc.constantFrom(...HOSTILE_NUMERALS),
    }),
    { minLength: 1, maxLength: 5 },
  )
  .map((edits) => {
    const segments = [...SEED];
    for (const edit of edits) {
      const fields = segments[edit.at].split("*");
      if (edit.field < fields.length) fields[edit.field] = edit.value;
      segments[edit.at] = fields.join("*");
    }
    return segments.map((s) => `${s}~`).join("");
  });

/** Each count and control number a trailer carries: its segment, its field, and how it is compared. */
const TRAILER_FIELDS = [
  { at: 10, field: 1, numeric: true }, // SE01 of the 855
  { at: 10, field: 2, numeric: false }, // SE02
  { at: 14, field: 1, numeric: true }, // SE01 of the 997
  { at: 14, field: 2, numeric: false },
  { at: 15, field: 1, numeric: true }, // GE01
  { at: 15, field: 2, numeric: false }, // GE02
  { at: 16, field: 1, numeric: true }, // IEA01
  { at: 16, field: 2, numeric: true }, // IEA02
] as const;

/** The seed with exactly one trailer field replaced by a value that differs from it. */
const trailerChanged = fc
  .record({
    which: fc.constantFrom(...TRAILER_FIELDS),
    value: fc.oneof(
      fc.nat(99_999).map(String),
      fc.constantFrom("", "NaN", "-1", "1e3", "0001x", "abc", "999999999999"),
    ),
  })
  .filter(({ which, value }) => {
    const original = SEED[which.at].split("*")[which.field];
    return which.numeric
      ? Number.parseInt(value, 10) !== Number.parseInt(original, 10)
      : value.trim() !== original;
  })
  .map(({ which, value }) => {
    const segments = [...SEED];
    const fields = segments[which.at].split("*");
    fields[which.field] = value;
    segments[which.at] = fields.join("*");
    return segments.map((s) => `${s}~`).join("");
  });

/** Every number and date an acknowledgment carries, for the finite and real-day checks. */
function acknowledgmentFacts(text: string): {
  numbers: (number | null)[];
  days: (string | null)[];
} {
  const numbers: (number | null)[] = [];
  const days: (string | null)[] = [];
  const read = readX12(text);
  if (!read.ok) return { numbers, days };
  for (const group of read.interchange.groups) {
    for (const transaction of group.transactions) {
      const ack = readAcknowledgment(transaction);
      if (ack.ok) {
        const a = ack.acknowledgment;
        days.push(a.acknowledgedOn, a.shipDate, a.deliveryDate);
        for (const line of a.lines) {
          numbers.push(line.quantity, line.unitPrice);
          for (const status of line.statuses) {
            numbers.push(status.quantity);
            days.push(status.date);
          }
        }
      }
      const receipt = readFunctionalAck(transaction);
      if (receipt.ok) numbers.push(receipt.receipt.groupControlNumber);
    }
  }
  return { numbers, days };
}

const isRealDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
};

describe("the EDI readers (lib/edi)", () => {
  it("read the unmutated seed: two documents, an acknowledgment and a receipt", () => {
    const read = readX12(seedText);
    if (!read.ok) throw new Error(read.problems.join(" "));
    const [ack, receipt] = read.interchange.groups[0].transactions;
    expect(readAcknowledgment(ack).ok).toBe(true);
    expect(readFunctionalAck(receipt).ok).toBe(true);
    expect(acknowledgmentFacts(seedText).numbers.length).toBeGreaterThan(4);
  });

  it("never throw, and answer a file or a reason in words", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          mutated,
          anyString(400),
          mutated.map((t) => `\n\r${t}\r\n`),
        ),
        (text) => {
          const read = readX12(text);
          if (read.ok) {
            expect(read.interchange.groups.length).toBeGreaterThanOrEqual(0);
          } else {
            expect(read.problems.length).toBeGreaterThan(0);
            for (const problem of read.problems) expect(problem.trim().length).toBeGreaterThan(10);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it("return only finite numbers and real calendar days", () => {
    fc.assert(
      fc.property(fc.oneof(numeralsChanged, mutated), (text) => {
        const { numbers, days } = acknowledgmentFacts(text);
        for (const n of numbers) if (n !== null) expect(Number.isFinite(n)).toBe(true);
        for (const day of days) if (day !== null) expect(isRealDay(day)).toBe(true);
      }),
      { numRuns: 400 },
    );
  });

  it("still read the file when only its lines' values are hostile, so those values are reached", () => {
    fc.assert(
      fc.property(numeralsChanged, (text) => {
        expect(readX12(text).ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("refuse a file when any one trailer count or number disagrees with what it holds", () => {
    fc.assert(
      fc.property(trailerChanged, (text) => {
        const read = readX12(text);
        expect(read.ok).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("answer a very long file, and a very long field, in well under a second", () => {
    const body = "PO1*1*2*EA*1250**VP*SOFA-88~".repeat(4990);
    const long = `${SEED[0]}~${SEED[1]}~ST*855*0001~BAK*00*AC*PO-1*20261128~${body}SE*4992*0001~GE*1*777~IEA*1*000000777~`;
    const field = `${SEED[0]}~${SEED[1]}~ST*855*0001~BAK*00*AC*${"9".repeat(150_000)}*20261128~SE*3*0001~GE*1*777~IEA*1*000000777~`;
    for (const text of [long, field, " ".repeat(190_000) + seedText]) {
      const start = process.hrtime.bigint();
      const read = readX12(text);
      if (read.ok) {
        for (const group of read.interchange.groups) {
          for (const transaction of group.transactions) readAcknowledgment(transaction);
        }
      }
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      expect(ms).toBeLessThan(1000);
    }
  });
});

// /app/src/lib/edi/functionalAck997.ts
//
// The X12 997, the receipt each side sends for every file it reads: "your
// group number N arrived and could be read". It says nothing about whether the
// order was taken (that is the 855); it closes the loop on the file itself, so
// a file that never arrived is noticed. Pure.
//
//   AK1   which group it answers: its kind (PO, PR) and its number
//   AK2   one document in it, by kind and number, then
//   AK5   that document's result: A accepted, E accepted with errors, R rejected
//   AK9   the group's result, and how many documents it held, were received,
//         and were accepted

import { ediReceiptWords } from "@/lib/edi/ediShared";
import { field, type X12Group, type X12Segment, type X12Transaction } from "@/lib/edi/x12";

/** The body of a 997 accepting a group Holt has read in full. */
export function functionalAck(group: X12Group): X12Segment[] {
  const count = String(group.transactions.length);
  const segments: X12Segment[] = [["AK1", group.functionalId, group.controlNumber]];
  for (const transaction of group.transactions) {
    segments.push(["AK2", transaction.set, transaction.controlNumber], ["AK5", "A"]);
  }
  segments.push(["AK9", "A", count, count, count]);
  return segments;
}

export interface FunctionalAckResult {
  /** The kind of group it answers: "PO" for our purchase orders. */
  functionalId: string;
  /** The number of OUR group it answers. */
  groupControlNumber: number;
  /** AK901. */
  code: string;
  /** In words. */
  result: string;
  /** Their system took the file (A or E). */
  accepted: boolean;
}

export type FunctionalAckRead =
  { ok: true; receipt: FunctionalAckResult } | { ok: false; problems: string[] };

/** Read one 997. */
export function readFunctionalAck(transaction: X12Transaction): FunctionalAckRead {
  if (transaction.set !== "997") {
    return { ok: false, problems: [`This is document ${transaction.set}, not a receipt (997).`] };
  }
  const ak1 = transaction.segments.find((s) => s[0] === "AK1");
  const ak9 = transaction.segments.find((s) => s[0] === "AK9");
  if (!ak1 || !ak9) {
    return {
      ok: false,
      problems: ["The receipt doesn't say which file it answers, or how it fared."],
    };
  }
  const groupControlNumber = Number.parseInt(field(ak1, 2), 10);
  if (!/^\d{1,9}$/.test(field(ak1, 2)) || !Number.isSafeInteger(groupControlNumber)) {
    return {
      ok: false,
      problems: ["The receipt doesn't carry the number of the file it answers."],
    };
  }
  const code = field(ak9, 1);
  return {
    ok: true,
    receipt: {
      functionalId: field(ak1, 1),
      groupControlNumber,
      code,
      result: ediReceiptWords(code),
      accepted: code === "A" || code === "E",
    },
  };
}

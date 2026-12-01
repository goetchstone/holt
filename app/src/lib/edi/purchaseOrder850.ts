// /app/src/lib/edi/purchaseOrder850.ts
//
// A purchase order as an X12 850: the same order the PO's PDF prints
// (lib/purchasing/purchaseOrderDocument.ts), in the form a vendor's system
// reads. Pure: an order in, segments out (lib/edi/x12.ts writes the file).
//
// What goes in is the common core every 850 guide asks for:
//
//   BEG   the order: original (00), stand-alone (SA) or drop ship (DS), our
//         PO number, the date it was written
//   DTM   when we ask for delivery (002), when one is set
//   N9    our notes, as free text (L1 / MSG)
//   N1    who is buying (BY), with our account number at the vendor as the id
//         the seller assigned (91); where it ships (ST), with N3 and N4
//   PO1   each line: quantity, unit, our cost, the vendor's part number (VP)
//         and ours (BP); PID its description
//   CTT   how many lines
//
// A vendor's own guide may ask for more, or for other codes: that is that
// vendor's profile to add when one is known (docs/domains/edi.md).

import { x12Number, x12Text, type X12Segment } from "@/lib/edi/x12";

export interface Edi850Line {
  /** The number the vendor knows the item by. */
  partNo: string;
  /** The catalog's own number for it, when it has one. */
  ourNumber: string | null;
  description: string;
  quantity: number;
  /** What we expect to pay each; null when the writer may not see cost. */
  unitCost: number | null;
}

export interface Edi850Order {
  poNumber: string;
  /** CCYYMMDD, in the store's own calendar. */
  orderDate: string;
  /** CCYYMMDD, or null when no date is asked for. */
  expectedDelivery: string | null;
  /** The vendor delivers to the customer, not to a store (GAP-20). */
  dropShip: boolean;
  buyer: { name: string; accountNumber: string | null };
  shipTo: {
    name: string;
    street: string[];
    city: string | null;
    state: string | null;
    zip: string | null;
  } | null;
  notes: string | null;
  lines: Edi850Line[];
}

/** The longest note text one MSG segment carries. */
const MSG_MAX = 264;
/** Notes past this are the PDF's to carry: a vendor's system reads a few lines, not a letter. */
const MAX_NOTE_SEGMENTS = 4;

function noteSegments(notes: string | null): X12Segment[] {
  const text = x12Text(notes, MSG_MAX * MAX_NOTE_SEGMENTS);
  if (!text) return [];
  const segments: X12Segment[] = [["N9", "L1", "NOTES"]];
  for (let at = 0; at < text.length; at += MSG_MAX) {
    segments.push(["MSG", text.slice(at, at + MSG_MAX).trim()]);
  }
  return segments;
}

function shipToSegments(shipTo: NonNullable<Edi850Order["shipTo"]>): X12Segment[] {
  const segments: X12Segment[] = [["N1", "ST", x12Text(shipTo.name, 60)]];
  const street = shipTo.street.map((line) => x12Text(line, 55)).filter(Boolean);
  if (street.length > 0) segments.push(["N3", street[0], street[1] ?? ""]);
  const city = x12Text(shipTo.city, 30);
  const state = x12Text(shipTo.state, 2).toUpperCase();
  const zip = x12Text(shipTo.zip, 15);
  if (city || state || zip) segments.push(["N4", city, state, zip]);
  return segments;
}

/** The body of an 850 for one purchase order: everything between ST and SE. */
export function purchaseOrder850(order: Edi850Order): X12Segment[] {
  const segments: X12Segment[] = [
    ["BEG", "00", order.dropShip ? "DS" : "SA", x12Text(order.poNumber, 22), "", order.orderDate],
  ];
  if (order.expectedDelivery) segments.push(["DTM", "002", order.expectedDelivery]);
  segments.push(...noteSegments(order.notes));

  const account = x12Text(order.buyer.accountNumber, 80);
  segments.push(
    account
      ? ["N1", "BY", x12Text(order.buyer.name, 60), "91", account]
      : ["N1", "BY", x12Text(order.buyer.name, 60)],
  );
  if (order.shipTo) segments.push(...shipToSegments(order.shipTo));

  order.lines.forEach((line, index) => {
    const ids = ["VP", x12Text(line.partNo, 48)];
    const ours = x12Text(line.ourNumber, 48);
    if (ours && ours !== ids[1]) ids.push("BP", ours);
    segments.push([
      "PO1",
      String(index + 1),
      x12Number(line.quantity, 4),
      "EA",
      line.unitCost === null ? "" : x12Number(line.unitCost, 4),
      "",
      ...ids,
    ]);
    const description = x12Text(line.description, 80);
    if (description) segments.push(["PID", "F", "", "", "", description]);
  });
  segments.push(["CTT", String(order.lines.length)]);
  return segments;
}

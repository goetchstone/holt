// /app/__tests__/ediPurchasingDocuments.test.ts
//
// The three purchasing documents Holt writes and reads as X12: a purchase
// order (850, lib/edi/purchaseOrder850.ts), a vendor's acknowledgment of one
// (855, lib/edi/acknowledgment855.ts), and the receipt for a file (997,
// lib/edi/functionalAck997.ts). Expected segments are written by hand from the
// documents' layouts.

import { purchaseOrder850, type Edi850Order } from "@/lib/edi/purchaseOrder850";
import { acknowledgmentSays, isoDay, readAcknowledgment } from "@/lib/edi/acknowledgment855";
import { functionalAck, readFunctionalAck } from "@/lib/edi/functionalAck997";
import { readX12, writeX12, type X12Segment, type X12Transaction } from "@/lib/edi/x12";

const text = (segments: X12Segment[]) =>
  segments.map((s) => {
    const fields = [...s];
    while (fields.length > 1 && fields.at(-1) === "") fields.pop();
    return fields.join("*");
  });

const ORDER: Edi850Order = {
  poNumber: "PO-261128-001",
  orderDate: "20261128",
  expectedDelivery: "20261219",
  dropShip: false,
  buyer: { name: "Holt Home & Rug Co.", accountNumber: "HH-4471" },
  shipTo: {
    name: "Wintergreen Harbor Showroom",
    street: ["12 Harbor Road", ""],
    city: "Wintergreen",
    state: "ct",
    zip: "06001",
  },
  notes: "Call before delivery.",
  lines: [
    {
      partNo: "SOFA-88",
      ourNumber: "HH-1001",
      description: "Camden sofa, 88 in.",
      quantity: 2,
      unitCost: 1250,
    },
    {
      partNo: "PIL-20",
      ourNumber: "PIL-20",
      description: "Feather pillow",
      quantity: 6,
      unitCost: 18.5,
    },
  ],
};

describe("a purchase order as an 850", () => {
  it("says what the PDF says, in the order the document lays out", () => {
    expect(text(purchaseOrder850(ORDER))).toEqual([
      "BEG*00*SA*PO-261128-001**20261128",
      "DTM*002*20261219",
      "N9*L1*NOTES",
      "MSG*Call before delivery.",
      // Our account at the vendor is the id the seller assigned us (91).
      "N1*BY*Holt Home & Rug Co.*91*HH-4471",
      "N1*ST*Wintergreen Harbor Showroom",
      "N3*12 Harbor Road",
      "N4*Wintergreen*CT*06001",
      // The vendor's number first (VP); ours beside it (BP) only when it differs.
      "PO1*1*2*EA*1250**VP*SOFA-88*BP*HH-1001",
      "PID*F****Camden sofa, 88 in.",
      "PO1*2*6*EA*18.5**VP*PIL-20",
      "PID*F****Feather pillow",
      "CTT*2",
    ]);
  });

  it("leaves prices off for a writer who may not see cost", () => {
    const noCost = purchaseOrder850({
      ...ORDER,
      lines: ORDER.lines.map((line) => ({ ...line, unitCost: null })),
    });
    expect(text(noCost).filter((s) => s.startsWith("PO1"))).toEqual([
      "PO1*1*2*EA***VP*SOFA-88*BP*HH-1001",
      "PO1*2*6*EA***VP*PIL-20",
    ]);
  });

  it("marks a drop ship, and leaves out what the order doesn't have", () => {
    const bare = purchaseOrder850({
      ...ORDER,
      dropShip: true,
      expectedDelivery: null,
      notes: "   ",
      buyer: { name: "Holt Home & Rug Co.", accountNumber: null },
      shipTo: null,
      lines: [ORDER.lines[0]],
    });
    expect(text(bare)).toEqual([
      "BEG*00*DS*PO-261128-001**20261128",
      "N1*BY*Holt Home & Rug Co.",
      "PO1*1*2*EA*1250**VP*SOFA-88*BP*HH-1001",
      "PID*F****Camden sofa, 88 in.",
      "CTT*1",
    ]);
  });

  it("cuts long notes into message lines a vendor's system can take, and stops", () => {
    const long = purchaseOrder850({ ...ORDER, notes: "word ".repeat(400) });
    const messages = text(long).filter((s) => s.startsWith("MSG*"));
    expect(messages).toHaveLength(4);
    for (const message of messages) expect(message.length).toBeLessThanOrEqual(4 + 264);
  });

  it("writes into a file that reads back as one 850", () => {
    const file = writeX12({
      sender: { qualifier: "ZZ", id: "HOLTHOME" },
      receiver: { qualifier: "01", id: "123456789" },
      controlNumber: 42,
      test: true,
      date: "20261128",
      time: "1405",
      functionalId: "PO",
      transactions: [{ set: "850", segments: purchaseOrder850(ORDER) }],
    });
    // ST + 13 + SE.
    expect(file).toContain("~CTT*2~SE*15*0001~GE*1*42~IEA*1*000000042~");
    const read = readX12(file);
    if (!read.ok) throw new Error(read.problems.join(" "));
    expect(read.interchange.groups[0].transactions[0].segments).toHaveLength(13);
  });
});

/** An 855 as a vendor would send it, by its body's lines. */
const ack = (lines: string[]): X12Transaction => ({
  set: "855",
  controlNumber: "0001",
  segments: lines.map((line) => line.split("*")),
});

const WITH_CHANGES = ack([
  "BAK*00*AC*PO-261128-001*20261128****SO-55012*20261130",
  "DTM*068*20261210",
  "N1*VN*Northfield Upholstery",
  "PO1*1*2*EA*1250**VP*SOFA-88",
  "ACK*IA*2*EA*068*20261210",
  "PO1*2*6*EA*18.5**VP*PIL-20",
  "ACK*IB*4*EA*068*20261220",
  "ACK*IA*2*EA*068*20261210",
  "CTT*2",
]);

describe("a vendor's acknowledgment, the 855", () => {
  it("reads which order it answers, their own number, the dates and each line", () => {
    const read = readAcknowledgment(WITH_CHANGES);
    if (!read.ok) throw new Error(read.problems.join(" "));
    expect(read.acknowledgment).toEqual({
      poNumber: "PO-261128-001",
      type: "AC",
      rejected: false,
      vendorOrderNumber: "SO-55012",
      acknowledgedOn: "2026-11-30",
      shipDate: "2026-12-10",
      deliveryDate: null,
      lines: [
        {
          lineNumber: "1",
          partNo: "SOFA-88",
          quantity: 2,
          unitPrice: 1250,
          statuses: [
            { code: "IA", meaning: "accepted", quantity: 2, date: "2026-12-10", dateIs: "ships" },
          ],
        },
        {
          lineNumber: "2",
          partNo: "PIL-20",
          quantity: 6,
          unitPrice: 18.5,
          statuses: [
            {
              code: "IB",
              meaning: "backordered",
              quantity: 4,
              date: "2026-12-20",
              dateIs: "ships",
            },
            { code: "IA", meaning: "accepted", quantity: 2, date: "2026-12-10", dateIs: "ships" },
          ],
        },
      ],
    });
  });

  it("says it in a buyer's words: what was accepted as sent is counted, the rest is listed", () => {
    const read = readAcknowledgment(WITH_CHANGES);
    if (!read.ok) throw new Error("unreadable");
    expect(acknowledgmentSays(read.acknowledgment)).toEqual([
      "Accepted as their order SO-55012.",
      "Ships 2026-12-10.",
      "1 of 2 lines accepted as sent.",
      "Line 2 (PIL-20): backordered 4, ships 2026-12-20",
    ]);
  });

  it("takes their order number from a REF VN when the BAK carries none, and dates from the lines", () => {
    const read = readAcknowledgment(
      ack([
        "BAK*00*AD*PO-9*20261128",
        "REF*VN*77120",
        "PO1*1*2*EA*10**VP*A",
        "ACK*IA*2*EA*067*20261215",
        "PO1*2*1*EA*10**VP*B",
        "ACK*DR*1*EA*067*20270104",
      ]),
    );
    if (!read.ok) throw new Error("unreadable");
    expect(read.acknowledgment.vendorOrderNumber).toBe("77120");
    expect(read.acknowledgment.acknowledgedOn).toBeNull();
    // No date for the whole order: it has all arrived when its last line has.
    expect(read.acknowledgment.deliveryDate).toBe("2027-01-04");
    expect(read.acknowledgment.shipDate).toBeNull();
    expect(acknowledgmentSays(read.acknowledgment)).toEqual([
      "Accepted as their order 77120.",
      "Arrives 2027-01-04.",
      "1 of 2 lines accepted as sent.",
      "Line 2 (B): accepted, date changed 1, arrives 2027-01-04",
    ]);
  });

  it("says a rejection is one, and accepts nothing for it", () => {
    const read = readAcknowledgment(ack(["BAK*00*RJ*PO-9*20261128"]));
    if (!read.ok) throw new Error("unreadable");
    expect(read.acknowledgment.rejected).toBe(true);
    expect(acknowledgmentSays(read.acknowledgment)).toEqual(["The vendor REJECTED this order."]);
  });

  it("says all lines were accepted when they were, and no number when none was given", () => {
    const read = readAcknowledgment(
      ack(["BAK*00*AD*PO-9*20261128", "PO1*1*2*EA*10**VP*A", "ACK*IA*2*EA"]),
    );
    if (!read.ok) throw new Error("unreadable");
    expect(acknowledgmentSays(read.acknowledgment)).toEqual([
      "Accepted. They gave no order number of their own.",
      "All 1 lines accepted as sent.",
    ]);
  });

  it("never reads a number or a date that isn't one", () => {
    const read = readAcknowledgment(
      ack([
        "BAK*00*AC*PO-9*20261128****SO-1*20261331",
        "DTM*068*2026121",
        "PO1*1*1e999*EA*Infinity**VP*A",
        "ACK*IQ*NaN*EA*068*00000000",
        "ACK*ZZ*3*EA",
      ]),
    );
    if (!read.ok) throw new Error("unreadable");
    const { acknowledgment } = read;
    expect(acknowledgment.acknowledgedOn).toBeNull();
    expect(acknowledgment.shipDate).toBeNull();
    expect(acknowledgment.lines[0].quantity).toBeNull();
    expect(acknowledgment.lines[0].unitPrice).toBeNull();
    expect(acknowledgment.lines[0].statuses).toEqual([
      {
        code: "IQ",
        meaning: "accepted, quantity changed",
        quantity: null,
        date: null,
        dateIs: "ships",
      },
      // A code Holt has no words for is shown as it is, not dropped.
      { code: "ZZ", meaning: "status ZZ", quantity: 3, date: null, dateIs: null },
    ]);
    expect(isoDay("20260229")).toBeNull();
    expect(isoDay("20240229")).toBe("2024-02-29");
  });

  it("refuses a document that names no order, or isn't an acknowledgment", () => {
    expect(readAcknowledgment(ack(["CTT*0"]))).toEqual({
      ok: false,
      problems: ["The acknowledgment has no BAK line, so it names no order."],
    });
    expect(readAcknowledgment(ack(["BAK*00*AD"]))).toEqual({
      ok: false,
      problems: ["The acknowledgment doesn't say which purchase order it answers."],
    });
    expect(readAcknowledgment({ ...WITH_CHANGES, set: "810" })).toEqual({
      ok: false,
      problems: ["This is document 810, not an acknowledgment (855)."],
    });
  });
});

describe("the receipt for a file, the 997", () => {
  const group = {
    functionalId: "PR",
    senderCode: "123456789",
    receiverCode: "HOLTHOME",
    controlNumber: "777",
    version: "004010",
    transactions: [WITH_CHANGES, { ...WITH_CHANGES, controlNumber: "0002" }],
  };

  it("answers a group Holt has read: each document accepted, and the group", () => {
    expect(text(functionalAck(group))).toEqual([
      "AK1*PR*777",
      "AK2*855*0001",
      "AK5*A",
      "AK2*855*0002",
      "AK5*A",
      "AK9*A*2*2*2",
    ]);
  });

  it("reads a vendor's receipt for our file: which file, and how it fared", () => {
    const receipt = (lines: string[]) =>
      readFunctionalAck({
        set: "997",
        controlNumber: "0001",
        segments: lines.map((l) => l.split("*")),
      });
    expect(receipt(["AK1*PO*42", "AK2*850*0001", "AK5*A", "AK9*A*1*1*1"])).toEqual({
      ok: true,
      receipt: {
        functionalId: "PO",
        groupControlNumber: 42,
        code: "A",
        result: "read with no errors",
        accepted: true,
      },
    });
    const refused = receipt(["AK1*PO*000000042", "AK9*R*1*1*0"]);
    expect(refused.ok && refused.receipt).toMatchObject({
      groupControlNumber: 42,
      code: "R",
      result: "refused",
      accepted: false,
    });
    const odd = receipt(["AK1*PO*42", "AK9*Q*1*1*1"]);
    expect(odd.ok && odd.receipt.result).toBe("answered with code Q");
  });

  it("refuses a receipt that doesn't say which file it answers", () => {
    const read = (lines: string[]) =>
      readFunctionalAck({
        set: "997",
        controlNumber: "0001",
        segments: lines.map((l) => l.split("*")),
      });
    expect(read(["AK9*A*1*1*1"]).ok).toBe(false);
    expect(read(["AK1*PO*forty-two", "AK9*A*1*1*1"])).toEqual({
      ok: false,
      problems: ["The receipt doesn't carry the number of the file it answers."],
    });
    expect(readFunctionalAck(WITH_CHANGES).ok).toBe(false);
  });
});

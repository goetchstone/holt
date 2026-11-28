// /app/__tests__/ediX12.test.ts
//
// ANSI X12 read and written by Holt itself (lib/edi/x12.ts), and the identity a
// file is addressed with (lib/edi/ediShared.ts). The expected files here are
// written out by hand from the format's rules, not produced by the writer, so a
// writer that drifts from the format fails against them.

import { parseEdiId, parseEdiIdentity } from "@/lib/edi/ediShared";
import { readX12, writeX12, x12Lines, x12Number, x12Text } from "@/lib/edi/x12";

const STORE = { qualifier: "ZZ", id: "HOLTHOME" };
const VENDOR = { qualifier: "01", id: "123456789" };

/** A file as its segments, joined the way a vendor's system writes them. */
const file = (segments: string[], end = "~") => segments.map((s) => s + end).join("");

// A header is fixed-width: 105 characters, then the terminator.
const ISA_FROM_VENDOR =
  "ISA*00*          *00*          *01*123456789      *ZZ*HOLTHOME       *261130*0915*U*00401*000000777*0*T*>";

const ACKNOWLEDGMENT = [
  ISA_FROM_VENDOR,
  "GS*PR*123456789*HOLTHOME*20261130*0915*777*X*004010",
  "ST*855*0001",
  "BAK*00*AC*PO-261128-001*20261128****SO-55012*20261130",
  "PO1*1*2*EA*1250**VP*SOFA-88",
  "ACK*IA*2*EA*068*20261210",
  "CTT*1",
  "SE*6*0001",
  "GE*1*777",
  "IEA*1*000000777",
];

describe("writing an X12 file", () => {
  const written = writeX12({
    sender: STORE,
    receiver: VENDOR,
    controlNumber: 42,
    test: true,
    date: "20261128",
    time: "1405",
    functionalId: "PO",
    transactions: [
      {
        set: "850",
        segments: [
          ["BEG", "00", "SA", "PO-1", "", "20261128"],
          ["CTT", "0", "", ""],
        ],
      },
    ],
  });

  it("writes the header fixed-width, the envelopes with their counts, and no line breaks", () => {
    expect(written).toBe(
      file([
        "ISA*00*          *00*          *ZZ*HOLTHOME       *01*123456789      *261128*1405*U*00401*000000042*0*T*>",
        "GS*PO*HOLTHOME*123456789*20261128*1405*42*X*004010",
        "ST*850*0001",
        // An empty field inside a segment keeps its place; empty ones at the end are left off.
        "BEG*00*SA*PO-1**20261128",
        "CTT*0",
        "SE*4*0001",
        "GE*1*42",
        "IEA*1*000000042",
      ]),
    );
    // The terminator is the 106th character, where every reader looks for it.
    expect(written.indexOf("~")).toBe(105);
  });

  it("marks a live file P, and numbers each document in the group", () => {
    const two = writeX12({
      sender: STORE,
      receiver: VENDOR,
      controlNumber: 7,
      test: false,
      date: "20261128",
      time: "0900",
      functionalId: "FA",
      transactions: [
        { set: "997", segments: [["AK1", "PR", "777"]] },
        { set: "997", segments: [["AK1", "PR", "778"]] },
      ],
    });
    expect(two).toContain("*0*P*>~");
    expect(two).toContain(
      "ST*997*0001~AK1*PR*777~SE*3*0001~ST*997*0002~AK1*PR*778~SE*3*0002~GE*2*7~",
    );
  });

  it("never lets a field split the file, whatever built the segment", () => {
    const text = writeX12({
      sender: STORE,
      receiver: VENDOR,
      controlNumber: 1,
      test: true,
      date: "20261128",
      time: "0900",
      functionalId: "PO",
      transactions: [{ set: "850", segments: [["MSG", "ship*now~or>never"]] }],
    });
    expect(text).toContain("MSG*ship now or never~");
    expect(readX12(text).ok).toBe(true);
  });

  it("refuses what a caller must never pass", () => {
    const base = {
      sender: STORE,
      receiver: VENDOR,
      controlNumber: 1,
      test: true,
      date: "20261128",
      time: "0900",
      functionalId: "PO",
      transactions: [],
    };
    expect(() => writeX12({ ...base, controlNumber: 0 })).toThrow("control number");
    expect(() => writeX12({ ...base, controlNumber: 1_000_000_000 })).toThrow("control number");
    expect(() => writeX12({ ...base, receiver: { qualifier: "01", id: "" } })).toThrow("identity");
    expect(() =>
      writeX12({ ...base, receiver: { qualifier: "01", id: "1234567890123456" } }),
    ).toThrow("identity");
    expect(() => writeX12({ ...base, date: "261128" })).toThrow("date");
  });

  it("reads back what it wrote", () => {
    const read = readX12(written);
    expect(read).toEqual({
      ok: true,
      interchange: {
        sender: STORE,
        receiver: VENDOR,
        controlNumber: 42,
        test: true,
        groups: [
          {
            functionalId: "PO",
            senderCode: "HOLTHOME",
            receiverCode: "123456789",
            controlNumber: "42",
            version: "004010",
            transactions: [
              {
                set: "850",
                controlNumber: "0001",
                segments: [
                  ["BEG", "00", "SA", "PO-1", "", "20261128"],
                  ["CTT", "0"],
                ],
              },
            ],
          },
        ],
      },
    });
  });
});

describe("reading a vendor's X12 file", () => {
  it("reads the sender, the receiver, the number and the documents", () => {
    const read = readX12(file(ACKNOWLEDGMENT));
    if (!read.ok) throw new Error(read.problems.join(" "));
    expect(read.interchange.sender).toEqual(VENDOR);
    expect(read.interchange.receiver).toEqual(STORE);
    expect(read.interchange.controlNumber).toBe(777);
    expect(read.interchange.test).toBe(true);
    expect(read.interchange.groups).toHaveLength(1);
    const [transaction] = read.interchange.groups[0].transactions;
    expect(transaction.set).toBe("855");
    expect(transaction.segments.map((s) => s[0])).toEqual(["BAK", "PO1", "ACK", "CTT"]);
  });

  it("takes the separators from the file's own header, with or without line breaks", () => {
    const expected = readX12(file(ACKNOWLEDGMENT));
    // A line break after each segment.
    expect(readX12(file(ACKNOWLEDGMENT, "~\r\n"))).toEqual(expected);
    // A line break AS the terminator.
    expect(readX12(file(ACKNOWLEDGMENT, "\n"))).toEqual(expected);
    // Another field separator altogether.
    const piped = ACKNOWLEDGMENT.map((s) => s.replaceAll("*", "|"));
    expect(readX12(file(piped))).toEqual(expected);
    // A byte-order mark and blank lines before the header.
    expect(readX12(`${String.fromCodePoint(0xfeff)}\n\n${file(ACKNOWLEDGMENT)}`)).toEqual(expected);
  });

  it("says in plain words why a file is not X12", () => {
    const problem = (text: string) => {
      const read = readX12(text);
      return read.ok ? null : read.problems;
    };
    expect(problem("PO number,Qty\nPO-1,2\n")).toEqual([
      "The file doesn't start with ISA, so it isn't an X12 EDI file.",
    ]);
    expect(problem("ISA*00*")).toEqual(["The file's ISA header is cut short."]);
    expect(problem("")).toEqual(["The file doesn't start with ISA, so it isn't an X12 EDI file."]);
    expect(problem("x".repeat(200_001))?.[0]).toMatch(/larger than one EDI exchange/);
  });

  it("refuses a file whose counts don't add up: it was cut or changed on the way", () => {
    const changed = (from: string, to: string) => {
      const read = readX12(file(ACKNOWLEDGMENT.map((s) => (s === from ? to : s))));
      return read.ok ? null : read.problems;
    };
    expect(changed("SE*6*0001", "SE*9*0001")).toEqual([
      "Document 855 number 0001 says it has 9 segments and has 6: part of it is missing or was changed.",
    ]);
    expect(changed("SE*6*0001", "SE*6*0002")).toEqual([
      "Document 855 starts as number 0001 and ends as 0002.",
    ]);
    expect(changed("GE*1*777", "GE*2*777")).toEqual([
      "Group 777 says it holds 2 documents and holds 1.",
    ]);
    expect(changed("IEA*1*000000777", "IEA*1*000000778")).toEqual([
      "The file's first and last lines carry different control numbers.",
    ]);
    // Cut before its end.
    const cut = readX12(file(ACKNOWLEDGMENT.slice(0, 5)));
    expect(cut.ok ? null : cut.problems).toEqual([
      "Document 855 number 0001 has no end (SE): the file is cut.",
    ]);
    const noTrailer = readX12(file(ACKNOWLEDGMENT.slice(0, -1)));
    expect(noTrailer.ok ? null : noTrailer.problems).toEqual([
      "The file has no end (IEA): it is cut.",
    ]);
  });

  it("reads one exchange at a time, and says so when a file holds two", () => {
    const two = readX12(file(ACKNOWLEDGMENT) + file(ACKNOWLEDGMENT));
    expect(two.ok ? null : two.problems).toEqual([
      "The file holds more than one exchange. Read them one at a time.",
    ]);
  });

  it("does not trust a header that doesn't say test or live, or carries no number", () => {
    const header = (change: (isa: string) => string) => {
      const read = readX12(file([change(ISA_FROM_VENDOR), ...ACKNOWLEDGMENT.slice(1)]));
      return read.ok ? null : read.problems;
    };
    expect(header((isa) => isa.replace("*0*T*>", "*0*X*>"))).toEqual([
      "The file's ISA header doesn't say whether it is a test file or a live one.",
    ]);
    expect(header((isa) => isa.replace("000000777", "ABCDEFGHI"))).toEqual([
      "The file's ISA header has no control number.",
    ]);
  });

  it("shows a file one segment to a line", () => {
    expect(x12Lines(file(ACKNOWLEDGMENT, "~\n"))).toEqual(ACKNOWLEDGMENT);
    expect(x12Lines("not a file")).toEqual([]);
  });
});

describe("text and numbers as fields", () => {
  it("keeps free text plain: no accents, no splitters, single spaces, cut to length", () => {
    expect(x12Text("  Café  Crème — 20”  ", 80)).toBe("Cafe Creme 20");
    expect(x12Text("A*B~C>D", 80)).toBe("A B C D");
    expect(x12Text("line one\nline two", 80)).toBe("line one line two");
    expect(x12Text("abcdefghij", 4)).toBe("abcd");
    expect(x12Text(null, 10)).toBe("");
  });

  it("writes a number with plain digits and no trailing zeros", () => {
    expect(x12Number(2, 4)).toBe("2");
    expect(x12Number(18.5, 4)).toBe("18.5");
    expect(x12Number(0.1 + 0.2, 4)).toBe("0.3");
    expect(x12Number(1250, 2)).toBe("1250");
    expect(x12Number(12.34567, 4)).toBe("12.3457");
    expect(() => x12Number(Number.POSITIVE_INFINITY, 2)).toThrow("finite");
    expect(() => x12Number(Number.NaN, 2)).toThrow("finite");
  });
});

describe("an EDI identity as entered", () => {
  it("is a kind of id and the id, upper-cased", () => {
    expect(parseEdiIdentity("ZZ", " holthome ")).toEqual({
      ok: true,
      identity: { qualifier: "ZZ", id: "HOLTHOME" },
    });
    expect(parseEdiIdentity("01", "123456789")).toEqual({
      ok: true,
      identity: { qualifier: "01", id: "123456789" },
    });
  });

  it("is both or neither", () => {
    expect(parseEdiIdentity(null, null)).toEqual({ ok: true, identity: null });
    expect(parseEdiIdentity("", "  ")).toEqual({ ok: true, identity: null });
    expect(parseEdiIdentity("ZZ", "")).toEqual({
      ok: false,
      error: "An EDI identity is both a kind of id and the id itself.",
    });
    expect(parseEdiIdentity(null, "HOLTHOME").ok).toBe(false);
  });

  it("refuses a kind that isn't on the list, and an id that could split a file", () => {
    expect(parseEdiIdentity("99", "HOLTHOME")).toEqual({
      ok: false,
      error: "Choose the kind of EDI id from the list.",
    });
    for (const id of ["HOLT*HOME", "HOLT~", "A>B", "1234567890123456", "-LEADING"]) {
      expect(parseEdiId(id).ok).toBe(false);
    }
    expect(parseEdiId(42).ok).toBe(false);
    expect(parseEdiId("HOLT-HOME.1_A B")).toEqual({ ok: true, id: "HOLT-HOME.1_A B" });
  });
});

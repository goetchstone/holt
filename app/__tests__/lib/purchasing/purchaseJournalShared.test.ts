// /app/__tests__/lib/purchasing/purchaseJournalShared.test.ts
//
// The purchase journal's arithmetic: an RL's number, the invoice a buyer
// enters, the journal lines one delivery books, and the vendor-bill rows they
// export as (docs/domains/purchasing.md "The purchase journal").

import {
  FREIGHT_SORT_ORDER,
  PAYABLE_SORT_ORDER,
  buildPurchaseJournal,
  parseDay,
  parseInvoiceMatch,
  parseRlNumber,
  rlNumber,
  vendorBillRows,
  type JournalReceipt,
  type PurchaseJournalInput,
} from "@/lib/purchasing/purchaseJournalShared";

const SOFAS = { name: "Upholstery", inventoryGlId: 11 };
const RUGS = { name: "Rugs", inventoryGlId: 12 };

function receipt(over: Partial<JournalReceipt>): JournalReceipt {
  return { label: "Sofa", quantity: 1, unitCost: 100, accountGroup: SOFAS, ...over };
}

function input(over: Partial<PurchaseJournalInput>): PurchaseJournalInput {
  return {
    isReturn: false,
    vendorName: "Harbor Upholstery",
    freight: 0,
    receipts: [receipt({})],
    payableGlId: 90,
    freightGlId: 80,
    ...over,
  };
}

describe("RL numbers", () => {
  it("are RL and the id, six digits at least", () => {
    expect(rlNumber(12)).toBe("RL000012");
    expect(rlNumber(1234567)).toBe("RL1234567");
  });

  it("read back however staff type them, and nothing else", () => {
    expect(parseRlNumber("RL000012")).toBe(12);
    expect(parseRlNumber(" rl 12 ")).toBe(12);
    expect(parseRlNumber("12")).toBe(12);
    expect(parseRlNumber("RL0")).toBeNull();
    expect(parseRlNumber("PO-261211-001")).toBeNull();
    expect(parseRlNumber("")).toBeNull();
  });
});

describe("the invoice a buyer enters", () => {
  it("takes a reference, a day and freight in cents", () => {
    const parsed = parseInvoiceMatch({
      invoiceReference: "  INV-4471 ",
      invoiceDate: "2026-12-09",
      freight: "48.50",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        invoiceReference: "INV-4471",
        invoiceDate: new Date(Date.UTC(2026, 11, 9)),
        freight: 48.5,
      },
    });
  });

  it("reads blank freight as none", () => {
    const parsed = parseInvoiceMatch({
      invoiceReference: "Paid by card",
      invoiceDate: "2026-12-09",
    });
    expect(parsed.ok && parsed.value.freight).toBe(0);
  });

  it.each([
    [{ invoiceDate: "2026-12-09" }, "invoice number"],
    [{ invoiceReference: "x".repeat(61), invoiceDate: "2026-12-09" }, "longer than 60"],
    [{ invoiceReference: "A1", invoiceDate: "2026-02-30" }, "date"],
    [{ invoiceReference: "A1", invoiceDate: "12/09/2026" }, "date"],
    [{ invoiceReference: "A1", invoiceDate: "2026-12-09", freight: -1 }, "Freight"],
    [{ invoiceReference: "A1", invoiceDate: "2026-12-09", freight: "1.005" }, "Freight"],
    [{ invoiceReference: "A1", invoiceDate: "2026-12-09", freight: "lots" }, "Freight"],
  ])("refuses %j", (body, says) => {
    const parsed = parseInvoiceMatch(body);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.problem).toContain(says);
  });

  it("reads a day as UTC midnight, and only a real one", () => {
    expect(parseDay("2026-12-11")?.toISOString()).toBe("2026-12-11T00:00:00.000Z");
    expect(parseDay("2026-13-01")).toBeNull();
    expect(parseDay(20261211)).toBeNull();
  });
});

describe("one delivery's journal", () => {
  it("books each account group's goods to its inventory account, freight on its own line, and owes the vendor the total", () => {
    const built = buildPurchaseJournal(
      input({
        freight: 35.25,
        receipts: [
          receipt({ quantity: 2, unitCost: 410.1 }),
          receipt({ label: "Runner", quantity: 1, unitCost: 129.99, accountGroup: RUGS }),
        ],
      }),
    );
    expect(built).toEqual({
      ok: true,
      total: 985.44,
      lines: [
        { glAccountId: 12, memo: "Rugs", debit: 129.99, credit: 0, sortOrder: 10 },
        { glAccountId: 11, memo: "Upholstery", debit: 820.2, credit: 0, sortOrder: 11 },
        {
          glAccountId: 80,
          memo: "Freight",
          debit: 35.25,
          credit: 0,
          sortOrder: FREIGHT_SORT_ORDER,
        },
        {
          glAccountId: 90,
          memo: "Harbor Upholstery",
          debit: 0,
          credit: 985.44,
          sortOrder: PAYABLE_SORT_ORDER,
        },
      ],
    });
  });

  it("sums an account's lines before rounding, so many fractions book what they add up to", () => {
    // Three thirds of a dollar each: rounded one by one they would book 0.99.
    const built = buildPurchaseJournal(
      input({ receipts: [1, 2, 3].map(() => receipt({ quantity: 1, unitCost: 1 / 3 })) }),
    );
    expect(built.ok && built.lines[0].debit).toBe(1);
    expect(built.ok && built.total).toBe(1);
  });

  it("books a return the other way: inventory and freight credited, the vendor's debt reduced", () => {
    const built = buildPurchaseJournal(input({ isReturn: true, freight: 10 }));
    expect(built.ok && built.lines.map((l) => [l.glAccountId, l.debit, l.credit])).toEqual([
      [11, 0, 100],
      [80, 0, 10],
      [90, 110, 0],
    ]);
  });

  it("refuses, by name, a line with no account group or a group with no inventory account", () => {
    const built = buildPurchaseJournal(
      input({
        receipts: [
          receipt({ label: "Assembly kit", accountGroup: null }),
          receipt({ accountGroup: { name: "Lighting", inventoryGlId: null } }),
        ],
      }),
    );
    expect(built.ok).toBe(false);
    expect(!built.ok && built.problems).toEqual([
      "Assembly kit has no account group, so it has no inventory account to book to.",
      "Account group Lighting has no inventory account.",
    ]);
  });

  it("refuses freight while the freight account is unmapped, and any invoice while payables is", () => {
    const noFreight = buildPurchaseJournal(input({ freight: 5, freightGlId: null }));
    expect(!noFreight.ok && noFreight.problems.join(" ")).toContain("Freight account");
    const noPayable = buildPurchaseJournal(input({ payableGlId: null }));
    expect(!noPayable.ok && noPayable.problems.join(" ")).toContain("Accounts Payable");
    // No freight on the invoice: the freight account isn't needed.
    expect(buildPurchaseJournal(input({ freightGlId: null })).ok).toBe(true);
  });

  it("has no lines for a delivery with no cost, and doesn't ask a costless line for an account", () => {
    const built = buildPurchaseJournal(
      input({ receipts: [receipt({ unitCost: 0, accountGroup: null })], payableGlId: null }),
    );
    expect(built).toEqual({ ok: true, lines: [], total: 0 });
  });
});

describe("the vendor-bill file", () => {
  it("writes one row per account, in the import's nine columns, a return's amounts negative", () => {
    const rows = vendorBillRows([
      {
        vendorName: "Harbor Upholstery",
        invoiceDate: "2026-12-09",
        invoiceReference: "INV-4471",
        number: "RL000012",
        lines: [
          { accountCode: "1-1310", amount: 820.2 },
          { accountCode: "5-5300", amount: 35.25 },
          { accountCode: "1-1320", amount: 0 },
        ],
      },
      {
        vendorName: "Harbor Upholstery",
        invoiceDate: "2026-12-10",
        invoiceReference: "CM-88",
        number: "RL000013",
        lines: [{ accountCode: "1-1310", amount: -410.1 }],
      },
    ]);
    expect(rows).toEqual([
      [
        "Harbor Upholstery",
        "",
        "",
        "12/09/2026",
        "INV-4471",
        "RL# RL000012",
        "",
        "1-1310",
        "820.20",
      ],
      [
        "Harbor Upholstery",
        "",
        "",
        "12/09/2026",
        "INV-4471",
        "RL# RL000012",
        "",
        "5-5300",
        "35.25",
      ],
      ["Harbor Upholstery", "", "", "12/10/2026", "CM-88", "RL# RL000013", "", "1-1310", "-410.10"],
    ]);
  });
});

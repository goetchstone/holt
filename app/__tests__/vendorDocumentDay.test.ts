// /app/__tests__/vendorDocumentDay.test.ts
//
// The day a vendor's order or invoice PDF names, as the PO importers read it
// (lib/purchasing/importedPurchaseOrder.ts).

import { vendorDocumentDay } from "@/lib/purchasing/importedPurchaseOrder";

describe("vendorDocumentDay", () => {
  it("reads each way a vendor's document writes a day", () => {
    expect(vendorDocumentDay("1/5/26")).toBe("2026-01-05");
    expect(vendorDocumentDay("01/05/2026")).toBe("2026-01-05");
    expect(vendorDocumentDay("JAN 05, 2026")).toBe("2026-01-05");
    expect(vendorDocumentDay("January 5 2026")).toBe("2026-01-05");
    expect(vendorDocumentDay(" 2026-01-05 ")).toBe("2026-01-05");
  });

  it("is null for a day that doesn't exist or text that isn't a day", () => {
    expect(vendorDocumentDay("2/30/2026")).toBeNull();
    expect(vendorDocumentDay("13/1/2026")).toBeNull();
    expect(vendorDocumentDay("Smarch 5, 2026")).toBeNull();
    expect(vendorDocumentDay("")).toBeNull();
    expect(vendorDocumentDay(null)).toBeNull();
    expect(vendorDocumentDay(undefined)).toBeNull();
  });
});

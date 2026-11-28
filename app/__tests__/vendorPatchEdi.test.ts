// /app/__tests__/vendorPatchEdi.test.ts
//
// A vendor's EDI identity as PATCH /api/vendors/:id accepts it
// (lib/vendorPatch.ts): the kind of id and the id together, and whether files
// written for the vendor are live orders or test files (docs/domains/edi.md).

import { parseVendorPatch } from "@/lib/vendorPatch";

describe("a vendor's EDI identity in a vendor edit", () => {
  it("is saved as a pair, upper-cased", () => {
    expect(parseVendorPatch({ ediQualifier: "01", ediId: " 123456789 " })).toEqual({
      ok: true,
      data: { ediQualifier: "01", ediId: "123456789" },
    });
    expect(parseVendorPatch({ ediQualifier: "ZZ", ediId: "northfield" })).toEqual({
      ok: true,
      data: { ediQualifier: "ZZ", ediId: "NORTHFIELD" },
    });
  });

  it("is cleared by sending both empty", () => {
    expect(parseVendorPatch({ ediQualifier: null, ediId: null })).toEqual({
      ok: true,
      data: { ediQualifier: null, ediId: null },
    });
    expect(parseVendorPatch({ ediQualifier: "", ediId: "  " })).toEqual({
      ok: true,
      data: { ediQualifier: null, ediId: null },
    });
  });

  it("is refused as half of one, with a kind off the list, or with an id that could split a file", () => {
    const refused = (body: Record<string, unknown>) => {
      const parsed = parseVendorPatch(body);
      return parsed.ok ? null : parsed.error;
    };
    expect(refused({ ediQualifier: "01", ediId: null })).toBe(
      "An EDI identity is both a kind of id and the id itself.",
    );
    // Naming only one of the two is half of one too: the other reads as empty.
    expect(refused({ ediId: "123456789" })).toBe(
      "An EDI identity is both a kind of id and the id itself.",
    );
    expect(refused({ ediQualifier: "99", ediId: "123456789" })).toBe(
      "Choose the kind of EDI id from the list.",
    );
    expect(refused({ ediQualifier: "ZZ", ediId: "NORTH*FIELD" })).toMatch(/letters and digits/);
    expect(refused({ ediQualifier: "ZZ", ediId: "1234567890123456" })).toBe(
      "An EDI id is 1 to 15 characters.",
    );
  });

  it("takes Live as a yes or no, and leaves the identity alone when it is not named", () => {
    expect(parseVendorPatch({ ediLive: true })).toEqual({ ok: true, data: { ediLive: true } });
    expect(parseVendorPatch({ ediLive: false, leadTimeDays: 14 })).toEqual({
      ok: true,
      data: { ediLive: false, leadTimeDays: 14 },
    });
    // Not a yes or no: ignored, like the form's other switches.
    expect(parseVendorPatch({ ediLive: "yes", leadTimeDays: 14 })).toEqual({
      ok: true,
      data: { leadTimeDays: 14 },
    });
  });
});

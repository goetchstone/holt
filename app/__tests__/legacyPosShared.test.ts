// /app/__tests__/legacyPosShared.test.ts
//
// Pure-helper coverage of the POS adapter's CSV row normalizers
// (@/lib/adapters/legacyPos/shared) plus the source-agnostic coercion +
// customer-name helpers (@/lib/importHelpers) the adapter re-exports.
// Ported from the upstream import test suite. The runner
// orchestration that exercises Prisma queries lives in the integration
// suites — the fake-Prisma block at the bottom only pins the create-call
// SHAPE for findProduct's auto-create path.

import {
  parseTaxLabel,
  resolvePaymentMode,
  isRefundPayment,
  isReturnOrder,
  isRewriteOrder,
  rewriteBaseOrderno,
  deriveSalesOrderStatus,
  isValidEmail,
  normalizeEmail,
  parseLegacyPosAddress,
  parseDateFlexible,
  posDay,
  posDayKey,
  derivePOStatus,
  classifyPOReceiptStatus,
  findProduct,
  clearAutoCreateCachesForTesting,
  legacyPosHoldsCommittedStock,
} from "@/lib/adapters/legacyPos/shared";
import {
  safeString,
  safeFloat,
  safeDate,
  splitCustomerName,
  isUntrustedMergeEmail,
} from "@/lib/importHelpers";

// ─── safeString ─────────────────────────────────────────────────────

describe("safeString", () => {
  it("returns undefined for null", () => {
    expect(safeString(null)).toBeUndefined();
  });

  it("returns undefined for undefined", () => {
    expect(safeString(undefined)).toBeUndefined();
  });

  it("returns undefined for empty string", () => {
    expect(safeString("")).toBeUndefined();
  });

  it("returns undefined for @ placeholder", () => {
    expect(safeString("@")).toBeUndefined();
  });

  it("trims whitespace", () => {
    expect(safeString("  hello  ")).toBe("hello");
  });

  it("collapses CR/LF into spaces", () => {
    expect(safeString("line1\r\nline2\nline3")).toBe("line1 line2 line3");
  });

  it("converts numbers to strings", () => {
    expect(safeString(42)).toBe("42");
  });

  it("returns undefined for whitespace-only strings", () => {
    expect(safeString("   ")).toBeUndefined();
  });
});

// ─── safeFloat ──────────────────────────────────────────────────────

describe("safeFloat", () => {
  it("returns 0 for null", () => {
    expect(safeFloat(null)).toBe(0);
  });

  it("returns 0 for undefined", () => {
    expect(safeFloat(undefined)).toBe(0);
  });

  it("parses plain numbers", () => {
    expect(safeFloat("123.45")).toBe(123.45);
  });

  it("strips dollar signs and commas", () => {
    expect(safeFloat("$1,299.99")).toBe(1299.99);
  });

  it("handles negative values", () => {
    expect(safeFloat("-50.25")).toBe(-50.25);
  });

  it("returns 0 for non-numeric strings", () => {
    expect(safeFloat("not a number")).toBe(0);
  });

  it("returns 0 for Infinity", () => {
    expect(safeFloat("Infinity")).toBe(0);
  });

  it("passes through numeric values", () => {
    expect(safeFloat(42)).toBe(42);
  });
});

// ─── safeDate ───────────────────────────────────────────────────────

describe("safeDate", () => {
  it("returns undefined for null", () => {
    expect(safeDate(null)).toBeUndefined();
  });

  it("returns undefined for empty string", () => {
    expect(safeDate("")).toBeUndefined();
  });

  it("parses ISO date strings", () => {
    const d = safeDate("2026-03-15");
    expect(d).toBeInstanceOf(Date);
    expect(d!.getFullYear()).toBe(2026);
  });

  it("returns undefined for garbage strings", () => {
    expect(safeDate("not a date")).toBeUndefined();
  });
});

// ─── parseTaxLabel ──────────────────────────────────────────────────

describe("parseTaxLabel", () => {
  it("parses ST 6.25% tax label", () => {
    const result = parseTaxLabel("ST 6.25%");
    expect(result.districtShortName).toBe("ST");
    expect(result.taxRate).toBeCloseTo(0.0625);
    expect(result.exemptReasonName).toBeNull();
  });

  it("parses NY 8% tax label", () => {
    const result = parseTaxLabel("NY 8%");
    expect(result.districtShortName).toBe("NY");
    expect(result.taxRate).toBeCloseTo(0.08);
  });

  it("parses Tax Exempt - Resale", () => {
    const result = parseTaxLabel("Tax Exempt - Resale");
    expect(result.districtShortName).toBeNull();
    expect(result.taxRate).toBe(0);
    expect(result.exemptReasonName).toBe("Resale");
  });

  it("parses Tax Exempt - Out of State", () => {
    const result = parseTaxLabel("Tax Exempt - Out of State");
    expect(result.exemptReasonName).toBe("Out of State");
  });

  it("returns nulls for empty/missing label", () => {
    const result = parseTaxLabel(null);
    expect(result.districtShortName).toBeNull();
    expect(result.taxRate).toBeNull();
    expect(result.exemptReasonName).toBeNull();
  });

  it("returns nulls for unrecognized format", () => {
    const result = parseTaxLabel("something weird");
    expect(result.districtShortName).toBeNull();
    expect(result.taxRate).toBeNull();
  });
});

// ─── resolvePaymentMode ─────────────────────────────────────────────

describe("resolvePaymentMode", () => {
  it("maps the POS code 5 to Cash", () => {
    expect(resolvePaymentMode("5")).toBe("Cash");
  });

  it("maps the POS code 4 to Check", () => {
    expect(resolvePaymentMode("4")).toBe("Check");
  });

  it("maps the POS code 6 to Gift Card", () => {
    expect(resolvePaymentMode("6")).toBe("Gift Card");
  });

  it("maps Refund to Refund", () => {
    expect(resolvePaymentMode("Refund")).toBe("Refund");
  });

  it("returns Unknown for empty input", () => {
    expect(resolvePaymentMode(null)).toBe("Unknown");
    expect(resolvePaymentMode("")).toBe("Unknown");
  });

  it("passes through unmapped values", () => {
    expect(resolvePaymentMode("99")).toBe("99");
  });

  it("strips trailing decimals from the POS codes", () => {
    expect(resolvePaymentMode("27.00")).toBe("Card Connect");
    expect(resolvePaymentMode("28.00")).toBe("Card Not Present");
    expect(resolvePaymentMode("5.00")).toBe("Cash");
    expect(resolvePaymentMode("6.00")).toBe("Gift Card");
  });

  it("maps new codes: Credit Note, Charity, Marketing", () => {
    expect(resolvePaymentMode("29")).toBe("Credit Note");
    expect(resolvePaymentMode("30")).toBe("Charity");
    expect(resolvePaymentMode("32")).toBe("Marketing");
  });
});

// ─── isRefundPayment ────────────────────────────────────────────────

describe("isRefundPayment", () => {
  it("detects refund by payment type", () => {
    expect(isRefundPayment("Refund", 100)).toBe(true);
    expect(isRefundPayment("Credit Note", 50)).toBe(true);
  });

  it("detects refund by negative amount", () => {
    expect(isRefundPayment("Card Connect", -200)).toBe(true);
  });

  it("returns false for normal payments", () => {
    expect(isRefundPayment("Card Connect", 500)).toBe(false);
    expect(isRefundPayment("Cash", 100)).toBe(false);
  });
});

// ─── isValidEmail ───────────────────────────────────────────────────

describe("isValidEmail", () => {
  it("accepts valid emails", () => {
    expect(isValidEmail("user@example.com")).toBe(true);
    expect(isValidEmail("first.last@company.co")).toBe(true);
  });

  it("rejects emails without @", () => {
    expect(isValidEmail("notanemail")).toBe(false);
  });

  it("rejects emails without domain", () => {
    expect(isValidEmail("user@")).toBe(false);
  });

  it("rejects emails with spaces", () => {
    expect(isValidEmail("user @example.com")).toBe(false);
  });

  it("rejects empty string", () => {
    expect(isValidEmail("")).toBe(false);
  });
});

// ─── isUntrustedMergeEmail ──────────────────────────────────────────

describe("return-order conventions are configuration", () => {
  const P = process.env.LEGACY_POS_RETURN_PREFIXES;
  const C = process.env.LEGACY_POS_STORE_CODES;
  afterEach(() => {
    if (P === undefined) delete process.env.LEGACY_POS_RETURN_PREFIXES;
    else process.env.LEGACY_POS_RETURN_PREFIXES = P;
    if (C === undefined) delete process.env.LEGACY_POS_STORE_CODES;
    else process.env.LEGACY_POS_STORE_CODES = C;
  });

  // The vendor's convention is the "A" suffix on a store code; the codes are
  // the deployment's. Both spellings must agree.
  it("reads the A-suffix return convention against configured store codes", () => {
    process.env.LEGACY_POS_STORE_CODES = "AA,BB,CC";
    expect(isReturnOrder("AAOA1234")).toBe(true);
    expect(isReturnOrder("CCOA1")).toBe(true);
    expect(isReturnOrder("AAOM10001")).toBe(false);
    // A code the deployment did not declare is not its store.
    expect(isReturnOrder("ZZOA1234")).toBe(false);
  });

  // A whole-number return prefix is one deployment's series. Generalising the
  // original single literal to "R + any letter" looked source-neutral and
  // silently widened it 26x, so an unrelated R-series (RA rug account, RX
  // exchange) imported as RETURNED and was subtracted from revenue.
  it("only treats a CONFIGURED R-prefix as a return", () => {
    delete process.env.LEGACY_POS_RETURN_PREFIXES;
    for (const o of ["RT1234", "RA1234", "RX9999", "RB0001"]) {
      expect(isReturnOrder(o)).toBe(false);
    }
    process.env.LEGACY_POS_RETURN_PREFIXES = "RT";
    expect(isReturnOrder("RT1234")).toBe(true);
    expect(isReturnOrder("rt1234")).toBe(true);
    expect(isReturnOrder("RA1234")).toBe(false);
    expect(isReturnOrder("RX9999")).toBe(false);
  });

  // "R"/"CR" followed directly by digits is the vendor's own convention and
  // stands on its own, configured or not.
  it("keeps the vendor's own R/CR-then-digits convention unconditionally", () => {
    delete process.env.LEGACY_POS_RETURN_PREFIXES;
    expect(isReturnOrder("R12345")).toBe(true);
    expect(isReturnOrder("CR-12345")).toBe(true);
  });

  // A misconfiguration must never WIDEN the match. A stray "," used to split to
  // nothing and join to "", producing an empty alternation that matched a
  // zero-length store code -- broader than any default.
  it("stands the rule down when the configured list is empty", () => {
    for (const junk of [",", " , , ", "  ", undefined]) {
      if (junk === undefined) delete process.env.LEGACY_POS_STORE_CODES;
      else process.env.LEGACY_POS_STORE_CODES = junk;
      expect(isReturnOrder("PA1234")).toBe(false);
      expect(isReturnOrder("A1")).toBe(false);
      expect(isReturnOrder("AAOA1234")).toBe(false);
    }
  });

  // There is no safe universal default for the store codes either. Any letter
  // run ending in "A" before a digit -- SOFA1, MEGA1234, VIA3 -- would classify
  // as RETURNED and be subtracted from revenue. Genuine returns are still
  // caught by the negative-net-total check, so nothing is lost by declining.
  it("does not guess a store code, and never flags an ordinary A-ending word", () => {
    delete process.env.LEGACY_POS_STORE_CODES;
    for (const o of ["SOFA1", "MEGA1234", "VIA3", "AAOA1234"]) {
      expect(isReturnOrder(o)).toBe(false);
    }
    process.env.LEGACY_POS_STORE_CODES = "AA,BB,CC";
    expect(isReturnOrder("AAOA1234")).toBe(true);
    expect(isReturnOrder("SOFA1")).toBe(false);
    expect(isReturnOrder("MEGA1234")).toBe(false);
  });
});

describe("isUntrustedMergeEmail", () => {
  // Staff sometimes type their OWN email when entering customer records
  // in the POS. The shared-email merge in findOrCreateCustomer would then
  // wrongly cluster distinct customers. The guard blocks any email whose
  // DOMAIN contains COMPANY_EMAIL_DOMAIN. A short stem ("rive") covers
  // the canonical company domain plus plausible typo variants of the
  // company domain. Domains here are invented -- the guard reads the stem from env and the
  // test sets it, so nothing is coupled to any real company's address.
  const ORIGINAL_DOMAIN = process.env.COMPANY_EMAIL_DOMAIN;

  beforeAll(() => {
    process.env.COMPANY_EMAIL_DOMAIN = "rive";
  });

  afterAll(() => {
    if (ORIGINAL_DOMAIN === undefined) {
      delete process.env.COMPANY_EMAIL_DOMAIN;
    } else {
      process.env.COMPANY_EMAIL_DOMAIN = ORIGINAL_DOMAIN;
    }
  });

  it("flags canonical staff emails", () => {
    expect(isUntrustedMergeEmail("jmoreau@riverbendhome.com")).toBe(true);
    expect(isUntrustedMergeEmail("tcaldwell@riverbendhome.com")).toBe(true);
  });

  it("flags case-insensitively", () => {
    expect(isUntrustedMergeEmail("JMOREAU@RIVERBENDHOME.COM")).toBe(true);
    expect(isUntrustedMergeEmail("TCaldwell@RiverbendHome.com")).toBe(true);
  });

  it("flags typo variants of the company domain", () => {
    expect(isUntrustedMergeEmail("pnowak@riverbenndhome.com")).toBe(true);
    expect(isUntrustedMergeEmail("jmoreau@riverbendhome.comf")).toBe(true);
  });

  it("flags any company-like internal domain (defense in depth)", () => {
    expect(isUntrustedMergeEmail("user@old-riverbend-home.com")).toBe(true);
    expect(isUntrustedMergeEmail("user@riverbend-outlet.com")).toBe(true);
  });

  it("passes external customer emails through", () => {
    expect(isUntrustedMergeEmail("jane@gmail.com")).toBe(false);
    expect(isUntrustedMergeEmail("john.doe@comcast.net")).toBe(false);
    expect(isUntrustedMergeEmail("first.last@example.org")).toBe(false);
  });

  it("returns false for null/undefined/empty", () => {
    expect(isUntrustedMergeEmail(null)).toBe(false);
    expect(isUntrustedMergeEmail(undefined)).toBe(false);
    expect(isUntrustedMergeEmail("")).toBe(false);
  });

  it("does not flag external emails that mention the company in the local part", () => {
    // The stem appearing BEFORE the @ is fine — only the domain part is
    // checked (the guard slices on lastIndexOf("@") for this reason).
    expect(isUntrustedMergeEmail("riverbend.fan@gmail.com")).toBe(false);
    expect(isUntrustedMergeEmail("loves-riverbend@yahoo.com")).toBe(false);
  });

  it("is disabled entirely when COMPANY_EMAIL_DOMAIN is unset", () => {
    // Holt-specific contract: without the env var the guard is a no-op,
    // so deployments that never configure it keep plain email matching.
    delete process.env.COMPANY_EMAIL_DOMAIN;
    try {
      expect(isUntrustedMergeEmail("jmoreau@riverbendhome.com")).toBe(false);
    } finally {
      process.env.COMPANY_EMAIL_DOMAIN = "rive";
    }
  });
});

// ─── splitCustomerName ──────────────────────────────────────────────

describe("splitCustomerName", () => {
  // Used by findOrCreateCustomer's name-and-email match guard.

  it("splits 'First Last' into firstName + lastName", () => {
    expect(splitCustomerName("Morgan Solano")).toEqual({
      firstName: "Morgan",
      lastName: "Solano",
    });
  });

  it("treats everything after the first token as lastName", () => {
    expect(splitCustomerName("Robin and Lee Fenwick")).toEqual({
      firstName: "Robin",
      lastName: "and Lee Fenwick",
    });
  });

  it("collapses multiple internal spaces", () => {
    expect(splitCustomerName("First    Last")).toEqual({
      firstName: "First",
      lastName: "Last",
    });
  });

  it("returns nulls for empty/null input", () => {
    expect(splitCustomerName(null)).toEqual({ firstName: null, lastName: null });
    expect(splitCustomerName("")).toEqual({ firstName: null, lastName: null });
    expect(splitCustomerName("   ")).toEqual({ firstName: null, lastName: null });
  });

  it("single-token name has firstName but no lastName", () => {
    expect(splitCustomerName("Avery")).toEqual({ firstName: "Avery", lastName: null });
  });
});

// ─── normalizeEmail ─────────────────────────────────────────────────

describe("normalizeEmail", () => {
  it("lowercases and returns valid email", () => {
    expect(normalizeEmail("User@Example.COM")).toBe("user@example.com");
  });

  it("returns null for empty/null input", () => {
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail("")).toBeNull();
  });

  it("returns null for @ placeholder", () => {
    expect(normalizeEmail("@")).toBeNull();
  });

  it("returns null for invalid email", () => {
    expect(normalizeEmail("notanemail")).toBeNull();
  });

  it("trims whitespace", () => {
    expect(normalizeEmail("  user@test.com  ")).toBe("user@test.com");
  });
});

// ─── parseLegacyPosAddress ───────────────────────────────────────────

describe("parseLegacyPosAddress", () => {
  it("parses street, city, state, country format", () => {
    const result = parseLegacyPosAddress("123 Main St, Hartford, CT, United States");
    expect(result).toEqual({
      address1: "123 Main St",
      city: "Hartford",
      state: "CT",
    });
  });

  it("parses without country (3 parts)", () => {
    const result = parseLegacyPosAddress("45 Oak Ave, Wexbridge, CT");
    expect(result).toEqual({
      address1: "45 Oak Ave",
      city: "Wexbridge",
      state: "CT",
    });
  });

  it("returns null for empty input", () => {
    expect(parseLegacyPosAddress(null)).toBeNull();
    expect(parseLegacyPosAddress("")).toBeNull();
  });

  it("returns null for fewer than 3 parts", () => {
    expect(parseLegacyPosAddress("just a street")).toBeNull();
    expect(parseLegacyPosAddress("street, city")).toBeNull();
  });

  it("trims whitespace from parts", () => {
    const result = parseLegacyPosAddress("  123 Main St ,  Hartford ,  CT  ");
    expect(result).toEqual({
      address1: "123 Main St",
      city: "Hartford",
      state: "CT",
    });
  });

  it("handles apartment/unit prefix in address", () => {
    const result = parseLegacyPosAddress(
      "Apt B, 112 Ferncliff Avenue, Brookvale, CT, United States",
    );
    expect(result).toEqual({
      address1: "Apt B, 112 Ferncliff Avenue",
      city: "Brookvale",
      state: "CT",
    });
  });

  it("handles PO Box prefix in address", () => {
    const result = parseLegacyPosAddress("PO Box 10, 1 Example Rd, Wexbridge, CT, USA");
    expect(result).toEqual({
      address1: "PO Box 10, 1 Example Rd",
      city: "Wexbridge",
      state: "CT",
    });
  });

  it("handles unit prefix without country", () => {
    const result = parseLegacyPosAddress("Unit 5, 8 Sample Circle, Brookvale, CT");
    expect(result).toEqual({
      address1: "Unit 5, 8 Sample Circle",
      city: "Brookvale",
      state: "CT",
    });
  });

  it("handles building/suite style prefix", () => {
    const result = parseLegacyPosAddress(
      "D13 North, 100 Test Road, Springfield, VT, United States",
    );
    expect(result).toEqual({
      address1: "D13 North, 100 Test Road",
      city: "Springfield",
      state: "VT",
    });
  });

  it("strips zip code merged into state field", () => {
    const result = parseLegacyPosAddress("61 Larkfield Lane, Wexbridge, CT 99999");
    expect(result).toEqual({
      address1: "61 Larkfield Lane",
      city: "Wexbridge",
      state: "CT",
    });
  });

  it("drops trailing zip code as separate part", () => {
    const result = parseLegacyPosAddress("61 Example Dr., Wexbridge, CT, 99999");
    expect(result).toEqual({
      address1: "61 Example Dr.",
      city: "Wexbridge",
      state: "CT",
    });
  });
});

// ─── parseDateFlexible ──────────────────────────────────────────────

describe("parseDateFlexible", () => {
  it("parses MM/DD/YYYY format", () => {
    const d = parseDateFlexible("03/15/2026");
    expect(d).toBeInstanceOf(Date);
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(2); // March = 2 (0-indexed)
    expect(d!.getDate()).toBe(15);
  });

  it("parses YYYY-MM-DD format", () => {
    const d = parseDateFlexible("2026-03-15");
    expect(d).toBeInstanceOf(Date);
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(2);
    expect(d!.getDate()).toBe(15);
  });

  it("parses single-digit month/day", () => {
    const d = parseDateFlexible("1/5/2026");
    expect(d).toBeInstanceOf(Date);
    expect(d!.getMonth()).toBe(0); // January
    expect(d!.getDate()).toBe(5);
  });

  it("returns undefined for empty input", () => {
    expect(parseDateFlexible(null)).toBeUndefined();
    expect(parseDateFlexible("")).toBeUndefined();
  });

  it("returns undefined for garbage", () => {
    expect(parseDateFlexible("not a date")).toBeUndefined();
  });
});

// ─── derivePOStatus ─────────────────────────────────────────────────

describe("derivePOStatus", () => {
  it("maps 'received' to RECEIVED_FULL", () => {
    expect(derivePOStatus("received")).toBe("RECEIVED_FULL");
  });

  it("maps 'Received' (case-insensitive) to RECEIVED_FULL", () => {
    expect(derivePOStatus("Received")).toBe("RECEIVED_FULL");
  });

  it("maps 'cancelled' to CANCELLED", () => {
    expect(derivePOStatus("cancelled")).toBe("CANCELLED");
  });

  it("maps 'part received' to RECEIVED_PARTIAL", () => {
    expect(derivePOStatus("part received")).toBe("RECEIVED_PARTIAL");
  });

  // The POS's Daily Quote Temp Purchase Orders report emits
  // `Postatus = "Temporary"` for POs that exist but haven't been
  // finalized yet. Map to DRAFT so they're distinguishable from real
  // confirmed POs in reports and dispatch boards.
  it("maps 'Temporary' to DRAFT (the POS temp-items Postatus)", () => {
    expect(derivePOStatus("Temporary")).toBe("DRAFT");
  });

  it("maps 'temporary' (case-insensitive) to DRAFT", () => {
    expect(derivePOStatus("temporary")).toBe("DRAFT");
  });

  it("defaults to CONFIRMED for empty input", () => {
    expect(derivePOStatus(null)).toBe("CONFIRMED");
    expect(derivePOStatus("")).toBe("CONFIRMED");
  });

  it("defaults to CONFIRMED for unknown status", () => {
    expect(derivePOStatus("something else")).toBe("CONFIRMED");
  });
});

// ─── isReturnOrder ──────────────────────────────────────────────────

describe("isReturnOrder", () => {
  it("detects R-prefixed order numbers", () => {
    expect(isReturnOrder("R12345")).toBe(true);
    expect(isReturnOrder("R-12345")).toBe(true);
    expect(isReturnOrder("r12345")).toBe(true);
  });

  it("detects CR-prefixed order numbers", () => {
    expect(isReturnOrder("CR12345")).toBe(true);
    expect(isReturnOrder("CR-12345")).toBe(true);
    expect(isReturnOrder("cr12345")).toBe(true);
  });

  it("detects A-suffix store codes as returns once the codes are configured", () => {
    const prev = process.env.LEGACY_POS_STORE_CODES;
    process.env.LEGACY_POS_STORE_CODES = "AA,BB,CC,DD,EE";
    try {
      expect(isReturnOrder("AAOA10011")).toBe(true);
      expect(isReturnOrder("BBOA10021")).toBe(true);
      expect(isReturnOrder("CCOA1234")).toBe(true);
      expect(isReturnOrder("DDOA10031")).toBe(true);
      expect(isReturnOrder("EEOA10001")).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.LEGACY_POS_STORE_CODES;
      else process.env.LEGACY_POS_STORE_CODES = prev;
    }
  });

  it("does not flag M-suffix store codes (regular sales)", () => {
    expect(isReturnOrder("AAOM10003")).toBe(false);
    expect(isReturnOrder("BBOM2001")).toBe(false);
    expect(isReturnOrder("CCOM3001")).toBe(false);
  });

  it("does not flag split shipment suffixes as returns", () => {
    expect(isReturnOrder("AAOM10002 - A")).toBe(false);
    expect(isReturnOrder("AAOM10004 - B")).toBe(false);
  });

  it("does not flag normal order numbers", () => {
    expect(isReturnOrder("12345")).toBe(false);
    expect(isReturnOrder("SO-12345")).toBe(false);
    expect(isReturnOrder("ORDER12345")).toBe(false);
  });
});

// ─── isRewriteOrder / rewriteBaseOrderno ────────────────────────────

describe("isRewriteOrder", () => {
  it("detects single-letter A-D suffixes", () => {
    expect(isRewriteOrder("AAOM10002 - A")).toBe(true);
    expect(isRewriteOrder("AAOM10002 - B")).toBe(true);
    expect(isRewriteOrder("AAOM10002 - C")).toBe(true);
    expect(isRewriteOrder("AAOM10002 - D")).toBe(true);
  });

  it("tolerates missing or extra whitespace around the dash", () => {
    expect(isRewriteOrder("AAOM10002- A")).toBe(true);
    expect(isRewriteOrder("AAOM10002 -A")).toBe(true);
    expect(isRewriteOrder("AAOM10002-A")).toBe(true);
    expect(isRewriteOrder("AAOM10002   -   A")).toBe(true);
  });

  it("rejects base orders without a suffix", () => {
    expect(isRewriteOrder("AAOM10002")).toBe(false);
    expect(isRewriteOrder("BBOM1234")).toBe(false);
  });

  it("rejects non-rewrite suffixes", () => {
    expect(isRewriteOrder("AAOM10002 - E")).toBe(false);
    expect(isRewriteOrder("AAOM10002 - AA")).toBe(false);
    expect(isRewriteOrder("AAOM10002 - 1")).toBe(false);
  });

  it("rejects A-suffix store codes (returns, not rewrites)", () => {
    expect(isRewriteOrder("AAOA12345")).toBe(false);
    expect(isRewriteOrder("BBOA12345")).toBe(false);
  });
});

describe("rewriteBaseOrderno", () => {
  it("extracts the base orderno from a rewrite", () => {
    expect(rewriteBaseOrderno("AAOM10002 - A")).toBe("AAOM10002");
    expect(rewriteBaseOrderno("AAOM10002 - B")).toBe("AAOM10002");
    expect(rewriteBaseOrderno("BBOM1234 - C")).toBe("BBOM1234");
  });

  it("handles compact and spaced suffix variants", () => {
    expect(rewriteBaseOrderno("AAOM10002-A")).toBe("AAOM10002");
    expect(rewriteBaseOrderno("AAOM10002 -A")).toBe("AAOM10002");
    expect(rewriteBaseOrderno("AAOM10002   -   A")).toBe("AAOM10002");
  });

  it("returns null for non-rewrite ordernos", () => {
    expect(rewriteBaseOrderno("AAOM10002")).toBeNull();
    expect(rewriteBaseOrderno("AAOA12345")).toBeNull();
    expect(rewriteBaseOrderno("")).toBeNull();
  });
});

// ─── deriveSalesOrderStatus ─────────────────────────────────────────

describe("deriveSalesOrderStatus", () => {
  it("returns RETURNED for R-prefixed order numbers", () => {
    expect(deriveSalesOrderStatus("R12345", [{ netprice: 100 }])).toBe("RETURNED");
  });

  it("returns RETURNED for CR-prefixed order numbers", () => {
    expect(deriveSalesOrderStatus("CR-999", [{ netprice: 50 }])).toBe("RETURNED");
  });

  it("returns RETURNED for negative net total", () => {
    const lines = [{ netprice: -200 }, { netprice: 50 }];
    expect(deriveSalesOrderStatus("12345", lines)).toBe("RETURNED");
  });

  it("returns RETURNED when status field is 'Return'", () => {
    expect(deriveSalesOrderStatus("12345", [{ netprice: 100 }], "Return")).toBe("RETURNED");
  });

  it("returns CANCELLED when status field is 'Cancelled'", () => {
    expect(deriveSalesOrderStatus("12345", [{ netprice: 100 }], "Cancelled")).toBe("CANCELLED");
  });

  it("returns ORDER for normal orders", () => {
    const lines = [{ netprice: 500 }, { netprice: 300 }];
    expect(deriveSalesOrderStatus("12345", lines)).toBe("ORDER");
  });

  it("returns ORDER for zero-total orders (not negative)", () => {
    const lines = [{ netprice: 0 }];
    expect(deriveSalesOrderStatus("12345", lines)).toBe("ORDER");
  });
});

// ─── classifyPOReceiptStatus ────────────────────────────────────────
//
// 0-qty PO lines are cancelled lines from the source system and must
// never block a PO from reaching RECEIVED_FULL. The caller is
// responsible for filtering to orderedQuantity > 0 before passing the
// counts in.

describe("classifyPOReceiptStatus", () => {
  it("returns null when there are no non-zero items (nothing to receive)", () => {
    expect(classifyPOReceiptStatus(0, 0)).toBeNull();
  });

  it("returns RECEIVED_FULL when every non-zero line has a receiving record", () => {
    expect(classifyPOReceiptStatus(3, 3)).toBe("RECEIVED_FULL");
  });

  it("returns RECEIVED_PARTIAL when some but not all non-zero lines are received", () => {
    expect(classifyPOReceiptStatus(3, 1)).toBe("RECEIVED_PARTIAL");
  });

  it("returns null when none of the non-zero lines are received yet", () => {
    expect(classifyPOReceiptStatus(3, 0)).toBeNull();
  });

  it("returns RECEIVED_FULL for a PO with one real received line + one 0-qty line", () => {
    // Caller pre-filters out the 0-qty line, so itemCount==1 and
    // receivedItemCount==1 — the 0-qty line must not block auto-close.
    expect(classifyPOReceiptStatus(1, 1)).toBe("RECEIVED_FULL");
  });

  it("treats more-received-than-ordered as RECEIVED_FULL (defensive, not a bug)", () => {
    // Shouldn't normally happen, but if receivingRecords somehow outpace
    // line count the PO should be considered fully received rather than
    // silently dropped.
    expect(classifyPOReceiptStatus(2, 3)).toBe("RECEIVED_FULL");
  });
});

// ─── legacyPosHoldsCommittedStock ───────────────────────────────────
//
// The one place the "Customer%" stock-location naming convention still
// lives. It used to be a literal inside lib/inventory/allocation.ts and
// lib/reports/buyersReport.ts, which meant every deployment inherited
// the POS's naming whether or not it used it. Now it is one adapter's
// fact about its own source, translated into StockLocation
// .holdsCommittedStock at the point the adapter creates a location
// (CLAUDE.md rule 61 / 62).

describe("legacyPosHoldsCommittedStock", () => {
  it("is set for a Customer-prefixed location", () => {
    expect(legacyPosHoldsCommittedStock("Customer Sofas")).toBe(true);
  });

  it("is NOT set for an ordinary warehouse location", () => {
    expect(legacyPosHoldsCommittedStock("Warehouse A")).toBe(false);
  });

  it("matches case-insensitively — the CSV is not consistent about it", () => {
    expect(legacyPosHoldsCommittedStock("customer holds")).toBe(true);
    expect(legacyPosHoldsCommittedStock("CUSTOMER PICKUP")).toBe(true);
    expect(legacyPosHoldsCommittedStock("cUsToMeR misc")).toBe(true);
  });

  it("matches the bare word and ignores surrounding whitespace", () => {
    expect(legacyPosHoldsCommittedStock("Customer")).toBe(true);
    expect(legacyPosHoldsCommittedStock("  Customer Sofas  ")).toBe(true);
  });

  it("only matches at the START of the name", () => {
    // "Returns from Customer" is a returns bay, not committed stock.
    expect(legacyPosHoldsCommittedStock("Returns from Customer")).toBe(false);
    expect(legacyPosHoldsCommittedStock("West Customer Hold")).toBe(false);
  });

  it("is false for an empty or missing name rather than throwing", () => {
    expect(legacyPosHoldsCommittedStock("")).toBe(false);
    expect(legacyPosHoldsCommittedStock(null)).toBe(false);
    expect(legacyPosHoldsCommittedStock(undefined)).toBe(false);
  });
});

// ─── findProduct auto-create — Prisma create-call shape tripwire ────

describe("findProduct autoCreate fallback", () => {
  // Product requires vendor + department + category as required
  // relations; Prisma 7 demands the relation form
  // ("vendor: { connect: { id } }") not the scalar form ("vendorId: 229")
  // when any required relation in the create input is absent. A
  // "simplify to scalars" refactor would fail here before reaching prod.
  let capturedCreateData: Record<string, unknown> | null = null;
  const fakePrisma = {
    product: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }) => {
        capturedCreateData = data;
        return { id: 9999 };
      }),
    },
    vendor: {
      findMany: jest.fn().mockResolvedValue([{ id: 1, name: "Unknown Vendor" }]),
      create: jest.fn(),
    },
    vendorAlias: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    department: {
      findFirst: jest.fn().mockResolvedValue({ id: 2 }),
      create: jest.fn(),
    },
    category: {
      findFirst: jest.fn().mockResolvedValue({ id: 3 }),
      create: jest.fn(),
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;

  beforeEach(() => {
    // The Unknown Vendor / Uncategorized lookups are cached at module
    // level for the life of the process; clear so each test re-resolves
    // against the fake and the assertions are order-independent.
    clearAutoCreateCachesForTesting();
    capturedCreateData = null;
    fakePrisma.product.findUnique.mockClear();
    fakePrisma.product.findFirst.mockClear();
    fakePrisma.product.create.mockClear();
    fakePrisma.vendor.findMany.mockClear();
    fakePrisma.department.findFirst.mockClear();
    fakePrisma.category.findFirst.mockClear();
  });

  it("uses the relation form for vendor / department / category when auto-creating", async () => {
    const result = await findProduct(fakePrisma, {
      partNo: "FAE-MARY-XS-Linen Blue",
      productName: "FAE-MARY-XS-Linen Blue",
      unitCost: 143,
      vendorId: 229,
      autoCreate: true,
      createdBy: "test",
    });

    expect(result).toEqual({ id: 9999 });
    expect(fakePrisma.product.create).toHaveBeenCalledTimes(1);
    expect(capturedCreateData).toBeTruthy();

    // Required relations MUST be in connect form so Prisma 7 doesn't
    // reject "Argument vendor is missing" when departmentId/categoryId
    // are absent from input.
    expect(capturedCreateData!.vendor).toEqual({ connect: { id: 229 } });
    expect(capturedCreateData!.department).toEqual({ connect: { id: 2 } });
    expect(capturedCreateData!.category).toEqual({ connect: { id: 3 } });

    // And NEVER bare scalar foreign keys, which mix forms and confuse
    // Prisma 7 input matcher.
    expect(capturedCreateData!.vendorId).toBeUndefined();
    expect(capturedCreateData!.departmentId).toBeUndefined();
    expect(capturedCreateData!.categoryId).toBeUndefined();
  });

  it("falls back to Unknown Vendor when no vendorId is passed (POR / temp-items path)", async () => {
    await findProduct(fakePrisma, {
      partNo: "BTLA-C3171-38-High Tide",
      autoCreate: true,
      createdBy: "test",
    });

    // Vendor was looked up by name because no vendorId was supplied
    // (ensureUnknownVendorId resolves the shared fallback row through
    // lib/vendors/vendorByName.ts, earlier names included)
    expect(fakePrisma.vendor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: { in: ["Unknown Vendor"], mode: "insensitive" } },
      }),
    );
    expect(capturedCreateData!.vendor).toEqual({ connect: { id: 1 } });
  });
});

describe("posDayKey and posDay: a POS date is the day it names, begun in the store's zone", () => {
  it.each([
    ["2026-04-21", "2026-04-21"],
    ["2026-04-21 15:42:00", "2026-04-21"],
    ["4/21/2026", "2026-04-21"],
    ["04/21/2026 3:42 PM", "2026-04-21"],
    ["Apr 21 2026", "2026-04-21"],
  ])("reads %p as %p", (cell, day) => {
    expect(posDayKey(cell)).toBe(day);
  });

  it.each([[""], [null], [undefined], ["not a date"], ["2026-02-30"], ["13/40/2026"]])(
    "reads no day from %p",
    (cell) => {
      expect(posDayKey(cell)).toBeUndefined();
    },
  );

  it("stores the start of that day in the store's zone, not 00:00 UTC", () => {
    // 00:00 UTC is 8pm the evening before in New York, so a store-time report read it then.
    expect(posDay("2026-04-21", "America/New_York")).toEqual(new Date("2026-04-21T04:00:00.000Z"));
    expect(posDay("1/21/2026", "America/New_York")).toEqual(new Date("2026-01-21T05:00:00.000Z"));
    expect(posDay("2026-04-21", "UTC")).toEqual(new Date("2026-04-21T00:00:00.000Z"));
    expect(posDay("", "America/New_York")).toBeUndefined();
  });
});

// /app/__tests__/tillVariance.test.ts
//
// A till's cash difference against the store's limits (docs/domains/pos.md,
// "Variance discipline"): exactly at a limit doesn't reach it, a cent over does,
// and an overage counts the same as a shortage.

import {
  DEFAULT_TILL_VARIANCE_LIMITS,
  classifyTillVariance,
  hasVarianceNote,
  tillVarianceLimitsProblem,
  varianceNoteRequiredMessage,
} from "@/lib/tillVariance";

const LIMITS = DEFAULT_TILL_VARIANCE_LIMITS;

describe("classifyTillVariance", () => {
  it.each([
    [0, false, false],
    [5.0, false, false],
    [5.01, true, false],
    [-5.01, true, false],
    [100.0, true, false],
    [100.01, true, true],
    [-162.4, true, true],
  ])("$%s: note %s, block %s", (variance, requiresNote, blocksRegister) => {
    expect(classifyTillVariance(variance, LIMITS)).toEqual({ requiresNote, blocksRegister });
  });

  it("judges by the store's own limits", () => {
    const store = { noteOver: 20, blockOver: 250 };
    expect(classifyTillVariance(15, store)).toEqual({
      requiresNote: false,
      blocksRegister: false,
    });
    expect(classifyTillVariance(-150, store)).toEqual({
      requiresNote: true,
      blocksRegister: false,
    });
    expect(classifyTillVariance(250.01, store).blocksRegister).toBe(true);
  });

  it("starts a store at the strict end", () => {
    expect(DEFAULT_TILL_VARIANCE_LIMITS).toEqual({ noteOver: 5, blockOver: 100 });
  });
});

describe("tillVarianceLimitsProblem", () => {
  it("takes amounts to the cent, the block above the note", () => {
    expect(tillVarianceLimitsProblem({ noteOver: 0, blockOver: 0.01 })).toBeNull();
    expect(tillVarianceLimitsProblem({ noteOver: 5.1, blockOver: 100 })).toBeNull();
  });

  it.each([
    [{ noteOver: -1, blockOver: 100 }],
    [{ noteOver: 5.001, blockOver: 100 }],
    [{ noteOver: "5", blockOver: 100 }],
    [{ noteOver: 5, blockOver: Number.NaN }],
    [{ noteOver: 5, blockOver: 100_000.01 }],
  ])("refuses %o", (limits) => {
    expect(tillVarianceLimitsProblem(limits)).toMatch(/amounts from 0/);
  });

  it("refuses a block at or below the note", () => {
    expect(tillVarianceLimitsProblem({ noteOver: 50, blockOver: 50 })).toMatch(/must be more than/);
  });
});

describe("hasVarianceNote", () => {
  it("is false for nothing or whitespace, true for any text", () => {
    expect([undefined, null, "", "   "].some(hasVarianceNote)).toBe(false);
    expect(hasVarianceNote("  counted twice, confirmed short  ")).toBe(true);
  });
});

describe("varianceNoteRequiredMessage", () => {
  it("names the difference without its sign, and the store's note limit", () => {
    const message = varianceNoteRequiredMessage(-12.5, { noteOver: 10, blockOver: 100 });
    expect(message).toContain("$12.50");
    expect(message).not.toContain("-$12.50");
    expect(message).toContain("$10.00");
  });
});

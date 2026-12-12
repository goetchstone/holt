// /app/__tests__/lib/sales/lineAmounts.test.ts

import { lineAmountProblem } from "@/lib/sales/lineAmounts";

describe("lineAmountProblem", () => {
  it("takes a positive quantity, a part-roll length, and a zero or positive price", () => {
    expect(lineAmountProblem(1, 0)).toBeNull();
    expect(lineAmountProblem(12.5, 89.99)).toBeNull();
  });

  // A negative line passes the discount check by its size: a credit with no PIN.
  it.each([
    [0, 10, "Quantity must be positive."],
    [-1, 10, "Quantity must be positive."],
    [Number.NaN, 10, "Quantity must be positive."],
    [1, -500, "Unit price must be zero or more."],
    [1, Number.NaN, "Unit price must be zero or more."],
  ])("refuses quantity %s at %s", (quantity, price, why) => {
    expect(lineAmountProblem(quantity, price)).toBe(why);
  });
});

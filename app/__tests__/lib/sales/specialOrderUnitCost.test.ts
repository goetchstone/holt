// /app/__tests__/lib/sales/specialOrderUnitCost.test.ts

import { specialOrderUnitCost } from "@/lib/sales/salePosShared";

describe("specialOrderUnitCost", () => {
  it("divides the sale line's cost by its quantity", () => {
    expect(specialOrderUnitCost(800, 2, 999)).toBe(400);
    expect(specialOrderUnitCost(999.99, 3, 0)).toBe(333.33);
  });

  it("prices a part roll by the unit", () => {
    expect(specialOrderUnitCost(154.38, 12.5, 0)).toBe(12.3504);
  });

  it("falls back to the catalog cost when the line has none", () => {
    expect(specialOrderUnitCost(0, 2, 410)).toBe(410);
    expect(specialOrderUnitCost(500, 0, 410)).toBe(410);
  });
});

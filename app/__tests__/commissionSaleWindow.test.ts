// /app/__tests__/commissionSaleWindow.test.ts
//
// COLLECTED is a CommissionCountsWhen value with no engine behind it. It used to
// fall through to the order date, so a plan set to it was paid as WRITTEN without
// a word. The window is the one place every commission sum passes, so it refuses.

import { saleWindowWhere } from "@/lib/commissionSales";

const FROM = new Date("2026-03-01T00:00:00Z");
const TO = new Date("2026-04-01T00:00:00Z");

describe("saleWindowWhere", () => {
  it("windows WRITTEN on the order date", () => {
    expect(saleWindowWhere("WRITTEN", FROM, TO)).toMatchObject({
      orderDate: { gte: FROM, lt: TO },
    });
  });

  it("windows DELIVERED on the delivery date", () => {
    const where = saleWindowWhere("DELIVERED", FROM, TO);
    expect(where).toMatchObject({ deliveredAt: { gte: FROM, lt: TO } });
    expect(where).not.toHaveProperty("orderDate");
  });

  it("refuses COLLECTED rather than counting it as WRITTEN", () => {
    expect(() => saleWindowWhere("COLLECTED", FROM, TO)).toThrow(/can't count yet/);
  });
});

// /app/__tests__/readySince.test.ts
//
// Ready to Deliver's Days Waiting (lib/delivery/readySince.ts): from when the
// order's last goods came in, or its order date when it needed no PO.

import { daysWaiting, readySince } from "@/lib/delivery/readySince";

const day = (iso: string) => new Date(`${iso}T15:00:00Z`);

describe("readySince", () => {
  it("is the order date when the order needed no purchase order", () => {
    expect(readySince(day("2026-11-01"), [])).toEqual(day("2026-11-01"));
    expect(readySince(null, [])).toBeNull();
  });

  it("is the last receipt across the order's purchase orders", () => {
    expect(
      readySince(day("2026-10-01"), [day("2026-11-20"), day("2026-12-03"), day("2026-11-28")]),
    ).toEqual(day("2026-12-03"));
  });

  it("is never before the order was written", () => {
    expect(readySince(day("2026-12-05"), [day("2026-12-01")])).toEqual(day("2026-12-05"));
  });

  it("isn't known when a purchase order has no receipt on record", () => {
    expect(readySince(day("2026-10-01"), [day("2026-12-01"), null])).toBeNull();
  });
});

describe("daysWaiting", () => {
  const now = day("2026-12-12");

  it("counts whole days, and never below 0", () => {
    expect(daysWaiting(day("2026-12-12"), now)).toBe(0);
    expect(daysWaiting(day("2026-12-09"), now)).toBe(3);
    expect(daysWaiting(day("2026-12-13"), now)).toBe(0);
  });

  it("is null when the day isn't known", () => {
    expect(daysWaiting(null, now)).toBeNull();
  });
});

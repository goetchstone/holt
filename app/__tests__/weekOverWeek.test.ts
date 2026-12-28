// /app/__tests__/weekOverWeek.test.ts
//
// Pure tests for the Weekly Summary week-over-week date math. Weeks are Sunday-aligned days on
// the store's calendar; "same week last year" is 52 weeks back; a week's sales are the instants
// from its Sunday's start to the next Sunday's in the store's zone.

import {
  startOfRetailWeek,
  lastCompleteWeekStart,
  weekEnd,
  weekRange,
  sameWeekLastYear,
  formatWeekRange,
} from "../src/lib/weekOverWeek";

const dow = (day: string) => new Date(`${day}T00:00:00.000Z`).getUTCDay();

describe("startOfRetailWeek", () => {
  it("snaps a midweek day back to its Sunday", () => {
    expect(startOfRetailWeek("2026-05-29")).toBe("2026-05-24"); // Fri → Sun
  });

  it("leaves a Sunday unchanged", () => {
    expect(startOfRetailWeek("2026-05-17")).toBe("2026-05-17");
  });

  it("crosses the year boundary", () => {
    expect(startOfRetailWeek("2026-01-03")).toBe("2025-12-28"); // Sat → Sun
  });

  it("always returns a Sunday", () => {
    for (const d of ["2026-05-29", "2026-02-14", "2026-12-31", "2025-07-04"]) {
      expect(dow(startOfRetailWeek(d))).toBe(0);
    }
  });
});

describe("lastCompleteWeekStart", () => {
  it("returns the Sunday that began the week before the current one", () => {
    // Fri 2026-05-29: the current week starts 05-24, the last complete one 05-17.
    expect(lastCompleteWeekStart("2026-05-29")).toBe("2026-05-17");
  });
});

describe("weekEnd", () => {
  it("is the Saturday that ends the week", () => {
    expect(weekEnd("2026-05-17")).toBe("2026-05-23");
  });
});

describe("weekRange", () => {
  const NY = "America/New_York";

  it("runs from the Sunday's start to the next Sunday's in the store's zone", () => {
    expect(weekRange("2026-05-17", NY)).toEqual({
      gte: new Date("2026-05-17T04:00:00.000Z"),
      lt: new Date("2026-05-24T04:00:00.000Z"),
    });
  });

  it("holds a Saturday evening sale in its own week, which a UTC week left out", () => {
    const { gte, lt } = weekRange("2026-05-17", NY);
    const saturdayEvening = new Date("2026-05-24T00:30:00.000Z"); // Sat 8:30pm EDT
    expect(saturdayEvening >= gte && saturdayEvening < lt).toBe(true);
    const nextSunday = new Date("2026-05-24T04:00:00.000Z"); // Sun 00:00 EDT
    expect(nextSunday < lt).toBe(false);
  });

  it("follows the zone across a clock change", () => {
    // 2026-11-01 is the US change back: the week starts in EDT and ends in EST.
    expect(weekRange("2026-11-01", NY)).toEqual({
      gte: new Date("2026-11-01T04:00:00.000Z"),
      lt: new Date("2026-11-08T05:00:00.000Z"),
    });
  });
});

describe("sameWeekLastYear", () => {
  it("is 52 weeks (364 days) back and keeps the weekday aligned", () => {
    const ly = sameWeekLastYear("2026-05-17");
    expect(ly).toBe("2025-05-18");
    expect(dow(ly)).toBe(0);
  });
});

describe("formatWeekRange", () => {
  it("renders the inclusive week range", () => {
    expect(formatWeekRange("2026-05-17")).toBe("May 17 – May 23, 2026");
    expect(formatWeekRange("2025-05-18")).toBe("May 18 – May 24, 2025");
  });
});

// /app/__tests__/lib/weeklyDashboardQuery.test.ts
// The weekly dashboard's query, built for the browser and read back the way Next builds
// req.query, so a department name with "&", "," or "+" survives the trip.

import { parseUrl } from "next/dist/shared/lib/router/utils/parse-url";
import { departmentsFromQuery, weeklyDashboardSearch } from "@/lib/reports/weeklyDashboardQuery";

const asNextReads = (search: string) => parseUrl(`/api/dashboard/weekly?${search}`).query;

describe("weeklyDashboardSearch", () => {
  it("brings every department name back whole, whatever it holds", () => {
    const names = [
      "Accessories & Decor",
      "Tables, Chairs",
      "Indoor+Outdoor",
      "100% Wool",
      "Rugs #2",
    ];
    const query = asNextReads(
      weeklyDashboardSearch({
        type: "department",
        departments: names,
        startDate: "2026-06-07",
        wow: true,
      }),
    );

    expect(departmentsFromQuery(query.departments)).toEqual(names);
    expect(query).toMatchObject({ type: "department", startDate: "2026-06-07", wow: "1" });
  });

  it("asks for every department by naming none", () => {
    const query = asNextReads(weeklyDashboardSearch({ type: "company", departments: [] }));

    expect(departmentsFromQuery(query.departments)).toEqual([]);
    expect(query).toEqual({ type: "company" });
  });

  it("keeps a single name a single name", () => {
    const query = asNextReads(
      weeklyDashboardSearch({ type: "company", departments: ["Living Room"] }),
    );

    expect(departmentsFromQuery(query.departments)).toEqual(["Living Room"]);
  });
});

describe("departmentsFromQuery", () => {
  it("reads nothing, an empty value or a list", () => {
    expect(departmentsFromQuery(undefined)).toEqual([]);
    expect(departmentsFromQuery("")).toEqual([]);
    expect(departmentsFromQuery("Rugs")).toEqual(["Rugs"]);
    expect(departmentsFromQuery(["Rugs", "", "Dining"])).toEqual(["Rugs", "Dining"]);
  });
});

// /app/src/lib/reports/weeklyDashboardQuery.ts
//
// The weekly dashboard's query string, written and read here only: one `departments`
// entry per name, so a name holding "&", "," or "+" reaches the filter whole.

export interface WeeklyDashboardParams {
  type: string;
  departments: readonly string[];
  startDate?: string;
  wow?: boolean;
}

/** The query for GET /api/dashboard/weekly; the caller writes the path. */
export function weeklyDashboardSearch(params: WeeklyDashboardParams): string {
  const search = new URLSearchParams({ type: params.type });
  for (const name of params.departments) search.append("departments", name);
  if (params.startDate) search.set("startDate", params.startDate);
  if (params.wow) search.set("wow", "1");
  return search.toString();
}

/** The department names a request chose; none means every department. */
export function departmentsFromQuery(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  return (Array.isArray(raw) ? raw : [raw]).filter((name) => name !== "");
}

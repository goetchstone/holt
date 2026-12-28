// /app/src/pages/api/dashboard/weekly.ts
//
// Backs two surfaces:
//   - /reports/dashboard (no startDate → current week, legacy behavior)
//   - /reports/weekly-summary (passes startDate + wow=1 → Sunday-aligned
//     week with same-week-last-year + foot-traffic comparison)
//
// The week-over-week extras only fire when wow=1, so the legacy
// dashboard's contract is unchanged.

import { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import {
  startOfRetailWeek,
  lastCompleteWeekStart,
  weekEnd,
  weekRange,
  sameWeekLastYear,
  formatWeekRange,
} from "@/lib/weekOverWeek";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { businessDayKey, isDayKey } from "@/lib/reports/businessDay";
import { visitorsByStoreLocation } from "@/lib/storeTraffic";
import { buildRows } from "@/lib/weeklySummaryRows";
import { logError } from "@/lib/logger";
import { COUNTED_ITEM_LINE, SALES_REVENUE_STATUSES } from "@/lib/salesOrderRevenue";
import { departmentsFromQuery } from "@/lib/reports/weeklyDashboardQuery";

// Canonical revenue scope. Was a local literal with the same three values;
// salesOrderRevenue.ts allows an inline copy only when deliberately NARROWER
// with a comment saying why, so a grep audit can tell that apart from
// "forgot RETURNED". This one was identical, so it was drift waiting to happen.
const SALES_STATUSES = SALES_REVENUE_STATUSES;

const getMonthName = (monthIndex: number) => {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return months[monthIndex];
};

/** A window of instants, half-open: `{ gte, lt }`, ready for a Prisma date filter. */
type Range = { gte: Date; lt: Date };

/**
 * Net sales per entity (store / department / supplier) for the window
 * `range`. Company groups by store location; department/supplier group
 * by the product's taxonomy.
 */
async function groupSales(
  range: Range,
  typeParam: string,
  deptFilter: string[],
): Promise<Map<string, number>> {
  const grouped = new Map<string, number>();

  if (typeParam === "company") {
    const storeGroups = await prisma.orderLineItem.findMany({
      where: {
        // Cancelled and replaced lines don't count (rule 33), and a gift card sold isn't sales.
        ...COUNTED_ITEM_LINE,
        salesOrder: {
          orderDate: range,
          status: { in: [...SALES_STATUSES] },
        },
        product: { department: { name: { in: deptFilter } } },
      },
      select: {
        netPrice: true,
        salesOrder: { select: { storeLocation: true, store: { select: { name: true } } } },
      },
    });
    for (const item of storeGroups) {
      const entityName = item.salesOrder.store?.name || item.salesOrder.storeLocation || "Unknown";
      grouped.set(entityName, (grouped.get(entityName) ?? 0) + Number(item.netPrice || 0));
    }
    return grouped;
  }

  const sales = await prisma.orderLineItem.groupBy({
    by: ["productId"],
    where: {
      ...COUNTED_ITEM_LINE,
      salesOrder: {
        orderDate: range,
        status: { in: [...SALES_STATUSES] },
      },
      product: { department: { name: { in: deptFilter } } },
    },
    _sum: { netPrice: true },
  });

  const productIds = sales.map((s) => s.productId).filter((id): id is number => id !== null);
  const products = await prisma.product.findMany({
    where: { id: { in: productIds } },
    select: {
      id: true,
      vendor: { select: { name: true } },
      department: { select: { name: true } },
    },
  });
  const productMap = new Map(products.map((p) => [p.id, p]));

  for (const sale of sales) {
    if (sale.productId === null) continue;
    const product = productMap.get(sale.productId);
    if (!product) continue;
    const entityName =
      typeParam === "supplier" ? product.vendor?.name || "N/A" : product.department?.name || "N/A";
    grouped.set(entityName, (grouped.get(entityName) ?? 0) + Number(sale._sum.netPrice || 0));
  }
  return grouped;
}

/**
 * Distinct sales transactions per store for [startDate, endDate]. Used
 * for the conversion rate (transactions ÷ door visitors). Counts ORDER
 * + FULFILLED orders only (a RETURNED order isn't a conversion) and is
 * NOT department-filtered — door traffic is whole-store, so conversion
 * compares whole-store transactions against whole-store visitors. Keyed
 * by the same entity name the company sales grouping uses.
 */
async function transactionsByStore(range: Range): Promise<Record<string, number>> {
  const orders = await prisma.salesOrder.findMany({
    where: {
      orderDate: range,
      status: { in: ["ORDER", "FULFILLED"] },
    },
    select: { storeLocation: true, store: { select: { name: true } } },
  });
  const counts: Record<string, number> = {};
  for (const o of orders) {
    const key = o.store?.name || o.storeLocation || "Unknown";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** A week of store days (YYYY-MM-DD) and the instants it covers, with its week last year. */
interface WeekWindow {
  start: string;
  end: string;
  range: Range;
  lyStart: string;
  lyEnd: string;
  lyRange: Range;
}

/** Resolve the report window on the store's calendar. wow snaps to a Sunday week (default:
 *  last complete week); legacy runs seven days from its startDate, or from today. */
function resolveWeekWindow(
  wow: boolean,
  selectedStartDate: string | undefined,
  timeZone: string,
): WeekWindow {
  const today = businessDayKey(new Date(), timeZone);
  let start: string;
  if (wow)
    start = selectedStartDate ? startOfRetailWeek(selectedStartDate) : lastCompleteWeekStart(today);
  else start = selectedStartDate ?? today;
  const lyStart = sameWeekLastYear(start);
  return {
    start,
    end: weekEnd(start),
    range: weekRange(start, timeZone),
    lyStart,
    lyEnd: weekEnd(lyStart),
    lyRange: weekRange(lyStart, timeZone),
  };
}

interface Comparisons {
  thisWeek: Map<string, number>;
  lastYear: Map<string, number>;
  trafficThis: Record<string, number>;
  trafficLast: Record<string, number>;
  transThis: Record<string, number>;
  transLast: Record<string, number>;
}

/** This week's sales + (wow only) last year's sales, foot traffic, and
 *  transaction counts (for conversion). */
async function loadComparisons(
  wow: boolean,
  typeParam: string,
  deptFilter: string[],
  win: WeekWindow,
): Promise<Comparisons> {
  const emptyMap = Promise.resolve(new Map<string, number>());
  const emptyRec = Promise.resolve<Record<string, number>>({});
  const [thisWeek, lastYear, trafficThis, trafficLast, transThis, transLast] = await Promise.all([
    groupSales(win.range, typeParam, deptFilter),
    wow ? groupSales(win.lyRange, typeParam, deptFilter) : emptyMap,
    wow ? visitorsByStoreLocation(win.range.gte, win.range.lt) : emptyRec,
    wow ? visitorsByStoreLocation(win.lyRange.gte, win.lyRange.lt) : emptyRec,
    wow ? transactionsByStore(win.range) : emptyRec,
    wow ? transactionsByStore(win.lyRange) : emptyRec,
  ]);
  return { thisWeek, lastYear, trafficThis, trafficLast, transThis, transLast };
}

/** Week-over-week response extras (labels + traffic totals), or {} legacy. */
function buildWowExtras(wow: boolean, win: WeekWindow, cmp: Comparisons) {
  if (!wow) return {};
  const sum = (rec: Record<string, number>) => Object.values(rec).reduce((s, v) => s + v, 0);
  return {
    weekLabel: formatWeekRange(win.start),
    lastYear: {
      weekStart: win.lyStart,
      weekEnd: win.lyEnd,
      label: formatWeekRange(win.lyStart),
    },
    traffic: {
      totalThisWeek: sum(cmp.trafficThis),
      totalLastYear: sum(cmp.trafficLast),
      byStoreThisWeek: cmp.trafficThis,
      byStoreLastYear: cmp.trafficLast,
    },
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    const typeParam = (req.query.type as string)?.toLowerCase() || "company";
    const departmentsQuery = departmentsFromQuery(req.query.departments);
    const selectedStartDate = req.query.startDate as string | undefined;
    const wow = req.query.wow === "1"; // week-over-week mode (weekly-summary)

    if (selectedStartDate !== undefined && !isDayKey(selectedStartDate)) {
      return res.status(400).json({ error: "startDate must be a date written YYYY-MM-DD." });
    }

    const win = resolveWeekWindow(wow, selectedStartDate, await getBusinessTimeZone());
    const reportDays = 7;
    const [reportYear, reportMonth] = win.start.split("-").map(Number);
    const reportMonthName = getMonthName(reportMonth - 1);
    const daysInMonth = new Date(Date.UTC(reportYear, reportMonth, 0)).getUTCDate();

    const distinctDepartments = await prisma.orderLineItem.findMany({
      where: {
        ...COUNTED_ITEM_LINE,
        salesOrder: {
          orderDate: win.range,
          status: { in: [...SALES_STATUSES] },
        },
      },
      select: { product: { select: { department: { select: { name: true } } } } },
      distinct: ["productId"],
    });
    const availableDepartments = [
      ...new Set(
        distinctDepartments.map((d) => d.product?.department?.name).filter((d): d is string => !!d),
      ),
    ].sort((a, b) => a.localeCompare(b));

    const deptFilter = departmentsQuery.length > 0 ? departmentsQuery : availableDepartments;

    const cmp = await loadComparisons(wow, typeParam, deptFilter, win);

    const goals = await prisma.salesGoals.findMany({
      where: { year: reportYear, goalType: { equals: typeParam, mode: "insensitive" } },
    });
    const annualGoals = new Map(goals.map((g) => [g.entityName, g.annualGoal]));
    const monthlyPercentage = await prisma.monthlySalesPercentage.findUnique({
      where: { year_month: { year: reportYear, month: reportMonthName } },
    });
    const monthPercent = monthlyPercentage ? monthlyPercentage.percentage / 100 : 0;

    // Entity set = this week, unioned with last year when comparing so a
    // store/dept that sold last year but not this week still shows (as a drop).
    const entityNames = new Set<string>(cmp.thisWeek.keys());
    if (wow) for (const k of cmp.lastYear.keys()) entityNames.add(k);

    const rows = buildRows({
      entityNames,
      thisWeek: cmp.thisWeek,
      lastYear: cmp.lastYear,
      annualGoals,
      monthPercent,
      daysInMonth,
      reportDays,
      wow,
      typeParam,
      trafficThis: cmp.trafficThis,
      trafficLast: cmp.trafficLast,
      transThis: cmp.transThis,
      transLast: cmp.transLast,
    });

    return res.status(200).json({
      weekStart: win.start,
      weekEnd: win.end,
      rows,
      availableDepartments,
      ...buildWowExtras(wow, win, cmp),
    });
  } catch (e) {
    logError("Dashboard weekly API error", e);
    res.status(500).json({ error: "Dashboard query failed" });
  }
}

// Report data read on screen — net sales, goal attainment and margin-adjacent
// figures for both /reports/dashboard and /reports/weekly-summary, which is
// `reporting.read` (the Reports hub's own gate, navPermissions.ts). Downloading
// it is the separate, sensitive `reporting.export`; gating the on-screen read on
// that would lock out Designers and Marketing, who run this report today.
export default requirePermission("reporting.read", handler);

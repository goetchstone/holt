// /app/src/lib/reports/taxSummary.ts
//
// Tax summary report: tax collected by month, store, and jurisdiction, sourced
// from invoices (by invoice date, not payment date). Extracted from the Pages
// API so the App Router page + tRPC procedure share one source of truth.
// SALES_REVENUE_STATUSES equivalent: ORDER / FULFILLED / RETURNED — RETURNED is
// included so refunded tax nets out. Days and months are the store's
// (AppSettings.timezone): an invoice made on a December evening is December's.

import { SalesOrderStatus, type PrismaClient } from "@prisma/client";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { round2 } from "@/lib/money";
import { businessDayKey, businessDayRange } from "@/lib/reports/businessDay";

export interface TaxSummaryResponse {
  dateRange: { start: string; end: string };
  totals: {
    taxCollected: number;
    invoiceCount: number;
    orderCount: number;
  };
  byMonth: Array<{ month: string; taxCollected: number; invoiceCount: number }>;
  byStore: Array<{ store: string; taxCollected: number; invoiceCount: number }>;
  byJurisdiction: Array<{
    jurisdiction: string;
    taxRate: number | null;
    taxCollected: number;
    invoiceCount: number;
  }>;
}

export interface TaxSummaryParams {
  /** YYYY-MM-DD, store days, both ends included. */
  startDate?: string;
  endDate?: string;
  /** The store's zone; read from AppSettings when not given. */
  timeZone?: string;
}

const COUNTED_STATUSES: SalesOrderStatus[] = [
  SalesOrderStatus.ORDER,
  SalesOrderStatus.FULFILLED,
  SalesOrderStatus.RETURNED,
];

export async function getTaxSummary(
  prisma: PrismaClient,
  params: TaxSummaryParams = {},
): Promise<TaxSummaryResponse> {
  const timeZone = params.timeZone ?? (await getBusinessTimeZone());
  const today = businessDayKey(new Date(), timeZone);
  const startStr = params.startDate || `${today.slice(0, 4)}-01-01`;
  const endStr = params.endDate || today;

  const invoices = await prisma.invoice.findMany({
    where: {
      invoiceDate: {
        gte: businessDayRange(startStr, timeZone).gte,
        lt: businessDayRange(endStr, timeZone).lt,
      },
      salesOrder: { status: { in: COUNTED_STATUSES } },
    },
    select: {
      id: true,
      invoiceDate: true,
      taxAmount: true,
      salesOrderId: true,
      salesOrder: {
        select: {
          storeLocation: true,
          taxDistrict: {
            select: {
              shortName: true,
              rules: { select: { taxRate: true }, orderBy: { sortOrder: "asc" }, take: 1 },
            },
          },
          taxExemptReason: { select: { name: true } },
        },
      },
    },
  });

  const monthMap = new Map<string, { taxCollected: number; invoiceCount: number }>();
  const storeMap = new Map<string, { taxCollected: number; invoiceCount: number }>();
  const jurisdictionMap = new Map<
    string,
    { taxCollected: number; invoiceCount: number; taxRate: number | null }
  >();
  const orderIds = new Set<number>();

  let totalTax = 0;

  for (const inv of invoices) {
    // Legacy furniture tax report is per-SalesOrder; skip order-less invoices
    // (e.g. services invoices) now that Invoice.salesOrderId is optional.
    if (inv.salesOrderId == null || !inv.salesOrder) continue;
    const tax = Number(inv.taxAmount);

    totalTax += tax;
    orderIds.add(inv.salesOrderId);

    const month = businessDayKey(inv.invoiceDate, timeZone).slice(0, 7);
    const monthEntry = monthMap.get(month) ?? { taxCollected: 0, invoiceCount: 0 };
    monthEntry.taxCollected += tax;
    monthEntry.invoiceCount += 1;
    monthMap.set(month, monthEntry);

    const store = inv.salesOrder.storeLocation ?? "Unknown";
    const storeEntry = storeMap.get(store) ?? { taxCollected: 0, invoiceCount: 0 };
    storeEntry.taxCollected += tax;
    storeEntry.invoiceCount += 1;
    storeMap.set(store, storeEntry);

    const district = inv.salesOrder.taxDistrict;
    const exemptReason = inv.salesOrder.taxExemptReason;
    let jurisdictionKey: string;
    let taxRate: number | null = null;
    // Exempt first. An exempt order still records the district it would have
    // been taxed in (lib/tax/resolveTaxRate.ts), so checking the district first
    // filed every exempt sale under that district as a $0 taxable one.
    if (exemptReason) {
      jurisdictionKey = `Exempt - ${exemptReason.name}`;
    } else if (district) {
      const rate = district.rules[0]?.taxRate;
      taxRate = rate != null ? Number(rate) : null;
      jurisdictionKey =
        taxRate != null
          ? `${district.shortName} ${(taxRate * 100).toFixed(2)}%`
          : district.shortName;
    } else {
      jurisdictionKey = "Unknown";
    }
    const jEntry = jurisdictionMap.get(jurisdictionKey) ?? {
      taxCollected: 0,
      invoiceCount: 0,
      taxRate,
    };
    jEntry.taxCollected += tax;
    jEntry.invoiceCount += 1;
    jurisdictionMap.set(jurisdictionKey, jEntry);
  }

  const byMonth = [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({
      month,
      taxCollected: round2(v.taxCollected),
      invoiceCount: v.invoiceCount,
    }));

  const byStore = [...storeMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([store, v]) => ({
      store,
      taxCollected: round2(v.taxCollected),
      invoiceCount: v.invoiceCount,
    }));

  const byJurisdiction = [...jurisdictionMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([jurisdiction, v]) => ({
      jurisdiction,
      taxRate: v.taxRate,
      taxCollected: round2(v.taxCollected),
      invoiceCount: v.invoiceCount,
    }));

  return {
    dateRange: { start: startStr, end: endStr },
    totals: {
      taxCollected: round2(totalTax),
      invoiceCount: invoices.length,
      orderCount: orderIds.size,
    },
    byMonth,
    byStore,
    byJurisdiction,
  };
}

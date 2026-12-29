// /app/src/lib/reports/openOrders.ts
//
// Open-orders report query, extracted from the Pages API handler so it can be
// shared by the App Router server component AND the tRPC procedure (and the
// legacy REST route during migration) — one source of truth (CLAUDE.md rule 6).
// Pure data access: takes the prisma client, returns the typed report shape.
// No HTTP, no framework types — unit/integration testable on its own.

import type { PrismaClient } from "@prisma/client";
import { PurchaseOrderStatus } from "@prisma/client";
import { computeTotalPaid, countedPaymentWhere } from "@/lib/paymentBalance";
import { round2 } from "@/lib/money";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { businessDayKey, dbDateToDayKey } from "@/lib/reports/businessDay";

export interface OpenOrdersReport {
  purchaseOrders: Array<{
    id: number;
    poNumber: string;
    vendor: string;
    orderDate: string;
    expectedDate: string | null;
    totalCost: number;
    itemCount: number;
    status: string;
    daysOpen: number;
    isOverdue: boolean;
  }>;
  summary: {
    totalPOs: number;
    totalValue: number;
    overduePOs: number;
    overdueValue: number;
  };
  customerDeposits: {
    totalOutstanding: number;
    orderCount: number;
  };
}

/** The report as a viewer without "View cost" receives it: PO values left out,
 *  counts, dates and customer deposits kept. */
export interface OpenOrdersForCaller {
  purchaseOrders: Array<Omit<OpenOrdersReport["purchaseOrders"][number], "totalCost">>;
  summary: Pick<OpenOrdersReport["summary"], "totalPOs" | "overduePOs">;
  customerDeposits: OpenOrdersReport["customerDeposits"];
}

/**
 * The report for one viewer: whole for a holder of "View cost"; without the PO
 * values (each order's total, the open and overdue totals) for anyone else.
 * Customer deposits are what customers paid, not what the store pays, so they
 * stay. The response says which (`costVisible`).
 */
export function openOrdersForCaller(
  report: OpenOrdersReport,
  showCost: boolean,
): (OpenOrdersReport | OpenOrdersForCaller) & { costVisible: boolean } {
  if (showCost) return { ...report, costVisible: true };
  return {
    purchaseOrders: report.purchaseOrders.map((po) => {
      const copy: Partial<typeof po> = { ...po };
      delete copy.totalCost;
      return copy as Omit<typeof po, "totalCost">;
    }),
    summary: { totalPOs: report.summary.totalPOs, overduePOs: report.summary.overduePOs },
    customerDeposits: report.customerDeposits,
    costVisible: false,
  };
}

const CLOSED_STATUSES: PurchaseOrderStatus[] = [
  PurchaseOrderStatus.RECEIVED_FULL,
  PurchaseOrderStatus.CANCELLED,
];

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export async function getOpenOrdersReport(prisma: PrismaClient): Promise<OpenOrdersReport> {
  const nowMs = Date.now();
  const timeZone = await getBusinessTimeZone();
  const today = businessDayKey(new Date(nowMs), timeZone);

  const [rawPOs, depositOrders] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: { status: { notIn: CLOSED_STATUSES } },
      select: {
        id: true,
        poNumber: true,
        vendor: { select: { name: true } },
        orderDate: true,
        expectedDelivery: true,
        status: true,
        lineItems: { select: { orderedQuantity: true, unitCost: true } },
      },
      orderBy: { orderDate: "asc" },
    }),
    // What customers have paid on open orders, from the payments themselves. This read the
    // stored `SalesOrder.totalPaid`, which only the import writes, so a deposit taken in
    // Holt never counted.
    prisma.salesOrder.findMany({
      where: { status: "ORDER" },
      select: {
        payments: {
          where: countedPaymentWhere(),
          select: { paymentAmount: true, isRefund: true, status: true },
        },
      },
    }),
  ]);

  const purchaseOrders = rawPOs.map((po) => {
    const totalCost = po.lineItems.reduce(
      (sum, li) => sum + Number(li.unitCost || 0) * Number(li.orderedQuantity || 0),
      0,
    );
    const itemCount = po.lineItems.reduce((sum, li) => sum + Number(li.orderedQuantity || 0), 0);
    const daysOpen = Math.floor((nowMs - new Date(po.orderDate).getTime()) / MS_PER_DAY);
    // The expected date holds a day: late once the store's today is past it, not from the
    // evening before.
    const expectedDay = dbDateToDayKey(po.expectedDelivery);
    const isOverdue = expectedDay !== null && expectedDay < today;

    return {
      id: po.id,
      poNumber: po.poNumber,
      vendor: po.vendor.name,
      orderDate: businessDayKey(po.orderDate, timeZone),
      expectedDate: expectedDay,
      totalCost: round2(totalCost),
      itemCount: Math.round(itemCount),
      status: po.status,
      daysOpen,
      isOverdue,
    };
  });

  const summary = purchaseOrders.reduce(
    (acc, po) => {
      acc.totalPOs += 1;
      acc.totalValue += po.totalCost;
      if (po.isOverdue) {
        acc.overduePOs += 1;
        acc.overdueValue += po.totalCost;
      }
      return acc;
    },
    { totalPOs: 0, totalValue: 0, overduePOs: 0, overdueValue: 0 },
  );
  summary.totalValue = round2(summary.totalValue);
  summary.overdueValue = round2(summary.overdueValue);

  const deposits = depositOrders
    .map((o) =>
      round2(
        computeTotalPaid(o.payments.map((p) => ({ ...p, paymentAmount: Number(p.paymentAmount) }))),
      ),
    )
    .filter((paid) => paid > 0);
  const totalOutstanding = deposits.reduce((sum, paid) => sum + paid, 0);

  return {
    purchaseOrders,
    summary,
    customerDeposits: {
      totalOutstanding: round2(totalOutstanding),
      orderCount: deposits.length,
    },
  };
}

// /app/src/lib/reports/poGaps.ts
//
// Open PO gaps report: open purchase orders missing an expected ship date (ESD)
// or a vendor acknowledgement. Extracted from the Pages API so the App Router
// page + any caller share one source of truth. Furniture-type lines are flagged
// because accessories/apparel don't require ESD/ack.

import type { PrismaClient } from "@prisma/client";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { businessDayKey } from "@/lib/reports/businessDay";

const FURNITURE_DEPTS = new Set([
  "Furniture",
  "Outdoor Furniture",
  "Dining Room",
  "Bedroom",
  "Window Treatments",
]);

export interface PoGapRow {
  id: number;
  poNumber: string;
  vendorName: string;
  orderDate: string;
  expectedDelivery: string | null;
  vendorAckNumber: string | null;
  vendorAckDate: string | null;
  status: string;
  lineItemCount: number;
  totalCost: number;
  missingESD: boolean;
  missingAck: boolean;
  hasFurniture: boolean;
}

export interface PoGapsResult {
  total: number;
  missingESD: number;
  missingAck: number;
  missingESDFurniture: number;
  missingAckFurniture: number;
  rows: PoGapRow[];
}

/** The report as a viewer without "View cost" receives it: each PO's cost left
 *  out; the gap flags, dates and counts kept. */
export interface PoGapsForCaller extends Omit<PoGapsResult, "rows"> {
  rows: Array<Omit<PoGapRow, "totalCost">>;
}

/**
 * The report for one viewer: whole for a holder of "View cost"; without each
 * PO's cost for anyone else. Rows keep their order-date order either way, so
 * nothing about the order depends on cost. The response says which
 * (`costVisible`).
 */
export function poGapsForCaller(
  result: PoGapsResult,
  showCost: boolean,
): (PoGapsResult | PoGapsForCaller) & { costVisible: boolean } {
  if (showCost) return { ...result, costVisible: true };
  return {
    total: result.total,
    missingESD: result.missingESD,
    missingAck: result.missingAck,
    missingESDFurniture: result.missingESDFurniture,
    missingAckFurniture: result.missingAckFurniture,
    rows: result.rows.map((row) => {
      const copy: Partial<PoGapRow> = { ...row };
      delete copy.totalCost;
      return copy as Omit<PoGapRow, "totalCost">;
    }),
    costVisible: false,
  };
}

export async function getPoGaps(prisma: PrismaClient): Promise<PoGapsResult> {
  const timeZone = await getBusinessTimeZone();
  const openPOs = await prisma.purchaseOrder.findMany({
    where: { status: { in: ["CONFIRMED", "RECEIVED_PARTIAL"] } },
    include: {
      vendor: { select: { name: true } },
      lineItems: {
        select: {
          id: true,
          partNo: true,
          productName: true,
          orderedQuantity: true,
          unitCost: true,
          product: { select: { department: { select: { id: true, name: true } } } },
        },
      },
    },
    orderBy: { orderDate: "asc" },
  });

  const rows: PoGapRow[] = openPOs.map((po) => {
    const hasFurniture = po.lineItems.some((li) =>
      FURNITURE_DEPTS.has(li.product?.department?.name ?? ""),
    );

    return {
      id: po.id,
      poNumber: po.poNumber,
      vendorName: po.vendor.name,
      orderDate: businessDayKey(po.orderDate, timeZone),
      expectedDelivery: po.expectedDelivery?.toISOString().slice(0, 10) ?? null,
      vendorAckNumber: po.vendorAckNumber,
      vendorAckDate: po.vendorAckDate?.toISOString().slice(0, 10) ?? null,
      status: po.status,
      lineItemCount: po.lineItems.length,
      totalCost: po.lineItems.reduce((sum, li) => sum + Number(li.unitCost || 0), 0),
      missingESD: !po.expectedDelivery,
      missingAck: !po.vendorAckNumber,
      hasFurniture,
    };
  });

  return {
    total: rows.length,
    missingESD: rows.filter((r) => r.missingESD).length,
    missingAck: rows.filter((r) => r.missingAck).length,
    missingESDFurniture: rows.filter((r) => r.missingESD && r.hasFurniture).length,
    missingAckFurniture: rows.filter((r) => r.missingAck && r.hasFurniture).length,
    rows,
  };
}

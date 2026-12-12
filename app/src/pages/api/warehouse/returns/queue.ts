// /app/src/pages/api/warehouse/returns/queue.ts

import { NextApiRequest, NextApiResponse } from "next";
import { requirePermission } from "@/lib/auth/requireAuth";
import { prisma } from "@/lib/prisma";
import { toQty } from "@/lib/inventory/quantity";
import type { ReturnStatus } from "@prisma/client";
import { logError } from "@/lib/logger";
import { TO_RECEIVE_STATUSES } from "@/lib/returns/receiveStep";

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }

  const tab = (req.query.tab as string) || "all";

  let statusFilter: ReturnStatus[] = [];
  switch (tab) {
    // Every return not back yet, pickups and drop-offs alike, so each has a way in.
    case "receive":
      statusFilter = [...TO_RECEIVE_STATUSES];
      break;
    // Only what's back: a piece still on the truck can't be inspected.
    case "inspection":
      statusFilter = ["RECEIVED"];
      break;
    case "decision":
      statusFilter = ["INSPECTED"];
      break;
    default:
      statusFilter = ["INITIATED", "PICKUP_SCHEDULED", "PICKUP_COMPLETED", "RECEIVED", "INSPECTED"];
  }

  try {
    const returns = await prisma.return.findMany({
      where: {
        status: { in: statusFilter },
      },
      include: {
        salesOrder: { select: { orderno: true } },
        customer: { select: { firstName: true, lastName: true } },
        receivedLocation: { select: { name: true } },
      },
      orderBy: { created: "asc" },
    });

    const mapped = returns.map((r) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      status: r.status,
      reason: r.reason,
      orderno: r.salesOrder.orderno,
      customerName: r.customer
        ? `${r.customer.firstName || ""} ${r.customer.lastName || ""}`.trim()
        : "",
      productName: r.productName,
      quantity: toQty(r.quantity),
      pickupRequired: r.pickupRequired,
      pickupDate: r.pickupDate,
      inspectionCondition: r.inspectionCondition,
      inspectionNotes: r.inspectionNotes,
      receivedLocationName: r.receivedLocation?.name || null,
      created: r.created,
    }));

    return res.status(200).json({ returns: mapped });
  } catch (error) {
    logError("Error fetching return queue", error);
    return res.status(500).json({ error: "Failed to fetch return queue" });
  }
}

// The warehouse-side view of the same return rows /api/returns lists (same
// INITIATED/PICKUP_SCHEDULED/PICKUP_COMPLETED/RECEIVED/INSPECTED vocabulary),
// so it takes the same capability as returns/index.ts.
export default requirePermission("sales.return", handler);

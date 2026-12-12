// /app/src/pages/api/returns/index.ts

import { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission } from "@/lib/auth/requireAuth";
import { prisma } from "@/lib/prisma";
import { toQty } from "@/lib/inventory/quantity";
import { parseQty } from "@/lib/inventory/qtyInput";
import { generateReturnNumber } from "@/lib/returnService";
import { logError } from "@/lib/logger";
import { deliveryFeeLineEditProblem } from "@/lib/delivery/deliveryFee";
import { giftCardLineEditProblem } from "@/lib/sales/giftCardLines";

export async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method === "GET") {
    return handleGet(req, res);
  } else if (req.method === "POST") {
    return handlePost(req, res, session.user?.email || null);
  }

  res.setHeader("Allow", ["GET", "POST"]);
  return res.status(405).end(`Method ${req.method} Not Allowed`);
}

async function handleGet(req: NextApiRequest, res: NextApiResponse) {
  const page = Number.parseInt(req.query.page as string) || 1;
  const limit = Number.parseInt(req.query.limit as string) || 10;
  const search = (req.query.search as string) || "";
  const status = req.query.status as string | undefined;
  const filter = (req.query.filter as string) || "all";

  const activeStatuses = [
    "INITIATED",
    "PICKUP_SCHEDULED",
    "PICKUP_COMPLETED",
    "RECEIVED",
    "INSPECTED",
  ];
  const completedStatuses = ["RESTOCKED", "WRITTEN_OFF", "CLOSED", "CANCELLED"];

  const where: any = {};

  if (status) {
    where.status = status;
  } else if (filter === "active") {
    where.status = { in: activeStatuses };
  } else if (filter === "completed") {
    where.status = { in: completedStatuses };
  }

  if (search) {
    where.OR = [
      { returnNumber: { contains: search, mode: "insensitive" } },
      { salesOrder: { orderno: { contains: search, mode: "insensitive" } } },
      { customer: { firstName: { contains: search, mode: "insensitive" } } },
      { customer: { lastName: { contains: search, mode: "insensitive" } } },
      { productName: { contains: search, mode: "insensitive" } },
    ];
  }

  try {
    const [returns, total] = await Promise.all([
      prisma.return.findMany({
        where,
        include: {
          salesOrder: { select: { orderno: true } },
          customer: { select: { firstName: true, lastName: true } },
        },
        orderBy: { created: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.return.count({ where }),
    ]);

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
      created: r.created,
    }));

    return res.status(200).json({ returns: mapped, total });
  } catch (error) {
    logError("Error fetching returns", error);
    return res.status(500).json({ error: "Failed to fetch returns" });
  }
}

async function handlePost(req: NextApiRequest, res: NextApiResponse, changedBy: string | null) {
  const {
    salesOrderId,
    lineItemId,
    reason,
    reasonNotes,
    pickupRequired,
    pickupAddressId,
    pickupDate,
    pickupTimeSlot,
    quantity,
  } = req.body;

  if (!salesOrderId || !reason) {
    return res.status(400).json({ error: "salesOrderId and reason are required" });
  }
  // The day the customer asked for; going on a run sets the real one.
  const requestedPickup = pickupRequired && pickupDate ? new Date(pickupDate) : null;
  if (requestedPickup && Number.isNaN(requestedPickup.getTime())) {
    return res.status(400).json({ error: "Pickup date isn't a date." });
  }

  try {
    const order = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: Number.parseInt(salesOrderId) },
      include: {
        customer: { select: { id: true } },
        lineItems: {
          where: lineItemId ? { id: Number.parseInt(lineItemId) } : undefined,
          select: {
            id: true,
            productId: true,
            productName: true,
            partNo: true,
            orderedQuantity: true,
          },
        },
      },
    });

    const lineItem = lineItemId
      ? order.lineItems.find((li) => li.id === Number.parseInt(lineItemId))
      : null;
    // A delivery fee is not goods to send back. Refunding one after the
    // order is handed over is not built yet (ROADMAP GAP-09), and returning
    // it here would book its reversal to no account.
    if (lineItem) {
      const feeLine = await deliveryFeeLineEditProblem(prisma, lineItem.id);
      if (feeLine) {
        return res.status(409).json({
          error:
            "A delivery fee isn't goods to return. Until the order is handed over, change or remove it under Delivery fee on the order.",
        });
      }
      // A gift card line isn't returned: gift cards aren't refunded
      // (lib/sales/giftCardLines.ts).
      const cardLine = await giftCardLineEditProblem(prisma, lineItem.id, "return");
      if (cardLine) return res.status(409).json({ error: cardLine });
    }

    const returnNumber = await generateReturnNumber();

    const result = await prisma.$transaction(async (tx) => {
      const ret = await tx.return.create({
        data: {
          returnNumber,
          reason,
          reasonNotes: reasonNotes || undefined,
          salesOrderId: order.id,
          lineItemId: lineItem?.id,
          customerId: order.customer?.id,
          productId: lineItem?.productId,
          productName: lineItem?.productName,
          partNo: lineItem?.partNo,
          // A part roll returns as a length: parsed, never truncated.
          quantity: quantity != null && quantity !== "" ? (parseQty(quantity) ?? 1) : 1,
          pickupRequired: pickupRequired || false,
          pickupAddressId: pickupAddressId ? Number.parseInt(pickupAddressId) : undefined,
          pickupDate: requestedPickup ?? undefined,
          pickupTimeSlot:
            pickupRequired && typeof pickupTimeSlot === "string" && pickupTimeSlot
              ? pickupTimeSlot.slice(0, 20)
              : undefined,
          createdBy: changedBy,
        },
      });

      await tx.orderChangeLog.create({
        data: {
          salesOrderId: order.id,
          lineItemId: lineItem?.id,
          changeType: "RETURN_INITIATED",
          newValue: returnNumber,
          reason: `${reason}${reasonNotes ? `: ${reasonNotes}` : ""}`,
          changedBy,
        },
      });

      return ret;
    });

    return res.status(201).json({ ...result, quantity: toQty(result.quantity) });
  } catch (error) {
    logError("Error creating return", error);
    return res.status(500).json({ error: "Failed to create return" });
  }
}

export default requirePermission("sales.return", handler);

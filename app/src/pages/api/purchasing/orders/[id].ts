// /app/src/pages/api/purchasing/orders/[id].ts
//
//   GET  one purchase order for its detail screen and the Receive screen.
//        "View purchasing", the key both the PO list and this screen are on
//        (pagePermissions.ts); cost only for a holder of "View cost".
//   PUT  status, acknowledgement, dates and notes. "Receive stock" (the
//        warehouse marks what it has) or "Write purchase orders" (the buyer).

import { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { canViewCost, WITH_COST } from "@/lib/auth/costVisibility";
import { logError } from "@/lib/logger";
import { confirmProblem, poEditProblem } from "@/lib/purchasing/purchaseOrderShared";
import { poLandedUnitCosts } from "@/lib/purchasing/landedCost";
import { rlNumber } from "@/lib/purchasing/purchaseJournalShared";
import { getAppSettings } from "@/lib/appSettings";
import { addressLines, customerName } from "@/lib/purchasing/dropShip";

export async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  access: CallerAccess,
) {
  const { id } = req.query;
  if (!id || typeof id !== "string") {
    return res.status(400).json({ error: "Purchase order ID is required." });
  }

  const poId = Number.parseInt(id, 10);
  if (Number.isNaN(poId)) {
    return res.status(400).json({ error: "Invalid purchase order ID." });
  }

  if (req.method === "GET") {
    return handleGet(poId, res, canViewCost(access));
  }

  if (req.method === "PUT") {
    return handlePut(poId, req, res, session);
  }

  return res.status(405).json({ error: "Method not allowed" });
}

// Unit costs, line totals and receipt costs for a holder of "View cost"; the
// same order without them for anyone else. Receiving does not need cost.
const readGate = requirePermission("purchasing.read", handler, WITH_COST);
const writeGate = requirePermission(
  { anyOf: ["purchasing.receive", "purchasing.write"] },
  handler,
  WITH_COST,
);

export default async function route(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === "GET") return readGate(req, res);
  return writeGate(req, res);
}

async function handleGet(poId: number, res: NextApiResponse, showCost: boolean) {
  try {
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: poId },
      include: {
        vendor: {
          select: {
            id: true,
            name: true,
            email: true,
            contacts: {
              where: { email: { not: null } },
              orderBy: [{ isPrimary: "desc" }, { id: "asc" }],
              take: 1,
              select: { email: true },
            },
          },
        },
        shipTo: { select: { id: true, name: true } },
        dropShipAddress: {
          select: {
            address1: true,
            address2: true,
            city: true,
            state: true,
            zip: true,
            customer: { select: { firstName: true, lastName: true } },
          },
        },
        salesOrder: {
          select: {
            id: true,
            orderno: true,
            customer: { select: { firstName: true, lastName: true } },
          },
        },
        lineItems: {
          include: {
            product: { select: { id: true, name: true, productNumber: true } },
            productVariant: { select: { id: true, upc: true, size: true, color: true } },
            orderLineItem: {
              select: { salesOrder: { select: { orderno: true } } },
            },
            receivingRecords: {
              orderBy: { receivedDate: "desc" },
              include: { receivingLog: { select: { id: true, invoiceReference: true } } },
            },
          },
        },
      },
    });

    if (!po) {
      return res.status(404).json({ error: "Purchase order not found." });
    }
    // Each line's landed unit cost from the PO's charges (GAP-02), for a
    // holder of "View cost" only.
    const landed = showCost ? await poLandedUnitCosts(prisma, poId) : null;
    const charges = showCost
      ? await prisma.purchaseOrderCharge.findMany({
          where: { purchaseOrderId: poId },
          orderBy: { id: "asc" },
          select: {
            id: true,
            description: true,
            amount: true,
            splitBy: true,
            created: true,
            createdBy: true,
          },
        })
      : null;

    const receivedCount = po.lineItems.reduce((n, l) => n + l.receivingRecords.length, 0);
    return res.status(200).json({
      id: po.id,
      poNumber: po.poNumber,
      vendor: { id: po.vendor.id, name: po.vendor.name },
      // Where an email of this PO goes unless the sender changes it.
      vendorEmail: po.vendor.email?.trim() || po.vendor.contacts[0]?.email?.trim() || null,
      shipTo: po.shipTo,
      // Drop ship (GAP-20): who and where the vendor delivers instead of a store.
      dropShipTo: po.dropShipAddress
        ? [customerName(po.dropShipAddress.customer), ...addressLines(po.dropShipAddress)].join(
            ", ",
          )
        : null,
      isReturn: po.isReturn,
      // Why the PO's lines can't be changed, or null when they can (GAP-01).
      editProblem: poEditProblem({ status: po.status, isReturn: po.isReturn, receivedCount }),
      salesOrder: po.salesOrder
        ? {
            id: po.salesOrder.id,
            orderno: po.salesOrder.orderno,
            customerName: po.salesOrder.customer
              ? `${po.salesOrder.customer.firstName ?? ""} ${po.salesOrder.customer.lastName ?? ""}`.trim()
              : null,
          }
        : null,
      orderDate: po.orderDate,
      expectedDelivery: po.expectedDelivery,
      estimatedShipDate: po.estimatedShipDate,
      vendorAckNumber: po.vendorAckNumber,
      vendorAckDate: po.vendorAckDate,
      status: po.status,
      notes: po.notes,
      created: po.created,
      updated: po.updated,
      costVisible: showCost,
      // The split a new landed charge starts at (Settings > Landed cost).
      defaultSplit: (await getAppSettings()).landedCostSplit,
      ...(charges ? { charges: charges.map((c) => ({ ...c, amount: Number(c.amount) })) } : {}),
      lineItems: po.lineItems.map((item) => {
        const totalReceived = item.receivingRecords.reduce(
          (sum, r) => sum + Number(r.quantityReceived),
          0,
        );
        return {
          id: item.id,
          partNo: item.partNo,
          productName: item.product?.name || item.productName,
          productId: item.productId,
          productNumber: item.product?.productNumber,
          orderedQuantity: Number(item.orderedQuantity),
          ...(showCost
            ? {
                unitCost: Number(item.unitCost),
                lineTotal: Number(item.orderedQuantity) * Number(item.unitCost),
                landedUnitCost: landed?.get(item.id) ?? null,
              }
            : {}),
          totalReceived,
          salesOrderNo: item.orderLineItem?.salesOrder?.orderno || null,
          selectedGrade: item.selectedGrade,
          productVariantId: item.productVariant?.id || null,
          variantUpc: item.productVariant?.upc || null,
          selectedFinish: item.selectedFinish,
          receivingRecords: item.receivingRecords.map((r) => ({
            id: r.id,
            quantityReceived: Number(r.quantityReceived),
            receivedDate: r.receivedDate,
            destinationLocation: r.destinationLocation,
            rlNumber: r.receivingLog ? rlNumber(r.receivingLog.id) : null,
            invoiceReference: r.receivingLog?.invoiceReference ?? null,
            ...(showCost
              ? {
                  lineCost: r.lineCost != null ? Number(r.lineCost) : null,
                  landedUnitCost: r.landedUnitCost != null ? Number(r.landedUnitCost) : null,
                }
              : {}),
            externalPorNo: r.externalPorNo,
            // Written by the POS import: corrected by a count, not taken back here.
            imported: r.externalGipNo != null || r.externalPorNo != null,
          })),
        };
      }),
    });
  } catch (error) {
    logError("Error fetching purchase order", error);
    return res.status(500).json({ error: "Failed to fetch purchase order." });
  }
}

interface UpdateSession {
  user?: { email?: string | null };
}

async function handlePut(
  poId: number,
  req: NextApiRequest,
  res: NextApiResponse,
  session: UpdateSession,
) {
  try {
    const existing = await prisma.purchaseOrder.findUnique({
      where: { id: poId },
      select: { id: true, status: true },
    });

    if (!existing) {
      return res.status(404).json({ error: "Purchase order not found." });
    }

    const { status, vendorAckNumber, vendorAckDate, estimatedShipDate, expectedDelivery, notes } =
      req.body;

    // Validate status transitions
    if (status) {
      const validTransitions: Record<string, string[]> = {
        DRAFT: ["SUBMITTED", "CANCELLED"],
        SUBMITTED: ["CONFIRMED", "CANCELLED"],
        CONFIRMED: ["RECEIVED_PARTIAL", "RECEIVED_FULL", "CANCELLED"],
        RECEIVED_PARTIAL: ["RECEIVED_FULL", "SHORT_CLOSED"],
      };

      const allowed = validTransitions[existing.status] || [];
      if (!allowed.includes(status)) {
        return res.status(400).json({
          error: `Cannot transition from ${existing.status} to ${status}.`,
        });
      }

      // Confirming records the vendor's own number: the one sent, else the one
      // already on the PO (confirmProblem, shared with an EDI acknowledgment).
      if (status === "CONFIRMED" && !vendorAckNumber) {
        const current = await prisma.purchaseOrder.findUnique({
          where: { id: poId },
          select: { vendorAckNumber: true },
        });
        const problem = confirmProblem(current?.vendorAckNumber);
        if (problem) return res.status(400).json({ error: problem });
      }
    }

    const data: Record<string, unknown> = {
      updatedBy: session.user?.email || null,
    };

    if (status !== undefined) data.status = status;
    if (vendorAckNumber !== undefined) data.vendorAckNumber = vendorAckNumber || null;
    if (vendorAckDate !== undefined)
      data.vendorAckDate = vendorAckDate ? new Date(vendorAckDate) : null;
    if (estimatedShipDate !== undefined)
      data.estimatedShipDate = estimatedShipDate ? new Date(estimatedShipDate) : null;
    if (expectedDelivery !== undefined)
      data.expectedDelivery = expectedDelivery ? new Date(expectedDelivery) : null;
    if (notes !== undefined) data.notes = notes || null;

    const updated = await prisma.purchaseOrder.update({
      where: { id: poId },
      data,
      select: { id: true, status: true },
    });

    return res.status(200).json(updated);
  } catch (error) {
    logError("Error updating purchase order", error);
    return res.status(500).json({ error: "Failed to update purchase order." });
  }
}

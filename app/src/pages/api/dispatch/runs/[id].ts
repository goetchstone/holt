// /app/src/pages/api/dispatch/runs/[id].ts

import { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission } from "@/lib/auth/requireAuth";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { aboard, aboardLines } from "@/lib/fulfilment/truck";
import { ORDER_FLAGS_SELECT } from "@/lib/sales/orderFlags";

async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  const id = Number.parseInt(req.query.id as string);
  if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid run ID" });

  if (req.method === "GET") {
    return handleGet(id, res);
  } else if (req.method === "PUT") {
    return handlePut(id, req, res, session.user?.email || null);
  }

  res.setHeader("Allow", ["GET", "PUT"]);
  return res.status(405).end(`Method ${req.method} Not Allowed`);
}

export async function handleGet(id: number, res: NextApiResponse) {
  try {
    const run = await prisma.deliveryRun.findUnique({
      where: { id },
      include: {
        vehicle: true,
        driver: { select: { id: true, displayName: true } },
        pickLists: { select: { id: true, pickListNumber: true }, orderBy: { id: "asc" } },
        stops: {
          orderBy: { stopOrder: "asc" },
          include: {
            serviceAppointment: {
              include: {
                customer: true,
                address: true,
                salesOrder: {
                  // The store's flags (GAP-07) for the crew, as selected:
                  // the screens sort them with flagRefsOf.
                  include: { lineItems: { omit: { cost: true } }, flags: ORDER_FLAGS_SELECT },
                },
                return: {
                  select: { returnNumber: true, productName: true, quantity: true, status: true },
                },
              },
            },
          },
        },
      },
    });

    if (!run) return res.status(404).json({ error: "Delivery run not found" });

    // What is on the run's truck now: the desk sees what Pick and load shows.
    return res.status(200).json({ ...run, aboard: aboardLines(await aboard(prisma, id)) });
  } catch (error) {
    logError("Error fetching delivery run", error);
    return res.status(500).json({ error: "Failed to fetch delivery run" });
  }
}

async function handlePut(
  id: number,
  req: NextApiRequest,
  res: NextApiResponse,
  updatedBy: string | null,
) {
  const { driverId, notes, runDate } = req.body;

  try {
    const run = await prisma.deliveryRun.update({
      where: { id },
      data: {
        driverId:
          driverId !== undefined ? (driverId ? Number.parseInt(driverId) : null) : undefined,
        notes: notes !== undefined ? notes : undefined,
        runDate: runDate !== undefined ? new Date(runDate) : undefined,
        updatedBy,
      },
      include: {
        vehicle: true,
        driver: { select: { id: true, displayName: true } },
      },
    });

    return res.status(200).json(run);
  } catch (error) {
    logError("Error updating delivery run", error);
    return res.status(500).json({ error: "Failed to update delivery run" });
  }
}

export default requirePermission("warehouse.operate", handler);

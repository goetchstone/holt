// /app/src/pages/api/inventory/product-variance/[externalId].ts

import { requirePermission } from "@/lib/auth/requireAuth";
import { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { roundQty, toQty } from "@/lib/inventory/quantity";
import { countVariance } from "@/lib/inventory/storeCount";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { externalId } = req.query;
  if (!externalId || typeof externalId !== "string") {
    return res.status(400).json({ error: "Product ID is required." });
  }

  const id = Number.parseInt(externalId, 10);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: "Invalid Product ID." });
  }

  try {
    // The view shows the product's name and number; nothing else of the row
    // (cost included) belongs in a count-variance payload.
    const product = await prisma.product.findUnique({
      where: { externalId: id },
      select: { id: true, name: true, productNumber: true },
    });
    if (!product) {
      return res.status(404).json({ error: "Product not found." });
    }

    // InventorySnapshot is keyed on productId now, not this route's externalId
    // -- the lookup above already resolved externalId -> product.id, so the
    // URL contract (this route is still keyed by externalId) stays intact.
    const [snapshotCounts, physicalCounts] = await Promise.all([
      prisma.inventorySnapshot.findMany({
        where: { productId: product.id },
        select: { quantity: true, storeLocation: { select: { name: true } } },
      }),
      prisma.physicalInventoryCount.findMany({ where: { productId: product.id } }),
    ]);

    const locationData: { [key: string]: { expected: number; counted: number } } = {};

    snapshotCounts.forEach((s) => {
      const locName = s.storeLocation.name;
      if (!locationData[locName]) {
        locationData[locName] = { expected: 0, counted: 0 };
      }
      locationData[locName].expected = roundQty(locationData[locName].expected + toQty(s.quantity));
    });

    physicalCounts.forEach((p) => {
      if (!locationData[p.stockLocation]) {
        locationData[p.stockLocation] = { expected: 0, counted: 0 };
      }
      locationData[p.stockLocation].counted = roundQty(
        locationData[p.stockLocation].counted + toQty(p.quantity),
      );
    });

    const report = Object.entries(locationData)
      .map(([location, data]) => ({
        location,
        expected: data.expected,
        counted: data.counted,
        variance: countVariance(data.counted, data.expected),
      }))
      .filter((row) => row.expected !== 0 || row.counted !== 0)
      .sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance));

    res.status(200).json({ product, report });
  } catch (error) {
    logError("Failed to generate product variance report", error);
    res.status(500).json({ error: "Failed to generate product variance report." });
  }
}

export default requirePermission("inventory.read", handler);

// /app/src/pages/api/inventory/onhand-by-location.ts

import type { Session } from "next-auth";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { rowsWithCostFor, VALUATION_COST_FIELDS, WITH_COST } from "@/lib/auth/costVisibility";
import { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { roundQty, toQty } from "@/lib/inventory/quantity";
import { countUnitValue } from "@/lib/purchasing/landedCostShared";

const APPAREL_DEPARTMENTS = ["Accessories", "Mens Apparel", "Womens Apparel"];

async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  _session: Session,
  access: CallerAccess,
) {
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method Not Allowed" });
  }

  try {
    const [snapshotRecords, physicalCounts, reconciliations, allProducts, departments] =
      await Promise.all([
        prisma.inventorySnapshot.findMany({
          select: {
            productId: true,
            quantity: true,
            storeLocation: { select: { name: true } },
          },
        }),
        prisma.physicalInventoryCount.findMany({
          select: { productId: true, quantity: true, stockLocation: true },
        }),
        prisma.reconciliation.findMany({ include: { product: { select: { externalId: true } } } }),
        prisma.product.findMany({
          select: {
            id: true,
            externalId: true,
            baseCost: true,
            landedCost: true,
            baseRetail: true,
            departmentId: true,
          },
        }),
        prisma.department.findMany({ select: { id: true, name: true } }),
      ]);

    // Build department name lookup
    const deptNameMap = new Map(departments.map((d) => [d.id, d.name]));

    const productInfoMap = new Map<
      number,
      {
        baseCost: Prisma.Decimal | null;
        landedCost: Prisma.Decimal | null;
        baseRetail: Prisma.Decimal | null;
        departmentName: string;
        externalId: number | null;
      }
    >();
    allProducts.forEach((p) => {
      const deptName = deptNameMap.get(p.departmentId);
      if (deptName) {
        productInfoMap.set(p.id, {
          baseCost: p.baseCost,
          landedCost: p.landedCost,
          baseRetail: p.baseRetail,
          departmentName: deptName,
          externalId: p.externalId,
        });
      }
    });

    const reconciliationMap = new Map(
      reconciliations.map((r) => [r.product.externalId + "-" + r.location, r]),
    );

    const locationTotals: {
      [key: string]: {
        expectedQty: number;
        countedQty: number;
        expectedCost: number;
        countedCost: number;
      };
    } = {};

    // Process snapshot (expected). Keyed on productId directly -- InventorySnapshot
    // no longer needs the externalId indirection, and never silently drops
    // native-born products (null externalId) the way this loop used to.
    // Location name comes from the joined StoreLocation (the counting grain),
    // not a free-text column.
    for (const snapshot of snapshotRecords) {
      const productInfo = productInfoMap.get(snapshot.productId);
      let locName = snapshot.storeLocation.name;

      if (locName === "Warehouse") {
        const deptName = productInfo?.departmentName;
        locName =
          deptName && APPAREL_DEPARTMENTS.includes(deptName)
            ? "Warehouse - Apparel"
            : "Warehouse - General";
      }

      if (!locationTotals[locName]) {
        locationTotals[locName] = {
          expectedQty: 0,
          countedQty: 0,
          expectedCost: 0,
          countedCost: 0,
        };
      }

      const itemCost = productInfo ? countUnitValue(productInfo) : 0;
      const qty = toQty(snapshot.quantity);
      locationTotals[locName].expectedQty = roundQty(locationTotals[locName].expectedQty + qty);
      locationTotals[locName].expectedCost += qty * itemCost;
    }

    // Process physical counts and reconciliations
    const allCountedProducts = new Map<string, { productId: number; location: string }>();
    physicalCounts.forEach((p) =>
      allCountedProducts.set(p.productId + "-" + p.stockLocation, {
        productId: p.productId,
        location: p.stockLocation,
      }),
    );
    reconciliations.forEach((r) =>
      allCountedProducts.set(r.productId + "-" + r.location, {
        productId: r.productId,
        location: r.location,
      }),
    );

    for (const { productId, location } of allCountedProducts.values()) {
      const productInfo = productInfoMap.get(productId);
      if (!productInfo || !productInfo.externalId) continue;

      let locName = location;
      if (locName === "Warehouse") {
        const deptName = productInfo.departmentName;
        locName =
          deptName && APPAREL_DEPARTMENTS.includes(deptName)
            ? "Warehouse - Apparel"
            : "Warehouse - General";
      }
      if (!locationTotals[locName]) {
        locationTotals[locName] = {
          expectedQty: 0,
          countedQty: 0,
          expectedCost: 0,
          countedCost: 0,
        };
      }

      const reconciledData = reconciliationMap.get(productInfo.externalId + "-" + location);
      const rawCount = physicalCounts
        .filter((p) => p.productId === productId && p.stockLocation === location)
        .reduce((sum, current) => roundQty(sum + toQty(current.quantity)), 0);

      const finalCount = reconciledData ? toQty(reconciledData.finalCount) : rawCount;

      const itemCost = countUnitValue(productInfo);
      locationTotals[locName].countedQty += finalCount;
      locationTotals[locName].countedCost += finalCount * itemCost;
    }

    const finalReport = Object.entries(locationTotals).map(([location, totals]) => ({
      location,
      ...totals,
      varianceQty: totals.countedQty - totals.expectedQty,
      varianceCost: totals.countedCost - totals.expectedCost,
    }));

    res.status(200).json(rowsWithCostFor(access, finalReport, VALUATION_COST_FIELDS));
  } catch (error) {
    logError("Error fetching on-hand by location", error);
    res.status(500).json({ error: "Failed to fetch on-hand totals." });
  }
}

// Valued at cost for a holder of "View cost"; quantities only for anyone else.
export default requirePermission("inventory.read", handler, WITH_COST);

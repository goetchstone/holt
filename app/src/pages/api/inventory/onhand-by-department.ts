// /app/src/pages/api/inventory/onhand-by-department.ts

import type { Session } from "next-auth";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { rowsWithCostFor, VALUATION_COST_FIELDS, WITH_COST } from "@/lib/auth/costVisibility";
import { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { roundQty, toQty } from "@/lib/inventory/quantity";
import { countUnitValue } from "@/lib/purchasing/landedCostShared";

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
    // Fetch all necessary data in parallel
    const [snapshotRecords, physicalCounts, reconciliations, allProducts, departments] =
      await Promise.all([
        prisma.inventorySnapshot.findMany({ select: { productId: true, quantity: true } }),
        prisma.physicalInventoryCount.findMany({ select: { productId: true, quantity: true } }),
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

    // Create efficient lookup maps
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

    const externalToProductIdMap = new Map<number, number>();
    allProducts.forEach((p) => {
      if (p.externalId) {
        externalToProductIdMap.set(p.externalId, p.id);
      }
    });

    const reconciliationMap = new Map(reconciliations.map((r) => [r.product.externalId, r]));

    const departmentTotals: {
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
    for (const snapshot of snapshotRecords) {
      const productInfo = productInfoMap.get(snapshot.productId);
      const deptName = productInfo?.departmentName || "Unknown Department";

      if (!departmentTotals[deptName]) {
        departmentTotals[deptName] = {
          expectedQty: 0,
          countedQty: 0,
          expectedCost: 0,
          countedCost: 0,
        };
      }

      const itemCost = productInfo ? countUnitValue(productInfo) : 0;
      const qty = toQty(snapshot.quantity);
      departmentTotals[deptName].expectedQty = roundQty(
        departmentTotals[deptName].expectedQty + qty,
      );
      departmentTotals[deptName].expectedCost += qty * itemCost;
    }

    // Process physical counts, but prioritize reconciled data
    const allCountedExternalIds = new Set(
      [
        ...physicalCounts.map((p) => productInfoMap.get(p.productId)?.externalId),
        ...reconciliations.map((r) => r.product.externalId),
      ].filter((id): id is number => id !== null),
    );

    for (const externalId of allCountedExternalIds) {
      const productId = externalToProductIdMap.get(externalId);
      if (!productId) continue;

      const productInfo = productInfoMap.get(productId);
      const deptName = productInfo?.departmentName || "Unknown Department";

      if (!departmentTotals[deptName]) {
        departmentTotals[deptName] = {
          expectedQty: 0,
          countedQty: 0,
          expectedCost: 0,
          countedCost: 0,
        };
      }

      const reconciledData = reconciliationMap.get(externalId);
      const rawCount = physicalCounts
        .filter((p) => p.productId === productId)
        .reduce((sum, current) => roundQty(sum + toQty(current.quantity)), 0);

      const finalCount = reconciledData ? toQty(reconciledData.finalCount) : rawCount;

      const itemCost = productInfo ? countUnitValue(productInfo) : 0;
      departmentTotals[deptName].countedQty += finalCount;
      departmentTotals[deptName].countedCost += finalCount * itemCost;
    }

    const finalReport = Object.entries(departmentTotals).map(([department, totals]) => ({
      department,
      ...totals,
      varianceQty: totals.countedQty - totals.expectedQty,
      varianceCost: totals.countedCost - totals.expectedCost,
    }));

    res.status(200).json(rowsWithCostFor(access, finalReport, VALUATION_COST_FIELDS));
  } catch (error) {
    logError("Error fetching on-hand by department", error);
    res.status(500).json({ error: "Failed to fetch on-hand totals." });
  }
}

// Valued at cost for a holder of "View cost"; quantities only for anyone else.
export default requirePermission("inventory.read", handler, WITH_COST);

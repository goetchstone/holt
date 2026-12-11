// /app/src/pages/api/purchasing/orders/[id]/return-to-vendor.ts
//
// POST { storeLocationId, stockLocationId, lines: [{ purchaseOrderItemId, quantity }],
// vendorReference? } -> { purchaseOrderId, poNumber, receivingLog }: send goods
// that came in on this PO back to its vendor, as a negative PO and RL
// (lib/purchasing/vendorReturn.ts). The vendor's credit memo is entered on the
// RL later, like an invoice.
//
// "Write purchase orders": a return is a purchase order the other way.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { logError } from "@/lib/logger";
import { getErrorCode } from "@/lib/errorCode";
import { VendorReturnError, returnToVendor } from "@/lib/purchasing/vendorReturn";

/** A return numbered at the same moment as another PO is numbered again (lib/purchasing/poNumber.ts). */
const ATTEMPTS = 3;

/** The request's store, place, lines and RMA, or what is wrong with it. */
function parseBody(raw: unknown) {
  const body = (raw ?? {}) as Record<string, unknown>;
  const storeLocationId = Number(body.storeLocationId);
  const stockLocationId = Number(body.stockLocationId);
  if (!Number.isInteger(storeLocationId) || !Number.isInteger(stockLocationId)) {
    return "Choose the store and the place the goods leave from.";
  }
  if (!Array.isArray(body.lines)) return "lines is a list of what goes back.";
  const lines = (body.lines as Record<string, unknown>[]).map((l) => ({
    purchaseOrderItemId: Number(l?.purchaseOrderItemId),
    quantity: l?.quantity,
  }));
  const vendorReference =
    typeof body.vendorReference === "string" ? body.vendorReference.slice(0, 60) : null;
  return { storeLocationId, stockLocationId, lines, vendorReference };
}

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const poId = Number.parseInt(String(req.query.id), 10);
  if (Number.isNaN(poId)) return res.status(400).json({ error: "Invalid purchase order ID." });
  const userId = (session.user as { id?: string } | undefined)?.id;
  if (!userId)
    return res.status(401).json({ error: "Sign in again: your session has no user id." });
  const parsed = parseBody(req.body);
  if (typeof parsed === "string") return res.status(400).json({ error: parsed });
  const { storeLocationId, stockLocationId, lines, vendorReference } = parsed;

  for (let attempt = 1; ; attempt++) {
    try {
      const result = await prisma.$transaction((tx) =>
        returnToVendor(tx, {
          poId,
          storeLocationId,
          stockLocationId,
          lines,
          vendorReference,
          userId,
          actor: session.user?.email ?? null,
        }),
      );
      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof VendorReturnError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (getErrorCode(err) === "P2002" && attempt < ATTEMPTS) continue;
      logError("Error returning goods to a vendor", err);
      return res.status(500).json({ error: "Failed to return the goods to the vendor." });
    }
  }
}

export default requirePermission("purchasing.write", handler);

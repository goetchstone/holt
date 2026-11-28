// /app/src/pages/api/purchasing/orders/[id]/edi.ts
//
// EDI for one purchase order (docs/domains/edi.md).
//
//   GET   what its page shows: whether a file can be written for its vendor
//         yet (and where to set what is missing), and every EDI document
//         written for it or read about it. "View purchasing", like the page.
//   POST  write the PO as an X12 850 for its vendor and keep it; answers the
//         kept file's id, which GET /api/purchasing/edi/[documentId] serves.
//         "Write purchase orders", like emailing the PO; costs on its lines
//         only for a holder of "View cost" (strip, never deny).
//
// Writing a file does not send it and does not change the PO's status: a file
// on the buyer's computer has not reached the vendor.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { canViewCost, WITH_COST } from "@/lib/auth/costVisibility";
import { logError } from "@/lib/logger";
import { EdiError, purchaseOrderEdi, writePurchaseOrder850 } from "@/lib/edi/ediDocuments";

/** Exported for integration tests. */
export async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  access: CallerAccess,
) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const poId = Number.parseInt(String(req.query.id), 10);
  if (Number.isNaN(poId)) return res.status(400).json({ error: "Invalid purchase order ID." });

  try {
    if (req.method === "GET") return res.status(200).json(await purchaseOrderEdi(poId));
    const file = await writePurchaseOrder850(
      poId,
      session.user?.email ?? null,
      canViewCost(access),
    );
    return res.status(201).json({ id: file.id, filename: file.filename });
  } catch (err) {
    if (err instanceof EdiError) return res.status(err.status).json({ error: err.message });
    logError("EDI for a purchase order failed", err);
    return res.status(500).json({ error: "The EDI file could not be written." });
  }
}

const readGate = requirePermission("purchasing.read", handler);
const writeGate = requirePermission("purchasing.write", handler, WITH_COST);

export default async function route(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === "GET") return readGate(req, res);
  return writeGate(req, res);
}

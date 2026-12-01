// /app/src/pages/api/purchasing/edi/[documentId].ts
//
// GET -- one kept EDI document as a file to save and send
// (lib/edi/ediDocuments.ts). REST because the answer is a file. "View
// purchasing", like the PO page that lists it; a purchase order written with
// costs on its lines is read back only by a holder of "View cost".

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { canViewCost, WITH_COST } from "@/lib/auth/costVisibility";
import { logError } from "@/lib/logger";
import { EdiError, ediDocumentFile } from "@/lib/edi/ediDocuments";

/** Exported for integration tests. */
export async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  _session: Session,
  access: CallerAccess,
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const documentId = Number.parseInt(String(req.query.documentId), 10);
  if (Number.isNaN(documentId)) return res.status(400).json({ error: "Invalid EDI file ID." });

  try {
    const file = await ediDocumentFile(documentId, canViewCost(access));
    // X12 is plain ASCII; saved, not shown, so it reaches the vendor unchanged.
    res.setHeader("Content-Type", "text/plain; charset=us-ascii");
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    return res.status(200).send(file.content);
  } catch (err) {
    if (err instanceof EdiError) return res.status(err.status).json({ error: err.message });
    logError("EDI file download failed", err);
    return res.status(500).json({ error: "The EDI file could not be read." });
  }
}

export default requirePermission("purchasing.read", handler, WITH_COST);

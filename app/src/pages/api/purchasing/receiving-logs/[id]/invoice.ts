// /app/src/pages/api/purchasing/receiving-logs/[id]/invoice.ts
//
// PUT { invoiceReference, invoiceDate (YYYY-MM-DD), freight? } -> { journalEntryId }:
// match a receiving log (one delivery) to the vendor's invoice for it, and
// write its purchase journal (lib/purchasing/purchaseJournal.ts). Entering it
// again corrects it while the journal is a draft; once posted it is refused.
//
// "Write purchase orders", and "View cost": an invoice is nothing but cost, as
// a landed charge is (charges/index.ts).

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission, type CallerAccess } from "@/lib/auth/requireAuth";
import { canViewCost, WITH_COST } from "@/lib/auth/costVisibility";
import { logError } from "@/lib/logger";
import { parseInvoiceMatch } from "@/lib/purchasing/purchaseJournalShared";
import { PurchaseJournalError, matchInvoice } from "@/lib/purchasing/purchaseJournal";

/** Exported for integration tests. */
export async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  access: CallerAccess,
) {
  if (req.method !== "PUT") {
    res.setHeader("Allow", ["PUT"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!canViewCost(access)) {
    return res
      .status(403)
      .json({ error: "A vendor invoice is cost: entering one needs View cost." });
  }
  const id = Number.parseInt(String(req.query.id), 10);
  if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid receiving log ID." });
  const input = parseInvoiceMatch(req.body);
  if (!input.ok) return res.status(400).json({ error: input.problem });

  try {
    const matched = await prisma.$transaction((tx) =>
      matchInvoice(tx, {
        receivingLogId: id,
        invoice: input.value,
        actor: session.user?.email ?? null,
      }),
    );
    return res.status(200).json(matched);
  } catch (err) {
    if (err instanceof PurchaseJournalError) {
      return res.status(err.status).json({ error: err.message });
    }
    logError("Error matching a vendor invoice", err);
    return res.status(500).json({ error: "Failed to enter the invoice." });
  }
}

export default requirePermission("purchasing.write", handler, WITH_COST);

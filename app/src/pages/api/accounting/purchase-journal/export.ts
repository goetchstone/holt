// /app/src/pages/api/accounting/purchase-journal/export.ts
//
// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD -> the purchase journal for invoices
// dated in that range, as a vendor-bill import: tab-separated text, one row per
// delivery per account (vendorBillRows, lib/purchasing/purchaseJournalShared.ts).
// Only posted journals go out: a draft can still change, and a file the books
// imported must not. How many drafts were left out is in X-Drafts-Left-Out.
//
// "View accounting", as exporting one journal entry is.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { auditActor, auditLog } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { tabDelimited } from "@/lib/quickbooksExport";
import { parseDay, vendorBillRows } from "@/lib/purchasing/purchaseJournalShared";
import { purchaseJournalBetween } from "@/lib/purchasing/purchaseJournal";

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const from = parseDay(req.query.from);
  const to = parseDay(req.query.to);
  if (!from || !to || to < from) {
    return res.status(400).json({ error: "from and to are days (YYYY-MM-DD), from first." });
  }
  try {
    const rows = await purchaseJournalBetween(prisma, { from, to, search: "" });
    const posted = rows.filter((r) => r.journal && r.journal.status !== "DRAFT");
    const drafts = rows.filter((r) => r.journal?.status === "DRAFT").length;
    const text = tabDelimited(
      vendorBillRows(
        posted.map((r) => ({
          vendorName: r.vendorName,
          invoiceDate: r.invoiceDate as string,
          invoiceReference: r.invoiceReference as string,
          number: r.number,
          lines: r.journal?.lines ?? [],
        })),
      ),
    );
    await auditLog("DATA_EXPORTED", auditActor(session), {
      summary: `Purchase journal for invoices dated ${req.query.from} to ${req.query.to} exported: ${posted.length} posted, ${drafts} draft(s) left out`,
    });
    const [yyyy, mm, dd] = (req.query.to as string).split("-");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="PrchJrnl${mm}${dd}${yyyy}.txt"`);
    res.setHeader("X-Drafts-Left-Out", String(drafts));
    return res.status(200).send(text);
  } catch (err) {
    logError("Error exporting the purchase journal", err);
    return res.status(500).json({ error: "Failed to export the purchase journal." });
  }
}

export default requirePermission("accounting.read", handler);

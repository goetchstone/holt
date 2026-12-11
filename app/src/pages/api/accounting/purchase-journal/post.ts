// /app/src/pages/api/accounting/purchase-journal/post.ts
//
// POST { from, to } (YYYY-MM-DD) -> { posted }: post every draft purchase
// journal for invoices dated in that range. Posted, a delivery's journal is in
// the books: what came in on it no longer changes (lib/purchasing/purchaseJournal.ts).
//
// "Post journals", as posting one on Journal Entries is.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { logError } from "@/lib/logger";
import { JournalTransitionError } from "@/lib/journalEntry";
import { parseDay } from "@/lib/purchasing/purchaseJournalShared";
import { postPurchaseJournals } from "@/lib/purchasing/purchaseJournal";

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const from = parseDay(body.from);
  const to = parseDay(body.to);
  if (!from || !to || to < from) {
    return res.status(400).json({ error: "from and to are days (YYYY-MM-DD), from first." });
  }
  try {
    const result = await postPurchaseJournals(prisma, {
      from,
      to,
      actor: session.user?.email ?? null,
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof JournalTransitionError) {
      return res.status(409).json({ error: err.message });
    }
    logError("Error posting purchase journals", err);
    return res.status(500).json({ error: "Failed to post the purchase journals." });
  }
}

export default requirePermission("accounting.post", handler);

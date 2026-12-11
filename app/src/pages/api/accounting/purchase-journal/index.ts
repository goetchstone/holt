// /app/src/pages/api/accounting/purchase-journal/index.ts
//
// GET ?view=awaiting&search=&page= -> { rows, total }: deliveries whose vendor
// invoice isn't entered yet, oldest first.
// GET ?view=journal&from=YYYY-MM-DD&to=YYYY-MM-DD&search= -> { rows }: the
// purchase journal for invoices dated in that range, one RL per row with its
// lines (lib/purchasing/purchaseJournal.ts).
//
// "View accounting", the key of the Purchase Journal screen and of Journal
// Entries, whose lines show cost to the same people.

import type { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { logError } from "@/lib/logger";
import { parseDay } from "@/lib/purchasing/purchaseJournalShared";
import {
  purchaseJournalBetween,
  receivingLogsAwaitingInvoice,
} from "@/lib/purchasing/purchaseJournal";

const PAGE_SIZE = 25;

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const search = typeof req.query.search === "string" ? req.query.search : "";
  try {
    if (req.query.view === "awaiting") {
      const page = Math.max(1, Number.parseInt(String(req.query.page), 10) || 1);
      const result = await receivingLogsAwaitingInvoice(prisma, { search, page, limit: PAGE_SIZE });
      return res.status(200).json({ ...result, pageSize: PAGE_SIZE });
    }
    if (req.query.view === "journal") {
      const from = parseDay(req.query.from);
      const to = parseDay(req.query.to);
      if (!from || !to || to < from) {
        return res.status(400).json({ error: "from and to are days (YYYY-MM-DD), from first." });
      }
      return res
        .status(200)
        .json({ rows: await purchaseJournalBetween(prisma, { from, to, search }) });
    }
    return res.status(400).json({ error: "view is awaiting or journal." });
  } catch (err) {
    logError("Error loading the purchase journal", err);
    return res.status(500).json({ error: "Failed to load the purchase journal." });
  }
}

export default requirePermission("accounting.read", handler);

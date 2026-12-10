// /app/src/pages/api/customers/[id]/wealth.ts
//
// DELETE removes a customer's wealth data at their request and stops the import
// bringing it back; POST allows it again. On See wealth data (customer.wealth):
// whoever may see the data handles requests about it.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { auditActor } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { allowWealthData, removeWealthData } from "@/lib/customers/wealthOptOut";

async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method !== "DELETE" && req.method !== "POST") {
    res.setHeader("Allow", "DELETE, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const customerId = Number(req.query.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ error: "Invalid customer ID." });
  }
  const actor = auditActor(session);
  try {
    const found = await prisma.$transaction((tx) =>
      req.method === "DELETE"
        ? removeWealthData(tx, customerId, actor)
        : allowWealthData(tx, customerId, actor),
    );
    if (!found) return res.status(404).json({ error: "Customer not found." });
    return res.status(200).json({ ok: true });
  } catch (err) {
    logError("Customer wealth data change failed", err);
    return res.status(500).json({ error: "Couldn't change the customer's wealth data." });
  }
}

export default requirePermission("customer.wealth", handler);

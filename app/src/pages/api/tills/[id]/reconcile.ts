// /app/src/pages/api/tills/[id]/reconcile.ts
//
// Approval step: CLOSED -> RECONCILED, on "Adjust till counts"
// (pos.till.adjust). Variance itself is computed in close.ts, not here -- this
// endpoint approves an already-computed variance and (for escalation-tier
// variances) re-affirms the register block. See
// docs/domains/pos.md "Variance discipline" and src/lib/tillVariance.ts.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { logError } from "@/lib/logger";
import { getAppSettings } from "@/lib/appSettings";
import { lockTillForChange } from "@/lib/tillLock";
import {
  classifyTillVariance,
  hasVarianceNote,
  varianceNoteRequiredMessage,
  applyRegisterVarianceBlock,
  tillLimitsFrom,
} from "@/lib/tillVariance";

/**
 * Pure(ish) handler body, exported for unit testing against a mocked
 * Prisma client (mirrors pages/api/accounting/journal-entries/[id]/reconcile.ts).
 *
 * The permission check happens in the requirePermission wrapper below
 * ("Adjust till counts", pos.till.adjust: by default the Owner,
 * Administrators, General Managers and Managers), not reinvented here.
 * That gate applies to every reconcile, whatever the difference.
 */
export async function handleReconcile(
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  client: PrismaClient,
): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    res.status(405).end(`Method ${req.method} Not Allowed`);
    return;
  }

  const tillId = Number.parseInt(req.query.id as string);
  if (Number.isNaN(tillId)) {
    res.status(400).json({ error: "Invalid till ID" });
    return;
  }

  try {
    const till = await client.till.findUnique({ where: { id: tillId } });
    if (!till) {
      res.status(404).json({ error: "Till not found" });
      return;
    }
    if (till.status !== "CLOSED") {
      res.status(400).json({ error: "Till must be CLOSED before reconciliation" });
      return;
    }

    const { notes } = req.body;
    const suppliedNotes = typeof notes === "string" ? notes.trim() : "";

    // Decided under the till's row lock (lib/tillLock.ts), from the row as it
    // stands then. Two reconciles at once both passed the check above and both
    // answered 200; the second wrote its note over the first's, built from the
    // notes it had read before either had written.
    const limits = tillLimitsFrom(await getAppSettings());
    const outcome = await client.$transaction(async (tx) => {
      const locked = await lockTillForChange(tx, tillId);
      if (!locked) return { refused: { status: 404, error: "Till not found" } } as const;
      if (locked.status !== "CLOSED") {
        return {
          refused: { status: 400, error: "Till must be CLOSED before reconciliation" },
        } as const;
      }
      const existingNotes = locked.notes ?? "";
      const variance = locked.variance ? Number(locked.variance) : 0;
      const classification = classifyTillVariance(variance, limits);

      // The same note rule as close.ts (rule 42), for a till that reached
      // CLOSED some other way.
      if (
        classification.requiresNote &&
        !hasVarianceNote(suppliedNotes) &&
        !hasVarianceNote(existingNotes)
      ) {
        return {
          refused: { status: 400, error: varianceNoteRequiredMessage(variance, limits) },
        } as const;
      }

      const reconciled = await tx.till.update({
        where: { id: tillId },
        data: {
          status: "RECONCILED",
          notes: suppliedNotes ? `${existingNotes}\n${suppliedNotes}`.trim() : locked.notes,
          updatedBy: session.user?.email || null,
        },
      });

      // Re-affirm the escalation-tier register block. Idempotent -- close.ts
      // is the primary path that sets it, this just closes the gap for any
      // till that reached CLOSED without going through close.ts's check.
      await applyRegisterVarianceBlock(tx, {
        registerId: locked.registerId,
        tillId,
        variance,
        classification,
        limits,
      });

      return { reconciled, classification };
    });

    if (outcome.refused) {
      res.status(outcome.refused.status).json({ error: outcome.refused.error });
      return;
    }
    const { reconciled: updated, classification } = outcome;

    res.status(200).json({
      ...updated,
      openingCash: Number(updated.openingCash),
      expectedCash: updated.expectedCash ? Number(updated.expectedCash) : null,
      actualCash: updated.actualCash ? Number(updated.actualCash) : null,
      variance: updated.variance ? Number(updated.variance) : null,
      varianceClassification: classification,
    });
  } catch (err) {
    logError("POST /tills/[id]/reconcile error", err);
    res.status(500).json({ error: "Internal server error" });
  }
}

export default requirePermission("pos.till.adjust", async (req, res, session) => {
  await handleReconcile(req, res, session, prisma);
});

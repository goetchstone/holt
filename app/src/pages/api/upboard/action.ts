// /app/src/pages/api/upboard/action.ts
// POST /api/upboard/action  { staffMemberId, action, customerNote? }
// Moves a person through the rotation: take_customer, finish_customer,
// go_on_break, return_from_break (lib/upboard.ts act). take_customer opens a
// walk-in interaction and answers with its id.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission } from "@/lib/auth/requireAuth";
import { isModuleEnabled } from "@/lib/modules/requireModule";
import { badRequest, handleError, methodNotAllowed } from "@/lib/apiResponse";
import { act, parseId } from "@/lib/upboard";

async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (!(await isModuleEnabled("upBoard"))) {
    return res.status(404).json({ error: "Module not enabled" });
  }
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  const staffMemberId = parseId(req.body?.staffMemberId);
  const { action, customerNote } = req.body ?? {};
  if (!staffMemberId || !action) return badRequest(res, "staffMemberId and action are required.");
  if (customerNote != null && typeof customerNote !== "string") {
    return badRequest(res, "customerNote must be text.");
  }

  try {
    return res.json(
      await act({
        staffMemberId,
        action,
        customerNote,
        actorEmail: session.user?.email ?? null,
      }),
    );
  } catch (err) {
    return handleError(res, err, "POST /upboard/action");
  }
}

// Self-service: the up-board is visible to every role on the home dashboard,
// and any clocked-in staff member can move themselves through the rotation.
export default requirePermission("staff.self", handler);

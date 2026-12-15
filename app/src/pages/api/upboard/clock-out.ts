// /app/src/pages/api/upboard/clock-out.ts
// POST /api/upboard/clock-out  { staffMemberId }
// Ends the shift and takes the person off the board (lib/upboard.ts clockOut).

import type { NextApiRequest, NextApiResponse } from "next";
import { requirePermission } from "@/lib/auth/requireAuth";
import { isModuleEnabled } from "@/lib/modules/requireModule";
import { badRequest, handleError, methodNotAllowed } from "@/lib/apiResponse";
import { clockOut, parseId } from "@/lib/upboard";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await isModuleEnabled("upBoard"))) {
    return res.status(404).json({ error: "Module not enabled" });
  }
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  const staffMemberId = parseId(req.body?.staffMemberId);
  if (!staffMemberId) return badRequest(res, "staffMemberId is required.");

  try {
    await clockOut(staffMemberId);
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err, "POST /upboard/clock-out");
  }
}

// Self-service: any staff role clocks themselves out.
export default requirePermission("staff.self", handler);

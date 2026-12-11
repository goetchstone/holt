// /app/src/pages/api/upboard/clock-in.ts
// POST /api/upboard/clock-in  { staffMemberId, storeLocationId }
// Starts a shift and puts the person at the bottom of that store's board
// (lib/upboard.ts clockIn).

import type { NextApiRequest, NextApiResponse } from "next";
import { requirePermission } from "@/lib/auth/requireAuth";
import { isModuleEnabled } from "@/lib/modules/requireModule";
import { badRequest, handleError, methodNotAllowed } from "@/lib/apiResponse";
import { clockIn, parseId } from "@/lib/upboard";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await isModuleEnabled("upBoard"))) {
    return res.status(404).json({ error: "Module not enabled" });
  }
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  const staffMemberId = parseId(req.body?.staffMemberId);
  const storeLocationId = parseId(req.body?.storeLocationId);
  if (!staffMemberId || !storeLocationId) {
    return badRequest(res, "staffMemberId and storeLocationId are required.");
  }

  try {
    return res.status(201).json(await clockIn({ staffMemberId, storeLocationId }));
  } catch (err) {
    return handleError(res, err, "POST /upboard/clock-in");
  }
}

// Self-service: anyone signs themselves, or a colleague at the floor screen, in.
export default requirePermission("staff.self", handler);

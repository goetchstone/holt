// /app/src/pages/api/upboard/[store].ts
// GET /api/upboard/[store]: one store's board, by StoreLocation id. Closes any
// shift left open past the limit first (lib/upboard.ts).

import type { NextApiRequest, NextApiResponse } from "next";
import { requirePermission } from "@/lib/auth/requireAuth";
import { isModuleEnabled } from "@/lib/modules/requireModule";
import { badRequest, handleError, methodNotAllowed } from "@/lib/apiResponse";
import { parseId, readBoard } from "@/lib/upboard";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await isModuleEnabled("upBoard"))) {
    return res.status(404).json({ error: "Module not enabled" });
  }
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);

  const storeLocationId = parseId(req.query.store);
  if (!storeLocationId) return badRequest(res, "The store must be a store's id.");

  try {
    return res.json(await readBoard(storeLocationId));
  } catch (err) {
    return handleError(res, err, "GET /upboard/[store]");
  }
}

export default requirePermission("staff.self", handler);

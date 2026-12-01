// /app/src/pages/api/purchasing/edi/inbound.ts
//
// POST { content, apply? } -- a vendor's EDI file, as text
// (lib/edi/ediDocuments.ts).
//
// Without `apply` it answers what the file says and what applying it would do,
// and writes nothing: the buyer reads a vendor's answer before it changes a
// purchase order. With `apply: true` it keeps every document in the file,
// confirms the purchase orders its acknowledgments (855) accept, marks the
// files its receipts (997) answer, and writes the receipt for the file itself.
//
// The key that records an acknowledgment by hand on the PO screen
// ("Receive purchase orders" or "Write purchase orders"): this is the same act
// from the vendor's own file.

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/requireAuth";
import { logError } from "@/lib/logger";
import { EDI_MAX_CHARS } from "@/lib/edi/ediShared";
import { EdiError, applyInbound, previewInbound } from "@/lib/edi/ediDocuments";

const Body = z.object({
  content: z
    .string("Send the file's text.")
    .min(1, "The file is empty.")
    .max(EDI_MAX_CHARS, "The file is larger than one EDI exchange should be."),
  apply: z.boolean().optional(),
});

/** Exported for integration tests. */
export async function handler(req: NextApiRequest, res: NextApiResponse, session: Session) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ error: "Method not allowed" });
  }
  const body = Body.safeParse(req.body ?? {});
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  try {
    if (body.data.apply !== true) {
      return res.status(200).json(await previewInbound(body.data.content));
    }
    return res.status(200).json(await applyInbound(body.data.content, session.user?.email ?? null));
  } catch (err) {
    if (err instanceof EdiError) return res.status(err.status).json({ error: err.message });
    logError("Reading a vendor's EDI file failed", err);
    return res.status(500).json({ error: "The EDI file could not be read." });
  }
}

export default requirePermission({ anyOf: ["purchasing.receive", "purchasing.write"] }, handler);

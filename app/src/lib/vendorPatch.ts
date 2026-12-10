// /app/src/lib/vendorPatch.ts
//
// What PATCH /api/vendors/:id may change, read from the request body.
//
// Both the pricing configurator (its four pricing fields) and the vendor
// screen's edit modal (the whole vendor -- address, phone, email) send to this
// route, and a field left out here is dropped while the route still answers
// 200. So the vendor's contact details and its lead time are accepted too, and
// its EDI identity with them (docs/domains/edi.md), so the modal saves what it
// shows. Anything else in the body (id, timestamps, relations) is ignored.
//
// The NAME stays out: importers find a vendor by its name, so a rename here
// would make the next import create a second vendor beside the renamed one.

import type { Prisma } from "@prisma/client";
import { parseLeadTimeDays } from "@/lib/vendorLeadTime";
import { markupProblem } from "@/lib/pricing/markup";
import { parseEdiIdentity } from "@/lib/edi/ediShared";

/** Plain-text contact details the edit modal can change. */
export const VENDOR_DETAIL_FIELDS = ["address", "city", "state", "zip", "phone", "email"] as const;

export type VendorPatchParse =
  { ok: true; data: Prisma.VendorUpdateInput } | { ok: false; error: string };

export function parseVendorPatch(body: Record<string, unknown>): VendorPatchParse {
  const data: Prisma.VendorUpdateInput = {};

  const pricingProblem = readPricingDefaults(body, data);
  if (pricingProblem) return { ok: false, error: pricingProblem };
  // Drop ship (GAP-20): its POs can go straight to the customer.
  if (typeof body.dropShips === "boolean") data.dropShips = body.dropShips;

  for (const field of VENDOR_DETAIL_FIELDS) {
    if (!(field in body)) continue;
    const raw = body[field];
    if (raw !== null && typeof raw !== "string") {
      return { ok: false, error: `${field} must be text` };
    }
    data[field] = raw?.trim() || null;
  }

  const ediProblem = readEdi(body, data);
  if (ediProblem) return { ok: false, error: ediProblem };

  if ("leadTimeDays" in body) {
    const lead = parseLeadTimeDays(body.leadTimeDays);
    if (!lead.ok) return { ok: false, error: lead.error };
    data.leadTimeDays = lead.value;
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: "No updatable fields in request" };
  }
  return { ok: true, data };
}

/**
 * EDI (docs/domains/edi.md): how the vendor is addressed in a file's header,
 * both parts or neither, and whether files written for it are live orders or
 * test files. Returns why the identity can't be saved, or null.
 */
function readEdi(body: Record<string, unknown>, data: Prisma.VendorUpdateInput): string | null {
  if ("ediQualifier" in body || "ediId" in body) {
    const edi = parseEdiIdentity(body.ediQualifier ?? null, body.ediId ?? null);
    if (!edi.ok) return edi.error;
    data.ediQualifier = edi.identity?.qualifier ?? null;
    data.ediId = edi.identity?.id ?? null;
  }
  if (typeof body.ediLive === "boolean") data.ediLive = body.ediLive;
  return null;
}

/**
 * Pricing defaults: the configurator sends numbers or null. A markup is a
 * multiplier above zero or nothing (lib/pricing/markup.ts); a 0 or a string
 * used to be stored and then priced every style at nothing. Returns why the
 * markup can't be saved, or null.
 */
function readPricingDefaults(
  body: Record<string, unknown>,
  data: Prisma.VendorUpdateInput,
): string | null {
  if (body.defaultMarkup !== undefined) {
    const problem = markupProblem(body.defaultMarkup);
    if (problem) return problem;
    data.defaultMarkup = body.defaultMarkup as number | null;
  }
  if (body.defaultDiscount !== undefined) {
    data.defaultDiscount = body.defaultDiscount as Prisma.VendorUpdateInput["defaultDiscount"];
  }
  if (typeof body.mapEnforced === "boolean") data.mapEnforced = body.mapEnforced;
  if (typeof body.allowTradeDiscount === "boolean") {
    data.allowTradeDiscount = body.allowTradeDiscount;
  }
  return null;
}

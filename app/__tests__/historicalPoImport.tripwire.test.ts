// /app/__tests__/historicalPoImport.tripwire.test.ts
//
// Source-text tripwires for the historical PurchaseOrder → BuyerDraftBuy
// import path (docs/domains/buyer-drafts.md, "Historical PO import"). The
// handler is thin and the pure helper is A-graded; this file enforces the
// wiring conventions that future refactors might accidentally drop.

import fs from "fs";
import { permissionsForBuiltInRole } from "@/lib/auth/permissionCatalog";
import path from "path";

const HANDLER_SRC = fs.readFileSync(
  path.resolve(__dirname, "../src/pages/api/admin/buyer-drafts/import-purchase-order.ts"),
  "utf8",
);

const SEARCH_SRC = fs.readFileSync(
  path.resolve(__dirname, "../src/pages/api/admin/buyer-drafts/search-purchase-orders.ts"),
  "utf8",
);

const HELPER_SRC = fs.readFileSync(
  path.resolve(__dirname, "../src/lib/historicalPoImport.ts"),
  "utf8",
);

const SIBLINGS_API_SRC = fs.readFileSync(
  path.resolve(__dirname, "../src/pages/api/admin/buyer-drafts/find-sibling-pos.ts"),
  "utf8",
);

const SIBLINGS_HELPER_SRC = fs.readFileSync(
  path.resolve(__dirname, "../src/lib/historicalPoSiblings.ts"),
  "utf8",
);

/**
 * Roles that hold `admin.settings`, ignoring SUPER_ADMIN.
 *
 * These handlers moved from requireAuthWithRole(["ADMIN"]) to
 * requirePermission("admin.settings"). That is the same access, not a
 * relaxation: roleDecision.ts documents that SUPER_ADMIN auto-satisfies any
 * check listing ADMIN, so it was already admitted, and ADMIN is the only other
 * holder. Asserting the GRANT rather than the call shape means this still fails
 * if admin.settings is ever handed to another role.
 */
function adminDataHolders(): string[] {
  return [
    "ADMIN",
    "GENERAL_MANAGER",
    "DEPARTMENT_HEAD",
    "BUYER",
    "DATA_ENTRY",
    "HR",
    "DISPATCH",
    "CUSTOMER_SERVICE",
    "MANAGER",
    "DESIGNER",
    "REGISTER",
    "WAREHOUSE",
    "INSTALLER",
    "MARKETING",
  ].filter((r) => (permissionsForBuiltInRole(r) ?? []).includes("admin.data"));
}

function adminSettingsHolders(): string[] {
  return [
    "ADMIN",
    "GENERAL_MANAGER",
    "DEPARTMENT_HEAD",
    "BUYER",
    "DATA_ENTRY",
    "HR",
    "DISPATCH",
    "CUSTOMER_SERVICE",
    "MANAGER",
    "DESIGNER",
    "REGISTER",
    "WAREHOUSE",
    "INSTALLER",
    "MARKETING",
  ].filter((r) => (permissionsForBuiltInRole(r) ?? []).includes("admin.settings"));
}

describe("historicalPoImport handlers — source-text tripwires", () => {
  it("import handler is ADMIN-gated", () => {
    // Bulk-loads historical purchase orders, so it is administration rather than
    // buying: admin.data, ADMIN-only. A Buyer importing a vendor invoice is a
    // different act and keeps its domain permission.
    expect(HANDLER_SRC).toMatch(/requirePermission\(\s*\n?\s*"admin\.data"/);
    expect(adminDataHolders()).toEqual(["ADMIN"]);
  });

  it("search handler is ADMIN-gated", () => {
    expect(SEARCH_SRC).toMatch(/requirePermission\(\s*\n?\s*"admin\.settings"/);
    expect(adminSettingsHolders()).toEqual(["ADMIN"]);
  });

  it("import handler pre-checks idempotency via the @unique realPoId on the M:N join", () => {
    // The handler looks up an existing BuyerDraftPoRealPoLink
    // by realPoId (@unique) BEFORE inserting. If the pre-check is
    // dropped, the @unique constraint still rejects the insert, but the
    // UX is worse (Prisma error vs friendly 409 with alreadyImported
    // payload).
    expect(HANDLER_SRC).toMatch(/buyerDraftPoRealPoLink\.findUnique/);
    expect(HANDLER_SRC).toMatch(/realPoId:\s*purchaseOrderId/);
  });

  it("import handler refuses CANCELLED purchase orders", () => {
    // CANCELLED POs are not real buys; importing them would pollute the
    // performance report's denominators.
    expect(HANDLER_SRC).toMatch(/status\s*===\s*"CANCELLED"/);
  });

  it("import handler wraps the inserts in a single Prisma transaction", () => {
    // Without a transaction, a partial failure leaves an orphan
    // BuyerDraftPurchaseOrder row without items — looks like a buyer-
    // typed draft, breaks the @unique idempotency invariant on retry.
    expect(HANDLER_SRC).toMatch(/prisma\.\$transaction/);
  });

  it("import handler delegates the per-row shape to the pure helper", () => {
    expect(HANDLER_SRC).toMatch(/buildImportFromPurchaseOrder/);
    expect(HELPER_SRC).toMatch(/export function buildImportFromPurchaseOrder/);
  });

  it("search handler excludes CANCELLED POs by default", () => {
    // The search endpoint feeds the modal; if it returns CANCELLED POs
    // the user can pick one and then get a 400 at import time.
    expect(SEARCH_SRC).toMatch(/not:\s*"CANCELLED"/);
  });

  it("search handler surfaces 'already imported' via the back-relation", () => {
    expect(SEARCH_SRC).toMatch(/buyerDraftLink/);
  });

  it("imported draft items carry the HISTORICAL_PO_IMPORT source stamp", () => {
    // The linked-Product display fallback + the workbench filtering rely on
    // this source tag to distinguish auto-imported drafts from buyer-
    // typed ones.
    expect(HELPER_SRC).toMatch(/source:\s*"HISTORICAL_PO_IMPORT"/);
  });

  it("imported draft items get FULFILLED status (real PO already exists)", () => {
    expect(HELPER_SRC).toMatch(/status:\s*"FULFILLED"/);
  });

  it("helper skips qty <= 0 line items (rule 31)", () => {
    // Zero-quantity the POS rows are cancelled lines. Helper must not
    // import them as qty=1 phantoms — that would inflate the buy
    // performance report's "qty ordered" totals.
    expect(HELPER_SRC).toMatch(/zero-quantity/);
    expect(HELPER_SRC).toMatch(/parseQty\(li\.orderedQuantity\.toString\(\)\)/);
  });

  // Forward-flow double-count guard: a buy with forward-flow drafts that also
  // imports a PO for the same products would count them twice
  // (docs/domains/buyer-drafts.md, "Linked-PO scoping").
  it("import handler calls findForwardFlowOverlap before creating the draft graph", () => {
    expect(HANDLER_SRC).toMatch(/findForwardFlowOverlap/);
    expect(HELPER_SRC).toMatch(/export function findForwardFlowOverlap/);
  });

  it("import handler refuses with 409 when the overlap guard finds a collision", () => {
    expect(HANDLER_SRC).toMatch(/overlap\.length > 0/);
    expect(HANDLER_SRC).toMatch(/res\.status\(409\)\.json\(\{[\s\S]*overlappingProducts/);
  });

  it("import handler scopes the overlap check to items in the target buy", () => {
    expect(HANDLER_SRC).toMatch(/draftPo:\s*\{\s*buyId\s*\}/);
  });

  it("the guard itself excludes HISTORICAL_PO_IMPORT and CANCELLED rows (sibling-PO chaining stays unblocked)", () => {
    expect(HELPER_SRC).toMatch(/source === "HISTORICAL_PO_IMPORT"/);
    expect(HELPER_SRC).toMatch(/status === "CANCELLED"/);
  });
});

describe("historicalPoSiblings — source-text tripwires", () => {
  it("siblings API is ADMIN-gated", () => {
    expect(SIBLINGS_API_SRC).toMatch(/requirePermission\(\s*\n?\s*"admin\.settings"/);
    expect(adminSettingsHolders()).toEqual(["ADMIN"]);
  });

  it("siblings API scopes the candidate window by vendor + ± WINDOW_DAYS", () => {
    // Bounded scan: same vendor, near date. A naïve cross-vendor scan
    // would surface false positives + slow the modal.
    expect(SIBLINGS_API_SRC).toMatch(/WINDOW_DAYS/);
    expect(SIBLINGS_API_SRC).toMatch(/vendorId:\s*source\.vendorId/);
    expect(SIBLINGS_API_SRC).toMatch(/orderDate:\s*\{\s*gte:\s*minDate,\s*lte:\s*maxDate/);
  });

  it("siblings API excludes CANCELLED POs", () => {
    expect(SIBLINGS_API_SRC).toMatch(/status:\s*\{\s*not:\s*"CANCELLED"/);
  });

  it("siblings helper excludes already-imported candidates", () => {
    expect(SIBLINGS_HELPER_SRC).toMatch(/alreadyImportedToBuyId/);
  });

  it("siblings helper drops zero-overlap candidates", () => {
    // No shared partNos means it's almost certainly a different buy.
    // Surfacing it would be noise.
    expect(SIBLINGS_HELPER_SRC).toMatch(/overlap\s*===\s*0/);
  });

  it("siblings helper sorts by overlapCount DESC then fullyContained DESC then orderDate ASC", () => {
    // The ordering signals "most-likely sibling first."
    expect(SIBLINGS_HELPER_SRC).toMatch(/overlapCount/);
    expect(SIBLINGS_HELPER_SRC).toMatch(/fullyContainedBySource/);
    expect(SIBLINGS_HELPER_SRC).toMatch(/orderDate\.getTime/);
  });
});

// /app/src/lib/adapters/legacyPos/shared.ts
//
// POS-adapter shared helpers: everything the report runners need that is
// SPECIFIC to the POS's CSV conventions (status derivation, order-number
// grammar, tax labels, payment modes, address shape, product lookup).
// Source-agnostic coercion + customer dedup live in @/lib/importHelpers and
// are re-exported here so the runners import one module.

import { PrismaClient, Customer, PurchaseOrderStatus, SalesOrderStatus } from "@prisma/client";

export {
  safeString,
  safeFloat,
  safeDate,
  splitCustomerName,
  isUntrustedMergeEmail,
  findOrCreateCustomer,
} from "@/lib/importHelpers";
import { safeString, safeFloat } from "@/lib/importHelpers";
import { businessDayStart, isDayKey } from "@/lib/reports/businessDay";
import type { PaymentMethod } from "@prisma/client";
import { findOrCreateVendorId } from "@/lib/vendors/vendorByName";
import { cacheGeneration } from "@/lib/cacheGeneration";
import { legacyPosEnv } from "@/lib/adapters/legacyPos/storedNames";
// ---------------------------------------------------------------------------
// Tax label parsing (the POS "Tax Amount" column values)
// ---------------------------------------------------------------------------

export interface ParsedTaxLabel {
  districtShortName: string | null;
  taxRate: number | null;
  exemptReasonName: string | null;
}

/**
 * Parses the POS's "Tax Amount" column which contains labels like:
 *   "ST 6.00%"              -> { districtShortName: "ST", taxRate: 0.06, exemptReasonName: null }
 *   "Tax Exempt - Resale"   -> { districtShortName: null, taxRate: 0, exemptReasonName: "Resale" }
 *   "Tax Exempt - Out of State" -> { districtShortName: null, taxRate: 0, exemptReasonName: "Out of State" }
 */
export function parseTaxLabel(label: unknown): ParsedTaxLabel {
  const s = safeString(label);
  if (!s) return { districtShortName: null, taxRate: null, exemptReasonName: null };

  // Bounded quantifiers prevent polynomial-redos on attacker-controlled
  // strings starting with 'tax exempt-' followed by many repetitions of
  // ' '. {0,16} covers every legitimate POS tax-exempt label.
  // exec() preferred over .match() per Sonar S6594.
  const exemptMatch = /^Tax\s{1,16}Exempt\s{0,16}-\s{0,16}([^\n]+)$/i.exec(s);
  if (exemptMatch) {
    return {
      districtShortName: null,
      taxRate: 0,
      exemptReasonName: exemptMatch[1].trim(),
    };
  }

  const rateMatch = s.match(/^(\w+)\s+([\d.]+)%$/);
  if (rateMatch) {
    return {
      districtShortName: rateMatch[1],
      taxRate: parseFloat(rateMatch[2]) / 100,
      exemptReasonName: null,
    };
  }

  return { districtShortName: null, taxRate: null, exemptReasonName: null };
}

// ---------------------------------------------------------------------------
// Tax district resolution -- lookup or create from parsed label
// ---------------------------------------------------------------------------

const DISTRICT_NAME_MAP: Record<string, string> = {
  CT: "Connecticut State Sales Tax",
  NY: "New York State Sales Tax",
  NJ: "New Jersey State Sales Tax",
  MA: "Massachusetts State Sales Tax",
};

export async function resolveTaxDistrictId(
  prisma: PrismaClient,
  parsed: ParsedTaxLabel,
): Promise<number | null> {
  if (!parsed.districtShortName) return null;

  const district = await prisma.taxDistrict.findUnique({
    where: { shortName: parsed.districtShortName },
  });

  if (district) return district.id;

  const created = await prisma.taxDistrict.create({
    data: {
      shortName: parsed.districtShortName,
      state: parsed.districtShortName,
      name: DISTRICT_NAME_MAP[parsed.districtShortName] || `${parsed.districtShortName} Tax`,
    },
  });
  return created.id;
}

export async function resolveTaxExemptReasonId(
  prisma: PrismaClient,
  reasonName: string,
): Promise<number> {
  const existing = await prisma.taxExemptReason.findUnique({
    where: { name: reasonName },
  });
  if (existing) return existing.id;

  const created = await prisma.taxExemptReason.create({
    data: { name: reasonName },
  });
  return created.id;
}

// ---------------------------------------------------------------------------
// Payment mode mapping (the POS numeric codes to readable names)
// ---------------------------------------------------------------------------

const PAYMENT_MODE_MAP: Record<string, string> = {
  "1": "Finance",
  "2": "Wire Transfer",
  "4": "Check",
  "5": "Cash",
  "6": "Gift Card",
  "9": "Store Credit",
  "11": "ACH",
  "20": "Debit",
  "27": "Card Connect",
  "28": "Card Not Present",
  "29": "Credit Note",
  "30": "Charity",
  "32": "Marketing",
  "33": "Other",
  Refund: "Refund",
};

/**
 * The POS's tender vocabulary translated into holt's bounded `PaymentMethod`.
 *
 * This is the adapter doing its job, not a tenant literal. `PAYMENT_MODE_MAP`
 * above already decodes the POS's numeric codes into the POS's own display
 * strings; those strings then landed verbatim in `Payment.paymentType` and
 * `Payment.method` was left NULL — on effectively every row of a restored
 * dataset. A bounded enum nothing populates is not a vocabulary, it is a column.
 *
 * Translating a source's vocabulary into holt's is precisely what a source
 * adapter is for (`lib/adapters/index.ts`). A different POS brings a different
 * adapter with its own map; holt's side of the contract stays this enum.
 *
 * The target values are the ones reviewed in
 * `config/presets/legacy-pos-payment-modes.yaml`, kept identical on purpose so
 * the shipped preset and this map cannot disagree about what a tender means.
 * Two of those decisions are worth repeating here because they look wrong at a
 * glance:
 *
 *   - All three card rails collapse to CARD. The POS distinguishes the
 *     processor and the card-present split; holt's ledger does not, and they
 *     settle to the same GL account.
 *   - Marketing / Charity / Refund / Other are deliberately OTHER rather than
 *     something truer-looking. Each is a real settlement with no cash movement
 *     holt can attribute, so calling them CASH or CARD would overstate both.
 *
 * A mode absent from this map resolves to `null`, which is the honest answer
 * and leaves the payment visible in the Unmapped Payments report
 * (`lib/reports/unmappedPayments.ts`) rather than guessed into a bucket that
 * looks reconciled.
 */
const PAYMENT_METHOD_MAP: Record<string, PaymentMethod> = {
  Finance: "FINANCE",
  "Wire Transfer": "WIRE",
  Check: "CHECK",
  Cash: "CASH",
  "Gift Card": "GIFT_CARD",
  "Store Credit": "STORE_CREDIT",
  ACH: "ACH",
  Debit: "CARD",
  "Card Connect": "CARD",
  "Card Not Present": "CARD",
  "Credit Note": "STORE_CREDIT",
  Charity: "OTHER",
  Marketing: "OTHER",
  Other: "OTHER",
  Refund: "OTHER",
};

/**
 * The bounded `PaymentMethod` for a POS payment mode, or null when this
 * adapter cannot classify it. Takes the RESOLVED display string (what
 * `resolvePaymentMode` returns and what lands in `Payment.paymentType`), so the
 * two columns are always derived from the same value.
 */
export function resolvePaymentMethod(paymentType: string): PaymentMethod | null {
  return PAYMENT_METHOD_MAP[paymentType] ?? null;
}

export function resolvePaymentMode(mode: unknown): string {
  const s = safeString(mode);
  if (!s) return "Unknown";
  // The POS exports numeric codes with decimals (e.g., "27.00" instead of "27")
  const normalized = s.replace(/\.0+$/, "");
  return PAYMENT_MODE_MAP[normalized] || PAYMENT_MODE_MAP[s] || s;
}

// Refund types: negative amounts or explicit refund payment modes
const REFUND_MODES = new Set(["Refund", "Credit Note"]);

export function isRefundPayment(paymentType: string, amount: number): boolean {
  return amount < 0 || REFUND_MODES.has(paymentType);
}

// ---------------------------------------------------------------------------
// Return / refund detection for sales order imports
// ---------------------------------------------------------------------------

const RETURN_ORDER_PREFIX = /^(R|CR)-?\d/i;

// The POS uses an "A" suffix on the store code for return/credit transactions
// and an "M" suffix for regular merchandise -- e.g. a store coded "AB" writes
// ABxxA1234 for a return and ABxxM1234 for an order. The A/M suffix is the
// vendor's convention; the STORE CODES are a deployment fact (CLAUDE.md 61-63),
// so they come from config and default to "any code".
function storeCodeFragment(): string | null {
  // Null on an EMPTY list, not just an unset one: "," and " , , " are truthy,
  // split to nothing, and joined to "" would produce `^(?:)[A-Z]*A\d` -- a
  // ZERO-length store code, BROADER than any default. A misconfiguration must
  // never widen a match.
  //
  // And there is no safe universal default here, for the same reason as
  // LEGACY_POS_RETURN_PREFIXES below. `[A-Z]{2,}` in front of `[A-Z]*A\d` matches
  // ANY letter run whose last letter before the first digit is "A": SOFA1,
  // MEGA1234, VIA3 all classify as RETURNED and get subtracted from revenue.
  // Unconfigured, this rule stands down -- genuine returns are still caught by
  // the negative-net-total check in deriveSalesOrderStatus.
  const codes = splitConfiguredCodes(legacyPosEnv("LEGACY_POS_STORE_CODES"));
  return codes.length ? codes.join("|") : null;
}

/**
 * Prefixes that mark a whole order number as a return, e.g. "RQ" for returns
 * booked to a store whose initial is Q.
 *
 * Empty by default, and that is deliberate. This started as one hardcoded
 * literal for one deployment; generalising it to "R followed by any letter"
 * looked source-neutral but silently widened it 26x, so an unrelated
 * R-prefixed series (RA for a rug account, RX for exchanges) would import as
 * RETURNED and be subtracted from revenue. There is no safe universal default:
 * a deployment that uses such a series must name it.
 */
function returnPrefixFragment(): string | null {
  const codes = splitConfiguredCodes(legacyPosEnv("LEGACY_POS_RETURN_PREFIXES"));
  return codes.length ? codes.join("|") : null;
}

function splitConfiguredCodes(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean)
    .map((code) => code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

// Rewrite-suffix matching. The POS rewrites replace the original order; the
// new order number is "<base> - A" (or B/C/D up to D). Everything that was on
// the base belongs to the rewrite going forward.
// Bounded quantifiers prevent polynomial-redos on inputs that are mostly
// whitespace (e.g. a CSV cell that is just spaces). Real POS order
// numbers like "ABOM1001 - A" use exactly " - " (one space each side);
// {0,8} is generous.
const REWRITE_SUFFIX_RE = /\s{0,8}-\s{0,8}([A-D])$/;

/** True when the order number is a rewrite (has " - A/B/C/D" suffix). */
export function isRewriteOrder(orderno: string): boolean {
  return REWRITE_SUFFIX_RE.test(orderno);
}

// Sentinel `OrderLineItem.cancelReason` stamped by `cleanupOneRewriteChain`
// (runners.ts) when it cancels a same-day-rewrite DROPPED base line. This
// is a DELIBERATE cancellation -- the same-day-rewrite heuristic decided
// the line was truly dropped, not an artifact of a shrunk CSV -- so it
// must read the same as a user-initiated cancel to the PR #201
// reactivation guard in `runners.ts` (`isOrphanCancelled = lineItemStatus
// === "CANCELLED" && !cancelReason`). Before this constant existed, the
// cleanup updateMany wrote `lineItemStatus: "CANCELLED"` with NO
// cancelReason, which the reactivation guard could not distinguish from a
// genuine orphan-cancel -- so re-importing the base alone (without its
// paired rewrite in the same batch) silently flipped dropped lines back
// to ACTIVE and re-introduced the double-count the cleanup exists to
// prevent. See docs/domains/import-pipeline.md "Same-day rewrites -- the
// dropped-line edge case" for the full incident history.
//
// Exported so the writer (`cleanupOneRewriteChain`) and every reader
// (tests, future audit queries, admin UI) share one string instead of
// duplicating the literal.
export const SAME_DAY_REWRITE_DROP_CANCEL_REASON = "same-day-rewrite-drop";

/**
 * Extract the base orderno from a rewrite. Returns null if this is not a
 * rewrite.
 *
 *   rewriteBaseOrderno("ABOM1001 - A") === "ABOM1001"
 *   rewriteBaseOrderno("ABOM1001")     === null
 */
export function rewriteBaseOrderno(orderno: string): string | null {
  if (!REWRITE_SUFFIX_RE.test(orderno)) return null;
  return orderno.replace(REWRITE_SUFFIX_RE, "").trim();
}

/** True when the order number follows the POS's return/credit convention. */
export function isReturnOrder(orderno: string): boolean {
  // A configured whole-number return prefix (RQ1234) -- distinct from
  // RETURN_ORDER_PREFIX, which is "R"/"CR" followed directly by digits.
  const returnPrefixes = returnPrefixFragment();
  if (returnPrefixes && new RegExp(`^(?:${returnPrefixes})\\d`, "i").test(orderno)) return true;
  if (RETURN_ORDER_PREFIX.test(orderno)) return true;
  const codes = storeCodeFragment();
  if (!codes) return false;
  return new RegExp(`^(?:${codes})[A-Z]*A\\d`, "i").test(orderno);
}

/**
 * Derives the SalesOrderStatus from the POS CSV data.
 *
 * Returns are identified by:
 *   - Order numbers prefixed with R or CR (e.g. R12345, CR-12345)
 *   - Negative net total across all line items
 *   - An explicit "Cancelled" or "Return" value in the Status column
 *
 * Orders that are not returns get ORDER status (the POS only exports
 * confirmed orders, never drafts/quotes).
 */
export function deriveSalesOrderStatus(
  orderno: string,
  lineItems: Record<string, unknown>[],
  statusField?: string,
): SalesOrderStatus {
  // Explicit "cancelled" status from the POS means a voided quote — not a return
  if (statusField) {
    const lower = statusField.toLowerCase().trim();
    if (lower === "cancelled") {
      return "CANCELLED";
    }
    // "return" or "returned" are actual return transactions
    if (lower === "return" || lower === "returned") {
      return "RETURNED";
    }
  }

  // Order number prefix convention (R/CR-prefixed = return)
  if (isReturnOrder(orderno)) {
    return "RETURNED";
  }

  // Negative net total indicates a return/refund order (e.g. a `<store>OA`
  // accounting return)
  let total = 0;
  for (const row of lineItems) {
    total += safeFloat(row.netprice);
  }
  if (total < 0) {
    return "RETURNED";
  }

  // The POS exports are confirmed orders, not quotes
  return "ORDER";
}

// ---------------------------------------------------------------------------
// Stock-location naming convention (committed stock)
// ---------------------------------------------------------------------------

/**
 * THE POS'S convention, not holt's.
 *
 * In a POS-fed deployment, stock that is already committed to a
 * customer is moved to a stock location whose name begins with "Customer"
 * ("Customer Sofas", "Customer Holds"). holt does not know that. holt's own
 * signal is the `StockLocation.holdsCommittedStock` boolean, read by
 * lib/inventory/allocation.ts (free-stock predicate) and
 * lib/reports/buyersReport.ts (floor vs customer split).
 *
 * This prefix used to live as a literal inside both of those shared files,
 * which meant any deployment that named its locations differently silently
 * got wrong availability -- stock promised to a customer counted as free to
 * sell. CLAUDE.md rule 61: a deployment fact belongs to the adapter that
 * knows it, and it SELECTS behaviour (sets a flag) rather than supplying it
 * (rule 62). Every stock location this adapter creates derives the flag
 * here; everything else in holt just reads the flag.
 */
const COMMITTED_STOCK_LOCATION_NAME_PREFIX = "customer";

/** True when a POS stock-location name marks committed customer stock.
 *  Case-insensitive; `safeString` has already trimmed the name. */
export function legacyPosHoldsCommittedStock(name: unknown): boolean {
  const s = safeString(name);
  if (!s) return false;
  return s.toLowerCase().startsWith(COMMITTED_STOCK_LOCATION_NAME_PREFIX);
}

// ---------------------------------------------------------------------------
// Email validation
// ---------------------------------------------------------------------------

export function isValidEmail(email: string): boolean {
  // Bounded quantifiers prevent the polynomial-redos backtracking the
  // unbounded `[^\s@]+@[^\s@]+\.[^\s@]+` pattern would have allowed on
  // attacker-supplied inputs. 256/256/256 is comfortably above any real
  // email (RFC caps total at 254) and bounds worst-case scan to O(n).
  if (email.length > 256) return false;
  return /^[^\s@]{1,256}@[^\s@]{1,256}\.[^\s@]{1,256}$/.test(email);
}

export function normalizeEmail(raw: unknown): string | null {
  const s = safeString(raw);
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === "@" || !isValidEmail(lower)) return null;
  return lower;
}

// ---------------------------------------------------------------------------
// Address parsing (the POS CSV format: "street, city, state, country")
// ---------------------------------------------------------------------------

export interface ParsedAddress {
  address1: string;
  city: string;
  state: string;
}

export function parseLegacyPosAddress(raw: unknown): ParsedAddress | null {
  const s = safeString(raw);
  if (!s) return null;

  const parts = s
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  // Drop trailing country name (e.g. "United States", "USA")
  const last = parts[parts.length - 1]?.toLowerCase();
  if (last === "united states" || last === "usa" || last === "us") {
    parts.pop();
  }

  // Drop trailing zip code that ended up as its own part (e.g. "ST, 99999")
  const ZIP_RE = /^\d{5}(-\d{4})?$/;
  if (parts.length >= 4 && ZIP_RE.test(parts[parts.length - 1])) {
    parts.pop();
  }

  // Need at least 3 parts: address, city, state
  if (parts.length < 3) return null;

  // Parse from the end: state is last, city is second-to-last,
  // everything else is the street address (handles unit/apt prefixes)
  let state = parts[parts.length - 1];
  const city = parts[parts.length - 2];
  const address1 = parts.slice(0, parts.length - 2).join(", ");

  // Strip zip code merged into state (e.g. "ST 99999" -> "ST")
  const stateZipMatch = state.match(/^([A-Z]{2})\s+\d{5}/);
  if (stateZipMatch) {
    state = stateZipMatch[1];
  }

  if (!address1 || !city || !state) return null;
  return { address1, city, state };
}

// ---------------------------------------------------------------------------
// Product lookup / auto-creation for imports
// ---------------------------------------------------------------------------

interface FindProductOptions {
  externalId?: string;
  partNo?: string;
  productName?: string;
  unitCost?: number;
  vendorId?: number;
  autoCreate?: boolean;
  createdBy?: string;
}

// Module-level caches for the auto-create fallback buckets. The underlying
// Vendor / Department / Category rows are created on first use and reused for
// every subsequent auto-create that lacks an explicit one.
//
// A cached id is checked before it is used, because the row can go away under
// a running process: a vendor merge in ANY process deletes the vendor it
// merges away, and that may be Unknown Vendor. One primary-key read per call
// says whether the row is still there; a miss re-resolves by name. A database
// restore (in any process) bumps the "imports" cache generation, since an id
// from the old database may name a different row in the new one
// (lib/cacheGeneration.ts).
//
// `resetTestDb()` still clears both after its TRUNCATE, so an integration test
// starts with nothing cached.
let cachedUnknownVendorId: { id: number; generation: string } | null = null;
let cachedUncategorizedTaxonomy: {
  departmentId: number;
  categoryId: number;
  generation: string;
} | null = null;

/**
 * Test-only helper: reset the module-level auto-create caches so the
 * next call to `findProduct({ autoCreate: true, ... })` re-resolves the
 * Unknown Vendor / Uncategorized rows against the (truncated) test DB.
 *
 * Called by `lib/testing/withTestDb.ts:resetTestDb()`. Production code
 * never needs it: each cached id is checked against the database before use.
 */
export function clearAutoCreateCachesForTesting(): void {
  cachedUnknownVendorId = null;
  cachedUncategorizedTaxonomy = null;
}

/**
 * The shared fallback vendor, found by name (earlier names too) or made. The
 * cached id is used only while its row still exists and the database has not
 * been replaced since it was found.
 */
export async function ensureUnknownVendorId(prisma: PrismaClient): Promise<number> {
  const generation = await cacheGeneration("imports");
  if (cachedUnknownVendorId?.generation === generation) {
    const still = await prisma.vendor.findUnique({
      where: { id: cachedUnknownVendorId.id },
      select: { id: true },
    });
    if (still) return still.id;
  }
  const id = await findOrCreateVendorId(prisma, "Unknown Vendor", {
    ignoreCase: true,
    data: { pricingModel: "FLAT" },
  });
  cachedUnknownVendorId = { id, generation };
  return id;
}

async function ensureUncategorizedTaxonomy(
  prisma: PrismaClient,
): Promise<{ departmentId: number; categoryId: number }> {
  const generation = await cacheGeneration("imports");
  const hit = cachedUncategorizedTaxonomy;
  if (hit?.generation === generation) {
    // The category names its department, so one read answers for both.
    const still = await prisma.category.findFirst({
      where: { id: hit.categoryId, departmentId: hit.departmentId },
      select: { id: true },
    });
    if (still) return { departmentId: hit.departmentId, categoryId: hit.categoryId };
  }

  let dept = await prisma.department.findFirst({
    where: { name: { equals: "Uncategorized", mode: "insensitive" } },
    select: { id: true },
  });
  if (!dept) {
    dept = await prisma.department.create({
      data: { name: "Uncategorized" },
      select: { id: true },
    });
  }

  let cat = await prisma.category.findFirst({
    where: {
      name: { equals: "Uncategorized", mode: "insensitive" },
      departmentId: dept.id,
    },
    select: { id: true },
  });
  if (!cat) {
    cat = await prisma.category.create({
      data: { name: "Uncategorized", departmentId: dept.id },
      select: { id: true },
    });
  }

  cachedUncategorizedTaxonomy = { departmentId: dept.id, categoryId: cat.id, generation };
  return { departmentId: dept.id, categoryId: cat.id };
}

export async function findProduct(
  prisma: PrismaClient,
  externalIdOrOpts?: string | FindProductOptions,
  partNo?: string,
): Promise<{ id: number } | null> {
  // Support both old signature (externalId, partNo) and new options object
  const opts: FindProductOptions =
    typeof externalIdOrOpts === "object" && externalIdOrOpts !== null
      ? externalIdOrOpts
      : { externalId: externalIdOrOpts, partNo };

  if (opts.externalId) {
    const numId = Number.parseInt(opts.externalId, 10);
    if (!Number.isNaN(numId)) {
      const product = await prisma.product.findUnique({
        where: { externalId: numId },
        select: { id: true },
      });
      if (product) return product;
    }
  }

  if (opts.partNo) {
    const product = await prisma.product.findFirst({
      where: { productNumber: { equals: opts.partNo, mode: "insensitive" } },
      select: { id: true },
    });
    if (product) return product;
  }

  // Auto-create if requested and we have at least a part number.
  //
  // Product schema requires vendor / department / category as relations
  // (vendorId / departmentId / categoryId scalars + relation directives).
  // Prisma 7 rejects partial scalar+relation input when a checked-mode
  // relation is required, even if the scalar foreign-key is provided —
  // it returns "Argument `vendor` is missing" with the relation form
  // hint. So we use the connect form for all three required relations
  // here. When callers don't pass a vendorId (temp-items rows with no
  // Supplier column, received-items imported before the master PO
  // arrived) we fall back to shared "Unknown Vendor" / "Uncategorized"
  // buckets so the row still imports rather than crashing the whole
  // batch. Operator recategorizes later from
  // /admin/tools/categorize-products.
  if (opts.autoCreate && opts.partNo) {
    const numId = opts.externalId ? Number.parseInt(opts.externalId, 10) : undefined;

    const vendorId = opts.vendorId ?? (await ensureUnknownVendorId(prisma));
    const { departmentId, categoryId } = await ensureUncategorizedTaxonomy(prisma);

    const createData: Record<string, unknown> = {
      productNumber: opts.partNo,
      name: opts.productName || opts.partNo,
      baseCost: opts.unitCost ?? 0,
      vendor: { connect: { id: vendorId } },
      department: { connect: { id: departmentId } },
      category: { connect: { id: categoryId } },
      createdBy: opts.createdBy || "auto-import",
    };
    if (numId && !Number.isNaN(numId)) createData.externalId = numId;

    const product = await prisma.product.create({
      data: createData as any,
      select: { id: true },
    });
    return product;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Flexible date parsing for the POS exports
// ---------------------------------------------------------------------------

export function parseDateFlexible(v: unknown): Date | undefined {
  const s = safeString(v);
  if (!s) return undefined;

  // MM/DD/YYYY (receiving lines format)
  const mdyMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdyMatch) {
    const d = new Date(
      Number.parseInt(mdyMatch[3]),
      Number.parseInt(mdyMatch[1]) - 1,
      Number.parseInt(mdyMatch[2]),
    );
    if (!Number.isNaN(d.getTime())) return d;
  }

  // YYYY-MM-DD (POR export format)
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const d = new Date(
      Number.parseInt(isoMatch[1]),
      Number.parseInt(isoMatch[2]) - 1,
      Number.parseInt(isoMatch[3]),
    );
    if (!Number.isNaN(d.getTime())) return d;
  }

  // Fallback to native parser
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * The calendar day a POS date cell names, as YYYY-MM-DD: written YYYY-MM-DD or M/D/YYYY, with or
 * without a time after it, or anything else the native parser reads, which it reads as local time.
 */
export function posDayKey(v: unknown): string | undefined {
  const s = safeString(v);
  if (!s) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  let key: string | undefined;
  if (iso) key = `${iso[1]}-${iso[2]}-${iso[3]}`;
  else if (mdy) key = `${mdy[3]}-${mdy[1].padStart(2, "0")}-${mdy[2].padStart(2, "0")}`;
  else {
    const parsed = new Date(s);
    const two = (n: number) => String(n).padStart(2, "0");
    key = Number.isNaN(parsed.getTime())
      ? undefined
      : `${parsed.getFullYear()}-${two(parsed.getMonth() + 1)}-${two(parsed.getDate())}`;
  }
  return key && isDayKey(key) ? key : undefined;
}

/**
 * A POS date as the instant its day began in the store's time zone. The POS gives a day, not a
 * time; stored as 00:00 UTC it read as the evening before in every store-time report.
 */
export function posDay(v: unknown, timeZone: string): Date | undefined {
  const key = posDayKey(v);
  return key ? businessDayStart(key, timeZone) : undefined;
}

// ---------------------------------------------------------------------------
// PO status mapping from the POS status strings
// ---------------------------------------------------------------------------

const PO_STATUS_MAP: Record<string, PurchaseOrderStatus> = {
  received: "RECEIVED_FULL",
  cancelled: "CANCELLED",
  "part received": "RECEIVED_PARTIAL",
  // the POS's "Temporary" Postatus means a PO exists but hasn't been
  // finalized / submitted to a vendor yet. Maps to DRAFT in our enum
  // so reports / dispatch boards can filter temps out of "ready to
  // receive" surfaces. Without this entry a temp PO falls through to
  // CONFIRMED and reads as a real order. See docs/domains/purchasing.md
  // + import-pipeline.md.
  temporary: "DRAFT",
};

export function derivePOStatus(statusString: unknown): PurchaseOrderStatus {
  const s = safeString(statusString);
  if (!s) return "CONFIRMED";
  return PO_STATUS_MAP[s.toLowerCase()] || "CONFIRMED";
}

// Decide a PO's status from a receipt tally. Callers must pre-filter both
// counts to lines with `orderedQuantity > 0` -- 0-qty lines are cancelled
// lines from the POS and must never count toward either total. Returns
// `null` when the status should stay as-is (nothing to receive, or
// nothing received yet). GitHub #113, CLAUDE.md rule 39.
export function classifyPOReceiptStatus(
  itemCount: number,
  receivedItemCount: number,
): "RECEIVED_FULL" | "RECEIVED_PARTIAL" | null {
  if (itemCount <= 0) return null;
  if (receivedItemCount >= itemCount) return "RECEIVED_FULL";
  if (receivedItemCount > 0) return "RECEIVED_PARTIAL";
  return null;
}

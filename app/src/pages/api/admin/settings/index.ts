// /app/src/pages/api/admin/settings/index.ts
//
// Read and update per-organization branding, locale, theme, and feature flags.
// Self-hosted deployments operate on the single default org. Secrets are NOT
// handled here -- see ./integrations.ts for encrypted credentials.

import { EMAIL_FOOTER_MAX, isEmailColor } from "@/lib/email/look";
import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import type { Prisma } from "@prisma/client";
import { requirePermission } from "@/lib/auth/requireAuth";
import { auditActor, auditLog, changedFieldNames } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { getErrorCode } from "@/lib/errorCode";
import {
  DEFAULT_ORG_ID,
  DEFAULT_THEME,
  invalidateAppSettingsCache,
  isHexColor,
  parsePricingConfig,
  PORTAL_TOKEN_TTL_MAX_HOURS,
  type PricingConfig,
  readAppSettingsNow,
  type ThemeKey,
} from "@/lib/appSettings";
import { bumpCacheGenerations, readCacheGenerationNow } from "@/lib/cacheGeneration";
import { MARKUP_PRECEDENCES, isMarkupPrecedence, markupProblem } from "@/lib/pricing/markup";
import { RETAIL_ROUNDINGS, isRetailRounding } from "@/lib/pricing/rounding";
import { parsePrefix } from "@/lib/numberingPrefix";
import { isValidFeatureKey } from "@/lib/featureCatalog";
import { parseBookingConfig } from "@/lib/booking/config";
import { isSourceAdapterId, listSourceAdapters } from "@/lib/adapters";
import { isValidTimeZone } from "@/lib/reports/businessDay";
import { LANDED_COST_SPLIT_KEYS, isLandedCostSplit } from "@/lib/purchasing/landedCostShared";
import { readAlertEmails } from "@/lib/purchasing/lowStockShared";
import { parseClientProfileChoices } from "@/lib/clientProfile";
import { cipherKeyProblem, normalizeCipherKey } from "@/lib/labels/costCode";
import { IDLE_LOGOFF_RULE, isIdleLogoffMinutes } from "@/lib/auth/idleLogoff";
import { QUOTE_HOLD_RULE, isQuoteHoldMaxDays } from "@/lib/sales/quoteHoldsShared";
import { tillVarianceLimitsProblem } from "@/lib/tillVariance";
import { splitPercentProblem } from "@/lib/commissionSplit";
import { parseEdiIdentity } from "@/lib/edi/ediShared";
import { DEFAULT_PORTAL_TOKEN_TTL_HOURS } from "@/lib/portalLinkLifetime";

const THEME_KEYS = Object.keys(DEFAULT_THEME) as ThemeKey[];

export default requirePermission("admin.settings", async (req, res, session) => {
  if (req.method === "GET") return handleGet(res);
  if (req.method === "PUT") return handlePut(req, res, session);
  res.setHeader("Allow", "GET, PUT");
  return res.status(405).json({ error: "Method not allowed" });
});

// The settings screen saves every field it shows, so what it shows must be what
// is stored NOW, not a process's cached copy. With several app processes, a GET
// answered from a copy made before another process's save showed the old values,
// and the next save wrote them back over that save, with no error anywhere.
//
// `settingsVersion` is the "settings" cache generation, which every settings
// save bumps (lib/cacheGeneration.ts). The screen sends back the version it
// loaded; a save made since then answers 409 instead of being overwritten. It
// is read BEFORE the row, so a save landing between the two reads makes the
// version older than the values -- a needless 409 at worst, never a lost save.
//
// Not AppSettings.updated: the automations tick and its claims write that row
// every few minutes, which would refuse every save from a page left open.
async function handleGet(res: NextApiResponse) {
  const settingsVersion = await readCacheGenerationNow("settings");
  const settings = await readAppSettingsNow();
  // The picker needs the catalog, not just the current id -- otherwise the UI
  // hardcodes the adapter list, which is exactly the coupling the registry
  // exists to remove.
  return res.json({ settings, settingsVersion, sourceAdapters: listSourceAdapters() });
}

type ParseFail = { ok: false; error: string };

/** The version the screen loaded, when it sent one. */
function parseSettingsVersion(body: Body): { ok: true; value: string | undefined } | ParseFail {
  const raw = body.settingsVersion;
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    return { ok: false, error: "settingsVersion must be the version the settings were loaded at" };
  }
  return { ok: true, value: raw };
}

class SettingsChangedError extends Error {}

const SETTINGS_CHANGED_MESSAGE =
  "Someone else saved settings after you opened this page, so this save was not made. " +
  "Reload the page to see the current settings, then make your change again.";

function isSafeUrl(value: string): boolean {
  return /^(https?:\/\/|\/)/.test(value.trim());
}

// Returns trimmed string, null (when cleared), or undefined (field not sent).
function optionalText(
  value: unknown,
  field: string,
): { ok: true; value: string | null | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: `${field} must be a string` };
  const trimmed = value.trim();
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** A few lines on an 80mm receipt, not a terms-and-conditions page. */
const RECEIPT_FOOTER_MAX = 240;

type SettingsData = Prisma.AppSettingsUncheckedUpdateInput;
type Body = Record<string, unknown>;
// null = ok; an object = the 400 to return.
type ParseError = { error: string } | null;

function parseAppName(body: Body, data: SettingsData): ParseError {
  if (body.appName === undefined) return null;
  if (typeof body.appName !== "string" || body.appName.trim() === "") {
    return { error: "appName must be a non-empty string" };
  }
  data.appName = body.appName.trim();
  return null;
}

function parseTextFields(body: Body, data: SettingsData): ParseError {
  for (const field of ["companyName", "tagline", "supportEmail", "receiptFooter"] as const) {
    const parsed = optionalText(body[field], field);
    if (!parsed.ok) return { error: parsed.error };
    if (parsed.value !== undefined) data[field] = parsed.value;
  }
  if (typeof data.receiptFooter === "string" && data.receiptFooter.length > RECEIPT_FOOTER_MAX) {
    return { error: `receiptFooter must be at most ${RECEIPT_FOOTER_MAX} characters` };
  }
  if (
    typeof data.supportEmail === "string" &&
    data.supportEmail &&
    !EMAIL_RE.test(data.supportEmail)
  ) {
    return { error: "supportEmail is not a valid email address" };
  }
  return null;
}

function parseUrlFields(body: Body, data: SettingsData): ParseError {
  for (const field of ["logoUrl", "loginLogoUrl", "faviconUrl"] as const) {
    const parsed = optionalText(body[field], field);
    if (!parsed.ok) return { error: parsed.error };
    if (parsed.value === undefined) continue;
    if (parsed.value !== null && !isSafeUrl(parsed.value)) {
      return { error: `${field} must be an http(s) or root-relative URL` };
    }
    data[field] = parsed.value;
  }
  return null;
}

function parseLocaleFields(body: Body, data: SettingsData): ParseError {
  for (const field of ["currency", "locale", "timezone"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "string" || (body[field] as string).trim() === "") {
      return { error: `${field} must be a non-empty string` };
    }
    const value = (body[field] as string).trim();
    // Reject a timezone the runtime cannot format with, at the point of entry.
    // Non-empty was the only check here, so "Eastern" or "America/New_york"
    // saved fine and then threw a RangeError inside every report, the sales
    // journal and the daily reconciliation. getAppSettings falls back on a bad
    // stored value so nothing stays broken, but the operator should be told
    // here rather than discovering it from an empty report tomorrow.
    if (field === "timezone" && !isValidTimeZone(value)) {
      return {
        error: `timezone must be an IANA zone name such as "America/New_York" or "UTC" — ${JSON.stringify(value)} is not one this server recognises`,
      };
    }
    data[field] = value;
  }
  return null;
}

function parseTheme(body: Body, data: SettingsData): ParseError {
  if (body.theme === undefined) return null;
  if (typeof body.theme !== "object" || body.theme === null) {
    return { error: "theme must be an object" };
  }
  const incoming = body.theme as Record<string, unknown>;
  const theme: Record<string, string> = {};
  for (const key of THEME_KEYS) {
    const value = incoming[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !isHexColor(value)) {
      return { error: `theme.${key} must be a hex color` };
    }
    theme[key] = value.trim();
  }
  // `mode` rides inside the theme JSON (light | dark site chrome). It must be
  // carried through here explicitly -- this function rebuilds the object from
  // a whitelist, so an unhandled key would be silently dropped on every save.
  if (incoming.mode !== undefined) {
    if (incoming.mode !== "light" && incoming.mode !== "dark") {
      return { error: 'theme.mode must be "light" or "dark"' };
    }
    theme.mode = incoming.mode;
  }
  data.theme = theme;
  return null;
}

function parseFeatures(body: Body, data: SettingsData): ParseError {
  if (body.features === undefined) return null;
  if (typeof body.features !== "object" || body.features === null) {
    return { error: "features must be an object" };
  }
  const incoming = body.features as Record<string, unknown>;
  const features: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (!isValidFeatureKey(key)) {
      return { error: `Unknown feature: ${key}` };
    }
    features[key] = Boolean(value);
  }
  data.features = features;
  return null;
}

// Booking config is normalized + clamped by the shared lib parser (lenient,
// never throws), so we store the sanitized result rather than the raw input.
function parseBooking(body: Body, data: SettingsData): ParseError {
  if (body.bookingConfig === undefined) return null;
  if (typeof body.bookingConfig !== "object" || body.bookingConfig === null) {
    return { error: "bookingConfig must be an object" };
  }
  // Spread into a plain numeric record so it satisfies the Prisma JSON input
  // type (a fixed-key interface does not assign to InputJsonValue directly).
  const cfg = parseBookingConfig(body.bookingConfig);
  data.bookingConfig = {
    windowDays: cfg.windowDays,
    startHour: cfg.startHour,
    endHour: cfg.endHour,
    slotMinutes: cfg.slotMinutes,
  };
  return null;
}

// Which source system this deployment pulls from. Validated against the
// registry rather than a string enum: adding an adapter is a code
// registration, and an unknown id here means an operator picked something this
// build does not ship -- reject it loudly instead of storing a value that
// makes every nightly import throw.
function parseSourceAdapter(body: Body, data: SettingsData): ParseError {
  if (body.sourceAdapterId === undefined) return null;
  if (typeof body.sourceAdapterId !== "string" || !isSourceAdapterId(body.sourceAdapterId)) {
    return {
      error: `Unknown source adapter: ${String(body.sourceAdapterId)}. Known: ${listSourceAdapters()
        .map((a) => a.id)
        .join(", ")}`,
    };
  }
  data.sourceAdapterId = body.sourceAdapterId;
  return null;
}

// Which store's "Unmatched — Needs Review" place takes POS stock rows the
// import cannot place. A store id, or null to stop writing them (they are then
// reported only). Replaces a store looked up by the literal name "Warehouse"
// (rule 61); whether the id exists is the foreign key's job, answered as a 400.
function parseUnmatchedStockStore(body: Body, data: SettingsData): ParseError {
  const raw = body.unmatchedStockStoreLocationId;
  if (raw === undefined) return null;
  if (raw === null || raw === "") {
    data.unmatchedStockStoreLocationId = null;
    return null;
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "unmatchedStockStoreLocationId must be a store id, or empty for none." };
  }
  data.unmatchedStockStoreLocationId = id;
  return null;
}

// A plain-object view of an unknown value, for reading nested settings.
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

// Trimmed, non-empty subfolder names; null when the value is present but not a
// string array (a validation error), [] when absent.
function parseSubfolderList(raw: unknown): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((s) => typeof s === "string")) return null;
  return (raw as string[]).map((s) => s.trim()).filter(Boolean);
}

// Google Drive/Slides project-creation config: the folder new project folders
// go under, the Slides deck copied into each, and the subfolder list. These are
// non-secret identifiers, so they live in AppSettings here rather than in the
// encrypted integrations store. The whole object is replaced on save; an empty
// subfolder list resolves to the standard set (appSettings.ts).
function parseGoogle(body: Body, data: SettingsData): ParseError {
  if (body.google === undefined) return null;
  if (typeof body.google !== "object" || body.google === null) {
    return { error: "google must be an object" };
  }
  const g = body.google as Record<string, unknown>;
  const drive = asRecord(g.drive);
  const slides = asRecord(g.slides);

  const root = optionalText(drive.projectsRootFolderId, "google.drive.projectsRootFolderId");
  if (!root.ok) return { error: root.error };
  const template = optionalText(
    slides.templatePresentationId,
    "google.slides.templatePresentationId",
  );
  if (!template.ok) return { error: template.error };
  const subfolders = parseSubfolderList(drive.projectSubfolders);
  if (subfolders === null) {
    return { error: "google.drive.projectSubfolders must be an array of strings" };
  }

  data.google = {
    drive: { projectsRootFolderId: root.value ?? null, projectSubfolders: subfolders },
    slides: { templatePresentationId: template.value ?? null },
  };
  return null;
}

// Order-portal link lifetime in hours. null clears it back to the 48-hour
// default; anything outside 1..PORTAL_TOKEN_TTL_MAX_HOURS is refused here, at
// the point of entry, rather than stored and silently ignored on read.
function parsePortalTokenTtl(body: Body, data: SettingsData): ParseError {
  if (body.portalTokenTtlHours === undefined) return null;
  if (body.portalTokenTtlHours === null) {
    data.portalTokenTtlHours = null;
    return null;
  }
  const hours = body.portalTokenTtlHours;
  if (
    typeof hours !== "number" ||
    !Number.isInteger(hours) ||
    hours < 1 ||
    hours > PORTAL_TOKEN_TTL_MAX_HOURS
  ) {
    return {
      error: `portalTokenTtlHours must be a whole number of hours from 1 to ${PORTAL_TOKEN_TTL_MAX_HOURS}, or null for the ${DEFAULT_PORTAL_TOKEN_TTL_HOURS}-hour default`,
    };
  }
  data.portalTokenTtlHours = hours;
  return null;
}

// Order-number and barcode prefixes. Empty or null clears one back to the
// business's initials; anything else must be 1-6 letters or digits (stored
// upper-cased), refused here rather than stored and ignored on read.
function parsePrefixes(body: Body, data: SettingsData): ParseError {
  for (const field of ["orderNumberPrefix", "barcodePrefix"] as const) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (raw === null || (typeof raw === "string" && raw.trim() === "")) {
      data[field] = null;
      continue;
    }
    const prefix = parsePrefix(raw);
    if (!prefix) {
      return {
        error: `${field} must be 1 to 6 letters or digits (the dash is added for you), or empty to use your company's initials`,
      };
    }
    data[field] = prefix;
  }
  return null;
}

// The deployment's last-resort tax district (resolveTaxRate.ts step 4): a
// district id, or null to clear it. Same shape as the unmatched-stock store
// above -- whether the id exists is the foreign key's job, answered as a 400.
function parseDefaultTaxDistrict(body: Body, data: SettingsData): ParseError {
  const raw = body.defaultTaxDistrictId;
  if (raw === undefined) return null;
  if (raw === null || raw === "") {
    data.defaultTaxDistrictId = null;
    return null;
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "defaultTaxDistrictId must be a tax district id, or empty for none." };
  }
  data.defaultTaxDistrictId = id;
  return null;
}

// The tax group delivery fees sell under (lib/delivery/deliveryFee.ts): a group
// id, or null for the district's rules. Same shape as the default district.
function parseDeliveryFeeTaxGroup(body: Body, data: SettingsData): ParseError {
  const raw = body.deliveryFeeTaxGroupId;
  if (raw === undefined) return null;
  if (raw === null || raw === "") {
    data.deliveryFeeTaxGroupId = null;
    return null;
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return {
      error: "deliveryFeeTaxGroupId must be a tax group id, or empty for the district's rules.",
    };
  }
  data.deliveryFeeTaxGroupId = id;
  return null;
}

// The discount staff without "Apply discounts" may give alone, a whole percent
// 0-100 (lib/sales/discountApproval.ts). How a store runs discounts is its own
// call; 0, the default, means every such discount needs a manager's PIN.
function parseDiscountLimit(body: Body, data: SettingsData): ParseError {
  const raw = body.discountLimitPercent;
  if (raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 100) {
    return { error: "discountLimitPercent must be a whole percent from 0 to 100." };
  }
  data.discountLimitPercent = raw;
  return null;
}

// A new split sale's share to its salesperson, a whole percent 1-99; the
// partner gets the rest (GAP-07, lib/commissionSplit.ts). 50 splits evenly.
function parseDefaultSplit(body: Body, data: SettingsData): ParseError {
  const raw = body.defaultSplitPercent;
  if (raw === undefined) return null;
  const problem = splitPercentProblem(raw);
  if (problem) return { error: `defaultSplitPercent: ${problem}` };
  data.defaultSplitPercent = raw as number;
  return null;
}

// The morning follow-up email and who it suggests (GAP-36, lib/followUpEmail.ts). Nothing
// goes until a store sets an hour, and nobody is suggested until it sets a lifetime spend.
const FOLLOW_UP_WHOLE_NUMBERS = [
  ["followUpEmailHour", 0, 23, "The morning email's hour must be from 0 to 23, or empty for off."],
  [
    "outreachLapsedMonths",
    1,
    120,
    "Months since an order must be from 1 to 120, or empty for the default.",
  ],
  [
    "outreachQuietDays",
    1,
    3650,
    "Days since contact must be from 1 to 3650, or empty for the default.",
  ],
] as const;

function parseFollowUps(body: Body, data: SettingsData): ParseError {
  for (const [key, min, max, problem] of FOLLOW_UP_WHOLE_NUMBERS) {
    const value = body[key];
    if (value === undefined) continue;
    const isWhole = typeof value === "number" && Number.isInteger(value);
    if (value !== null && !(isWhole && value >= min && value <= max)) return { error: problem };
    data[key] = value as number | null;
  }
  const spend = body.outreachMinLifetimeSpend;
  if (spend !== undefined) {
    if (spend !== null && !(typeof spend === "number" && Number.isFinite(spend) && spend > 0)) {
      return { error: "Lifetime spend must be an amount above 0, or empty for no suggestions." };
    }
    data.outreachMinLifetimeSpend = spend;
  }
  return null;
}

// The choices on a client's profile form, as this store has them (GAP-36).
function parseProfileChoices(body: Body, data: SettingsData): ParseError {
  if (body.clientProfileChoices === undefined) return null;
  const parsed = parseClientProfileChoices(body.clientProfileChoices);
  if (!parsed.ok) return { error: parsed.error };
  data.clientProfileChoices = { ...parsed.choices };
  return null;
}

// The letters a tag's cost is coded in (GAP-18, lib/labels/costCode.ts). Blank
// means tags print no code.
function parseCostCipherKey(body: Body, data: SettingsData): ParseError {
  const raw = body.costCipherKey;
  if (raw === undefined) return null;
  if (raw !== null && typeof raw !== "string") return { error: "The cost code must be text." };
  const key = normalizeCipherKey(raw ?? "");
  if (key === "") {
    data.costCipherKey = null;
    return null;
  }
  const problem = cipherKeyProblem(key);
  if (problem) return { error: problem };
  data.costCipherKey = key;
  return null;
}

// How a store's emails look (GAP-37, lib/email/look.ts). Null or blank goes back to the default.
function parseEmailLook(body: Body, data: SettingsData): ParseError {
  const { emailAccentColor: accent, emailShowLogo: showLogo, emailFooter: footer } = body;
  if (accent !== undefined) {
    if (accent !== null && !isEmailColor(accent)) {
      return { error: "emailAccentColor must be a colour like #1c1f2e." };
    }
    data.emailAccentColor = accent as string | null;
  }
  if (showLogo !== undefined) {
    if (typeof showLogo !== "boolean") return { error: "emailShowLogo must be true or false." };
    data.emailShowLogo = showLogo;
  }
  if (footer !== undefined) {
    if (footer !== null && typeof footer !== "string") {
      return { error: "emailFooter must be text." };
    }
    const text = typeof footer === "string" ? footer.trim() : "";
    if (text.length > EMAIL_FOOTER_MAX) {
      return { error: `The foot of an email can be up to ${EMAIL_FOOTER_MAX} characters.` };
    }
    data.emailFooter = text || null;
  }
  return null;
}

// Who gets the daily low-stock list and when (GAP-14, lib/purchasing/lowStockAlert.ts).
// Blank addresses or no hour is off.
function parseLowStockAlert(body: Body, data: SettingsData): ParseError {
  const { lowStockAlertEmails: rawEmails, lowStockAlertHour: rawHour } = body;
  if (rawEmails !== undefined) {
    if (rawEmails !== null && typeof rawEmails !== "string") {
      return { error: "lowStockAlertEmails must be text." };
    }
    const read = readAlertEmails(rawEmails ?? "");
    if ("problem" in read) return { error: read.problem };
    data.lowStockAlertEmails = read.emails.length > 0 ? read.emails.join(", ") : null;
  }
  if (rawHour !== undefined) {
    const valid =
      rawHour === null ||
      (typeof rawHour === "number" && Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23);
    if (!valid) return { error: "lowStockAlertHour must be an hour from 0 to 23." };
    data.lowStockAlertHour = rawHour as number | null;
  }
  return null;
}

// The longest a quote may hold floor stock, in days from today (GAP-16,
// lib/sales/quoteHolds.ts). How long a store holds a piece is its own call; 0
// means quotes hold nothing.
// Whether a sale may go ahead with nothing paid (DECISIONS 51).
function parseSaleWithoutPayment(body: Body, data: SettingsData): ParseError {
  const raw = body.allowSaleWithoutPayment;
  if (raw === undefined) return null;
  if (typeof raw !== "boolean") return { error: "allowSaleWithoutPayment must be true or false." };
  data.allowSaleWithoutPayment = raw;
  return null;
}

function parseQuoteHoldMaxDays(body: Body, data: SettingsData): ParseError {
  const raw = body.quoteHoldMaxDays;
  if (raw === undefined) return null;
  if (!isQuoteHoldMaxDays(raw)) return { error: `quoteHoldMaxDays must be ${QUOTE_HOLD_RULE}.` };
  data.quoteHoldMaxDays = raw;
  return null;
}

// A till's cash-difference limits (lib/tillVariance.ts). Saved as a pair, so
// the block can't be set at or under the note.
function parseTillVarianceLimits(body: Body, data: SettingsData): ParseError {
  const noteOver = body.tillVarianceNoteOver;
  const blockOver = body.tillVarianceBlockOver;
  if (noteOver === undefined && blockOver === undefined) return null;
  const problem = tillVarianceLimitsProblem({ noteOver, blockOver });
  if (problem) return { error: problem };
  data.tillVarianceNoteOver = noteOver as number;
  data.tillVarianceBlockOver = blockOver as number;
  return null;
}

// How a landed charge on a PO is spread unless the buyer picks another
// (GAP-02): one of LANDED_COST_SPLITS (lib/purchasing/landedCostShared.ts).
function parseLandedCostSplit(body: Body, data: SettingsData): ParseError {
  const raw = body.landedCostSplit;
  if (raw === undefined) return null;
  if (!isLandedCostSplit(raw)) {
    return { error: `landedCostSplit must be one of ${LANDED_COST_SPLIT_KEYS.join(", ")}.` };
  }
  data.landedCostSplit = raw;
  return null;
}

// How long staff may sit idle before their session ends (GAP-27,
// lib/auth/idleLogoff.ts): 5-720 minutes, or 0 for never.
function parseIdleLogoff(body: Body, data: SettingsData): ParseError {
  const raw = body.idleLogoffMinutes;
  if (raw === undefined) return null;
  if (!isIdleLogoffMinutes(raw)) {
    return { error: `idleLogoffMinutes must be ${IDLE_LOGOFF_RULE}.` };
  }
  data.idleLogoffMinutes = raw;
  return null;
}

// The store's own EDI identity (lib/edi/ediShared.ts): the kind of id and the
// id itself, both or neither. Read only when the request names one of them;
// both empty clears it, and no EDI file is written until it is set again.
function parseEdiIdentitySetting(body: Body, data: SettingsData): ParseError {
  if (body.ediQualifier === undefined && body.ediId === undefined) return null;
  const parsed = parseEdiIdentity(body.ediQualifier ?? null, body.ediId ?? null);
  if (!parsed.ok) return { error: parsed.error };
  data.ediQualifier = parsed.identity?.qualifier ?? null;
  data.ediId = parsed.identity?.id ?? null;
  return null;
}

// How the store prices (GAP-06, lib/pricing/markup.ts and rounding.ts): the
// store-wide markup, whether the vendor's or the category's markup wins, how
// a computed retail is rounded, and whether a trade tier applies to a sale
// price. Each key is optional -- what is sent is merged over what is stored
// (handlePut), so saving one never clears the others.
function parsePricing(body: Body, data: SettingsData): ParseError {
  const raw = body.pricing;
  if (raw === undefined) return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "pricing must be an object" };
  }
  const sent = raw as Record<string, unknown>;
  const patch: Partial<PricingConfig> = {};
  if (sent.defaultMarkup !== undefined) {
    const problem = markupProblem(sent.defaultMarkup);
    if (problem) return { error: `pricing.defaultMarkup: ${problem}` };
    patch.defaultMarkup = sent.defaultMarkup as number | null;
  }
  if (sent.markupPrecedence !== undefined) {
    if (!isMarkupPrecedence(sent.markupPrecedence)) {
      return { error: `pricing.markupPrecedence must be one of ${MARKUP_PRECEDENCES.join(", ")}.` };
    }
    patch.markupPrecedence = sent.markupPrecedence;
  }
  if (sent.retailRounding !== undefined) {
    if (!isRetailRounding(sent.retailRounding)) {
      return { error: `pricing.retailRounding must be one of ${RETAIL_ROUNDINGS.join(", ")}.` };
    }
    patch.retailRounding = sent.retailRounding;
  }
  // Whether a trade tier applies to a sale price too (GAP-06 part C).
  if (sent.tradeDiscountOnSaleItems !== undefined) {
    if (typeof sent.tradeDiscountOnSaleItems !== "boolean") {
      return { error: "pricing.tradeDiscountOnSaleItems must be true or false." };
    }
    patch.tradeDiscountOnSaleItems = sent.tradeDiscountOnSaleItems;
  }
  data.pricing = patch;
  return null;
}

/**
 * The pricing to store: what was sent over what is stored. Undefined when it
 * changes nothing, so an unchanged save neither writes nor records it.
 */
function mergedPricing(stored: unknown, sent: SettingsData["pricing"]): PricingConfig | undefined {
  const current = parsePricingConfig(stored);
  const next: PricingConfig = { ...current, ...(sent as Partial<PricingConfig>) };
  const moved = (Object.keys(next) as (keyof PricingConfig)[]).some((k) => next[k] !== current[k]);
  return moved || stored == null ? next : undefined;
}

/** "pricing.retailRounding" for each pricing key that moved: the audit names what changed. */
function pricingFieldsChanged(stored: unknown, next: PricingConfig): string[] {
  const current = parsePricingConfig(stored);
  return (Object.keys(next) as (keyof PricingConfig)[])
    .filter((k) => next[k] !== current[k])
    .map((k) => `pricing.${k}`);
}

// The owner's two getting-started acknowledgements (lib/gettingStarted.ts):
// true stamps the time now, false clears it. The server writes the time, never
// the client -- the record is of when it was said, not of what a browser
// claimed.
const ACKNOWLEDGEMENTS = [
  ["setupConfirmed", "setupConfirmedAt"],
  ["cashOnlyAcknowledged", "cashOnlyAcknowledgedAt"],
] as const;

function parseAcknowledgements(body: Body, data: SettingsData): ParseError {
  for (const [field, column] of ACKNOWLEDGEMENTS) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (typeof raw !== "boolean") return { error: `${field} must be true or false` };
    data[column] = raw ? new Date() : null;
  }
  return null;
}

const SETTINGS_PARSERS = [
  parseAppName,
  parseSaleWithoutPayment,
  parseTextFields,
  parseUrlFields,
  parseLocaleFields,
  parseTheme,
  parseFeatures,
  parseBooking,
  parseSourceAdapter,
  parseUnmatchedStockStore,
  parseGoogle,
  parsePortalTokenTtl,
  parsePrefixes,
  parseDefaultTaxDistrict,
  parseDeliveryFeeTaxGroup,
  parseDiscountLimit,
  parseDefaultSplit,
  parseProfileChoices,
  parseFollowUps,
  parseCostCipherKey,
  parseEmailLook,
  parseLowStockAlert,
  parseQuoteHoldMaxDays,
  parseTillVarianceLimits,
  parseLandedCostSplit,
  parseIdleLogoff,
  parseEdiIdentitySetting,
  parsePricing,
  parseAcknowledgements,
];

// The settings that reference another row, and how a 400 names a missing one.
const REFERENCES = [
  ["unmatchedStockStoreLocationId", "unmatched-stock store"],
  ["defaultTaxDistrictId", "default tax district"],
  ["deliveryFeeTaxGroupId", "delivery fee tax group"],
] as const;

/** A foreign-key failure can only come from a reference this request set. */
function missingReferenceMessage(data: SettingsData): string {
  const sent = REFERENCES.filter(([column]) => data[column] != null).map(([, label]) => label);
  const named = sent.length > 0 ? sent.join(" or the ") : "referenced record";
  return `The ${named} does not exist.`;
}

async function handlePut(req: NextApiRequest, res: NextApiResponse, session: Session) {
  const body = (req.body ?? {}) as Body;
  const data: SettingsData = {};

  // The version check is made when the caller sends what it loaded. The settings
  // screen, which saves every field at once, always does; a panel that saves
  // only its own field or two cannot undo anyone else's other fields.
  const version = parseSettingsVersion(body);
  if (!version.ok) return res.status(400).json({ error: version.error });

  for (const parse of SETTINGS_PARSERS) {
    const result = parse(body, data);
    if (result) return res.status(400).json({ error: result.error });
  }

  const actor = session.user?.email ?? null;

  let settingsVersion: string;
  try {
    settingsVersion = await prisma.$transaction(async (tx) => {
      // Locks the version until this transaction ends: of two saves made from
      // the same loaded version, the second waits, sees the first's bump, and
      // is refused.
      const current = await readCacheGenerationNow("settings", tx, { lock: true });
      if (version.value !== undefined && version.value !== current) {
        throw new SettingsChangedError();
      }
      const before = await tx.appSettings.findUnique({
        where: { organizationId: DEFAULT_ORG_ID },
      });
      if (data.pricing !== undefined) {
        const pricing = mergedPricing(before?.pricing, data.pricing);
        if (pricing === undefined) delete data.pricing;
        else data.pricing = { ...pricing };
      }
      await tx.appSettings.upsert({
        where: { organizationId: DEFAULT_ORG_ID },
        create: {
          ...(data as Prisma.AppSettingsUncheckedCreateInput),
          organizationId: DEFAULT_ORG_ID,
          createdBy: actor,
          updatedBy: actor,
        },
        update: { ...data, updatedBy: actor },
      });
      const changed = changedFieldNames(before ?? {}, data).flatMap((field) =>
        field === "pricing"
          ? pricingFieldsChanged(before?.pricing, data.pricing as unknown as PricingConfig)
          : [field],
      );
      if (changed.length > 0) {
        await auditLog(
          "SETTINGS_SAVED",
          auditActor(session),
          { summary: `Changed: ${changed.join(", ")}`, details: { fields: changed } },
          tx,
        );
      }
      // Every other app process drops its cached settings within 2s.
      await bumpCacheGenerations(["settings"], tx);
      return readCacheGenerationNow("settings", tx);
    });
  } catch (err) {
    if (err instanceof SettingsChangedError) {
      return res.status(409).json({ error: SETTINGS_CHANGED_MESSAGE, code: "SETTINGS_CHANGED" });
    }
    if (getErrorCode(err) === "P2003") {
      return res.status(400).json({ error: missingReferenceMessage(data) });
    }
    logError("Failed to update app settings", err);
    return res.status(500).json({ error: "Failed to save settings" });
  }

  invalidateAppSettingsCache(DEFAULT_ORG_ID);
  const settings = await readAppSettingsNow();
  return res.json({ settings, settingsVersion });
}

// /app/src/lib/appSettings.ts
//
// Per-organization settings accessor. Reads the AppSettings row (branding,
// locale, feature flags, theme) and merges it over hard defaults so callers
// always get a complete object even before an org has customized anything.
// Self-hosted deployments run a single org (DEFAULT_ORG_ID); the multi-tenant
// build passes the resolved org id.
//
// The theme bridge (themeToCssVars) turns the stored hex palette into the
// RGB-channel CSS custom properties that the Tailwind @theme block in
// globals.css consumes, so the whole UI re-skins from settings without
// touching component code.

import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { cacheGeneration, forgetCacheGenerations } from "@/lib/cacheGeneration";
import { isValidTimeZone } from "@/lib/reports/businessDay";
import type { Branding } from "@/lib/branding";
import { parseBookingConfig, BOOKING_DEFAULTS, type BookingConfig } from "@/lib/booking/config";
import { parsePrefix } from "@/lib/numberingPrefix";
import { PORTAL_TOKEN_TTL_MAX_HOURS } from "@/lib/portalLinkLifetime";
import { parseEdiIdentity, type EdiParty } from "@/lib/edi/ediShared";
import { isLandedCostSplit, type LandedCostSplit } from "@/lib/purchasing/landedCostShared";
import { IDLE_LOGOFF_DEFAULT_MINUTES, isIdleLogoffMinutes } from "@/lib/auth/idleLogoff";
import { QUOTE_HOLD_DEFAULT_MAX_DAYS, isQuoteHoldMaxDays } from "@/lib/sales/quoteHoldsShared";
import { DEFAULT_TILL_VARIANCE_LIMITS, tillVarianceLimitsProblem } from "@/lib/tillVariance";
import { EVEN_SPLIT_PERCENT, isSplitPercent } from "@/lib/commissionSplit";
import {
  DEFAULT_MARKUP_PRECEDENCE,
  isMarkupPrecedence,
  markupValue,
  type MarkupPrecedence,
} from "@/lib/pricing/markup";
import {
  DEFAULT_RETAIL_ROUNDING,
  isRetailRounding,
  type RetailRounding,
} from "@/lib/pricing/rounding";
import { DEFAULT_TRADE_DISCOUNT_ON_SALE_ITEMS } from "@/lib/pricing/tradeTier";
import {
  DEFAULT_CLIENT_PROFILE_CHOICES,
  readClientProfileChoices,
  type ClientProfileChoices,
} from "@/lib/clientProfile";

export const DEFAULT_ORG_ID = 1;

/** AppSettings.pricing, parsed (parsePricingConfig). */
export interface PricingConfig {
  defaultMarkup: number | null;
  markupPrecedence: MarkupPrecedence;
  retailRounding: RetailRounding;
  /**
   * Whether a customer's trade tier applies to an item's sale price as well
   * (GAP-06 part C, lib/pricing/tradeTier.ts). Off by default: an item on sale
   * isn't discounted again for a tier.
   */
  tradeDiscountOnSaleItems: boolean;
}

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  defaultMarkup: null,
  markupPrecedence: DEFAULT_MARKUP_PRECEDENCE,
  retailRounding: DEFAULT_RETAIL_ROUNDING,
  tradeDiscountOnSaleItems: DEFAULT_TRADE_DISCOUNT_ON_SALE_ITEMS,
};

// Default brand palette (hex). Keys mirror AppSettings.theme JSON.
export const DEFAULT_THEME = {
  navy: "#00263E",
  linen: "#F7F5F1",
  gold: "#A78A5A",
  gray: "#6D6D6D",
  black: "#0D0D0D",
  stripe: "#F5F5F5",
  brandGray: "#b2b4bb",
  brandBlue: "#69829E",
} as const;

export type ThemeKey = keyof typeof DEFAULT_THEME;
export type Theme = Record<ThemeKey, string>;

// Site chrome mode. Stored inside the AppSettings.theme JSON as `mode` (no
// migration needed); "dark" renders the public-site header/footer/body on the
// navy/stripe tokens instead of white/linen. The back-office is unaffected.
export type ThemeMode = "light" | "dark";

// Theme key -> the CSS custom properties it drives. navy feeds both the
// primary and the navy alias token.
const THEME_CSS_VARS: Record<ThemeKey, string[]> = {
  navy: ["--brand-navy"],
  linen: ["--brand-linen"],
  gold: ["--brand-gold"],
  gray: ["--brand-gray"],
  black: ["--brand-black"],
  stripe: ["--brand-stripe"],
  brandGray: ["--brand-accent-gray"],
  brandBlue: ["--brand-accent-blue"],
};

export interface ResolvedAppSettings {
  organizationId: number;
  appName: string;
  companyName: string | null;
  tagline: string | null;
  /** The store's returns/warranty note for receipts and invoices; null prints nothing. */
  receiptFooter: string | null;
  logoUrl: string | null;
  loginLogoUrl: string | null;
  faviconUrl: string | null;
  supportEmail: string | null;
  theme: Theme;
  themeMode: ThemeMode;
  currency: string;
  locale: string;
  timezone: string;
  features: Record<string, boolean>;
  bookingConfig: BookingConfig;
  /** Which SourceAdapter pulls data from a prior system. "none" = nothing does. */
  sourceAdapterId: string;
  /** The store whose "Unmatched — Needs Review" place takes POS stock rows the
   *  import cannot place. null = such rows are reported and not written. */
  unmatchedStockStoreLocationId: number | null;
  /** How the store prices (GAP-06): the store-wide markup fallback (null =
   * unset; the catalog then shows cost and refuses to invent a retail price when
   * vendor and category lack one too), whether vendor or category markup wins,
   * and how a computed retail is rounded. */
  pricing: PricingConfig;
  /** Google Drive/Slides project-creation config. A null folder or template =>
   * the Create Project route refuses (503) rather than writing into the wrong
   * Drive; the subfolder list defaults to the standard set. */
  google: {
    drive: { projectsRootFolderId: string | null; projectSubfolders: string[] };
    slides: { templatePresentationId: string | null };
  };
  /** Order-portal link lifetime in hours, 1-PORTAL_TOKEN_TTL_MAX_HOURS. null =
   * unset; generatePortalToken then applies its 48-hour default. */
  portalTokenTtlHours: number | null;
  /** The prefix set for sales-order numbers, or null (unset). Read it through
   * numberingPrefix.effectivePrefix, which supplies the default. */
  orderNumberPrefix: string | null;
  /** The prefix set for generated barcodes, or null. As above. */
  barcodePrefix: string | null;
  /** The store's own EDI identity, as vendors address it in an X12 file's
   *  header (docs/domains/edi.md); null until it is set, and no EDI file is
   *  written without it. */
  ediIdentity: EdiParty | null;
  /** resolveTaxRate.ts's last-resort tax district; null = unset, and a sale
   *  whose store has no district of its own is then charged 0% tax. */
  defaultTaxDistrictId: number | null;
  /** The tax group delivery fees sell under (lib/delivery/deliveryFee.ts);
   *  null = the district's rules, like any line with no group. */
  deliveryFeeTaxGroupId: number | null;
  /** The discount, whole percent of a line's list, staff without "Apply
   *  discounts" may give alone (lib/sales/discountApproval.ts). 0 = every such
   *  discount needs a manager. */
  discountLimitPercent: number;
  /** A new split sale's share to its salesperson, whole percent 1-99; the
   *  partner gets the rest (lib/commissionSplit.ts). 50 = even. */
  defaultSplitPercent: number;
  /** Who gets the daily low-stock list, as typed; null is nobody (GAP-14). */
  clientProfileChoices: ClientProfileChoices;
  costCipherKey: string | null;
  /** The hour of the store's day the morning follow-up email goes; null is off (GAP-36). */
  followUpEmailHour: number | null;
  /** A big client's lifetime spend, for suggesting who to reach out to; null is no
   *  suggestions, and the other two default in lib/clientBook.ts (GAP-36). */
  outreachMinLifetimeSpend: number | null;
  outreachLapsedMonths: number | null;
  outreachQuietDays: number | null;
  // How a store's emails look (GAP-37, lib/email/look.ts).
  emailAccentColor: string | null;
  emailShowLogo: boolean;
  /** Whether a sale may go ahead with nothing paid (DECISIONS 51). Off is the strict default. */
  allowSaleWithoutPayment: boolean;
  emailFooter: string | null;
  lowStockAlertEmails: string | null;
  /** The hour of the store's day it goes, 0-23; null is off. */
  lowStockAlertHour: number | null;
  /** The longest, in days from today, a quote may hold floor stock for its
   *  customer (lib/sales/quoteHolds.ts). 0 = quotes hold nothing. */
  quoteHoldMaxDays: number;
  /** A till's cash difference over this needs a note to close (lib/tillVariance.ts). */
  tillVarianceNoteOver: number;
  /** Over this, the till's register is blocked until someone clears it. */
  tillVarianceBlockOver: number;
  /** How a landed charge on a PO is spread across its lines unless the buyer
   *  picks another (lib/purchasing/landedCostShared.ts). By value by default. */
  landedCostSplit: LandedCostSplit;
  /** Minutes without activity before a signed-in session ends, 5-720, or 0
   *  for never (lib/auth/idleLogoff.ts). 15 by default. */
  idleLogoffMinutes: number;
  /** When the owner confirmed currency, locale and timezone, as ISO 8601;
   *  null = never. A string, not a Date, because this object is sent to the
   *  Settings page as JSON and a Date type would lie there. */
  setupConfirmedAt: string | null;
  /** When the owner said the store takes cash and checks only, ISO 8601; null = not said. */
  cashOnlyAcknowledgedAt: string | null;
}

// The longest an order link may last: lib/portalLinkLifetime.ts, shared with the
// Settings screen that sets it.
export { PORTAL_TOKEN_TTL_MAX_HOURS };

// The subfolders created in each project folder when the deployment has not
// configured its own list. Order is the display/creation order.
const DEFAULT_GOOGLE_SUBFOLDERS = [
  "Windows",
  "Rugs",
  "Fabrics",
  "Furniture",
  "Photos",
  "Presentation",
];

export const DEFAULT_APP_SETTINGS: ResolvedAppSettings = {
  organizationId: DEFAULT_ORG_ID,
  appName: "Holt",
  companyName: null,
  tagline: null,
  receiptFooter: null,
  logoUrl: null,
  loginLogoUrl: null,
  faviconUrl: null,
  supportEmail: null,
  theme: { ...DEFAULT_THEME },
  themeMode: "light",
  currency: "USD",
  locale: "en-US",
  timezone: "America/New_York",
  features: {},
  bookingConfig: { ...BOOKING_DEFAULTS },
  sourceAdapterId: "none",
  unmatchedStockStoreLocationId: null,
  pricing: { ...DEFAULT_PRICING_CONFIG },
  google: {
    drive: { projectsRootFolderId: null, projectSubfolders: [...DEFAULT_GOOGLE_SUBFOLDERS] },
    slides: { templatePresentationId: null },
  },
  portalTokenTtlHours: null,
  orderNumberPrefix: null,
  barcodePrefix: null,
  ediIdentity: null,
  defaultTaxDistrictId: null,
  deliveryFeeTaxGroupId: null,
  discountLimitPercent: 0,
  defaultSplitPercent: EVEN_SPLIT_PERCENT,
  clientProfileChoices: DEFAULT_CLIENT_PROFILE_CHOICES,
  costCipherKey: null,
  followUpEmailHour: null,
  outreachMinLifetimeSpend: null,
  outreachLapsedMonths: null,
  outreachQuietDays: null,
  emailAccentColor: null,
  emailShowLogo: false,
  allowSaleWithoutPayment: false,
  emailFooter: null,
  lowStockAlertEmails: null,
  lowStockAlertHour: null,
  quoteHoldMaxDays: QUOTE_HOLD_DEFAULT_MAX_DAYS,
  tillVarianceNoteOver: DEFAULT_TILL_VARIANCE_LIMITS.noteOver,
  tillVarianceBlockOver: DEFAULT_TILL_VARIANCE_LIMITS.blockOver,
  landedCostSplit: "VALUE",
  idleLogoffMinutes: IDLE_LOGOFF_DEFAULT_MINUTES,
  setupConfirmedAt: null,
  cashOnlyAcknowledgedAt: null,
};

// Loosely typed view of the DB row -- the Json columns arrive as unknown.
interface AppSettingsRow {
  organizationId: number;
  appName: string | null;
  companyName: string | null;
  tagline: string | null;
  receiptFooter: string | null;
  logoUrl: string | null;
  loginLogoUrl: string | null;
  faviconUrl: string | null;
  supportEmail: string | null;
  theme: unknown;
  currency: string | null;
  locale: string | null;
  timezone: string | null;
  features: unknown;
  bookingConfig: unknown;
  // Loose: absent (partial select / pre-column row) resolves to no fallback.
  pricing?: unknown;
  google?: unknown;
  portalTokenTtlHours?: number | null;
  orderNumberPrefix?: string | null;
  barcodePrefix?: string | null;
  ediQualifier?: string | null;
  ediId?: string | null;
  defaultTaxDistrictId?: number | null;
  deliveryFeeTaxGroupId?: number | null;
  discountLimitPercent?: number | null;
  defaultSplitPercent?: number | null;
  clientProfileChoices?: unknown;
  costCipherKey?: string | null;
  followUpEmailHour?: number | null;
  outreachMinLifetimeSpend?: unknown;
  outreachLapsedMonths?: number | null;
  outreachQuietDays?: number | null;
  emailAccentColor?: string | null;
  emailShowLogo?: boolean;
  allowSaleWithoutPayment?: boolean;
  emailFooter?: string | null;
  lowStockAlertEmails?: string | null;
  lowStockAlertHour?: number | null;
  quoteHoldMaxDays?: number | null;
  tillVarianceNoteOver?: unknown;
  tillVarianceBlockOver?: unknown;
  landedCostSplit?: string | null;
  idleLogoffMinutes?: number | null;
  setupConfirmedAt?: Date | null;
  cashOnlyAcknowledgedAt?: Date | null;
  // Optional because this is a LOOSE view of the row: a partial select, or a
  // row read before the column existed, simply doesn't carry it. Absent
  // resolves to the default exactly as an empty string does.
  sourceAdapterId?: string | null;
  unmatchedStockStoreLocationId?: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Pure: merge a DB row (or null) over the hard defaults. Exported for unit
// tests so the resolution logic is verified without a database.
/** The row's till limits, or the strict defaults if the pair is unusable. */
function tillLimitsOf(row: AppSettingsRow) {
  const noteOver = Number(row.tillVarianceNoteOver);
  const blockOver = Number(row.tillVarianceBlockOver);
  return tillVarianceLimitsProblem({ noteOver, blockOver })
    ? {
        tillVarianceNoteOver: DEFAULT_TILL_VARIANCE_LIMITS.noteOver,
        tillVarianceBlockOver: DEFAULT_TILL_VARIANCE_LIMITS.blockOver,
      }
    : { tillVarianceNoteOver: noteOver, tillVarianceBlockOver: blockOver };
}

export function resolveAppSettings(row: AppSettingsRow | null): ResolvedAppSettings {
  if (!row) {
    return {
      ...DEFAULT_APP_SETTINGS,
      theme: { ...DEFAULT_THEME },
      features: {},
      bookingConfig: { ...BOOKING_DEFAULTS },
      pricing: { ...DEFAULT_PRICING_CONFIG },
      google: {
        drive: { projectsRootFolderId: null, projectSubfolders: [...DEFAULT_GOOGLE_SUBFOLDERS] },
        slides: { templatePresentationId: null },
      },
    };
  }

  const theme = { ...DEFAULT_THEME } as Theme;
  let themeMode: ThemeMode = "light";
  if (isRecord(row.theme)) {
    for (const key of Object.keys(DEFAULT_THEME) as ThemeKey[]) {
      const value = row.theme[key];
      if (typeof value === "string" && value.trim()) theme[key] = value.trim();
    }
    if (row.theme.mode === "dark") themeMode = "dark";
  }

  const features: Record<string, boolean> = {};
  if (isRecord(row.features)) {
    for (const [key, value] of Object.entries(row.features)) features[key] = Boolean(value);
  }

  return {
    organizationId: row.organizationId,
    appName: row.appName?.trim() || DEFAULT_APP_SETTINGS.appName,
    companyName: row.companyName ?? null,
    tagline: row.tagline ?? null,
    receiptFooter: row.receiptFooter ?? null,
    logoUrl: row.logoUrl ?? null,
    loginLogoUrl: row.loginLogoUrl ?? null,
    faviconUrl: row.faviconUrl ?? null,
    supportEmail: row.supportEmail ?? null,
    theme,
    themeMode,
    currency: row.currency?.trim() || DEFAULT_APP_SETTINGS.currency,
    locale: row.locale?.trim() || DEFAULT_APP_SETTINGS.locale,
    timezone: safeTimeZone(row.timezone),
    features,
    bookingConfig: parseBookingConfig(row.bookingConfig),
    // An unknown id resolves in the registry, not here -- this layer reports
    // what the database says, so a typo surfaces as "adapter X is not in this
    // build" rather than silently reverting to "none".
    sourceAdapterId: row.sourceAdapterId?.trim() || DEFAULT_APP_SETTINGS.sourceAdapterId,
    unmatchedStockStoreLocationId: row.unmatchedStockStoreLocationId ?? null,
    pricing: parsePricingConfig(row.pricing),
    google: parseGoogleConfig(row.google),
    portalTokenTtlHours: parsePortalTokenTtlHours(row.portalTokenTtlHours),
    // A stored prefix that is not 1-6 letters or digits resolves to unset.
    orderNumberPrefix: parsePrefix(row.orderNumberPrefix),
    barcodePrefix: parsePrefix(row.barcodePrefix),
    // Half an identity, or one that isn't valid, resolves to unset.
    ediIdentity: storedEdiIdentity(row.ediQualifier, row.ediId),
    defaultTaxDistrictId: row.defaultTaxDistrictId ?? null,
    deliveryFeeTaxGroupId: row.deliveryFeeTaxGroupId ?? null,
    discountLimitPercent: row.discountLimitPercent ?? 0,
    defaultSplitPercent: isSplitPercent(row.defaultSplitPercent)
      ? row.defaultSplitPercent
      : EVEN_SPLIT_PERCENT,
    clientProfileChoices: readClientProfileChoices(row.clientProfileChoices),
    costCipherKey: row.costCipherKey ?? null,
    followUpEmailHour: row.followUpEmailHour ?? null,
    outreachMinLifetimeSpend:
      row.outreachMinLifetimeSpend == null ? null : Number(row.outreachMinLifetimeSpend),
    outreachLapsedMonths: row.outreachLapsedMonths ?? null,
    outreachQuietDays: row.outreachQuietDays ?? null,
    emailAccentColor: row.emailAccentColor ?? null,
    emailShowLogo: row.emailShowLogo ?? false,
    allowSaleWithoutPayment: row.allowSaleWithoutPayment ?? false,
    emailFooter: row.emailFooter ?? null,
    lowStockAlertEmails: row.lowStockAlertEmails ?? null,
    lowStockAlertHour: row.lowStockAlertHour ?? null,
    quoteHoldMaxDays: isQuoteHoldMaxDays(row.quoteHoldMaxDays)
      ? row.quoteHoldMaxDays
      : QUOTE_HOLD_DEFAULT_MAX_DAYS,
    ...tillLimitsOf(row),
    landedCostSplit: isLandedCostSplit(row.landedCostSplit) ? row.landedCostSplit : "VALUE",
    // Anything the column guard would refuse resolves to the strict default.
    idleLogoffMinutes: isIdleLogoffMinutes(row.idleLogoffMinutes)
      ? row.idleLogoffMinutes
      : IDLE_LOGOFF_DEFAULT_MINUTES,
    setupConfirmedAt: isoOrNull(row.setupConfirmedAt),
    cashOnlyAcknowledgedAt: isoOrNull(row.cashOnlyAcknowledgedAt),
  };
}

/** A real timestamp as ISO 8601; anything else (absent, null, invalid) as null. */
function isoOrNull(value: Date | null | undefined): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
}

// A store-wide markup fallback is honoured only when it is an explicit, positive,
// finite number. Anything else -- absent, null, zero, a string -- resolves to
// "unset" so the catalog fails closed rather than inventing a retail price. An
// unknown precedence or rounding rule resolves to the default, which changes no
// price anyone has today: vendor first, and to the cent.
export function parsePricingConfig(raw: unknown): PricingConfig {
  const config: PricingConfig = { ...DEFAULT_PRICING_CONFIG };
  if (!isRecord(raw)) return config;
  if (typeof raw.defaultMarkup === "number") config.defaultMarkup = markupValue(raw.defaultMarkup);
  if (isMarkupPrecedence(raw.markupPrecedence)) config.markupPrecedence = raw.markupPrecedence;
  if (isRetailRounding(raw.retailRounding)) config.retailRounding = raw.retailRounding;
  // Only an explicit true turns it on: anything else is the strict default.
  if (raw.tradeDiscountOnSaleItems === true) config.tradeDiscountOnSaleItems = true;
  return config;
}

// Google project-creation config, fail-closed like pricing: the folder and
// template ids resolve to null unless an explicit non-empty string is stored,
// so an unconfigured deployment is refused rather than pointed at the wrong
// Drive. The subfolder list falls back to the standard set when absent or empty.
function parseGoogleConfig(raw: unknown): ResolvedAppSettings["google"] {
  const drive: Record<string, unknown> = isRecord(raw) && isRecord(raw.drive) ? raw.drive : {};
  const slides: Record<string, unknown> = isRecord(raw) && isRecord(raw.slides) ? raw.slides : {};
  return {
    drive: {
      projectsRootFolderId: nonEmptyString(drive.projectsRootFolderId),
      projectSubfolders: subfolderList(drive.projectSubfolders),
    },
    slides: { templatePresentationId: nonEmptyString(slides.templatePresentationId) },
  };
}

/** A trimmed, non-empty string, or null. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The trimmed, non-empty names; a fresh copy of the standard set when none remain. */
function subfolderList(value: unknown): string[] {
  const names = Array.isArray(value)
    ? value
        .filter((s): s is string => typeof s === "string" && s.trim() !== "")
        .map((s) => s.trim())
    : [];
  return names.length > 0 ? names : [...DEFAULT_GOOGLE_SUBFOLDERS];
}

// Honoured only as a whole number of hours inside 1..PORTAL_TOKEN_TTL_MAX_HOURS.
// Anything else -- absent, zero, fractional, over the cap -- resolves to unset,
// and the link falls back to its 48-hour default rather than a stretched window.
/** The store's EDI identity as stored: both parts and valid, or unset. */
function storedEdiIdentity(qualifier: unknown, id: unknown): EdiParty | null {
  const parsed = parseEdiIdentity(qualifier ?? null, id ?? null);
  return parsed.ok ? parsed.identity : null;
}

function parsePortalTokenTtlHours(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) {
    return raw <= PORTAL_TOKEN_TTL_MAX_HOURS ? raw : null;
  }
  return null;
}

// Read on nearly every request (the session callback, branding), so cached. A
// save drops the copy in the process that made it (invalidateAppSettingsCache)
// and bumps the "settings" cache generation, which ends the copy in every other
// process within CACHE_GENERATION_CHECK_MS (lib/cacheGeneration.ts). The TTL is
// the backstop for a change made outside the app.
const cache = new Map<
  number,
  { value: ResolvedAppSettings; expires: number; generation: string }
>();
const CACHE_TTL_MS = 60_000;

// A load that started before an invalidation must not file its result after it.
let localInvalidations = 0;

/**
 * The settings straight from the database, never from the cache. For the
 * settings screen, which must show what is stored now: it saves every field
 * it shows, so showing a copy would save the copy back over a newer change.
 */
export async function readAppSettingsNow(
  orgId: number = DEFAULT_ORG_ID,
): Promise<ResolvedAppSettings> {
  const row = await prisma.appSettings.findUnique({ where: { organizationId: orgId } });
  return resolveAppSettings(row as AppSettingsRow | null);
}

export async function getAppSettings(orgId: number = DEFAULT_ORG_ID): Promise<ResolvedAppSettings> {
  const startedAt = localInvalidations;
  const generation = await cacheGeneration("settings");
  const hit = cache.get(orgId);
  if (hit && hit.expires > Date.now() && hit.generation === generation) return hit.value;
  try {
    const value = await readAppSettingsNow(orgId);
    if (localInvalidations === startedAt) {
      cache.set(orgId, { value, expires: Date.now() + CACHE_TTL_MS, generation });
    }
    return value;
  } catch (err) {
    logError("getAppSettings failed; falling back to defaults", err, { orgId });
    return {
      ...DEFAULT_APP_SETTINGS,
      theme: { ...DEFAULT_THEME },
      features: {},
      bookingConfig: { ...BOOKING_DEFAULTS },
    };
  }
}

/**
 * Drop the cached settings in THIS process. A write calls it after it commits,
 * having bumped the "settings" cache generation in its transaction so the other
 * processes follow (lib/cacheGeneration.ts).
 */
export function invalidateAppSettingsCache(orgId?: number): void {
  localInvalidations++;
  if (orgId === undefined) cache.clear();
  else cache.delete(orgId);
  forgetCacheGenerations();
}

// Display-only branding subset, safe to ship to the client (no secrets, no
// feature flags). Resolved server-side and injected into pageProps by
// withAuth so the chrome renders branded on first paint.
export async function getPublicBranding(orgId: number = DEFAULT_ORG_ID): Promise<Branding> {
  const s = await getAppSettings(orgId);
  return {
    appName: s.appName,
    companyName: s.companyName,
    tagline: s.tagline,
    receiptFooter: s.receiptFooter,
    logoUrl: s.logoUrl,
    loginLogoUrl: s.loginLogoUrl,
    faviconUrl: s.faviconUrl,
    currency: s.currency,
    locale: s.locale,
    timezone: s.timezone,
  };
}

const HEX_COLOR = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isHexColor(value: string): boolean {
  return HEX_COLOR.test(value.trim());
}

// "#00263E" / "#abc" -> "0 38 62". Returns null for anything that is not a
// 3- or 6-digit hex value -- which also guarantees the output is safe to drop
// inside a <style> block (digits and spaces only, no breakout characters).
function hexToRgbChannels(hex: string): string | null {
  const match = HEX_COLOR.exec(hex.trim());
  if (!match) return null;
  let value = match[1];
  if (value.length === 3) {
    value = value
      .split("")
      .map((char) => char + char)
      .join("");
  }
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `${r} ${g} ${b}`;
}

// Build the `:root { --brand-*: r g b; }` declaration block from a theme.
// Tailwind tokens reference these as `rgb(var(--brand-navy) / <alpha-value>)`
// so opacity modifiers (bg-brand-blue/50) keep working.
export function themeToCssVars(theme: Theme): string {
  const declarations: string[] = [];
  for (const key of Object.keys(THEME_CSS_VARS) as ThemeKey[]) {
    const channels = hexToRgbChannels(theme[key] ?? "");
    if (!channels) continue;
    for (const cssVar of THEME_CSS_VARS[key]) declarations.push(`${cssVar}:${channels}`);
  }
  // `html:root`, not `:root`: it must outrank globals.css's default `:root`
  // block whatever order the two reach the page in. The Pages Router puts this
  // <style> BEFORE the stylesheet, so a plain `:root` lost on order and the
  // sign-in page always showed the built-in navy, whatever the theme.
  return declarations.length ? `html:root{${declarations.join(";")}}` : "";
}

/**
 * The deployment's business timezone -- the one every "what happened on this
 * day" question must resolve against. Cached 60s inside getAppSettings, and it
 * falls back to defaults rather than throwing, so a report never fails because
 * settings were unreadable.
 *
 * Lives here rather than beside the date helpers in lib/reports/businessDay.ts
 * so that those stay pure: they are imported transitively by client components,
 * and a settings read drags Prisma into the browser bundle.
 */
/**
 * A stored timezone the date helpers can actually use.
 *
 * This used to be `row.timezone?.trim() || DEFAULT`, which only guarded EMPTY.
 * A non-empty but invalid value -- the settings form is free text -- passed
 * straight through to Intl.DateTimeFormat and threw a RangeError inside
 * salesDaily, generateSalesJournal and computeDailyReconciliation alike.
 *
 * Falling back is the right failure mode here rather than throwing: this
 * function's whole contract is that reads never fail on unreadable settings.
 * The row is still wrong and an operator has to fix it, so it is logged.
 */
function safeTimeZone(stored: string | null): string {
  const trimmed = stored?.trim();
  if (!trimmed) return DEFAULT_APP_SETTINGS.timezone;
  if (isValidTimeZone(trimmed)) return trimmed;
  logError(
    "AppSettings.timezone is not a timezone this runtime recognises; falling back",
    new Error(`invalid timezone ${JSON.stringify(trimmed)}`),
  );
  return DEFAULT_APP_SETTINGS.timezone;
}

export async function getBusinessTimeZone(): Promise<string> {
  const settings = await getAppSettings();
  return settings.timezone;
}

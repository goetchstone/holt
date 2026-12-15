// /app/src/lib/settings/areaValues.ts
//
// What one Settings area edits and saves (lib/settings/settingsAreas.ts), taken
// from the settings as GET /api/admin/settings resolves them, in the shape
// PUT /api/admin/settings takes them back. A page starts from these values, its
// Save sends them and nothing else, and the page knows it has unsaved changes
// when they differ from what was loaded. Pure: no fetching, no React.

import type { ResolvedAppSettings } from "@/lib/appSettings";
import { DEFAULT_CLIENT_PROFILE_CHOICES } from "@/lib/clientProfile";
import { isFeatureEnabled } from "@/lib/featureCatalog";
import { MODULES } from "@/lib/modules/registry";
import { settingsArea } from "./settingsAreas";

export type AreaValues = Record<string, unknown>;

type Picker = (s: ResolvedAppSettings) => AreaValues;

/** A text setting as a box shows it: an unset one is empty. */
const text = (value: string | null | undefined): string => value ?? "";

const PICKERS: Readonly<Record<string, Picker>> = {
  general: (s) => ({
    appName: s.appName,
    companyName: text(s.companyName),
    tagline: text(s.tagline),
    supportEmail: text(s.supportEmail),
    receiptFooter: text(s.receiptFooter),
  }),
  branding: (s) => ({
    logoUrl: text(s.logoUrl),
    loginLogoUrl: text(s.loginLogoUrl),
    faviconUrl: text(s.faviconUrl),
    // The mode rides inside the theme on the way back (parseTheme).
    theme: { ...s.theme, mode: s.themeMode },
  }),
  region: (s) => ({ currency: s.currency, locale: s.locale, timezone: s.timezone }),
  numbering: (s) => ({
    orderNumberPrefix: s.orderNumberPrefix ?? null,
    barcodePrefix: s.barcodePrefix ?? null,
  }),
  "sales-tax": (s) => ({
    defaultTaxDistrictId: s.defaultTaxDistrictId ?? null,
    deliveryFeeTaxGroupId: s.deliveryFeeTaxGroupId ?? null,
  }),
  "sales-with-no-payment": (s) => ({ allowSaleWithoutPayment: s.allowSaleWithoutPayment }),
  "quote-holds": (s) => ({ quoteHoldMaxDays: s.quoteHoldMaxDays }),
  discounts: (s) => ({ discountLimitPercent: s.discountLimitPercent }),
  pricing: (s) => ({ pricing: { ...s.pricing } }),
  "split-sales": (s) => ({ defaultSplitPercent: s.defaultSplitPercent }),
  "till-counts": (s) => ({
    tillVarianceNoteOver: s.tillVarianceNoteOver,
    tillVarianceBlockOver: s.tillVarianceBlockOver,
  }),
  "follow-ups": (s) => ({
    followUpEmailHour: s.followUpEmailHour ?? null,
    outreachMinLifetimeSpend: s.outreachMinLifetimeSpend ?? null,
    outreachLapsedMonths: s.outreachLapsedMonths ?? null,
    outreachQuietDays: s.outreachQuietDays ?? null,
  }),
  "client-info": (s) => ({
    clientProfileChoices: s.clientProfileChoices ?? DEFAULT_CLIENT_PROFILE_CHOICES,
  }),
  "customer-links": (s) => ({ portalTokenTtlHours: s.portalTokenTtlHours ?? null }),
  "online-booking": (s) => ({ bookingConfig: { ...s.bookingConfig } }),
  "low-stock": (s) => ({
    lowStockAlertEmails: text(s.lowStockAlertEmails),
    lowStockAlertHour: s.lowStockAlertHour ?? null,
  }),
  "landed-cost": (s) => ({ landedCostSplit: s.landedCostSplit }),
  "cost-code": (s) => ({ costCipherKey: text(s.costCipherKey) }),
  edi: (s) => ({
    ediQualifier: s.ediIdentity?.qualifier ?? null,
    ediId: s.ediIdentity?.id ?? null,
  }),
  "sign-out": (s) => ({ idleLogoffMinutes: s.idleLogoffMinutes }),
  modules: (s) => ({
    // Every module, on or off as it reads now, so a module never seen in the
    // stored map is saved as what it already was.
    features: Object.fromEntries(
      MODULES.map((m) => [m.key, isFeatureEnabled(s.features ?? {}, m.key)]),
    ),
  }),
};

/** Whether an area is edited on the shared settings page (not a screen of its own). */
export function editsHere(slug: string): boolean {
  return slug in PICKERS;
}

/** The values an area edits, from the settings as loaded. Throws for an area with none. */
export function areaValues(slug: string, settings: ResolvedAppSettings): AreaValues {
  const pick = PICKERS[slug];
  if (!pick) throw new Error(`No settings are edited on the "${slug}" page.`);
  return pick(settings);
}

/**
 * The request body for an area's Save: its own fields from what is on screen and
 * nothing else, so a value outside the area can never ride along, with the
 * version the page loaded so a save over someone else's newer one is refused.
 */
export function saveBody(
  slug: string,
  values: AreaValues,
  settingsVersion: string | null,
): AreaValues {
  const area = settingsArea(slug);
  if (!area) throw new Error(`There is no "${slug}" settings page.`);
  const body: AreaValues = {};
  for (const field of area.fields) {
    if (field in values) body[field] = values[field];
  }
  if (settingsVersion) body.settingsVersion = settingsVersion;
  return body;
}

/** Equal as settings: the same JSON value, whatever order an object's keys came in. */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameSettingValue(item, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameSettingValue(left[key], right[key])) return false;
  }
  return true;
}

/** The fields of an area that differ between what was loaded and what is on screen. */
export function changedFields(loaded: AreaValues, current: AreaValues): string[] {
  const keys = new Set([...Object.keys(loaded), ...Object.keys(current)]);
  return [...keys].filter((key) => !sameSettingValue(loaded[key], current[key]));
}

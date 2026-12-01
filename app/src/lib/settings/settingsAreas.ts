// /app/src/lib/settings/settingsAreas.ts
//
// Every area of Admin › Settings, in the order the settings menu shows them.
//
// Settings used to be one long page that saved everything at once. Owner,
// 2026-12-01: "some of these should be their own navigation ... I think this is
// just a jumble ... we need to tighten it all up and ensure it is logical", and
// "I can't even set the thing up the way it is". So each area is a page of its
// own, with its own Save, reached from one menu.
//
// This list is the one home of that structure (CLAUDE.md rule 37): the menu,
// the settings home page, the route that serves an area, and the test that
// every setting has a place on screen all read it.
//
// `fields` are the keys of PUT /api/admin/settings that an area's Save sends,
// and nothing else: saving one area never writes another's settings.
// `actions` are keys the area sends from a button of its own. Each key the
// route accepts belongs to exactly one area, or to SAVED_ELSEWHERE with the
// screen that saves it (__tests__/settingsAreas.test.ts, both directions).

export type SettingsGroupKey = "business" | "sales" | "customers" | "stock" | "staff" | "system";

export interface SettingsGroup {
  key: SettingsGroupKey;
  title: string;
}

export interface SettingsArea {
  /** The page's address under /app/admin/settings. Never a module's key. */
  slug: string;
  title: string;
  /** One line: what this area decides. The page's subtitle and the home page's card. */
  summary: string;
  group: SettingsGroupKey;
  /** Keys this area's Save sends. Empty for an area with a screen of its own. */
  fields: readonly string[];
  /** Keys this area sends from a button of its own, outside its Save. */
  actions?: readonly string[];
  /** The module this area only matters with: the page says when it is switched off. */
  module?: string;
  /**
   * An area with a screen and saves of its own (Integrations, Configuration, Modules'
   * module pages): the menu links it, and the route that serves the other areas
   * does not.
   */
  ownScreen?: true;
}

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  { key: "business", title: "Your business" },
  { key: "sales", title: "Sales" },
  { key: "customers", title: "Customers" },
  { key: "stock", title: "Stock and purchasing" },
  { key: "staff", title: "Staff" },
  { key: "system", title: "System" },
];

export const SETTINGS_AREAS: readonly SettingsArea[] = [
  {
    slug: "general",
    title: "Business details",
    summary: "Your business's name, tagline, support email and returns policy.",
    group: "business",
    fields: ["appName", "companyName", "tagline", "supportEmail", "receiptFooter"],
  },
  {
    slug: "branding",
    title: "Branding and theme",
    summary: "Your logos and the colours of Holt and your public site.",
    group: "business",
    fields: ["logoUrl", "loginLogoUrl", "faviconUrl", "theme"],
  },
  {
    slug: "region",
    title: "Currency and time zone",
    summary: "Your currency, number format and the time zone your business day runs on.",
    group: "business",
    fields: ["currency", "locale", "timezone"],
    actions: ["setupConfirmed"],
  },
  {
    slug: "numbering",
    title: "Numbering",
    summary: "What new order numbers and generated barcodes start with.",
    group: "business",
    fields: ["orderNumberPrefix", "barcodePrefix"],
  },
  {
    slug: "sales-tax",
    title: "Sales tax",
    summary: "The tax a sale falls back to, and how delivery fees are taxed.",
    group: "sales",
    fields: ["defaultTaxDistrictId", "deliveryFeeTaxGroupId"],
  },
  {
    slug: "sales-with-no-payment",
    title: "Sales with no payment",
    summary: "Whether a quote can become a sale before anything is paid.",
    group: "sales",
    fields: ["allowSaleWithoutPayment"],
  },
  {
    slug: "quote-holds",
    title: "Quote holds",
    summary: "How long a quote may hold a floor piece for its customer.",
    group: "sales",
    fields: ["quoteHoldMaxDays"],
  },
  {
    slug: "discounts",
    title: "Discounts",
    summary: "How much staff may take off a price before a manager approves it.",
    group: "sales",
    fields: ["discountLimitPercent"],
  },
  {
    slug: "pricing",
    title: "Pricing",
    summary: "The store's markup, which markup wins, and how worked-out prices are rounded.",
    group: "sales",
    fields: ["pricing"],
  },
  {
    slug: "split-sales",
    title: "Split sales",
    summary: "How a sale written by two people is shared between them.",
    group: "sales",
    fields: ["defaultSplitPercent"],
  },
  {
    slug: "gift-cards",
    title: "Gift cards",
    summary: "Whether an unused gift card can be refunded.",
    group: "sales",
    fields: ["giftCardsRefundable"],
    module: "giftCards",
  },
  {
    slug: "follow-ups",
    title: "Morning email and follow-ups",
    summary: "When salespeople get their morning email, and which past clients it suggests.",
    group: "customers",
    fields: [
      "followUpEmailHour",
      "outreachMinLifetimeSpend",
      "outreachLapsedMonths",
      "outreachQuietDays",
    ],
  },
  {
    slug: "client-info",
    title: "Client info choices",
    summary: "The choices salespeople pick from on a client's info form.",
    group: "customers",
    fields: ["clientProfileChoices"],
  },
  {
    slug: "customer-links",
    title: "Links sent to customers",
    summary: "How long a link to an order works once it is sent to a customer.",
    group: "customers",
    fields: ["portalTokenTtlHours"],
  },
  {
    slug: "online-booking",
    title: "Online booking",
    summary: "How far ahead customers can book on your site, and the slots they see.",
    group: "customers",
    fields: ["bookingConfig"],
    module: "booking",
  },
  {
    slug: "low-stock",
    title: "Low stock alert",
    summary: "Who gets the daily list of what is running low, and when.",
    group: "stock",
    fields: ["lowStockAlertEmails", "lowStockAlertHour"],
    module: "purchasing",
  },
  {
    slug: "landed-cost",
    title: "Landed cost",
    summary: "How freight and other charges on a purchase order are spread across its lines.",
    group: "stock",
    fields: ["landedCostSplit"],
    module: "purchasing",
  },
  {
    slug: "cost-code",
    title: "Cost code on tags",
    summary: "The letters a tag prints a product's cost in.",
    group: "stock",
    fields: ["costCipherKey"],
  },
  {
    slug: "edi",
    title: "EDI with vendors",
    summary: "Your store's id for vendors that send and take orders as EDI files.",
    group: "stock",
    fields: ["ediQualifier", "ediId"],
    module: "purchasing",
  },
  {
    slug: "sign-out",
    title: "Automatic sign-out",
    summary: "How long staff may sit idle before Holt signs them out.",
    group: "staff",
    fields: ["idleLogoffMinutes"],
  },
  {
    slug: "modules",
    title: "Modules",
    summary: "Which parts of Holt are switched on.",
    group: "system",
    fields: ["features"],
  },
  {
    slug: "integrations",
    title: "Integrations",
    summary: "Card payments, email, text messages and the other services Holt connects to.",
    group: "system",
    fields: [],
    actions: ["google", "cashOnlyAcknowledged"],
    ownScreen: true,
  },
  {
    slug: "configuration",
    title: "Configuration",
    summary: "Where your data comes from, imports, and the history of configuration changes.",
    group: "system",
    fields: [],
    actions: ["sourceAdapterId", "unmatchedStockStoreLocationId"],
    ownScreen: true,
  },
];

/**
 * Keys PUT /api/admin/settings accepts that no Settings area saves, each with the
 * screen that does, or why it is not a setting.
 */
export const SAVED_ELSEWHERE: Readonly<Record<string, string>> = {
  settingsVersion:
    "Not a setting: the version a screen loaded, sent back with a save so one made over a newer change is refused.",
  emailAccentColor:
    "Saved by Admin › Setup › Email look and wording (/app/admin/setup/email-look).",
  emailShowLogo: "Saved by Admin › Setup › Email look and wording (/app/admin/setup/email-look).",
  emailFooter: "Saved by Admin › Setup › Email look and wording (/app/admin/setup/email-look).",
};

export const SETTINGS_ROOT = "/app/admin/settings";

export function settingsHref(slug: string): string {
  return `${SETTINGS_ROOT}/${slug}`;
}

export function settingsArea(slug: string): SettingsArea | undefined {
  return SETTINGS_AREAS.find((a) => a.slug === slug);
}

/** The areas of one group, in menu order. */
export function areasOf(group: SettingsGroupKey): SettingsArea[] {
  return SETTINGS_AREAS.filter((a) => a.group === group);
}

/** The area a settings address is in, or undefined for the home page and anything else. */
export function areaForPath(pathname: string): SettingsArea | undefined {
  if (!pathname.startsWith(`${SETTINGS_ROOT}/`)) return undefined;
  const slug = pathname.slice(SETTINGS_ROOT.length + 1).split("/")[0];
  return settingsArea(slug);
}

/**
 * The sections of the old single Settings page, by the anchor each had, and the
 * area each moved to. Links and bookmarks of /app/admin/settings#follow-ups and
 * the like still land on the right page.
 */
export const OLD_SECTION_ANCHORS: Readonly<Record<string, string>> = {
  localization: "region",
  "sales-tax": "sales-tax",
  "sales-without-payment": "sales-with-no-payment",
  "gift-card-refunds": "gift-cards",
  edi: "edi",
  discounts: "discounts",
  pricing: "pricing",
  "low-stock-alert": "low-stock",
  "follow-ups": "follow-ups",
  "client-profile-choices": "client-info",
  "cost-code": "cost-code",
  "split-sales": "split-sales",
  "quote-holds": "quote-holds",
  "landed-cost": "landed-cost",
  "automatic-sign-out": "sign-out",
};

/** Where an old #anchor on the Settings page now lives, or null. */
export function areaForOldAnchor(hash: string): string | null {
  const anchor = hash.replace(/^#/, "");
  const slug = OLD_SECTION_ANCHORS[anchor];
  return slug ? settingsHref(slug) : null;
}

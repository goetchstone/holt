"use client";

// /app/src/app/(dashboard)/app/admin/settings/SettingsOverviewView.tsx
//
// Settings overview: the core, always-present sections (Branding, Theme,
// Localization, Sales tax, Numbering, Booking) plus the Modules on/off grid, plus an index of
// enabled modules that have their own settings page (lib/modules -- the
// module manifest, docs/domains/modules.md). Integrations and Configuration
// (the config-preset GUI, docs/domains/config-presets.md) each moved to
// their own route since each was already the size of a page on its own.
//
// This is the App Router replacement for the old single 595-line
// SettingsView.tsx -- same branding/theme/localization/booking/modules
// behavior, same /api/admin/settings contract, just no longer sharing one
// page with Integrations and now driven by the module manifest instead of a
// hand-maintained FEATURES list.

import { DEFAULT_OUTREACH_LAPSED_MONTHS, DEFAULT_OUTREACH_QUIET_DAYS } from "@/lib/clientBook";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "react-toastify";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/toastError";
import { useMoneyFormatter } from "@/components/branding/BrandingProvider";
import { MODULES, getToggleableModules, getModulesForSettingsIndex } from "@/lib/modules";
import { isFeatureEnabled } from "@/lib/featureCatalog";
import { ImageUploadField } from "@/components/cms/admin/ImageUploadField";
import type { PricingConfig, ResolvedAppSettings } from "@/lib/appSettings";
import { derivePrefix, effectivePrefix } from "@/lib/numberingPrefix";
import { EdiIdentityFields } from "@/components/edi/EdiIdentityFields";
import type { EdiParty } from "@/lib/edi/ediShared";
import {
  LANDED_COST_SPLITS,
  LANDED_COST_SPLIT_KEYS,
  isLandedCostSplit,
  type LandedCostSplit,
} from "@/lib/purchasing/landedCostShared";
import {
  IDLE_LOGOFF_DEFAULT_MINUTES,
  IDLE_LOGOFF_MAX_MINUTES,
  IDLE_LOGOFF_MIN_MINUTES,
  IDLE_LOGOFF_OFF,
} from "@/lib/auth/idleLogoff";
import { QUOTE_HOLD_MAX_DAYS_LIMIT } from "@/lib/sales/quoteHoldsShared";
import {
  SPLIT_PERCENT_MAX,
  SPLIT_PERCENT_MIN,
  isSplitPercent,
  splitLabel,
} from "@/lib/commissionSplit";
import {
  MARKUP_PRECEDENCES,
  MARKUP_PRECEDENCE_LABELS,
  isMarkupPrecedence,
} from "@/lib/pricing/markup";
import {
  RETAIL_ROUNDINGS,
  RETAIL_ROUNDING_LABELS,
  isRetailRounding,
  roundRetail,
} from "@/lib/pricing/rounding";
import {
  CLIENT_PROFILE_CHOICE_LABELS,
  DEFAULT_CLIENT_PROFILE_CHOICES,
  type ClientProfileChoices,
} from "@/lib/clientProfile";

// fetch() bodies are plain objects, not axios errors, so getErrorMessage can't
// reach the server's { error } -- pull it out here, then let the outer catch
// surface the thrown Error via getErrorMessage.
function serverError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const msg = (data as { error?: unknown }).error;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

const THEME_FIELDS: { key: string; label: string }[] = [
  { key: "navy", label: "Primary (Navy)" },
  { key: "linen", label: "Background (Linen)" },
  { key: "gold", label: "Accent (Gold)" },
  { key: "gray", label: "Body text (Gray)" },
  { key: "black", label: "Near black" },
  { key: "stripe", label: "Table stripe" },
  { key: "brandGray", label: "Brand gray" },
  { key: "brandBlue", label: "Brand blue" },
];

type StringSettingKey =
  | "appName"
  | "companyName"
  | "tagline"
  | "receiptFooter"
  | "supportEmail"
  | "logoUrl"
  | "loginLogoUrl"
  | "faviconUrl"
  | "currency"
  | "locale"
  | "timezone";

const TEXT_FIELDS: {
  key: StringSettingKey;
  label: string;
  placeholder?: string;
  image?: boolean;
}[] = [
  { key: "appName", label: "Application name", placeholder: "Holt" },
  { key: "companyName", label: "Company name", placeholder: "Your company" },
  { key: "tagline", label: "Tagline" },
  {
    key: "receiptFooter",
    label: "Receipt footer (returns policy)",
    placeholder: "Returns within 30 days with receipt. Custom orders are final sale.",
  },
  { key: "supportEmail", label: "Support email", placeholder: "support@example.com" },
  { key: "logoUrl", label: "Logo URL", placeholder: "https://… or /logo.png", image: true },
  { key: "loginLogoUrl", label: "Login logo URL", image: true },
  { key: "faviconUrl", label: "Favicon URL", image: true },
];

function BrandingSection({
  settings,
  onChange,
}: Readonly<{
  settings: ResolvedAppSettings;
  onChange: (key: StringSettingKey, value: string) => void;
}>) {
  return (
    <section className="space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Branding</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {TEXT_FIELDS.map((f) =>
          f.image ? (
            <div key={f.key}>
              <ImageUploadField
                label={f.label}
                value={(settings[f.key] as string | null) ?? ""}
                onChange={(v) => onChange(f.key, v)}
                placeholder={f.placeholder}
              />
            </div>
          ) : (
            <div key={f.key}>
              <label htmlFor={`field-${f.key}`} className="mb-1 block text-sm text-brand-gray">
                {f.label}
              </label>
              <input
                id={`field-${f.key}`}
                type="text"
                value={(settings[f.key] as string | null) ?? ""}
                placeholder={f.placeholder}
                onChange={(e) => onChange(f.key, e.target.value)}
                className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
              />
            </div>
          ),
        )}
      </div>
    </section>
  );
}

function ThemeSection({
  settings,
  onChange,
  onModeChange,
}: Readonly<{
  settings: ResolvedAppSettings;
  onChange: (key: string, value: string) => void;
  onModeChange: (mode: "light" | "dark") => void;
}>) {
  return (
    <section className="space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Theme colors</h2>
      <div className="max-w-xs">
        <label htmlFor="theme-mode" className="mb-1 block text-sm text-brand-gray">
          Public site chrome
        </label>
        <select
          id="theme-mode"
          value={settings.themeMode}
          onChange={(e) => onModeChange(e.target.value as "light" | "dark")}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-sm text-brand-black focus:border-brand-blue focus:outline-none"
        >
          <option value="light">Light (white header, linen footer)</option>
          <option value="dark">Dark (full-dark site on brand colors)</option>
        </select>
        <p className="mt-1 text-xs text-brand-gray">
          Affects the public marketing site only — the back-office stays unchanged.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
        {THEME_FIELDS.map((t) => {
          const themeKey = t.key as keyof typeof settings.theme;
          return (
            <div key={t.key}>
              <label htmlFor={`theme-${t.key}`} className="mb-1 block text-sm text-brand-gray">
                {t.label}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={`theme-${t.key}`}
                  type="color"
                  value={settings.theme[themeKey] ?? "#000000"}
                  onChange={(e) => onChange(t.key, e.target.value)}
                  className="h-10 w-12 cursor-pointer rounded border border-brand-accent-gray"
                />
                <input
                  type="text"
                  aria-label={`${t.label} hex`}
                  value={settings.theme[themeKey] ?? ""}
                  onChange={(e) => onChange(t.key, e.target.value)}
                  className="w-full rounded-md border border-brand-accent-gray px-2 py-2 font-mono text-xs text-brand-black focus:border-brand-blue focus:outline-none"
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Currency, locale and timezone all have defaults, so an untouched deployment
// looks configured. "Confirm" saves the three values on screen and records
// that the owner chose them (AppSettings.setupConfirmedAt), which is what the
// getting-started checklist on the Admin hub waits for.
function LocalizationSection({
  settings,
  onChange,
  onConfirm,
  confirming,
}: Readonly<{
  settings: ResolvedAppSettings;
  onChange: (key: StringSettingKey, value: string) => void;
  onConfirm: () => void;
  confirming: boolean;
}>) {
  return (
    <section id="localization" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Localization</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {(["currency", "locale"] as const).map((key) => (
          <div key={key}>
            <label htmlFor={`loc-${key}`} className="mb-1 block text-sm capitalize text-brand-gray">
              {key}
            </label>
            <input
              id={`loc-${key}`}
              type="text"
              value={settings[key]}
              onChange={(e) => onChange(key, e.target.value)}
              className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
            />
          </div>
        ))}
        {/* Timezone is a picker, not free text. It decides which day a sale,
            a journal entry and the daily reconciliation each belong to, and a
            value Intl cannot parse breaks all three at once. The server
            rejects an unknown zone too -- this just stops it being typed. */}
        <div>
          <label htmlFor="loc-timezone" className="mb-1 block text-sm text-brand-gray">
            Timezone
          </label>
          <select
            id="loc-timezone"
            value={settings.timezone}
            onChange={(e) => onChange("timezone", e.target.value)}
            className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
          >
            {!TIME_ZONES.includes(settings.timezone) && (
              <option value={settings.timezone}>{settings.timezone} (not recognised)</option>
            )}
            {TIME_ZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-brand-gray">
            The business day every report, journal and reconciliation is measured against.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="sm" onClick={onConfirm} disabled={confirming}>
          {confirming ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Confirm currency and timezone
        </Button>
        <span className="text-xs text-brand-gray">
          {settings.setupConfirmedAt
            ? `Confirmed ${new Date(settings.setupConfirmedAt).toLocaleDateString(settings.locale)}.`
            : "Not confirmed yet: these may still be the defaults."}
        </span>
      </div>
    </section>
  );
}

interface TaxDistrictOption {
  id: number;
  shortName: string;
  name: string;
  isActive: boolean;
}

interface TaxGroupOption {
  id: number;
  name: string;
  exempt: boolean;
}

// The deployment-wide fallback district (AppSettings.defaultTaxDistrictId):
// resolveTaxRate.ts uses it when a sale's store has no district of its own.
// With neither, the sale is charged 0% tax and POS / New Quote say so. And the
// group delivery fees sell under (AppSettings.deliveryFeeTaxGroupId): whether
// delivery is taxed is the store's state's law, so it is the store's to say.
function SalesTaxSection({
  value,
  districts,
  onChange,
  deliveryGroupId,
  groups,
  onDeliveryGroupChange,
}: Readonly<{
  value: number | null;
  districts: TaxDistrictOption[] | null;
  onChange: (id: number | null) => void;
  deliveryGroupId: number | null;
  groups: TaxGroupOption[] | null;
  onDeliveryGroupChange: (id: number | null) => void;
}>) {
  // Inactive districts stay out of the list, except the one already chosen --
  // hiding it would make the select read as "None" while the setting is not.
  const options = (districts ?? []).filter((d) => d.isActive || d.id === value);
  return (
    <section id="sales-tax" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Sales tax</h2>
      <p className="text-xs text-brand-gray">
        The tax district a sale falls back to when its store has none of its own. With neither, the
        sale is charged 0% tax. Districts and their rates are set up in{" "}
        <Link href="/app/admin/setup/tax" className="text-brand-blue underline">
          Admin → Setup → Tax
        </Link>
        .
      </p>
      <div className="max-w-md">
        <label htmlFor="default-tax-district" className="mb-1 block text-sm text-brand-gray">
          Default tax district
        </label>
        <select
          id="default-tax-district"
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        >
          <option value="">None (sales at a store with no district are charged 0% tax)</option>
          {options.map((d) => (
            <option key={d.id} value={d.id}>
              {d.shortName} — {d.name}
              {d.isActive ? "" : " (inactive)"}
            </option>
          ))}
        </select>
        {districts?.length === 0 ? (
          <p className="mt-1 text-xs text-brand-gray">No tax districts exist yet.</p>
        ) : null}
      </div>
      <div className="max-w-md">
        <label htmlFor="delivery-fee-tax-group" className="mb-1 block text-sm text-brand-gray">
          Delivery fees are taxed as
        </label>
        <select
          id="delivery-fee-tax-group"
          value={deliveryGroupId ?? ""}
          onChange={(e) => onDeliveryGroupChange(e.target.value ? Number(e.target.value) : null)}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        >
          <option value="">By the district&apos;s rules, like goods</option>
          {(groups ?? []).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
              {g.exempt ? " (not taxed)" : ""}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-brand-gray">
          Where delivery isn&apos;t taxed, choose a group marked &ldquo;Not taxed&rdquo;.
        </p>
      </div>
    </section>
  );
}

/**
 * Zones offered in the picker. `Intl.supportedValuesOf` omits "UTC" (it lists
 * "Etc/UTC"), so it is added explicitly -- it is the neutral answer and the one
 * a deployment that does not care should be able to pick without hunting.
 */
const TIME_ZONES: string[] = (() => {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return ["UTC", ...supported.filter((z) => z !== "UTC")];
})();

type PrefixKey = "orderNumberPrefix" | "barcodePrefix";

const PREFIX_FIELDS: { key: PrefixKey; label: string; format: string }[] = [
  { key: "orderNumberPrefix", label: "Order number prefix", format: "-YYMMDD-001" },
  { key: "barcodePrefix", label: "Barcode prefix", format: "-<vendor>-<product>-XXXX" },
];

// Blank means "use the company's initials" and is saved as blank, not as the
// initials: pinning them here would freeze whatever name was on screen at load.
// Whether a sale may go ahead with nothing paid (DECISIONS 51). Off to start.
function SalesWithoutPaymentSection({
  value,
  onChange,
}: Readonly<{ value: boolean; onChange: (allowed: boolean) => void }>) {
  return (
    <section id="sales-without-payment" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Sales with no payment</h2>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          Allow a sale to go ahead with nothing paid
          <span className="block text-xs text-brand-gray">
            When this is off, a quote stays a quote until a payment is taken. A sale with nothing to
            pay can always go ahead.
          </span>
        </span>
      </label>
    </section>
  );
}

// Whether a gift card sold on a sale can be refunded (AppSettings.giftCardsRefundable,
// DECISIONS 57). Owner: "Most places will not refund a giftcard ... this should be a config and
// then only if unused". Off by default.
function GiftCardRefundSection({
  value,
  onChange,
}: Readonly<{ value: boolean; onChange: (allowed: boolean) => void }>) {
  return (
    <section id="gift-card-refunds" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Gift card refunds</h2>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          Refund unused gift cards
          <span className="block text-xs text-brand-gray">
            When this is on, a gift card sold on a sale can be cancelled or returned while nothing
            has been spent from it: its value comes off the card and the money goes back like any
            refund. When it&apos;s off, a card that&apos;s live stays sold.
          </span>
        </span>
      </label>
    </section>
  );
}

// The store's own EDI identity (AppSettings.ediQualifier and ediId,
// docs/domains/edi.md): how a vendor's system addresses this store. Until it
// is set no EDI file is written, and one addressed to someone else is refused.
function EdiSection({
  value,
  onChange,
}: Readonly<{ value: EdiParty | null; onChange: (identity: EdiParty | null) => void }>) {
  return (
    <section id="edi" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">EDI with vendors</h2>
      <p className="text-xs text-brand-gray">
        A vendor that trades by EDI knows your store by an id, and you know them by theirs. Enter
        yours here as you gave it to them, and each vendor&apos;s on the vendor (Inventory →
        Vendors). A purchase order can then be written as an EDI file from its page, and the
        vendor&apos;s acknowledgment read back in. Leave both empty if you don&apos;t use EDI.
      </p>
      <div className="max-w-xl">
        <EdiIdentityFields idPrefix="store-edi" value={value} onChange={onChange} />
      </div>
    </section>
  );
}

// Who may discount without a manager (AppSettings.discountLimitPercent, GAP-06).
// A role holding "Apply discounts" may give any discount; everyone else up to
// this, and above it a manager approves with their PIN. 0 locks it down.
function DiscountsSection({
  value,
  onChange,
}: Readonly<{ value: number; onChange: (percent: number) => void }>) {
  return (
    <section id="discounts" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Discounts</h2>
      <p className="text-xs text-brand-gray">
        Staff whose role has &ldquo;Apply discounts&rdquo; (Admin → Setup → Roles) may give any
        discount. Everyone else may take up to this much off a line&apos;s price on their own; above
        it, a manager approves at the register with their PIN. At 0%, every discount needs a
        manager. A price typed below retail, and a delivery fee below its zone&apos;s, count as
        discounts.
      </p>
      <div className="max-w-xs">
        <label htmlFor="discount-limit" className="mb-1 block text-sm text-brand-gray">
          Discount staff may give without a manager (%)
        </label>
        <input
          id="discount-limit"
          type="number"
          min={0}
          max={100}
          step={1}
          value={value}
          onChange={(e) => onChange(Math.round(Number(e.target.value) || 0))}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        />
      </div>
    </section>
  );
}

// How the store prices (AppSettings.pricing, GAP-06, DECISIONS 58): the markup
// that prices a product when neither its vendor nor its category has one,
// whether the vendor's or the category's markup wins, and how a price worked out
// from a markup or a percent is rounded. A price someone types is never rounded.
const ROUNDING_EXAMPLE = 123.41;

function PricingSection({
  value,
  onChange,
}: Readonly<{ value: PricingConfig; onChange: (next: PricingConfig) => void }>) {
  const fmt = useMoneyFormatter();
  const [typed, setTyped] = useState(
    value.defaultMarkup == null ? "" : String(value.defaultMarkup),
  );
  return (
    <section id="pricing" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Pricing</h2>
      <p className="text-xs text-brand-gray">
        A markup is what cost is multiplied by to give retail: 2.2 prices a $100 item at $220. A
        vendor can have one (Admin → Vendor Pricing → Price Configurator, its pricing settings) and
        so can a category (Inventory → Categories); this one is used when neither does. With none at
        all, Holt shows cost and works out no retail price. The rounding applies to prices Holt
        works out, in an import or a mass price change, never to a price someone types.
      </p>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="store-markup" className="mb-1 block text-sm text-brand-gray">
            Store markup (empty for none)
          </label>
          <input
            id="store-markup"
            type="number"
            min={0.0001}
            step={0.01}
            value={typed}
            placeholder="e.g. 2.2"
            onChange={(e) => {
              setTyped(e.target.value);
              onChange({
                ...value,
                defaultMarkup: e.target.value.trim() === "" ? null : Number(e.target.value),
              });
            }}
            className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="markup-precedence" className="mb-1 block text-sm text-brand-gray">
            When a vendor and a category both have one
          </label>
          <select
            id="markup-precedence"
            value={value.markupPrecedence}
            onChange={(e) => {
              if (isMarkupPrecedence(e.target.value)) {
                onChange({ ...value, markupPrecedence: e.target.value });
              }
            }}
            className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
          >
            {MARKUP_PRECEDENCES.map((key) => (
              <option key={key} value={key}>
                {MARKUP_PRECEDENCE_LABELS[key]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="retail-rounding" className="mb-1 block text-sm text-brand-gray">
            Round a worked-out retail price
          </label>
          <select
            id="retail-rounding"
            value={value.retailRounding}
            onChange={(e) => {
              if (isRetailRounding(e.target.value)) {
                onChange({ ...value, retailRounding: e.target.value });
              }
            }}
            className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
          >
            {RETAIL_ROUNDINGS.map((key) => (
              <option key={key} value={key}>
                {RETAIL_ROUNDING_LABELS[key]}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-brand-gray">
            {fmt(ROUNDING_EXAMPLE)} becomes{" "}
            {fmt(roundRetail(ROUNDING_EXAMPLE, value.retailRounding))}.
          </p>
        </div>
      </div>
      {/* Whether a trade tier applies to a sale price too (GAP-06 part C, DECISIONS 61). */}
      <label className="flex max-w-3xl items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={value.tradeDiscountOnSaleItems}
          onChange={(e) => onChange({ ...value, tradeDiscountOnSaleItems: e.target.checked })}
        />
        <span>
          Trade tiers apply to items on sale
          <span className="block text-xs text-brand-gray">
            A trade customer&apos;s tier (Customers → Trade &amp; Tax) takes its percent off an
            item&apos;s retail. When this is off, an item on sale sells at its sale price and the
            tier takes nothing more off. When it&apos;s on, the tier comes off the sale price too.
          </span>
        </span>
      </label>
    </section>
  );
}

// Who gets the daily list of what's below its reorder point (GAP-14,
// lib/purchasing/lowStockAlert.ts). Off until both are set.
function LowStockAlertSection({
  emails,
  hour,
  onChange,
}: Readonly<{
  emails: string;
  hour: number | null;
  onChange: (next: {
    lowStockAlertEmails?: string | null;
    lowStockAlertHour?: number | null;
  }) => void;
}>) {
  return (
    <section id="low-stock-alert" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Low stock alert</h2>
      <p className="text-xs text-brand-gray">
        Once a day, an email listing what&apos;s below the level you keep at each store (set on each
        product, under Keep in stock). Nothing is sent on a day when nothing is low. Purchasing →
        Low Stock shows the same list any time. Leave the addresses blank to send none.
      </p>
      <div>
        <label htmlFor="low-stock-emails" className="mb-1 block text-sm text-brand-gray">
          Send it to (separate addresses with commas)
        </label>
        <input
          id="low-stock-emails"
          value={emails}
          placeholder="buyer@yourstore.com"
          onChange={(e) => onChange({ lowStockAlertEmails: e.target.value })}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black"
        />
      </div>
      <div className="max-w-xs">
        <label htmlFor="low-stock-hour" className="mb-1 block text-sm text-brand-gray">
          At this hour of your day
        </label>
        <select
          id="low-stock-hour"
          value={hour ?? ""}
          onChange={(e) =>
            onChange({ lowStockAlertHour: e.target.value === "" ? null : Number(e.target.value) })
          }
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black"
        >
          <option value="">Choose...</option>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(
                new Date(Date.UTC(2000, 0, 1, h)),
              )}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

// The morning follow-up email and who it suggests (GAP-36, lib/followUpEmail.ts). The hour
// is off until set. There are no suggestions until a store says what a big client is.
function FollowUpsSection({
  hour,
  spend,
  months,
  days,
  onChange,
}: Readonly<{
  hour: number | null;
  spend: number | null;
  months: number | null;
  days: number | null;
  onChange: (next: {
    followUpEmailHour?: number | null;
    outreachMinLifetimeSpend?: number | null;
    outreachLapsedMonths?: number | null;
    outreachQuietDays?: number | null;
  }) => void;
}>) {
  const numberOrNull = (text: string) => (text === "" ? null : Number(text));
  const inputClass = "w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black";
  return (
    <section id="follow-ups" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Morning email and follow-ups</h2>
      <p className="text-xs text-brand-gray">
        Each salesperson gets one email a morning with their follow-ups due, quotes waiting and past
        clients worth a call. Nobody gets an empty one, and anyone can turn theirs off on My
        Clients. Choose &quot;Off&quot; to send none.
      </p>
      <div className="max-w-xs">
        <label htmlFor="follow-up-hour" className="mb-1 block text-sm text-brand-gray">
          Send it at this hour of your day
        </label>
        <select
          id="follow-up-hour"
          value={hour ?? ""}
          onChange={(e) => onChange({ followUpEmailHour: numberOrNull(e.target.value) })}
          className={inputClass}
        >
          <option value="">Off</option>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(
                new Date(Date.UTC(2000, 0, 1, h)),
              )}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-brand-gray">
        Who to suggest reaching out to: big past clients who have gone quiet. There are no
        suggestions until you set a lifetime spend, since what counts as big is yours to say.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="outreach-spend" className="mb-1 block text-sm text-brand-gray">
            Has spent at least
          </label>
          <input
            id="outreach-spend"
            type="number"
            min={1}
            value={spend ?? ""}
            onChange={(e) => onChange({ outreachMinLifetimeSpend: numberOrNull(e.target.value) })}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="outreach-months" className="mb-1 block text-sm text-brand-gray">
            No order in (months)
          </label>
          <input
            id="outreach-months"
            type="number"
            min={1}
            max={120}
            placeholder={String(DEFAULT_OUTREACH_LAPSED_MONTHS)}
            value={months ?? ""}
            onChange={(e) => onChange({ outreachLapsedMonths: numberOrNull(e.target.value) })}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="outreach-days" className="mb-1 block text-sm text-brand-gray">
            No contact in (days)
          </label>
          <input
            id="outreach-days"
            type="number"
            min={1}
            max={3650}
            placeholder={String(DEFAULT_OUTREACH_QUIET_DAYS)}
            value={days ?? ""}
            onChange={(e) => onChange({ outreachQuietDays: numberOrNull(e.target.value) })}
            className={inputClass}
          />
        </div>
      </div>
    </section>
  );
}

// The choices on a client's profile form (AppSettings.clientProfileChoices, GAP-36). Each
// store words these its own way. An answer already on a client stays when its choice goes.
function ClientProfileChoicesSection({
  value,
  onChange,
}: Readonly<{ value: ClientProfileChoices; onChange: (next: ClientProfileChoices) => void }>) {
  const keys = Object.keys(CLIENT_PROFILE_CHOICE_LABELS) as (keyof ClientProfileChoices)[];
  return (
    <section id="client-profile-choices" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Client info choices</h2>
      <p className="text-xs text-brand-gray">
        What salespeople pick from on a client&apos;s info form and the pipeline&apos;s filters. One
        per line.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((key) => (
          <div key={key}>
            <label htmlFor={`profile-choice-${key}`} className="mb-1 block text-sm text-brand-gray">
              {CLIENT_PROFILE_CHOICE_LABELS[key]}
            </label>
            <textarea
              id={`profile-choice-${key}`}
              rows={5}
              value={value[key].join("\n")}
              onChange={(e) => onChange({ ...value, [key]: e.target.value.split("\n") })}
              className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-sm text-brand-black"
            />
          </div>
        ))}
      </div>
    </section>
  );
}

// The letters a tag's cost is coded in (AppSettings.costCipherKey, GAP-18). Anyone
// who knows them can read cost off a tag, so it's the store's to pick.
function CostCodeSection({
  value,
  onChange,
}: Readonly<{ value: string; onChange: (key: string) => void }>) {
  return (
    <section id="cost-code" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Cost code on tags</h2>
      <p className="text-xs text-brand-gray">
        Ten different letters: the first stands for 1, the ninth for 9 and the tenth for 0. A tag
        template prints a product&apos;s whole-dollar cost in them with {"{{costCode}}"}. Leave it
        blank and that field prints nothing.
      </p>
      <div className="max-w-xs">
        <label htmlFor="cost-cipher-key" className="mb-1 block text-sm text-brand-gray">
          Letters
        </label>
        <input
          id="cost-cipher-key"
          value={value}
          maxLength={10}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 font-mono tracking-widest text-brand-black"
        />
      </div>
    </section>
  );
}

// How a split sale is credited (AppSettings.defaultSplitPercent, GAP-07): the
// share a new split gives its salesperson; the partner gets the rest. Staff with
// "Reassign salesperson" may choose another on each sale.
function SplitSalesSection({
  value,
  onChange,
}: Readonly<{ value: number; onChange: (percent: number) => void }>) {
  return (
    <section id="split-sales" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Split sales</h2>
      <p className="text-xs text-brand-gray">
        A sale two people write is credited to both: the salesperson gets this share and the partner
        the rest, in every sales report and in commission. Staff whose role has &ldquo;Reassign
        salesperson&rdquo; (Admin → Setup → Roles) may choose another share on a sale. Changing this
        moves no sale already split.
      </p>
      <div className="max-w-xs">
        <label htmlFor="default-split" className="mb-1 block text-sm text-brand-gray">
          Salesperson&apos;s share of a split sale (%)
        </label>
        <input
          id="default-split"
          type="number"
          min={SPLIT_PERCENT_MIN}
          max={SPLIT_PERCENT_MAX}
          step={1}
          value={value}
          onChange={(e) => onChange(Math.round(Number(e.target.value) || 0))}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        />
        <p className="mt-1 text-xs text-brand-gray">
          {isSplitPercent(value)
            ? `Split ${splitLabel(value)}: the partner gets ${100 - value}%.`
            : `${SPLIT_PERCENT_MIN} to ${SPLIT_PERCENT_MAX}.`}
        </p>
      </div>
    </section>
  );
}

// How long a quote may hold floor stock (AppSettings.quoteHoldMaxDays, GAP-16).
// The store's own call; 0 means quotes hold nothing.
function QuoteHoldsSection({
  value,
  onChange,
}: Readonly<{ value: number; onChange: (days: number) => void }>) {
  return (
    <section id="quote-holds" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Quote holds</h2>
      <p className="text-xs text-brand-gray">
        A quote can hold a floor-stock piece for its customer until a day you choose, so nobody else
        sells it in the meantime. The day after, it goes back on sale. A quote holds only the lines
        you hold; a sale commits everything once it is paid. At 0 days, quotes hold nothing.
      </p>
      <div className="max-w-xs">
        <label htmlFor="quote-hold-max-days" className="mb-1 block text-sm text-brand-gray">
          Longest a quote may hold stock (days)
        </label>
        <input
          id="quote-hold-max-days"
          type="number"
          min={0}
          max={QUOTE_HOLD_MAX_DAYS_LIMIT}
          step={1}
          value={value}
          onChange={(e) => onChange(Math.round(Number(e.target.value) || 0))}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        />
      </div>
    </section>
  );
}

// How a landed charge on a PO is spread across its lines unless the buyer
// picks another when entering it (AppSettings.landedCostSplit, GAP-02).
function LandedCostSection({
  value,
  onChange,
}: Readonly<{ value: LandedCostSplit; onChange: (split: LandedCostSplit) => void }>) {
  return (
    <section id="landed-cost" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Landed cost</h2>
      <p className="text-xs text-brand-gray">
        Freight, duty and crating on a purchase order are spread across its lines, and each
        product&apos;s landed cost is the average of what its receipts cost with them. It values
        stock and is the cost of a new sale; the catalog cost stays the vendor&apos;s price. A buyer
        can split one charge another way when entering it.
      </p>
      <div className="max-w-xs">
        <label htmlFor="landed-cost-split" className="mb-1 block text-sm text-brand-gray">
          Split charges across lines
        </label>
        <select
          id="landed-cost-split"
          value={value}
          onChange={(e) => {
            if (isLandedCostSplit(e.target.value)) onChange(e.target.value);
          }}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
        >
          {LANDED_COST_SPLIT_KEYS.map((key) => (
            <option key={key} value={key}>
              {LANDED_COST_SPLITS[key].label}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-brand-gray">{LANDED_COST_SPLITS[value].help}</p>
      </div>
    </section>
  );
}

// How long staff may sit idle before their session ends
// (AppSettings.idleLogoffMinutes, GAP-27). Off is 0. The minutes are kept as
// typed, so clearing the box to type a new number never reads as "off": a box
// left empty or at 0 while sign-out is on goes up as null, and the server says
// what it needs.
function AutomaticSignOutSection({
  value,
  onChange,
}: Readonly<{ value: number; onChange: (minutes: number | null) => void }>) {
  const on = value !== IDLE_LOGOFF_OFF;
  const [typed, setTyped] = useState(String(on ? value : IDLE_LOGOFF_DEFAULT_MINUTES));
  const minutesFrom = (text: string) => {
    const n = Number(text);
    return text.trim() === "" || n === IDLE_LOGOFF_OFF ? null : n;
  };
  return (
    <section id="automatic-sign-out" className="scroll-mt-6 space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Automatic sign-out</h2>
      <p className="text-xs text-brand-gray">
        After this long with no typing, tapping or mouse movement in Holt, staff are signed out and
        sign in again to carry on; a minute before, the screen asks whether they&apos;re still
        there. It stops the next person at a register or desk acting as whoever walked away. A
        screen refreshing itself, like the home page or the Up Board, doesn&apos;t count as
        activity.
      </p>
      <label className="flex items-center gap-2 text-sm text-brand-black">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onChange(e.target.checked ? minutesFrom(typed) : IDLE_LOGOFF_OFF)}
        />
        Sign staff out when idle
      </label>
      <div className="max-w-xs">
        <label htmlFor="idle-logoff-minutes" className="mb-1 block text-sm text-brand-gray">
          Minutes without activity ({IDLE_LOGOFF_MIN_MINUTES} to {IDLE_LOGOFF_MAX_MINUTES})
        </label>
        <input
          id="idle-logoff-minutes"
          type="number"
          min={IDLE_LOGOFF_MIN_MINUTES}
          max={IDLE_LOGOFF_MAX_MINUTES}
          step={1}
          disabled={!on}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            onChange(minutesFrom(e.target.value));
          }}
          className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none disabled:bg-brand-stripe disabled:text-brand-gray"
        />
      </div>
    </section>
  );
}

function NumberingSection({
  settings,
  onChange,
}: Readonly<{
  settings: ResolvedAppSettings;
  onChange: (key: PrefixKey, value: string | null) => void;
}>) {
  const initials = derivePrefix(settings.companyName?.trim() || settings.appName);
  return (
    <section className="space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Numbering</h2>
      <p className="text-xs text-brand-gray">
        Printed at the start of every new order number and generated barcode: 1 to 6 letters or
        digits. Leave blank to use your company&apos;s initials ({initials}). Orders already placed
        keep their numbers.
      </p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {PREFIX_FIELDS.map((f) => (
          <div key={f.key}>
            <label htmlFor={`prefix-${f.key}`} className="mb-1 block text-sm text-brand-gray">
              {f.label}
            </label>
            <input
              id={`prefix-${f.key}`}
              type="text"
              maxLength={6}
              value={settings[f.key] ?? ""}
              placeholder={initials}
              onChange={(e) => onChange(f.key, e.target.value.toUpperCase() || null)}
              className="w-full rounded-md border border-brand-accent-gray px-3 py-2 font-mono text-brand-black focus:border-brand-blue focus:outline-none"
            />
            <p className="mt-1 font-mono text-xs text-brand-gray">
              {effectivePrefix(settings, f.key)}
              {f.format}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

type BookingField = {
  key: keyof ResolvedAppSettings["bookingConfig"];
  label: string;
  min: number;
  max: number;
};

const BOOKING_FIELDS: BookingField[] = [
  { key: "windowDays", label: "Booking window (days)", min: 1, max: 90 },
  { key: "startHour", label: "Start hour (0–23)", min: 0, max: 23 },
  { key: "endHour", label: "End hour (1–24)", min: 1, max: 24 },
  { key: "slotMinutes", label: "Slot length (minutes)", min: 5, max: 240 },
];

function BookingSection({
  config,
  onChange,
}: Readonly<{
  config: ResolvedAppSettings["bookingConfig"];
  onChange: (key: BookingField["key"], value: number) => void;
}>) {
  return (
    <section className="space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Booking</h2>
      <p className="text-xs text-brand-gray">
        Controls the public availability picker: how far ahead customers can book, daily business
        hours, and the length of each slot.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
        {BOOKING_FIELDS.map((f) => (
          <div key={f.key}>
            <label htmlFor={`booking-${f.key}`} className="mb-1 block text-sm text-brand-gray">
              {f.label}
            </label>
            <input
              id={`booking-${f.key}`}
              type="number"
              min={f.min}
              max={f.max}
              value={config[f.key]}
              onChange={(e) => onChange(f.key, Number(e.target.value))}
              className="w-full rounded-md border border-brand-accent-gray px-3 py-2 text-brand-black focus:border-brand-blue focus:outline-none"
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function ModulesSection({
  features,
  onToggle,
}: Readonly<{
  features: Record<string, boolean>;
  onToggle: (key: string, enabled: boolean) => void;
}>) {
  // Core modules always appear here, on or off. Addon modules (niche /
  // single-tenant, e.g. dmarcTools) only appear once already enabled -- see
  // lib/modules/index.ts getToggleableModules and docs/domains/modules.md.
  const toggleable = getToggleableModules(features);
  return (
    <section className="space-y-4">
      <h2 className="font-serif text-lg text-brand-blue">Modules</h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {toggleable.map((m) => (
          <label
            key={m.key}
            htmlFor={`feature-${m.key}`}
            className="flex cursor-pointer items-start gap-3 rounded-md border border-brand-accent-gray p-3"
          >
            <input
              id={`feature-${m.key}`}
              type="checkbox"
              checked={features[m.key] ?? false}
              onChange={(e) => onToggle(m.key, e.target.checked)}
              className="mt-1 h-4 w-4"
            />
            <span>
              <span className="block text-sm font-medium text-brand-black">{m.name}</span>
              <span className="block text-xs text-brand-gray">{m.description}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}

// Index of enabled modules that declare their own settings page (a `settings`
// and/or `nav` manifest entry). A module with neither has nothing beyond its
// on/off switch above, so it doesn't get a card here -- there'd be nowhere
// useful to send the click. Deliberately NOT the shared CardGrid component:
// CardGrid re-fetches role + features client-side for a whole hub page; this
// is a subsection of a page that already has `features` loaded, and needs an
// <h2> here, not another page-level <h1>.
function ModuleSettingsIndex({
  features,
}: Readonly<{
  features: Record<string, boolean>;
}>) {
  const items = getModulesForSettingsIndex(features);
  if (items.length === 0) return null;
  return (
    <section className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-brand-blue">Module settings</h2>
        <p className="text-xs text-brand-gray">
          Enabled modules with their own settings or linked pages. Disabled modules don&apos;t
          appear here.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {items.map((m) => (
          <Link
            key={m.key}
            href={`/app/admin/settings/${m.key}`}
            className="block rounded-md border border-brand-accent-gray p-3 transition hover:border-brand-blue"
          >
            <span className="block text-sm font-medium text-brand-black">{m.name}</span>
            <span className="block text-xs text-brand-gray">{m.description}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function SettingsOverviewView() {
  const [settings, setSettings] = useState<ResolvedAppSettings | null>(null);
  // The version the shown settings were loaded at. Sent back with a save, so a
  // save made by someone else since is refused rather than overwritten.
  const [settingsVersion, setSettingsVersion] = useState<string | null>(null);
  const [features, setFeatures] = useState<Record<string, boolean>>({});
  // null until loaded: an empty list must not read as "no districts exist" when
  // it only means the request failed.
  const [taxDistricts, setTaxDistricts] = useState<TaxDistrictOption[] | null>(null);
  const [taxGroups, setTaxGroups] = useState<TaxGroupOption[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/settings");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(serverError(data, "Failed to load settings"));
      setSettings(data.settings);
      setSettingsVersion(data.settingsVersion ?? null);
      setFeatures(
        Object.fromEntries(
          MODULES.map((m) => [m.key, isFeatureEnabled(data.settings.features ?? {}, m.key)]),
        ),
      );
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to load settings"));
    } finally {
      setLoading(false);
    }
  }, []);

  // The default-district picker's options. Loaded on their own so a failure
  // here costs the picker its list, not the whole Settings page.
  const loadTaxDistricts = useCallback(async () => {
    try {
      const res = await fetch("/api/tax/districts");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(serverError(data, "Failed to load tax districts"));
      setTaxDistricts(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to load tax districts"));
    }
  }, []);

  // The delivery-fee tax group picker's options, loaded the same way.
  const loadTaxGroups = useCallback(async () => {
    try {
      const res = await fetch("/api/tax/groups");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(serverError(data, "Failed to load tax groups"));
      setTaxGroups(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to load tax groups"));
    }
  }, []);

  useEffect(() => {
    load();
    loadTaxDistricts();
    loadTaxGroups();
  }, [load, loadTaxDistricts, loadTaxGroups]);

  const setText = (key: StringSettingKey, value: string) =>
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));

  const setThemeColor = (key: string, value: string) =>
    setSettings((prev) => (prev ? { ...prev, theme: { ...prev.theme, [key]: value } } : prev));

  const setPrefix = (key: PrefixKey, value: string | null) =>
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));

  const setBookingConfig = (key: keyof ResolvedAppSettings["bookingConfig"], value: number) =>
    setSettings((prev) =>
      prev ? { ...prev, bookingConfig: { ...prev.bookingConfig, [key]: value } } : prev,
    );

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settingsVersion: settingsVersion ?? undefined,
          appName: settings.appName,
          companyName: settings.companyName,
          tagline: settings.tagline,
          receiptFooter: settings.receiptFooter,
          supportEmail: settings.supportEmail,
          logoUrl: settings.logoUrl,
          loginLogoUrl: settings.loginLogoUrl,
          faviconUrl: settings.faviconUrl,
          currency: settings.currency,
          locale: settings.locale,
          timezone: settings.timezone,
          theme: { ...settings.theme, mode: settings.themeMode },
          features,
          bookingConfig: settings.bookingConfig,
          orderNumberPrefix: settings.orderNumberPrefix,
          barcodePrefix: settings.barcodePrefix,
          defaultTaxDistrictId: settings.defaultTaxDistrictId,
          deliveryFeeTaxGroupId: settings.deliveryFeeTaxGroupId,
          discountLimitPercent: settings.discountLimitPercent,
          allowSaleWithoutPayment: settings.allowSaleWithoutPayment,
          giftCardsRefundable: settings.giftCardsRefundable,
          defaultSplitPercent: settings.defaultSplitPercent,
          clientProfileChoices: settings.clientProfileChoices,
          followUpEmailHour: settings.followUpEmailHour ?? null,
          outreachMinLifetimeSpend: settings.outreachMinLifetimeSpend ?? null,
          outreachLapsedMonths: settings.outreachLapsedMonths ?? null,
          outreachQuietDays: settings.outreachQuietDays ?? null,
          costCipherKey: settings.costCipherKey ?? "",
          lowStockAlertEmails: settings.lowStockAlertEmails ?? "",
          lowStockAlertHour: settings.lowStockAlertHour ?? null,
          quoteHoldMaxDays: settings.quoteHoldMaxDays,
          landedCostSplit: settings.landedCostSplit,
          idleLogoffMinutes: settings.idleLogoffMinutes,
          ediQualifier: settings.ediIdentity?.qualifier || null,
          ediId: settings.ediIdentity?.id || null,
          pricing: settings.pricing,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(serverError(data, "Failed to save settings"));
      setSettings(data.settings);
      setSettingsVersion(data.settingsVersion ?? null);
      toast.success("Settings saved. Reload to see theme changes.");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to save settings"));
    } finally {
      setSaving(false);
    }
  };

  // Saves only the three localization values with the confirmation, so other
  // unsaved edits on the page stay as they are -- on screen and unsaved.
  const confirmRegion = async () => {
    if (!settings) return;
    setConfirming(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settingsVersion: settingsVersion ?? undefined,
          currency: settings.currency,
          locale: settings.locale,
          timezone: settings.timezone,
          setupConfirmed: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(serverError(data, "Failed to confirm currency and timezone"));
      const saved: ResolvedAppSettings = data.settings;
      setSettingsVersion(data.settingsVersion ?? null);
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              currency: saved.currency,
              locale: saved.locale,
              timezone: saved.timezone,
              setupConfirmedAt: saved.setupConfirmedAt,
            }
          : prev,
      );
      toast.success("Currency and timezone confirmed.");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to confirm currency and timezone"));
    } finally {
      setConfirming(false);
    }
  };

  if (loading || !settings) {
    return (
      <div className="flex items-center gap-2 p-8 text-brand-gray">
        <Loader2 className="h-5 w-5 animate-spin" /> Loading settings…
      </div>
    );
  }

  return (
    <div className="space-y-10 pb-16">
      <div className="flex items-center justify-between">
        <h1 className="font-serif text-2xl text-brand-blue">Settings</h1>
        <div className="flex items-center gap-2">
          <Link
            href="/app/admin/settings/configuration"
            className="inline-flex items-center justify-center rounded-lg border border-brand-gray px-4 py-2 font-serif-condensed text-sm font-semibold tracking-wide text-brand-blue shadow-md transition hover:bg-brand-gray/10"
          >
            Configuration
          </Link>
          <Link
            href="/app/admin/settings/integrations"
            className="inline-flex items-center justify-center rounded-lg border border-brand-gray px-4 py-2 font-serif-condensed text-sm font-semibold tracking-wide text-brand-blue shadow-md transition hover:bg-brand-gray/10"
          >
            Integrations
          </Link>
          <Button onClick={saveSettings} disabled={saving}>
            {saving ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            Save changes
          </Button>
        </div>
      </div>

      <BrandingSection settings={settings} onChange={setText} />
      <ThemeSection
        settings={settings}
        onChange={setThemeColor}
        onModeChange={(mode) => setSettings((prev) => (prev ? { ...prev, themeMode: mode } : prev))}
      />
      <LocalizationSection
        settings={settings}
        onChange={setText}
        onConfirm={confirmRegion}
        confirming={confirming}
      />
      <SalesTaxSection
        value={settings.defaultTaxDistrictId}
        districts={taxDistricts}
        onChange={(id) =>
          setSettings((prev) => (prev ? { ...prev, defaultTaxDistrictId: id } : prev))
        }
        deliveryGroupId={settings.deliveryFeeTaxGroupId}
        groups={taxGroups}
        onDeliveryGroupChange={(id) =>
          setSettings((prev) => (prev ? { ...prev, deliveryFeeTaxGroupId: id } : prev))
        }
      />
      <SalesWithoutPaymentSection
        value={settings.allowSaleWithoutPayment}
        onChange={(allowed) =>
          setSettings((prev) => (prev ? { ...prev, allowSaleWithoutPayment: allowed } : prev))
        }
      />
      <GiftCardRefundSection
        value={settings.giftCardsRefundable}
        onChange={(allowed) =>
          setSettings((prev) => (prev ? { ...prev, giftCardsRefundable: allowed } : prev))
        }
      />
      <DiscountsSection
        value={settings.discountLimitPercent}
        onChange={(percent) =>
          setSettings((prev) => (prev ? { ...prev, discountLimitPercent: percent } : prev))
        }
      />
      <PricingSection
        value={settings.pricing}
        onChange={(pricing) => setSettings((prev) => (prev ? { ...prev, pricing } : prev))}
      />
      <SplitSalesSection
        value={settings.defaultSplitPercent}
        onChange={(percent) =>
          setSettings((prev) => (prev ? { ...prev, defaultSplitPercent: percent } : prev))
        }
      />
      <FollowUpsSection
        hour={settings.followUpEmailHour ?? null}
        spend={settings.outreachMinLifetimeSpend ?? null}
        months={settings.outreachLapsedMonths ?? null}
        days={settings.outreachQuietDays ?? null}
        onChange={(next) => setSettings((prev) => (prev ? { ...prev, ...next } : prev))}
      />
      <ClientProfileChoicesSection
        value={settings.clientProfileChoices ?? DEFAULT_CLIENT_PROFILE_CHOICES}
        onChange={(next) =>
          setSettings((prev) => (prev ? { ...prev, clientProfileChoices: next } : prev))
        }
      />
      <CostCodeSection
        value={settings.costCipherKey ?? ""}
        onChange={(key) => setSettings((prev) => (prev ? { ...prev, costCipherKey: key } : prev))}
      />
      <LowStockAlertSection
        emails={settings.lowStockAlertEmails ?? ""}
        hour={settings.lowStockAlertHour ?? null}
        onChange={(next) => setSettings((prev) => (prev ? { ...prev, ...next } : prev))}
      />
      <QuoteHoldsSection
        value={settings.quoteHoldMaxDays}
        onChange={(days) =>
          setSettings((prev) => (prev ? { ...prev, quoteHoldMaxDays: days } : prev))
        }
      />
      <LandedCostSection
        value={settings.landedCostSplit}
        onChange={(split) =>
          setSettings((prev) => (prev ? { ...prev, landedCostSplit: split } : prev))
        }
      />
      <AutomaticSignOutSection
        value={settings.idleLogoffMinutes}
        onChange={(minutes) =>
          setSettings((prev) =>
            prev ? { ...prev, idleLogoffMinutes: minutes ?? Number.NaN } : prev,
          )
        }
      />
      <NumberingSection settings={settings} onChange={setPrefix} />
      <EdiSection
        value={settings.ediIdentity}
        onChange={(identity) =>
          setSettings((prev) => (prev ? { ...prev, ediIdentity: identity } : prev))
        }
      />
      <BookingSection config={settings.bookingConfig} onChange={setBookingConfig} />
      <ModulesSection
        features={features}
        onToggle={(key, enabled) => setFeatures((prev) => ({ ...prev, [key]: enabled }))}
      />
      <ModuleSettingsIndex features={features} />
    </div>
  );
}

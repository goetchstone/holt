"use client";

// /app/src/components/settings/areas/BusinessAreas.tsx
//
// The forms of the "Your business" group of Settings: Business details, Branding
// and theme, Currency and time zone, Numbering.

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ImageUploadField } from "@/components/cms/admin/ImageUploadField";
import { derivePrefix, effectivePrefix } from "@/lib/numberingPrefix";
import { Field, FieldRow, INPUT_CLASS, SettingsCard } from "../SettingsFields";
import type { AreaFormProps } from "./types";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function GeneralForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <>
      <SettingsCard
        title="Names"
        description="The application name shows in the browser tab and at the top of Holt. The company name is the business's own, and prints on receipts, invoices and purchase orders."
      >
        <FieldRow>
          <Field id="field-appName" label="Application name">
            <input
              id="field-appName"
              value={str(values.appName)}
              placeholder="Holt"
              onChange={(e) => set("appName", e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>
          <Field id="field-companyName" label="Company name">
            <input
              id="field-companyName"
              value={str(values.companyName)}
              placeholder="Your company"
              onChange={(e) => set("companyName", e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>
        </FieldRow>
        <Field
          id="field-tagline"
          label="Tagline"
          hint="A line about the business, printed at the top of a receipt."
        >
          <input
            id="field-tagline"
            value={str(values.tagline)}
            onChange={(e) => set("tagline", e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
      </SettingsCard>
      <SettingsCard title="Contact and policy">
        <Field
          id="field-supportEmail"
          label="Support email"
          hint="Where customers are told to write with a question."
        >
          <input
            id="field-supportEmail"
            type="email"
            value={str(values.supportEmail)}
            placeholder="support@example.com"
            onChange={(e) => set("supportEmail", e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
        <Field
          id="field-receiptFooter"
          label="Returns policy"
          hint="Printed at the foot of every receipt. Up to 240 characters."
        >
          <textarea
            id="field-receiptFooter"
            rows={3}
            maxLength={240}
            value={str(values.receiptFooter)}
            placeholder="Returns within 30 days with receipt. Custom orders are final sale."
            onChange={(e) => set("receiptFooter", e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
      </SettingsCard>
    </>
  );
}

const THEME_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: "navy", label: "Primary", hint: "Headings, buttons and the menu." },
  { key: "linen", label: "Background", hint: "Behind every page." },
  { key: "gold", label: "Accent", hint: "Highlights and notices." },
  { key: "gray", label: "Body text", hint: "Secondary words." },
  { key: "black", label: "Near black", hint: "Main text." },
  { key: "stripe", label: "Table stripe", hint: "Every other row of a table." },
  { key: "brandGray", label: "Brand gray", hint: "Your public site's gray." },
  { key: "brandBlue", label: "Brand blue", hint: "Your public site's blue." },
];

const LOGO_FIELDS: { key: "logoUrl" | "loginLogoUrl" | "faviconUrl"; label: string }[] = [
  { key: "logoUrl", label: "Logo" },
  { key: "loginLogoUrl", label: "Sign-in page logo" },
  { key: "faviconUrl", label: "Browser tab icon" },
];

export function BrandingForm({ values, set }: Readonly<AreaFormProps>) {
  const theme = (values.theme ?? {}) as Record<string, string>;
  const setTheme = (key: string, value: string) => set("theme", { ...theme, [key]: value });
  return (
    <>
      <SettingsCard
        title="Logos"
        description="Upload a picture, or give the address of one. The logo also goes at the top of emails when Email look and wording says so."
      >
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          {LOGO_FIELDS.map((f) => (
            <ImageUploadField
              key={f.key}
              label={f.label}
              value={str(values[f.key])}
              onChange={(url) => set(f.key, url)}
            />
          ))}
        </div>
      </SettingsCard>
      <SettingsCard
        title="Colours"
        description="Holt and your public site take these colours. A page you have open picks them up when it is reloaded."
      >
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          {THEME_FIELDS.map((t) => (
            <Field key={t.key} id={`theme-${t.key}`} label={t.label} hint={t.hint}>
              <div className="flex items-center gap-2">
                <input
                  id={`theme-${t.key}`}
                  type="color"
                  value={theme[t.key] || "#000000"}
                  onChange={(e) => setTheme(t.key, e.target.value)}
                  className="h-10 w-12 flex-none cursor-pointer rounded-md border border-border bg-white p-1"
                />
                <input
                  aria-label={`${t.label} colour code`}
                  value={theme[t.key] ?? ""}
                  onChange={(e) => setTheme(t.key, e.target.value)}
                  className={`${INPUT_CLASS} font-mono uppercase`}
                />
              </div>
            </Field>
          ))}
        </div>
      </SettingsCard>
      <SettingsCard title="Public site">
        <Field
          id="theme-mode"
          label="Look of the public site"
          hint="Both use your colours above. Light keeps the pages white, with headings in your Primary colour and the footer in your Background colour. Dark fills the whole site with your Primary colour and sets the text in your Table stripe colour, so it needs a dark Primary. Only your public site changes; Holt itself stays as it is."
          className="max-w-md"
        >
          <select
            id="theme-mode"
            value={theme.mode === "dark" ? "dark" : "light"}
            onChange={(e) => setTheme("mode", e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="light">Light: white pages, your colours on headings and footer</option>
            <option value="dark">Dark: the whole site on your Primary colour</option>
          </select>
        </Field>
      </SettingsCard>
    </>
  );
}

/**
 * Zones offered in the picker. `Intl.supportedValuesOf` omits "UTC" (it lists
 * "Etc/UTC"), so it is added: the neutral answer, easy to pick without hunting.
 */
const TIME_ZONES: string[] = (() => {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return ["UTC", ...supported.filter((z) => z !== "UTC")];
})();

// Currency, locale and time zone all have defaults, so an untouched deployment
// looks set up. Confirm saves the three on screen and records that the owner
// chose them (AppSettings.setupConfirmedAt): the Admin hub's getting-started
// list waits for it.
export function RegionForm({ values, set, settings, save, saving }: Readonly<AreaFormProps>) {
  const timezone = str(values.timezone);
  const confirmedAt = settings.setupConfirmedAt;
  return (
    <>
      <SettingsCard>
        <FieldRow columns={3}>
          <Field id="loc-currency" label="Currency" hint="Three letters, such as USD or CAD.">
            <input
              id="loc-currency"
              value={str(values.currency)}
              maxLength={3}
              onChange={(e) => set("currency", e.target.value.toUpperCase())}
              className={`${INPUT_CLASS} uppercase`}
            />
          </Field>
          <Field id="loc-locale" label="Number and date format" hint="Such as en-US or en-CA.">
            <input
              id="loc-locale"
              value={str(values.locale)}
              onChange={(e) => set("locale", e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>
          <Field id="loc-timezone" label="Time zone">
            <select
              id="loc-timezone"
              value={timezone}
              onChange={(e) => set("timezone", e.target.value)}
              className={INPUT_CLASS}
            >
              {TIME_ZONES.includes(timezone) ? null : (
                <option value={timezone}>{timezone} (not recognised)</option>
              )}
              {TIME_ZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </Field>
        </FieldRow>
        <p className="text-sm text-brand-gray">
          The time zone decides which day a sale, a journal and the nightly checks belong to.
        </p>
      </SettingsCard>
      <SettingsCard
        title="Confirm them"
        description="These start as defaults, so a new store can look set up when it isn't. Confirming saves what is on screen and ticks it off the Admin page's getting-started list."
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={saving}
            onClick={() => void save({ setupConfirmed: true }, "Currency and time zone confirmed.")}
          >
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Confirm currency and time zone
          </Button>
          <span className="text-sm text-brand-gray">
            {confirmedAt
              ? `Confirmed ${new Date(confirmedAt).toLocaleDateString(settings.locale)}.`
              : "Not confirmed yet."}
          </span>
        </div>
      </SettingsCard>
    </>
  );
}

const PREFIX_FIELDS: {
  key: "orderNumberPrefix" | "barcodePrefix";
  label: string;
  format: string;
}[] = [
  { key: "orderNumberPrefix", label: "Order numbers start with", format: "-YYMMDD-001" },
  {
    key: "barcodePrefix",
    label: "Generated barcodes start with",
    format: "-<vendor>-<product>-XXXX",
  },
];

// Blank means "use the company's initials" and is saved as blank, not as the
// initials: pinning them would freeze whatever name was on screen at load.
export function NumberingForm({ values, set, settings }: Readonly<AreaFormProps>) {
  const initials = derivePrefix(settings.companyName?.trim() || settings.appName);
  const shown = {
    ...settings,
    orderNumberPrefix: (values.orderNumberPrefix as string | null) ?? null,
    barcodePrefix: (values.barcodePrefix as string | null) ?? null,
  };
  return (
    <SettingsCard
      description={`One to six letters or digits. Leave one blank to use your company's initials (${initials}). Orders already written keep their numbers.`}
    >
      <FieldRow>
        {PREFIX_FIELDS.map((f) => (
          <Field
            key={f.key}
            id={`prefix-${f.key}`}
            label={f.label}
            hint={
              <span className="font-mono">
                {effectivePrefix(shown, f.key)}
                {f.format}
              </span>
            }
          >
            <input
              id={`prefix-${f.key}`}
              maxLength={6}
              value={str(values[f.key])}
              placeholder={initials}
              onChange={(e) => set(f.key, e.target.value.toUpperCase() || null)}
              className={`${INPUT_CLASS} font-mono uppercase`}
            />
          </Field>
        ))}
      </FieldRow>
    </SettingsCard>
  );
}

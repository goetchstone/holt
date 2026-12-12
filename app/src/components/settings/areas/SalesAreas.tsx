"use client";

// /app/src/components/settings/areas/SalesAreas.tsx
//
// The forms of the "Sales" group of Settings: Sales tax, Sales with no payment,
// Quote holds, Discounts, Pricing, Split sales.

import { useState } from "react";
import Link from "next/link";
import { useMoneyFormatter } from "@/components/branding/BrandingProvider";
import { useFetchOptions } from "@/hooks/useFetchOptions";
import { getErrorMessage } from "@/lib/toastError";
import type { PricingConfig } from "@/lib/appSettings";
import { QUOTE_HOLD_MAX_DAYS_LIMIT } from "@/lib/sales/quoteHoldsShared";
import { TILL_VARIANCE_LIMIT_MAX } from "@/lib/tillVariance";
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
import { Field, FieldRow, INPUT_CLASS, SettingsCard, Toggle } from "../SettingsFields";
import type { AreaFormProps } from "./types";

const linkClass = "font-medium text-brand-navy underline underline-offset-2";

/** A whole number typed in a box, kept as the number; an empty box is 0. */
const wholeNumber = (text: string): number => Math.round(Number(text) || 0);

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

// The fallback district (AppSettings.defaultTaxDistrictId): a sale at a store with
// no district of its own is taxed by it, and with neither it is charged 0%. And
// how delivery fees are taxed (AppSettings.deliveryFeeTaxGroupId): the store's
// state's law, so the store's to say.
export function SalesTaxForm({ values, set }: Readonly<AreaFormProps>) {
  const [districtRows, , districtsError] = useFetchOptions("/api/tax/districts");
  const [groupRows, , groupsError] = useFetchOptions("/api/tax/groups");
  const districts = districtRows as unknown as TaxDistrictOption[];
  const groups = groupRows as unknown as TaxGroupOption[];
  const districtId = (values.defaultTaxDistrictId as number | null) ?? null;
  const groupId = (values.deliveryFeeTaxGroupId as number | null) ?? null;
  // Inactive districts stay out of the list, except the one already chosen:
  // hiding it would read as "None" while the setting is not.
  const options = districts.filter((d) => d.isActive || d.id === districtId);
  return (
    <>
      <SettingsCard
        title="Default tax district"
        description={
          <>
            A sale is taxed by its store&apos;s district. At a store with none, it falls back to
            this one, and with neither it is charged 0% tax. Districts and their rates are set up in{" "}
            <Link href="/app/admin/setup/tax" className={linkClass}>
              Tax districts and rates
            </Link>
            .
          </>
        }
      >
        <Field
          id="default-tax-district"
          label="Default district"
          hint={
            districtsError
              ? getErrorMessage(districtsError, "Couldn't load the tax districts.")
              : undefined
          }
          className="max-w-md"
        >
          <select
            id="default-tax-district"
            value={districtId ?? ""}
            onChange={(e) =>
              set("defaultTaxDistrictId", e.target.value ? Number(e.target.value) : null)
            }
            className={INPUT_CLASS}
          >
            <option value="">None: a store with no district charges 0% tax</option>
            {options.map((d) => (
              <option key={d.id} value={d.id}>
                {d.shortName} — {d.name}
                {d.isActive ? "" : " (inactive)"}
              </option>
            ))}
          </select>
        </Field>
      </SettingsCard>
      <SettingsCard
        title="Delivery fees"
        description="Whether delivery is taxed is your state's law. Where it isn't, choose a group marked Not taxed."
      >
        <Field
          id="delivery-fee-tax-group"
          label="Delivery fees are taxed as"
          hint={
            groupsError ? getErrorMessage(groupsError, "Couldn't load the tax groups.") : undefined
          }
          className="max-w-md"
        >
          <select
            id="delivery-fee-tax-group"
            value={groupId ?? ""}
            onChange={(e) =>
              set("deliveryFeeTaxGroupId", e.target.value ? Number(e.target.value) : null)
            }
            className={INPUT_CLASS}
          >
            <option value="">By the district&apos;s rules, like goods</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
                {g.exempt ? " (not taxed)" : ""}
              </option>
            ))}
          </select>
        </Field>
      </SettingsCard>
    </>
  );
}

// Whether a sale may go ahead with nothing paid (DECISIONS 51). Off to start.
export function SalesWithNoPaymentForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <SettingsCard>
      <Toggle
        id="allow-sale-without-payment"
        label="Allow a sale to go ahead with nothing paid"
        description="When this is off, a quote stays a quote until a payment is taken. A sale with nothing to pay can always go ahead."
        checked={values.allowSaleWithoutPayment === true}
        onChange={(next) => set("allowSaleWithoutPayment", next)}
      />
    </SettingsCard>
  );
}

// How long a quote may hold floor stock (AppSettings.quoteHoldMaxDays, GAP-16).
export function QuoteHoldsForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <SettingsCard description="A quote can hold a floor piece for its customer until a day you choose, so nobody else sells it meanwhile. The day after, it goes back on sale. A quote holds only the lines you hold; a sale commits everything once it goes ahead. At 0 days, quotes hold nothing.">
      <Field
        id="quote-hold-max-days"
        label="Longest a quote may hold a piece (days)"
        className="max-w-xs"
      >
        <input
          id="quote-hold-max-days"
          type="number"
          min={0}
          max={QUOTE_HOLD_MAX_DAYS_LIMIT}
          step={1}
          value={Number(values.quoteHoldMaxDays ?? 0)}
          onChange={(e) => set("quoteHoldMaxDays", wholeNumber(e.target.value))}
          className={INPUT_CLASS}
        />
      </Field>
    </SettingsCard>
  );
}

// How far a till may be out (AppSettings.tillVariance*, lib/tillVariance.ts).
export function TillCountsForm({ values, set }: Readonly<AreaFormProps>) {
  const amount = (text: string): number => Number(text) || 0;
  return (
    <SettingsCard description="When a till is closed, its counted cash is compared with what it should hold. A difference either way over the first amount needs a note to close. Over the second, the register is blocked: no till opens on it until someone who may Adjust till counts clears it on the Till screen.">
      <FieldRow columns={2}>
        <Field id="till-note-over" label="A note is needed over ($)">
          <input
            id="till-note-over"
            type="number"
            min={0}
            max={TILL_VARIANCE_LIMIT_MAX}
            step={0.01}
            value={Number(values.tillVarianceNoteOver ?? 0)}
            onChange={(e) => set("tillVarianceNoteOver", amount(e.target.value))}
            className={INPUT_CLASS}
          />
        </Field>
        <Field id="till-block-over" label="The register is blocked over ($)">
          <input
            id="till-block-over"
            type="number"
            min={0}
            max={TILL_VARIANCE_LIMIT_MAX}
            step={0.01}
            value={Number(values.tillVarianceBlockOver ?? 0)}
            onChange={(e) => set("tillVarianceBlockOver", amount(e.target.value))}
            className={INPUT_CLASS}
          />
        </Field>
      </FieldRow>
    </SettingsCard>
  );
}

// Who may discount without a manager (AppSettings.discountLimitPercent, GAP-06).
export function DiscountsForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <SettingsCard
      description={
        <>
          Staff whose role has Apply discounts (
          <Link href="/app/admin/setup/roles" className={linkClass}>
            Roles
          </Link>
          ) may give any discount. Everyone else may take up to this much off a line&apos;s price on
          their own; above it, a manager approves at the register with their PIN. At 0%, every
          discount needs a manager. A price typed below retail, and a delivery fee below its
          zone&apos;s, count as discounts.
        </>
      }
    >
      <Field
        id="discount-limit"
        label="Discount staff may give without a manager (%)"
        className="max-w-xs"
      >
        <input
          id="discount-limit"
          type="number"
          min={0}
          max={100}
          step={1}
          value={Number(values.discountLimitPercent ?? 0)}
          onChange={(e) => set("discountLimitPercent", wholeNumber(e.target.value))}
          className={INPUT_CLASS}
        />
      </Field>
    </SettingsCard>
  );
}

const ROUNDING_EXAMPLE = 123.41;

// How the store prices (AppSettings.pricing, GAP-06, DECISIONS 58).
export function PricingForm({ values, set }: Readonly<AreaFormProps>) {
  const fmt = useMoneyFormatter();
  const pricing = values.pricing as PricingConfig;
  const update = (patch: Partial<PricingConfig>) => set("pricing", { ...pricing, ...patch });
  // The box keeps what is typed, so clearing it to type a new number isn't read as "none".
  const [typed, setTyped] = useState(
    pricing.defaultMarkup == null ? "" : String(pricing.defaultMarkup),
  );
  return (
    <>
      <SettingsCard
        title="Markup"
        description={
          <>
            A markup is what cost is multiplied by to give retail: 2.2 prices a $100 item at $220. A
            vendor can have one (Vendor Pricing, the vendor&apos;s pricing settings) and so can a
            category (Inventory, Categories); this one is used when neither does. With none at all,
            Holt shows cost and works out no retail price.
          </>
        }
      >
        <FieldRow>
          <Field id="store-markup" label="Store markup" hint="Empty for none.">
            <input
              id="store-markup"
              type="number"
              min={0.0001}
              step={0.01}
              value={typed}
              placeholder="e.g. 2.2"
              onChange={(e) => {
                setTyped(e.target.value);
                update({
                  defaultMarkup: e.target.value.trim() === "" ? null : Number(e.target.value),
                });
              }}
              className={INPUT_CLASS}
            />
          </Field>
          <Field id="markup-precedence" label="When a vendor and a category both have one">
            <select
              id="markup-precedence"
              value={pricing.markupPrecedence}
              onChange={(e) => {
                if (isMarkupPrecedence(e.target.value))
                  update({ markupPrecedence: e.target.value });
              }}
              className={INPUT_CLASS}
            >
              {MARKUP_PRECEDENCES.map((key) => (
                <option key={key} value={key}>
                  {MARKUP_PRECEDENCE_LABELS[key]}
                </option>
              ))}
            </select>
          </Field>
        </FieldRow>
      </SettingsCard>
      <SettingsCard
        title="Rounding"
        description="Applies to prices Holt works out, in an import or a mass price change. A price someone types is never rounded."
      >
        <Field
          id="retail-rounding"
          label="Round a worked-out retail price"
          hint={`${fmt(ROUNDING_EXAMPLE)} becomes ${fmt(roundRetail(ROUNDING_EXAMPLE, pricing.retailRounding))}.`}
          className="max-w-sm"
        >
          <select
            id="retail-rounding"
            value={pricing.retailRounding}
            onChange={(e) => {
              if (isRetailRounding(e.target.value)) update({ retailRounding: e.target.value });
            }}
            className={INPUT_CLASS}
          >
            {RETAIL_ROUNDINGS.map((key) => (
              <option key={key} value={key}>
                {RETAIL_ROUNDING_LABELS[key]}
              </option>
            ))}
          </select>
        </Field>
      </SettingsCard>
      <SettingsCard title="Trade customers">
        {/* Whether a trade tier applies to a sale price too (GAP-06 part C, DECISIONS 61). */}
        <Toggle
          id="trade-on-sale-items"
          label="Trade tiers apply to items on sale"
          description="A trade customer's tier takes its percent off an item's retail. When this is off, an item on sale sells at its sale price and the tier takes nothing more off. When it's on, the tier comes off the sale price too."
          checked={pricing.tradeDiscountOnSaleItems}
          onChange={(next) => update({ tradeDiscountOnSaleItems: next })}
        />
      </SettingsCard>
    </>
  );
}

// How a split sale is credited (AppSettings.defaultSplitPercent, GAP-07).
export function SplitSalesForm({ values, set }: Readonly<AreaFormProps>) {
  const percent = Number(values.defaultSplitPercent ?? 0);
  return (
    <SettingsCard
      description={
        <>
          A sale two people write is credited to both: the salesperson gets this share and the
          partner the rest, in every sales report and in commission. Staff whose role has Reassign
          salesperson (
          <Link href="/app/admin/setup/roles" className={linkClass}>
            Roles
          </Link>
          ) may choose another share on a sale. Changing this moves no sale already split.
        </>
      }
    >
      <Field
        id="default-split"
        label="Salesperson's share of a split sale (%)"
        hint={
          isSplitPercent(percent)
            ? `Split ${splitLabel(percent)}: the partner gets ${100 - percent}%.`
            : `${SPLIT_PERCENT_MIN} to ${SPLIT_PERCENT_MAX}.`
        }
        className="max-w-xs"
      >
        <input
          id="default-split"
          type="number"
          min={SPLIT_PERCENT_MIN}
          max={SPLIT_PERCENT_MAX}
          step={1}
          value={percent}
          onChange={(e) => set("defaultSplitPercent", wholeNumber(e.target.value))}
          className={INPUT_CLASS}
        />
      </Field>
    </SettingsCard>
  );
}

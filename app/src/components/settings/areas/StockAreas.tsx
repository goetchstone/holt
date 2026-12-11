"use client";

// /app/src/components/settings/areas/StockAreas.tsx
//
// The forms of the "Stock and purchasing" group of Settings: Low stock alert,
// Landed cost, Cost code on tags, EDI with vendors.

import Link from "next/link";
import { EdiIdentityFields } from "@/components/edi/EdiIdentityFields";
import {
  LANDED_COST_SPLITS,
  LANDED_COST_SPLIT_KEYS,
  isLandedCostSplit,
  type LandedCostSplit,
} from "@/lib/purchasing/landedCostShared";
import { DailySendSwitch, Field, INPUT_CLASS, SettingsCard } from "../SettingsFields";
import type { AreaFormProps } from "./types";

const linkClass = "font-medium text-brand-navy underline underline-offset-2";

// Who gets the daily list of what's below its reorder point (GAP-14,
// lib/purchasing/lowStockAlert.ts). Off until switched on; nothing goes out
// while it has no address.
export function LowStockForm({ values, set }: Readonly<AreaFormProps>) {
  const emails = typeof values.lowStockAlertEmails === "string" ? values.lowStockAlertEmails : "";
  return (
    <SettingsCard>
      <DailySendSwitch
        id="low-stock-alert"
        label="Send the low stock list"
        description={
          <>
            Once a day, an email listing what&apos;s below the level you keep at each store (set on
            each product, under Keep in stock). Nothing is sent on a day when nothing is low.{" "}
            <Link href="/app/purchasing/low-stock" className={linkClass}>
              Low Stock
            </Link>{" "}
            shows the same list any time.
          </>
        }
        hour={(values.lowStockAlertHour as number | null) ?? null}
        onChange={(hour) => set("lowStockAlertHour", hour)}
      >
        <Field
          id="low-stock-emails"
          label="Send it to"
          hint={
            emails.trim() === ""
              ? "Add at least one address: nothing goes out until it has one. Separate addresses with commas."
              : "Separate addresses with commas."
          }
        >
          <input
            id="low-stock-emails"
            value={emails}
            placeholder="buyer@yourstore.com"
            onChange={(e) => set("lowStockAlertEmails", e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
      </DailySendSwitch>
    </SettingsCard>
  );
}

// How a landed charge on a PO is spread across its lines unless the buyer picks
// another when entering it (AppSettings.landedCostSplit, GAP-02).
export function LandedCostForm({ values, set }: Readonly<AreaFormProps>) {
  const split = values.landedCostSplit as LandedCostSplit;
  return (
    <SettingsCard description="Freight, duty and crating on a purchase order are spread across its lines, and each product's landed cost is the average of what its receipts cost with them. It values stock and is the cost of a new sale; the catalog cost stays the vendor's price. A buyer can split one charge another way when entering it.">
      <Field
        id="landed-cost-split"
        label="Split charges across lines"
        hint={LANDED_COST_SPLITS[split]?.help}
        className="max-w-sm"
      >
        <select
          id="landed-cost-split"
          value={split}
          onChange={(e) => {
            if (isLandedCostSplit(e.target.value)) set("landedCostSplit", e.target.value);
          }}
          className={INPUT_CLASS}
        >
          {LANDED_COST_SPLIT_KEYS.map((key) => (
            <option key={key} value={key}>
              {LANDED_COST_SPLITS[key].label}
            </option>
          ))}
        </select>
      </Field>
    </SettingsCard>
  );
}

// The letters a tag's cost is coded in (AppSettings.costCipherKey, GAP-18). Anyone
// who knows them can read cost off a tag, so they're the store's to pick.
export function CostCodeForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <SettingsCard
      description={
        <>
          Ten different letters: the first stands for 1, the ninth for 9 and the tenth for 0. A tag
          design prints a product&apos;s whole-dollar cost in them with {"{{costCode}}"} (
          <Link href="/app/admin/setup/labels" className={linkClass}>
            Label templates
          </Link>
          ). Leave it empty and that field prints nothing.
        </>
      }
    >
      <Field id="cost-cipher-key" label="Letters" className="max-w-xs">
        <input
          id="cost-cipher-key"
          value={typeof values.costCipherKey === "string" ? values.costCipherKey : ""}
          maxLength={10}
          autoComplete="off"
          onChange={(e) => set("costCipherKey", e.target.value.toUpperCase())}
          className={`${INPUT_CLASS} font-mono uppercase tracking-[0.3em]`}
        />
      </Field>
    </SettingsCard>
  );
}

// The store's own EDI identity (AppSettings.ediQualifier and ediId,
// docs/domains/edi.md): how a vendor's system addresses this store. Both or
// neither; the server refuses half.
export function EdiForm({ values, set }: Readonly<AreaFormProps>) {
  const qualifier = typeof values.ediQualifier === "string" ? values.ediQualifier : "";
  const id = typeof values.ediId === "string" ? values.ediId : "";
  return (
    <SettingsCard
      description={
        <>
          A vendor that trades by EDI knows your store by an id, and you know them by theirs. Enter
          yours here as you gave it to them, and each vendor&apos;s on the vendor (
          <Link href="/app/inventory/vendors" className={linkClass}>
            Vendors
          </Link>
          ). A purchase order can then be written as an EDI file from its page, and the
          vendor&apos;s answer read back in. Leave both empty if you don&apos;t use EDI.
        </>
      }
    >
      <div className="max-w-xl">
        <EdiIdentityFields
          idPrefix="store-edi"
          value={qualifier || id ? { qualifier, id } : null}
          onChange={(identity) => {
            set("ediQualifier", identity?.qualifier || null);
            set("ediId", identity?.id || null);
          }}
        />
      </div>
    </SettingsCard>
  );
}

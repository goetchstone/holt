"use client";

// /app/src/components/settings/areas/CustomerAreas.tsx
//
// The forms of the "Customers" group of Settings: Morning email and follow-ups,
// Client info choices, Links sent to customers, Online booking.

import Link from "next/link";
import { DEFAULT_OUTREACH_LAPSED_MONTHS, DEFAULT_OUTREACH_QUIET_DAYS } from "@/lib/clientBook";
import { CLIENT_PROFILE_CHOICE_LABELS, type ClientProfileChoices } from "@/lib/clientProfile";
import {
  DEFAULT_PORTAL_TOKEN_TTL_HOURS,
  PORTAL_TOKEN_TTL_MAX_HOURS,
} from "@/lib/portalLinkLifetime";
import { DailySendSwitch, Field, FieldRow, INPUT_CLASS, SettingsCard } from "../SettingsFields";
import type { AreaFormProps } from "./types";

const linkClass = "font-medium text-brand-navy underline underline-offset-2";

/** A number box's text as a setting: empty is "not set". */
const numberOrNull = (text: string): number | null => (text === "" ? null : Number(text));

const shown = (value: unknown): string | number =>
  typeof value === "number" && Number.isFinite(value) ? value : "";

// The morning follow-up email and who it suggests (GAP-36, lib/followUpEmail.ts).
// Off until switched on. There are no suggestions until a store says what a big
// client is.
export function FollowUpsForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <>
      <SettingsCard title="Morning email">
        <DailySendSwitch
          id="follow-up-email"
          label="Send the morning email"
          description="Each salesperson gets one email a morning with their follow-ups due, quotes waiting and past clients worth a call. Nobody gets an empty one, and anyone can turn theirs off on My Clients."
          hour={(values.followUpEmailHour as number | null) ?? null}
          onChange={(hour) => set("followUpEmailHour", hour)}
        />
      </SettingsCard>
      <SettingsCard
        title="Who to suggest reaching out to"
        description="Big past clients who have gone quiet. There are no suggestions until you set a lifetime spend, since what counts as big is yours to say."
      >
        <FieldRow columns={3}>
          <Field id="outreach-spend" label="Has spent at least">
            <input
              id="outreach-spend"
              type="number"
              min={1}
              value={shown(values.outreachMinLifetimeSpend)}
              onChange={(e) => set("outreachMinLifetimeSpend", numberOrNull(e.target.value))}
              className={INPUT_CLASS}
            />
          </Field>
          <Field id="outreach-months" label="No order in (months)">
            <input
              id="outreach-months"
              type="number"
              min={1}
              max={120}
              placeholder={String(DEFAULT_OUTREACH_LAPSED_MONTHS)}
              value={shown(values.outreachLapsedMonths)}
              onChange={(e) => set("outreachLapsedMonths", numberOrNull(e.target.value))}
              className={INPUT_CLASS}
            />
          </Field>
          <Field id="outreach-days" label="No contact in (days)">
            <input
              id="outreach-days"
              type="number"
              min={1}
              max={3650}
              placeholder={String(DEFAULT_OUTREACH_QUIET_DAYS)}
              value={shown(values.outreachQuietDays)}
              onChange={(e) => set("outreachQuietDays", numberOrNull(e.target.value))}
              className={INPUT_CLASS}
            />
          </Field>
        </FieldRow>
      </SettingsCard>
    </>
  );
}

// The choices on a client's info form (AppSettings.clientProfileChoices, GAP-36).
// An answer already on a client stays when its choice goes.
export function ClientInfoForm({ values, set }: Readonly<AreaFormProps>) {
  const choices = values.clientProfileChoices as ClientProfileChoices;
  const keys = Object.keys(CLIENT_PROFILE_CHOICE_LABELS) as (keyof ClientProfileChoices)[];
  return (
    <SettingsCard description="What salespeople pick from on a client's info form and in the pipeline's filters. One choice per line. A client keeps an answer you take off the list.">
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {keys.map((key) => (
          <Field key={key} id={`profile-choice-${key}`} label={CLIENT_PROFILE_CHOICE_LABELS[key]}>
            <textarea
              id={`profile-choice-${key}`}
              rows={6}
              value={choices[key].join("\n")}
              onChange={(e) =>
                set("clientProfileChoices", { ...choices, [key]: e.target.value.split("\n") })
              }
              className={INPUT_CLASS}
            />
          </Field>
        ))}
      </div>
    </SettingsCard>
  );
}

// How long a link to an order works once sent (AppSettings.portalTokenTtlHours,
// lib/portalLinkLifetime.ts). Such a link can't be cancelled, so it may be made
// shorter than a week but never longer.
export function CustomerLinksForm({ values, set }: Readonly<AreaFormProps>) {
  return (
    <SettingsCard description="An order's page has Generate Portal Link, which makes a link a customer opens to see the order and pay it, with no account. Once sent, a link can't be taken back, so it stops working after this long.">
      <Field
        id="portal-link-hours"
        label="A link works for (hours)"
        hint={`Leave empty for ${DEFAULT_PORTAL_TOKEN_TTL_HOURS} hours. At most ${PORTAL_TOKEN_TTL_MAX_HOURS} hours, a week.`}
        className="max-w-xs"
      >
        <input
          id="portal-link-hours"
          type="number"
          min={1}
          max={PORTAL_TOKEN_TTL_MAX_HOURS}
          step={1}
          placeholder={String(DEFAULT_PORTAL_TOKEN_TTL_HOURS)}
          value={shown(values.portalTokenTtlHours)}
          onChange={(e) => set("portalTokenTtlHours", numberOrNull(e.target.value))}
          className={INPUT_CLASS}
        />
      </Field>
    </SettingsCard>
  );
}

const BOOKING_FIELDS: { key: string; label: string; min: number; max: number }[] = [
  { key: "windowDays", label: "Customers can book up to (days ahead)", min: 1, max: 90 },
  { key: "slotMinutes", label: "Each slot is (minutes)", min: 5, max: 240 },
  { key: "startHour", label: "First slot at (hour, 0–23)", min: 0, max: 23 },
  { key: "endHour", label: "Last slot ends by (hour, 1–24)", min: 1, max: 24 },
];

export function OnlineBookingForm({ values, set }: Readonly<AreaFormProps>) {
  const config = (values.bookingConfig ?? {}) as Record<string, number>;
  return (
    <SettingsCard
      title="Hours when there are no booking types"
      description={
        <>
          Each kind of booking (a design consultation, an in-home measure, a fitting) is a service
          in{" "}
          <Link href="/app/admin/scheduling" className={linkClass}>
            Scheduling
          </Link>
          , with its own length and weekly hours; customers pick one, then a time. Until you set up
          a service, your booking page offers the hours below every day.
        </>
      }
    >
      <FieldRow>
        {BOOKING_FIELDS.map((f) => (
          <Field key={f.key} id={`booking-${f.key}`} label={f.label}>
            <input
              id={`booking-${f.key}`}
              type="number"
              min={f.min}
              max={f.max}
              value={shown(config[f.key])}
              onChange={(e) => set("bookingConfig", { ...config, [f.key]: Number(e.target.value) })}
              className={INPUT_CLASS}
            />
          </Field>
        ))}
      </FieldRow>
    </SettingsCard>
  );
}

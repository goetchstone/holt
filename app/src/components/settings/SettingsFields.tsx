"use client";

// /app/src/components/settings/SettingsFields.tsx
//
// The building blocks of a Settings page (app/admin/settings): a card that
// groups a few related fields, a labelled field, the inputs, and an on/off
// switch. One look for every area, so a page is only its fields.

import { useRef, type ReactNode } from "react";
import clsx from "clsx";

export const INPUT_CLASS =
  "w-full rounded-md border border-border bg-white px-3 py-2 text-sm text-brand-black shadow-sm " +
  "placeholder:text-brand-gray/70 focus:border-brand-navy focus:outline-none focus:ring-2 " +
  "focus:ring-brand-navy/15 disabled:cursor-not-allowed disabled:bg-brand-stripe disabled:text-brand-gray";

/** A titled group of related fields. */
export function SettingsCard({
  title,
  description,
  children,
}: Readonly<{ title?: string; description?: ReactNode; children: ReactNode }>) {
  return (
    <section className="rounded-xl border border-border/70 bg-card shadow-sm">
      {title || description ? (
        <header className="border-b border-border/50 px-5 py-4 sm:px-6">
          {title ? <h2 className="text-base font-semibold text-brand-navy">{title}</h2> : null}
          {description ? (
            <div className="mt-1 max-w-prose text-sm leading-relaxed text-brand-gray">
              {description}
            </div>
          ) : null}
        </header>
      ) : null}
      <div className="space-y-5 px-5 py-5 sm:px-6">{children}</div>
    </section>
  );
}

/** A label, the control, and a line of help under it. */
export function Field({
  id,
  label,
  hint,
  className,
  children,
}: Readonly<{
  id: string;
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}>) {
  return (
    <div className={clsx("min-w-0", className)}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-brand-black">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-xs leading-relaxed text-brand-gray">{hint}</p> : null}
    </div>
  );
}

/** Fields side by side on a wide screen, one under another on a narrow one. */
export function FieldRow({
  children,
  columns = 2,
}: Readonly<{ children: ReactNode; columns?: 2 | 3 | 4 }>) {
  return (
    <div
      className={clsx("grid grid-cols-1 gap-5", {
        "sm:grid-cols-2": columns === 2,
        "sm:grid-cols-3": columns === 3,
        "sm:grid-cols-2 lg:grid-cols-4": columns === 4,
      })}
    >
      {children}
    </div>
  );
}

/**
 * An on/off setting: what it does in words, and a switch. The whole row toggles it,
 * and a screen reader hears it as a switch with its label.
 */
export function Toggle({
  id,
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: Readonly<{
  id: string;
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}>) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-sm font-medium text-brand-black">
          {label}
        </label>
        {description ? (
          <p className="mt-1 max-w-prose text-sm leading-relaxed text-brand-gray">{description}</p>
        ) : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          "relative mt-0.5 inline-flex h-6 w-11 flex-none items-center rounded-full transition-colors",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy/30 focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "bg-brand-navy" : "bg-brand-accent-gray/60",
        )}
      >
        <span
          aria-hidden="true"
          className={clsx(
            "inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-0.5",
          )}
        />
      </button>
    </div>
  );
}

/** The hours of a store's day, 12 AM to 11 PM, as a picker shows them. */
export function hourLabel(hour: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, 0, 1, hour)),
  );
}

/** A picker of an hour of the day; with `noneLabel`, a first choice for none. */
export function HourSelect({
  id,
  value,
  onChange,
  noneLabel,
}: Readonly<{
  id: string;
  value: number | null;
  onChange: (hour: number | null) => void;
  noneLabel?: string;
}>) {
  return (
    <select
      id={id}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      className={INPUT_CLASS}
    >
      {noneLabel === undefined ? null : <option value="">{noneLabel}</option>}
      {Array.from({ length: 24 }, (_, h) => (
        <option key={h} value={h}>
          {hourLabel(h)}
        </option>
      ))}
    </select>
  );
}

/** The hour a daily email first goes out when someone switches it on; they pick another before saving. */
const FIRST_SEND_HOUR = 8;

/**
 * A daily email's on/off switch and, while it is on, the hour it goes out and
 * any fields of its own (`children`). Off is a null hour: the sender and the
 * Automations screen both read no hour as off, so the switch keeps that one
 * fact rather than a flag beside it. Switching back on in the same visit
 * returns the hour it had.
 */
export function DailySendSwitch({
  id,
  label,
  description,
  hour,
  onChange,
  children,
}: Readonly<{
  id: string;
  label: string;
  description?: ReactNode;
  hour: number | null;
  onChange: (hour: number | null) => void;
  children?: ReactNode;
}>) {
  const lastHour = useRef(hour ?? FIRST_SEND_HOUR);
  return (
    <>
      <Toggle
        id={id}
        label={label}
        description={description}
        checked={hour !== null}
        onChange={(on) => onChange(on ? lastHour.current : null)}
      />
      {hour === null ? null : (
        <>
          {children}
          <Field id={`${id}-hour`} label="Send it at" className="max-w-xs">
            <HourSelect
              id={`${id}-hour`}
              value={hour}
              onChange={(next) => {
                if (next !== null) lastHour.current = next;
                onChange(next);
              }}
            />
          </Field>
        </>
      )}
    </>
  );
}

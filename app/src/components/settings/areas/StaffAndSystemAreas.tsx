"use client";

// /app/src/components/settings/areas/StaffAndSystemAreas.tsx
//
// The forms of the "Staff" and "System" groups of Settings: Automatic sign-out,
// and Modules. (Integrations and Configuration are screens of their own, in
// app/admin/settings.)

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
  IDLE_LOGOFF_DEFAULT_MINUTES,
  IDLE_LOGOFF_MAX_MINUTES,
  IDLE_LOGOFF_MIN_MINUTES,
  IDLE_LOGOFF_OFF,
} from "@/lib/auth/idleLogoff";
import { getModulesForSettingsIndex, getToggleableModules } from "@/lib/modules";
import { Field, INPUT_CLASS, SettingsCard, Toggle } from "../SettingsFields";
import type { AreaFormProps } from "./types";

// How long staff may sit idle before their session ends
// (AppSettings.idleLogoffMinutes, GAP-27). Off is 0. The minutes are kept as
// typed, so clearing the box to type a new number never reads as "off": a box
// left empty or at 0 while sign-out is on goes up as NaN, and the server says
// what it needs.
export function SignOutForm({ values, set }: Readonly<AreaFormProps>) {
  const minutes = Number(values.idleLogoffMinutes);
  const on = minutes !== IDLE_LOGOFF_OFF;
  const [typed, setTyped] = useState(
    String(on && Number.isFinite(minutes) ? minutes : IDLE_LOGOFF_DEFAULT_MINUTES),
  );
  const minutesFrom = (text: string): number => {
    const n = Number(text);
    return text.trim() === "" || n === IDLE_LOGOFF_OFF ? Number.NaN : n;
  };
  return (
    <SettingsCard>
      <Toggle
        id="idle-logoff-on"
        label="Sign staff out when they're idle"
        description="After this long with no typing, tapping or mouse movement, staff are signed out and sign in again to carry on; a minute before, the screen asks whether they're still there. It stops the next person at a register or desk acting as whoever walked away. A screen refreshing itself, like the home page or the Up Board, doesn't count as activity."
        checked={on}
        onChange={(next) => set("idleLogoffMinutes", next ? minutesFrom(typed) : IDLE_LOGOFF_OFF)}
      />
      <Field
        id="idle-logoff-minutes"
        label="Minutes without activity"
        hint={`${IDLE_LOGOFF_MIN_MINUTES} to ${IDLE_LOGOFF_MAX_MINUTES}.`}
        className="max-w-xs"
      >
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
            set("idleLogoffMinutes", minutesFrom(e.target.value));
          }}
          className={INPUT_CLASS}
        />
      </Field>
    </SettingsCard>
  );
}

// Which parts of Holt are on (AppSettings.features, lib/modules). Core modules
// always show, on or off; an add-on shows once it is on (getToggleableModules).
// A module that is on and has pages or settings of its own links to them.
export function ModulesForm({ values, set, settings }: Readonly<AreaFormProps>) {
  const features = (values.features ?? {}) as Record<string, boolean>;
  const toggleable = getToggleableModules(features);
  // Links follow what is saved, not what is ticked: a page of a module that is
  // only ticked on doesn't open until the change is saved.
  const withPages = getModulesForSettingsIndex(settings.features ?? {});
  return (
    <>
      <SettingsCard description="A module that is off has no menu entry and its screens don't open. Nothing in it is deleted: turning it back on brings it all back.">
        <div className="divide-y divide-border/50">
          {toggleable.map((m) => (
            <div key={m.key} className="py-4 first:pt-0 last:pb-0">
              <Toggle
                id={`feature-${m.key}`}
                label={m.name}
                description={m.description}
                checked={features[m.key] ?? false}
                onChange={(next) => set("features", { ...features, [m.key]: next })}
              />
            </div>
          ))}
        </div>
      </SettingsCard>
      {withPages.length > 0 ? (
        <SettingsCard
          title="Module pages"
          description="Modules that are on and have pages or settings of their own."
        >
          <ul className="divide-y divide-border/50">
            {withPages.map((m) => (
              <li key={m.key}>
                <Link
                  href={`/app/admin/settings/modules/${m.key}`}
                  className="group flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-brand-black group-hover:text-brand-navy">
                      {m.name}
                    </span>
                    <span className="block text-sm text-brand-gray">{m.description}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 flex-none text-brand-gray" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </SettingsCard>
      ) : null}
    </>
  );
}

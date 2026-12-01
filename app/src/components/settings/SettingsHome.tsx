"use client";

// /app/src/components/settings/SettingsHome.tsx
//
// Admin › Settings: every area, grouped, each with what it decides
// (lib/settings/settingsAreas.ts). An address from the old single page with a
// section's anchor (/app/admin/settings#follow-ups) is sent on to that
// section's own page.

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import {
  SETTINGS_GROUPS,
  areaForOldAnchor,
  areasOf,
  settingsHref,
} from "@/lib/settings/settingsAreas";

export function SettingsHome() {
  const router = useRouter();

  useEffect(() => {
    const moved = areaForOldAnchor(globalThis.location?.hash ?? "");
    if (moved) router.replace(moved);
  }, [router]);

  return (
    <div className="max-w-4xl pb-10">
      <header className="mb-8">
        <h1 className="font-serif text-2xl font-semibold text-brand-navy">Settings</h1>
        <p className="mt-1 max-w-prose text-sm text-brand-gray">
          How Holt works for your business, one area at a time. Each area saves on its own.
        </p>
      </header>
      <div className="space-y-8">
        {SETTINGS_GROUPS.map((group) => (
          <section key={group.key} aria-labelledby={`settings-group-${group.key}`}>
            <h2
              id={`settings-group-${group.key}`}
              className="mb-3 text-xs font-semibold uppercase tracking-wider text-brand-gray"
            >
              {group.title}
            </h2>
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {areasOf(group.key).map((area) => (
                <li key={area.slug}>
                  <Link
                    href={settingsHref(area.slug)}
                    className="group flex h-full items-start justify-between gap-4 rounded-xl border border-border/70 bg-card px-4 py-3.5 shadow-sm transition hover:border-brand-navy/40 hover:shadow-md"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-brand-navy">
                        {area.title}
                      </span>
                      <span className="mt-0.5 block text-sm leading-relaxed text-brand-gray">
                        {area.summary}
                      </span>
                    </span>
                    <ChevronRight
                      className="mt-0.5 h-4 w-4 flex-none text-brand-gray transition group-hover:translate-x-0.5 group-hover:text-brand-navy"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <p className="text-sm text-brand-gray">
          Stores, registers, payment types, tax districts, roles, printers and the rest of what a
          store is made of are set up in{" "}
          <Link
            href="/app/admin/setup"
            className="font-medium text-brand-navy underline underline-offset-2"
          >
            Setup
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

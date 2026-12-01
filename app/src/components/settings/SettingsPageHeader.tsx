// /app/src/components/settings/SettingsPageHeader.tsx
//
// The top of every Settings page: which group it is in, its title, what it
// decides, and on a narrow screen (where the settings menu is hidden) the way
// back to the list of every area.

import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { SETTINGS_GROUPS, SETTINGS_ROOT, settingsArea } from "@/lib/settings/settingsAreas";

export function SettingsPageHeader({
  title,
  summary,
  eyebrow,
  back = { href: SETTINGS_ROOT, label: "All settings", always: false },
}: Readonly<{
  title: string;
  summary?: ReactNode;
  /** The small line above the title: the group, or the page this one belongs to. */
  eyebrow?: string;
  /** The way back. Shown on a narrow screen only, unless `always`. */
  back?: { href: string; label: string; always?: boolean };
}>) {
  return (
    <header className="mb-6">
      <Link
        href={back.href}
        className={`mb-3 inline-flex items-center gap-1 text-sm text-brand-gray hover:text-brand-navy ${
          back.always ? "" : "lg:hidden"
        }`}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        {back.label}
      </Link>
      {eyebrow ? (
        <p className="text-xs font-semibold uppercase tracking-wider text-brand-gray">{eyebrow}</p>
      ) : null}
      <h1 className="mt-1 font-serif text-2xl font-semibold text-brand-navy">{title}</h1>
      {summary ? <div className="mt-1 max-w-prose text-sm text-brand-gray">{summary}</div> : null}
    </header>
  );
}

/** The header of a settings area, from its entry in lib/settings/settingsAreas.ts. */
export function SettingsAreaHeader({
  slug,
  summary,
}: Readonly<{ slug: string; summary?: ReactNode }>) {
  const area = settingsArea(slug);
  if (!area) return null;
  const group = SETTINGS_GROUPS.find((g) => g.key === area.group);
  return (
    <SettingsPageHeader
      title={area.title}
      eyebrow={group?.title}
      summary={summary ?? area.summary}
    />
  );
}

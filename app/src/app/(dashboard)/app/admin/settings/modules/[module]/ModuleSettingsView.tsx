"use client";

// /app/src/app/(dashboard)/app/admin/settings/modules/[module]/ModuleSettingsView.tsx
//
// Generic renderer for a module's manifest entry (lib/modules/types.ts
// ModuleDef). Two sections, each optional:
//
//   - `nav`      -- link cards out to the module's own pages.
//   - `settings.fields` -- declarative field list, same spirit as
//     lib/integrationCatalog.ts INTEGRATION_PROVIDERS. Rendered read-only
//     for now: no shipped module has fields yet (dmarcTools -- the first
//     real module -- only has `nav`), so there's no AppSettings column to
//     persist them to. Wiring a save path is future work for whichever
//     module needs it first; see docs/domains/modules.md.
//
// A module reaches this component only when isModuleSettingsRoutable()
// already confirmed it's enabled and has at least one of the two sections
// (see ../[module]/page.tsx), so the "nothing to show" fallback below is a
// belt-and-suspenders case, not something a user should ever hit.

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { ModuleDef } from "@/lib/modules";
import { SettingsPageHeader } from "@/components/settings/SettingsPageHeader";

export function ModuleSettingsView({ module: mod }: Readonly<{ module: ModuleDef }>) {
  const hasNav = (mod.nav?.length ?? 0) > 0;
  const hasFields = (mod.settings?.fields?.length ?? 0) > 0;

  return (
    <div className="max-w-2xl space-y-8 pb-16">
      <div>
        <SettingsPageHeader
          title={mod.name}
          eyebrow={`Modules · ${mod.category}`}
          summary={mod.description}
          back={{ href: "/app/admin/settings/modules", label: "Modules", always: true }}
        />
        {mod.docs && (
          <p className="mt-2 text-xs text-brand-gray">
            Runbook: <code className="text-brand-black">{mod.docs}</code>
          </p>
        )}
      </div>

      {hasNav && (
        <section className="space-y-3">
          <h2 className="font-serif text-lg text-brand-blue">Pages</h2>
          <div className="space-y-2">
            {mod.nav!.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="flex items-center justify-between rounded-md border border-brand-accent-gray p-3 text-sm text-brand-black transition hover:border-brand-blue"
              >
                <span>
                  <span className="block font-medium">{item.label}</span>
                  <span className="block text-xs text-brand-gray">{item.href}</span>
                </span>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-brand-gray" />
              </Link>
            ))}
          </div>
        </section>
      )}

      {hasFields && (
        <section className="space-y-3">
          <h2 className="font-serif text-lg text-brand-blue">Settings</h2>
          <p className="text-xs text-brand-gray">
            Declared in the manifest, not yet wired to a save endpoint -- no module ships
            configurable fields today. See docs/domains/modules.md.
          </p>
          <dl className="space-y-2">
            {mod.settings!.fields!.map((f) => (
              <div key={f.key} className="rounded-md border border-brand-accent-gray p-3">
                <dt className="text-sm font-medium text-brand-black">{f.label}</dt>
                <dd className="text-xs text-brand-gray">
                  {f.key} ({f.type ?? "text"})
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {!hasNav && !hasFields && (
        <p className="text-sm text-brand-gray">This module has no configurable settings.</p>
      )}
    </div>
  );
}

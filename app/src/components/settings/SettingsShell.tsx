"use client";

// /app/src/components/settings/SettingsShell.tsx
//
// The frame of every Settings page: the settings menu down the left on a wide
// screen, the page beside it. The menu is lib/settings/settingsAreas.ts, grouped.
//
// A page with unsaved changes says so here (useUnsavedSettings). Then any link
// that would open another page in this tab asks first: the settings menu, a
// link inside a form, the app's own menu (lib/settings/leavingLink.ts says which
// clicks). Closing or reloading the tab asks the browser's way, unless the page
// is being signed out (lib/auth/endSession.ts).

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import clsx from "clsx";
import Modal from "@/components/ui/Modal";
import { isEndingSession } from "@/lib/auth/endSession";
import { pageLeftFor } from "@/lib/settings/leavingLink";
import {
  SETTINGS_GROUPS,
  SETTINGS_ROOT,
  areasOf,
  settingsHref,
  type SettingsArea,
} from "@/lib/settings/settingsAreas";

interface UnsavedState {
  /** The page has changes not saved yet. */
  unsaved: boolean;
  setUnsaved: (unsaved: boolean) => void;
}

const UnsavedContext = createContext<UnsavedState>({
  unsaved: false,
  setUnsaved: () => undefined,
});

/** For a Settings page: report unsaved changes, so leaving asks first. */
export function useUnsavedSettings(): UnsavedState {
  return useContext(UnsavedContext);
}

function isActive(pathname: string, area: SettingsArea): boolean {
  const href = settingsHref(area.slug);
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SettingsMenu({ pathname }: Readonly<{ pathname: string }>) {
  return (
    <nav aria-label="Settings" className="space-y-4">
      <Link
        href={SETTINGS_ROOT}
        className={clsx(
          "block rounded-md px-3 py-1.5 text-sm font-semibold transition-colors",
          pathname === SETTINGS_ROOT
            ? "bg-white text-brand-navy shadow-sm ring-1 ring-border/60"
            : "text-brand-navy hover:bg-white/70",
        )}
      >
        All settings
      </Link>
      {SETTINGS_GROUPS.map((group) => (
        <div key={group.key}>
          <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-brand-gray">
            {group.title}
          </p>
          <ul>
            {areasOf(group.key).map((area) => {
              const href = settingsHref(area.slug);
              const active = isActive(pathname, area);
              return (
                <li key={area.slug}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={clsx(
                      "block rounded-md px-3 py-1 text-sm leading-6 transition-colors",
                      active
                        ? "bg-white font-medium text-brand-navy shadow-sm ring-1 ring-border/60"
                        : "text-brand-black/80 hover:bg-white/70 hover:text-brand-navy",
                    )}
                  >
                    {area.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function SettingsShell({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname() ?? SETTINGS_ROOT;
  const router = useRouter();
  const [unsaved, setUnsaved] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  // Closing the tab or reloading with changes not saved. A sign-out goes
  // through: an automatic one must not leave this page on an unattended screen.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (isEndingSession()) return;
      event.preventDefault();
    };
    globalThis.addEventListener("beforeunload", warn);
    return () => globalThis.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Any link that would open another page in this tab, caught before the link's
  // own handler, so it neither navigates nor scrolls until the person answers.
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = pageLeftFor(
        event,
        { href: anchor.href, target: anchor.target, download: anchor.hasAttribute("download") },
        globalThis.location.href,
      );
      if (href == null) return;
      event.preventDefault();
      event.stopPropagation();
      setPending(href);
    };
    document.addEventListener("click", ask, true);
    return () => document.removeEventListener("click", ask, true);
  }, [unsaved]);

  const state = useMemo(() => ({ unsaved, setUnsaved }), [unsaved]);

  return (
    <UnsavedContext.Provider value={state}>
      <div className="lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-10">
        <aside className="hidden lg:block">
          <div className="sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto pb-4 pr-1">
            <SettingsMenu pathname={pathname} />
          </div>
        </aside>
        <div className="min-w-0">{children}</div>
      </div>
      {pending ? (
        <Modal
          title="Leave without saving?"
          onClose={() => setPending(null)}
          onSave={() => {
            const href = pending;
            setPending(null);
            setUnsaved(false);
            router.push(href);
          }}
          saveLabel="Leave without saving"
          closeLabel="Keep editing"
        >
          <p className="text-sm text-brand-gray">
            The changes on this page haven&apos;t been saved. If you leave now, they&apos;ll be
            lost.
          </p>
        </Modal>
      ) : null}
    </UnsavedContext.Provider>
  );
}

// /app/src/lib/settings/leavingLink.ts
//
// Whether a click on a link leaves a Settings page that has unsaved changes,
// and so has to ask first (components/settings/SettingsShell.tsx). Every link on
// the page counts the same: the settings menu, a link inside a form, the app's
// own menu. A guard on the settings menu alone let the others lose the changes
// without a word (CLAUDE.md principle 3).
//
// A click the browser sends somewhere else is not this question: a new tab or
// a download leaves the page as it is, and another site unloads it, where the
// browser's own "Leave site?" asks.

/** The parts of a click that decide where it goes. */
export interface LinkClick {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/** The parts of the clicked link that decide where it goes. */
export interface ClickedLink {
  /** The address as the browser resolved it (an anchor's `href` property). */
  href: string;
  /** The link's `target`; empty when it has none. */
  target: string;
  /** The link downloads rather than opens. */
  download: boolean;
}

/**
 * The address in this app the click would open in place of this page, or null
 * when the click doesn't leave it (another tab, a download, another site, or a
 * place on the same page).
 */
export function pageLeftFor(click: LinkClick, link: ClickedLink, here: string): string | null {
  if (click.defaultPrevented || click.button !== 0) return null;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if ((link.target !== "" && link.target !== "_self") || link.download) return null;
  const from = new URL(here);
  const to = new URL(link.href, from);
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}

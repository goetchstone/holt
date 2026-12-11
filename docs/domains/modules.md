# Module manifest

Single source of truth (CLAUDE.md rules 6/37) for every optional / tiered
module Holt ships: what it's called, whether it's on by default, whether it's
niche enough to hide from most deployments, what its own settings/nav/docs
are. Lives at `src/lib/modules/`.

## Why this exists

Before this, "a module" was three unrelated things that happened to share a
string key:

1. `lib/featureCatalog.ts` — `FEATURES`: key/name/description/defaultEnabled.
   Drove the Settings → Modules toggle grid and `isFeatureEnabled()`, called
   from ~25 files to gate routes (404 when off).
2. Hand-written `notFound()` / `res.status(404)` / `TRPCError` guards at each
   gated route, each re-deriving "is this module on" from `getAppSettings()` +
   `isFeatureEnabled()`.
3. Hand-added nav entries and a runbook, written separately and easy to skip.

Adding a module meant touching the catalog, gating each route by hand,
hand-adding nav, and writing a runbook — four uncoordinated edits, and nothing
enforced that a new module did all four. `lib/modules/registry.ts` collapses
those into one declaration per module; the rest of this doc is how to read it
and how to add to it.

## The shape (`src/lib/modules/types.ts`)

```ts
export type Role =
  | "SUPER_ADMIN" | "ADMIN" | "MANAGER" | "DESIGNER"
  | "REGISTER" | "WAREHOUSE" | "INSTALLER" | "MARKETING";

export type ModuleCategory = "core" | "addon";

export interface SettingField {
  key: string;
  label: string;
  type?: "text" | "number" | "boolean" | "color"; // default "text"
  placeholder?: string;
  min?: number;
  max?: number;
}

export interface ModuleSettingsDef {
  path: string;              // route segment under /admin/settings/modules/[module]
  fields?: SettingField[];   // declarative -> renders generically
  custom?: boolean;          // escape hatch; NOT the default path (none use it)
}

export interface ModuleNavItem {
  label: string;
  href: string;
  roles?: Role[];             // omitted = public / no role restriction
}

export interface ModuleDef {
  key: string;                // SAME string as the pre-manifest feature-flag
                               // key. Never rename -- stored verbatim in
                               // AppSettings.features.
  name: string;
  description: string;
  defaultEnabled: boolean;
  category: ModuleCategory;
  settings?: ModuleSettingsDef;
  nav?: ModuleNavItem[];
  integrations?: string[];    // ids from lib/integrationCatalog.ts
  docs?: string;               // e.g. "docs/domains/dmarc-tools.md"
}
```

`MODULES: ModuleDef[]` (`src/lib/modules/registry.ts`) is the list itself —
one entry per module, `core` for the pre-existing 19, `addon` for `dmarcTools`
(see [Categories](#categories-core-vs-addon) below).

## Backwards compatibility

`lib/featureCatalog.ts` is now a thin shim: `FEATURES` is **derived** from
`MODULES` (`MODULES.map(({key, name, description, defaultEnabled}) => ...)`),
and `isFeatureEnabled()` / `isValidFeatureKey()` are unchanged. Every one of
the ~25 existing call sites (`grep -rn isFeatureEnabled src/`) keeps working
with zero edits — same signature, same resolution (explicit `AppSettings`
value wins, else the catalog default), same behavior. `__tests__/moduleManifest.test.ts`
pins this: it hardcodes the pre-refactor `(key, defaultEnabled)` list (copied
from the old `featureCatalog.ts`, not derived from `MODULES` — that would just
test the derivation against its own source) and asserts `FEATURES` still
matches it exactly, in order. A future edit that renames a key or flips a
default fails that test.

**Do not add fields to `FeatureDef` or hand-edit `FEATURES`.** Add to
`ModuleDef` / `MODULES` instead; the shim carries the four original fields
through automatically.

## The shared gate: `requireModule` / `isModuleEnabled`

`src/lib/modules/requireModule.ts` replaces the copy-pasted
`getAppSettings()` + `isFeatureEnabled()` pair that used to precede every
`notFound()` / `res.status(404)` / `TRPCError` gate (CLAUDE.md rule 42: one
shared guard on every path that needs it).

```ts
// App Router server-component pages: 404s (never returns) when off.
await requireModule("dmarcTools");

// Everywhere else (Pages Router API routes, tRPC procedures, other libs)
// that needs to shape its own response:
if (!(await isModuleEnabled("dmarcTools"))) {
  return res.status(404).json({ error: "Not found" });
}
```

Applied to every matching gate in this refactor: both DMARC pages, the DMARC
API route, the helpdesk/support pages, legacy-archive, the client portal, the
billing invoice pages, the billing/client-portal/legacy-archive tRPC
routers, the comments and legacy-POS-import API routes, and the generic
`feature` option on `requirePage()`. `lib/billing/billingReadiness.ts`
is the one deliberate holdout — it takes an explicit `orgId` for multi-org
readiness checks, and `isModuleEnabled()` always resolves the default org, so
it keeps its own `getAppSettings(orgId)` call.

## Categories: core vs. addon

- **`core`** — general business functions (warehousing, purchasing, billing,
  …). Always visible in the Settings → Modules toggle grid, on or off. This
  is every module that existed before this refactor; their visibility is
  unchanged.
- **`addon`** — niche / single-tenant. Hidden from the toggle grid **unless
  already enabled**, so a deployment that was never meant to have it can't
  discover and flip it on from the UI. `dmarcTools` is the one addon today:
  single-tenant lead-gen tooling, turned on by a deployment's own seed or
  preset, not the Settings UI. A furniture retailer's toggle grid never shows it.

`getToggleableModules(features)` (`lib/modules/index.ts`) implements the
rule: `category === "core" || isModuleOn(features, key)`.

## Settings routes

Admin › Settings is a set of **areas**, each a page with its own Save, reached
from one menu down the left. Until 2026-12-01 it was one long page with one Save
for everything; owner: "a jumble ... we need to tighten it all up and ensure it
is logical", and "I can't even set the thing up the way it is".

`lib/settings/settingsAreas.ts` is the one list of them (rule 37): each area's
address, title, one-line summary, group (Your business, Sales, Customers, Stock
and purchasing, Staff, System), the keys of `PUT /api/admin/settings` its Save
sends (`fields`), keys a button of its own sends (`actions`: Currency and time
zone's "Confirm currency and time zone" sends `setupConfirmed`), and the module
it only matters with. The menu (`components/settings/SettingsShell.tsx`), the
home page's cards, the `[area]` route and the coverage test all read it.

- **`/admin/settings`** — every area as a card, by group (`SettingsHome.tsx`).
  An address from the old page's anchors (`#follow-ups`, `#low-stock-alert`,
  `#localization` and the rest of `OLD_SECTION_ANCHORS`) is sent on to the area
  that section became.
- **`/admin/settings/[area]`** — each area edited on the shared page
  (`SettingsAreaView.tsx`, with a form per area in `components/settings/areas/`).
  It loads the settings and shows the area's form; a save bar appears only while
  something differs from what was loaded (`changedFields` in
  `lib/settings/areaValues.ts`). Save sends that area's keys and nothing else,
  with the version it loaded (`saveBody`), so saving one area never writes
  another's, and a save made over a newer one is refused (409, the route's
  `settingsVersion` check) with the route's message. Leaving with unsaved
  changes asks first (`SettingsShell.tsx`): any link that would open another
  page in this tab, whether in the settings menu, inside a form or in the app's
  own menu (one click listener; `lib/settings/leavingLink.ts` decides which
  clicks, unit-tested in `__tests__/leavingLink.test.ts`), and closing or
  reloading the tab, unless a sign-out is under way (`isEndingSession`,
  `docs/domains/staff-auth.md`). A button that navigates in code, and the
  browser's Back, don't ask. Checked in a headless browser on 2026-12-01: the
  app's menu, the settings menu and a form's link each asked, "Keep editing"
  kept the change, and closing the tab raised the browser's prompt.
  An area that only matters with a module (Online booking, Low stock alert,
  Landed cost, EDI with vendors) says when that module is off and
  links to Modules. A slug that isn't an area but is an enabled module with a
  page is redirected to `/admin/settings/modules/<key>`, that page's address
  before 2026-12-01; anything else 404s.
  A daily email is a switch with its hour (`DailySendSwitch`,
  `components/settings/SettingsFields.tsx`): the morning email and the low stock
  list. Off is a null hour, the one fact the senders (`lib/followUpEmail.ts`,
  `lib/purchasing/lowStockAlert.ts`) and the Automations screen
  (`lib/automations/screen.ts`) read, so no flag sits beside it to disagree.
  Switching it on picks 8 AM, or the hour it had earlier in the same visit. The
  low stock list also needs an address, and says so while it has none.
- **`/admin/settings/modules`** — the Modules area: the on/off switches
  (`getToggleableModules`) and, from the **saved** switches, links to the pages
  of modules that have one (`getModulesForSettingsIndex`), so a module switched
  on but not yet saved shows no link to a page that would 404. Disabled modules
  never get a link. That is the nav-level expression of the rule the module
  page enforces at the route level.
- **`/admin/settings/modules/[module]`** — one module's page, rendered
  generically from its `ModuleDef` (`ModuleSettingsView.tsx`): a "Pages" section
  from `nav`, a "Settings" section from `settings.fields` (see
  [the fields path](#the-fields-path-not-yet-load-bearing) below), a `docs`
  pointer. 404s (`isModuleSettingsRoutable()`) for an unknown key, a disabled
  module, or a module with neither `settings` nor `nav`, the same rule Modules
  uses to decide whether to link there, so the page isn't reachable by guessing
  a URL either.
- **`/admin/settings/integrations`** and **`/admin/settings/configuration`** —
  screens with saves of their own (`ownScreen` in the list). Integrations keeps
  the `INTEGRATION_PROVIDERS` catalog and the
  `/api/admin/settings/integrations{,/test}` contract; Configuration is the GUI
  half of config presets (`config-presets.md`). Each also sends keys of
  `PUT /api/admin/settings` from buttons of its own, listed as its `actions`:
  Google sign-in and the cash-only acknowledgement on Integrations, the data
  source and the unmatched-stock store on Configuration.

Every one of these pages takes Change settings
(`requirePage(undefined, { permission: "admin.settings" })`, listed in
`lib/auth/pagePermissions.ts`). The settings frame (`layout.tsx`) shows no
settings and checks nothing itself; each page checks its own.

**Every setting has one home on screen** (rule 65).
`__tests__/settingsAreas.test.ts` reads the keys `PUT /api/admin/settings`
accepts from the route, and fails when a key has no area, has two, or an area
names a key the route doesn't read. Keys no area saves are in `SAVED_ELSEWHERE`
with the screen that saves them (the three email-look keys: Admin › Setup ›
Email look and wording) or why they aren't a setting (`settingsVersion`). The
same test checks that each area's values are exactly its `fields`, and that every
area edited on the shared page has a form. Proven both ways on 2026-12-01: a key
taken out of its area, a made-up key added to one, a key given to two areas, and
a new key read by the route each failed it, and it passed once each was undone.

`__tests__/integration/settingsAreas.integration.test.ts` saves each area through
the real route and database: what every area sends comes back as it went, a
change in one area leaves every other area as it was, and a save made over a
newer one is refused. Its isolation check failed against a route changed to reset
the gift-card setting (a setting since removed) whenever a save didn't send it,
and passed on the real one.

**Adding a setting:** read it in the route, add its key to one area's `fields`
(or a new area's), give that area's picker in `lib/settings/areaValues.ts` the
value in the shape the route takes, and put the control on the area's form. The
unit test names any of those left out. **Adding an area:** an entry in
`SETTINGS_AREAS`, a picker, and a form in `components/settings/areas/index.ts`.
Its slug may never be a module's key, since that address is the redirect to the
module's page (also tested).

## Adding a module: the checklist

1. Add an entry to `MODULES` in `lib/modules/registry.ts`: `key` (new, unique
   — this becomes the `AppSettings.features` key forever), `name`,
   `description`, `defaultEnabled`, `category`.
2. Gate its routes: `await requireModule("yourKey")` in App Router pages,
   `isModuleEnabled("yourKey")` in API routes / tRPC procedures / other libs.
3. If it has real settings, add `settings: { path, fields }` — declarative
   fields render generically (see caveat below). If it only links to its own
   pages, add `nav`.
4. Add `docs: "docs/domains/your-module.md"` and write that runbook.
5. If it's niche / single-tenant, set `category: "addon"` so it doesn't
   clutter every other deployment's toggle grid.
6. Run `__tests__/moduleManifest.test.ts` — extend the key-uniqueness / shape
   assertions if you added new invariants worth pinning.

That's it — one file, one route wiring, and the Settings UI, the toggle grid,
and the settings index all update themselves from step 1 onward.

## Design notes

### Branding, region and booking are settings areas, not module pages

Branding and theme, Currency and time zone, and Online booking are areas of
Settings (`lib/settings/settingsAreas.ts`), not manifest entries. Online booking
leads with booking types: each is a service in Scheduling
(`/app/admin/scheduling`), with its own length and weekly hours, and the area's
own fields are only the hours a booking page offers until there is a service.
The public site's light and dark looks both use the store's colours: light keeps
pages white with headings in Primary and the footer in Background; dark fills
the site with Primary and sets text in Table stripe (`app/(site)/layout.tsx`,
`SiteHeader`, `SiteFooter`). Branding and
region aren't gated modules at all: always-on account configuration. Booking IS
a module (`booking` key,
its own `FEATURES` entry, default on) with real configurable fields
(`windowDays`, `startHour`, `endHour`, `slotMinutes`) that could have become
the manifest's first `settings.fields` demo. It didn't, on purpose: those
fields save through `bookingConfig` on `AppSettings`, a typed column separate
from the flat `features` map, and building a generic fields-to-payload mapper
for a shape that has exactly one (pre-existing, differently-shaped) consumer
would have been speculative infrastructure ahead of a second real user. The
`SettingField` type exists and is ready; the persistence side is not built
until something other than a hypothetical needs it.

### The fields path is not yet load-bearing

`ModuleSettingsDef.fields` is fully typed and `ModuleSettingsView.tsx` will
render a field list generically if a module ever declares one — but no
shipped module does. `dmarcTools`, the first (and so far only) manifest-driven
module, has no configurable settings: it's the **"nav but no fields"** case,
not the fields case. Its settings page shows its `nav` links (out to
`/tools/dmarc-check` and `/tools/dmarc-report`) and its `docs` pointer, and
nothing else.

This is worth flagging rather than papering over: the `fields` path renders
read-only descriptors today (key/label/type), not live form controls wired to
a save endpoint, because there's nowhere to save them — `AppSettings` has no
generic per-module JSON bag, only the typed columns (`theme`, `features`,
`bookingConfig`) each section already used. Wiring real persistence (most
likely a `moduleSettings: Json` column + a small generic PUT endpoint) is
scoped to whichever future module is the first to actually need configurable
fields, not built speculatively here. Until then, `settings.fields` documents
intent more than it drives UI.

### `dmarcTools` — the first end-to-end module

```ts
{
  key: "dmarcTools",
  name: "Email Auth Tools (DMARC)",
  description:
    "Public DMARC / SPF / DKIM domain checker + aggregate-report analyzer. " +
    "Lead-gen consult tooling; off by default.",
  defaultEnabled: false,
  category: "addon",
  nav: [
    { label: "DMARC / SPF / DKIM Checker", href: "/tools/dmarc-check" },
    { label: "DMARC Report Analyzer", href: "/tools/dmarc-report" },
  ],
  docs: "docs/domains/dmarc-tools.md",
}
```

See `docs/domains/dmarc-tools.md` for the tool itself (unchanged). What
changed here: the two page gates (`/tools/dmarc-check`, `/tools/dmarc-report`)
and the API route gate (`/api/tools/dmarc-check`) now call
`requireModule("dmarcTools")` / `isModuleEnabled("dmarcTools")` instead of
each re-deriving the check, and its nav + runbook pointer are declared once,
in the registry, instead of living only in prose.

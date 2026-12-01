// /app/__tests__/settingsAreas.test.ts
//
// Admin › Settings is a set of areas, each a page with its own Save
// (lib/settings/settingsAreas.ts). Owner, 2026-12-01: the old single page was
// "a jumble ... we need to tighten it all up and ensure it is logical".
//
// The coverage set (rule 65): every key PUT /api/admin/settings accepts has
// exactly one home on screen, an area or a named other screen, and no area
// claims a key the route doesn't read. Both directions fail. The route is read
// as text for its keys, the "every member listed" class rule 57 keeps tripwires
// for; what an area actually saves is behaviour, tested below on the pure
// helpers and against the real route in
// __tests__/integration/settingsAreas.integration.test.ts.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_APP_SETTINGS } from "@/lib/appSettings";
import { MODULES } from "@/lib/modules/registry";
import {
  OLD_SECTION_ANCHORS,
  SAVED_ELSEWHERE,
  SETTINGS_AREAS,
  SETTINGS_GROUPS,
  areaForOldAnchor,
  areaForPath,
  areasOf,
  settingsArea,
  settingsHref,
} from "@/lib/settings/settingsAreas";
import {
  areaValues,
  changedFields,
  editsHere,
  saveBody,
  sameSettingValue,
} from "@/lib/settings/areaValues";

const APP = join(__dirname, "..");
const ROUTE = join(APP, "src", "pages", "api", "admin", "settings", "index.ts");
const SETTINGS_DIR = join(APP, "src", "app", "(dashboard)", "app", "admin", "settings");
const FORMS_INDEX = join(APP, "src", "components", "settings", "areas", "index.ts");

/**
 * The body keys the settings route reads, in each of the ways it reads one:
 * `body.key`, a `for (const field of [...] as const)` list, a destructured
 * `const { key: name } = body`, and the first string of each row of a table it
 * walks (`["followUpEmailHour", 0, 23, ...]`, `["setupConfirmed", "setupConfirmedAt"]`).
 */
function keysTheRouteReads(): Set<string> {
  const source = readFileSync(ROUTE, "utf8");
  const keys = new Set<string>();
  for (const m of source.matchAll(/\bbody\.(\w+)/g)) keys.add(m[1]);
  for (const m of source.matchAll(/for \(const \w+ of \[([^\]]+)\] as const\)/g)) {
    for (const k of m[1].matchAll(/"(\w+)"/g)) keys.add(k[1]);
  }
  for (const m of source.matchAll(/const \{([^}]+)\} = body;/g)) {
    for (const part of m[1].split(",")) keys.add(part.split(":")[0].trim());
  }
  // A table's rows: the key, then a number (a bound) or the stored column ("...At").
  for (const m of source.matchAll(/\[\s*"(\w+)",\s*(?:-?\d|"\w+At")/g)) keys.add(m[1]);
  return keys;
}

function owners(key: string): string[] {
  const areas = SETTINGS_AREAS.filter(
    (a) => a.fields.includes(key) || (a.actions ?? []).includes(key),
  ).map((a) => a.slug);
  return key in SAVED_ELSEWHERE ? [...areas, "elsewhere"] : areas;
}

describe("every setting the server accepts has one home on screen", () => {
  const routeKeys = keysTheRouteReads();

  it("finds the keys the route reads, so the check is not silently empty", () => {
    expect(routeKeys.size).toBeGreaterThan(40);
    for (const known of [
      "appName",
      "theme",
      "followUpEmailHour",
      "setupConfirmed",
      "emailFooter",
    ]) {
      expect(routeKeys).toContain(known);
    }
  });

  it("gives each key exactly one area, or a named other screen", () => {
    const wrong = [...routeKeys]
      .map((key) => [key, owners(key)] as const)
      .filter(([, homes]) => homes.length !== 1)
      .map(([key, homes]) => `${key}: ${homes.length === 0 ? "no home" : homes.join(", ")}`);
    expect(wrong).toEqual([]);
  });

  it("names no key the route doesn't read", () => {
    const claimed = [
      ...SETTINGS_AREAS.flatMap((a) => [...a.fields, ...(a.actions ?? [])]),
      ...Object.keys(SAVED_ELSEWHERE),
    ];
    expect(claimed.filter((key) => !routeKeys.has(key))).toEqual([]);
  });

  it("says where each key saved elsewhere is saved, or why it isn't a setting", () => {
    for (const reason of Object.values(SAVED_ELSEWHERE)) {
      expect(reason.length).toBeGreaterThan(25);
    }
  });
});

describe("the areas", () => {
  it("have unique addresses that are safe in a URL and never a module's key", () => {
    const slugs = SETTINGS_AREAS.map((a) => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    // /app/admin/settings/<module> used to be a module's page, and is sent on to it.
    const moduleKeys = new Set(MODULES.map((m) => m.key));
    expect(slugs.filter((s) => moduleKeys.has(s))).toEqual([]);
  });

  it("each belong to a group, and every group has some", () => {
    const groups = new Set(SETTINGS_GROUPS.map((g) => g.key));
    expect(SETTINGS_AREAS.filter((a) => !groups.has(a.group)).map((a) => a.slug)).toEqual([]);
    for (const g of SETTINGS_GROUPS) expect(areasOf(g.key).length).toBeGreaterThan(0);
  });

  it("each say what they decide", () => {
    for (const a of SETTINGS_AREAS) {
      expect(a.title.length).toBeGreaterThan(3);
      expect(a.summary.length).toBeGreaterThan(25);
    }
  });

  it("name only modules that exist", () => {
    const moduleKeys = new Set(MODULES.map((m) => m.key));
    const unknown = SETTINGS_AREAS.filter((a) => a.module && !moduleKeys.has(a.module));
    expect(unknown.map((a) => a.slug)).toEqual([]);
  });

  it("are edited on the shared page, or have a screen of their own, never both or neither", () => {
    const wrong = SETTINGS_AREAS.filter((a) => editsHere(a.slug) === Boolean(a.ownScreen));
    expect(wrong.map((a) => a.slug)).toEqual([]);
  });
});

describe("the pages", () => {
  const dirs = readdirSync(SETTINGS_DIR).filter((e) =>
    statSync(join(SETTINGS_DIR, e)).isDirectory(),
  );

  it("serve every area: the shared route, or a route of the area's own", () => {
    expect(existsSync(join(SETTINGS_DIR, "page.tsx"))).toBe(true);
    expect(existsSync(join(SETTINGS_DIR, "[area]", "page.tsx"))).toBe(true);
    for (const a of SETTINGS_AREAS.filter((x) => x.ownScreen)) {
      expect(existsSync(join(SETTINGS_DIR, a.slug, "page.tsx"))).toBe(true);
    }
  });

  it("have no route of their own beside [area] but an area's", () => {
    expect(dirs.filter((d) => d !== "[area]" && !settingsArea(d))).toEqual([]);
  });

  it("give a form to every area edited on the shared page, and to nothing else", () => {
    // The forms are client components, read as text so the test doesn't load them.
    const source = readFileSync(FORMS_INDEX, "utf8");
    const listed = [...source.matchAll(/^\s+"?([a-z-]+)"?: \{ Form:/gm)].map((m) => m[1]).sort();
    const edited = SETTINGS_AREAS.filter((a) => editsHere(a.slug))
      .map((a) => a.slug)
      .sort();
    expect(listed).toEqual(edited);
  });
});

describe("what an area edits and saves", () => {
  it("is exactly that area's fields, for every area edited on the shared page", () => {
    for (const a of SETTINGS_AREAS.filter((x) => editsHere(x.slug))) {
      expect([a.slug, Object.keys(areaValues(a.slug, DEFAULT_APP_SETTINGS)).sort()]).toEqual([
        a.slug,
        [...a.fields].sort(),
      ]);
    }
  });

  it("puts a theme's mode back inside the theme, as the route takes it", () => {
    const values = areaValues("branding", { ...DEFAULT_APP_SETTINGS, themeMode: "dark" });
    expect((values.theme as Record<string, string>).mode).toBe("dark");
  });

  it("gives an EDI id as its two parts", () => {
    const values = areaValues("edi", {
      ...DEFAULT_APP_SETTINGS,
      ediIdentity: { qualifier: "ZZ", id: "HOLTDEMO" },
    });
    expect(values).toEqual({ ediQualifier: "ZZ", ediId: "HOLTDEMO" });
  });

  it("lists every module, on or off, so one never stored is saved as it already was", () => {
    const values = areaValues("modules", { ...DEFAULT_APP_SETTINGS, features: {} });
    expect(Object.keys(values.features as object).sort()).toEqual(MODULES.map((m) => m.key).sort());
  });

  it("refuses an area with nothing to edit here", () => {
    expect(() => areaValues("integrations", DEFAULT_APP_SETTINGS)).toThrow(/integrations/);
  });

  it("saves only the area's own fields, with the version it loaded", () => {
    const body = saveBody(
      "discounts",
      { discountLimitPercent: 10, allowSaleWithoutPayment: true },
      "v42",
    );
    expect(body).toEqual({ discountLimitPercent: 10, settingsVersion: "v42" });
  });

  it("saves without a version when none was loaded", () => {
    expect(saveBody("discounts", { discountLimitPercent: 10 }, null)).toEqual({
      discountLimitPercent: 10,
    });
  });
});

describe("unsaved changes", () => {
  it("are none when only an object's key order differs", () => {
    expect(sameSettingValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
  });

  it("are a change of any value, in an object or a list", () => {
    expect(sameSettingValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameSettingValue([1, 2], [2, 1])).toBe(false);
    expect(sameSettingValue([1], [1, 2])).toBe(false);
    expect(sameSettingValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameSettingValue(null, {})).toBe(false);
    expect(sameSettingValue("", null)).toBe(false);
  });

  it("treat a number box cleared to nothing the same as before it was cleared", () => {
    expect(sameSettingValue(Number.NaN, Number.NaN)).toBe(true);
    expect(sameSettingValue(Number.NaN, 15)).toBe(false);
  });

  it("name the fields that differ", () => {
    expect(
      changedFields(
        { followUpEmailHour: 7, outreachQuietDays: null },
        { followUpEmailHour: 8, outreachQuietDays: null },
      ),
    ).toEqual(["followUpEmailHour"]);
  });
});

/** Each file of the code, the help articles and the runbooks, by its path from the repo. */
function filesNamingPages(): string[] {
  const repo = join(APP, "..");
  const walk = (dir: string, keep: (name: string) => boolean): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return walk(path, keep);
      return keep(e.name) ? [path] : [];
    });
  return [
    ...walk(join(APP, "src"), (n) => /\.tsx?$/.test(n)),
    ...walk(join(APP, "help"), (n) => n.endsWith(".md")),
    ...walk(join(repo, "docs", "domains"), (n) => n.endsWith(".md")),
  ];
}

/**
 * Each "Settings › <page>" in a file (or "Settings > ", "Settings → "), with what
 * follows it. A line break, and a comment's marker on the next line, read as a space.
 * Another product's settings ("GitHub Settings → Developer settings") are not Holt's.
 */
function pagesNamed(source: string): string[] {
  const text = source.replace(/\n[ \t]*(?:\/\/+|\*|#+)?[ \t]*/g, " ");
  return [...text.matchAll(/(?<!GitHub )\bSettings (?:›|→|>|&gt;) +(?:\*\*)?"?([^\n]{0,60})/g)].map(
    (m) => m[1],
  );
}

describe("a Settings page named anywhere else", () => {
  const titles = SETTINGS_AREAS.map((a) => a.title.toLowerCase());
  const named = filesNamingPages().flatMap((file) =>
    pagesNamed(readFileSync(file, "utf8")).map((rest) => ({
      file: file.slice(join(APP, "..").length + 1),
      rest,
    })),
  );

  it("is found, so the check is not silently empty", () => {
    expect(named.length).toBeGreaterThan(30);
  });

  it("is an area of Settings, by the title its menu shows", () => {
    // Owner, 2026-12-01: Settings is now a menu of areas. A screen or a runbook
    // naming a page the menu doesn't have (an area since renamed, or a page that
    // is under Admin › Setup) sends the reader looking for something that isn't there.
    const wrong = named
      .filter(({ rest }) => !titles.some((t) => rest.toLowerCase().startsWith(t)))
      .map(({ file, rest }) => `${file}: Settings › ${rest.slice(0, 40)}`);
    expect(wrong).toEqual([]);
  });
});

describe("addresses", () => {
  it("send each section of the old page on to the area it moved to", () => {
    for (const [anchor, slug] of Object.entries(OLD_SECTION_ANCHORS)) {
      expect(settingsArea(slug)).toBeDefined();
      expect(areaForOldAnchor(`#${anchor}`)).toBe(settingsHref(slug));
    }
    expect(areaForOldAnchor("#localization")).toBe("/app/admin/settings/region");
    expect(areaForOldAnchor("#nothing-here")).toBeNull();
    expect(areaForOldAnchor("")).toBeNull();
  });

  it("tell which area a settings page is in", () => {
    expect(areaForPath("/app/admin/settings/sales-tax")?.slug).toBe("sales-tax");
    expect(areaForPath("/app/admin/settings/modules/dmarcTools")?.slug).toBe("modules");
    expect(areaForPath("/app/admin/settings")).toBeUndefined();
    expect(areaForPath("/app/admin/setup/tax")).toBeUndefined();
  });
});

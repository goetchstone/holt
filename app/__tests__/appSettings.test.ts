// /app/__tests__/appSettings.test.ts
import {
  resolveAppSettings,
  themeToCssVars,
  DEFAULT_THEME,
  DEFAULT_APP_SETTINGS,
  PORTAL_TOKEN_TTL_MAX_HOURS,
  type Theme,
} from "@/lib/appSettings";
import { BOOKING_DEFAULTS } from "@/lib/booking/config";

function row(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 1,
    appName: "Acme Retail",
    companyName: "Acme Inc",
    tagline: null,
    receiptFooter: null,
    logoUrl: null,
    loginLogoUrl: null,
    faviconUrl: null,
    supportEmail: null,
    theme: null,
    currency: "USD",
    locale: "en-US",
    timezone: "America/New_York",
    features: null,
    bookingConfig: null,
    ...overrides,
  };
}

describe("resolveAppSettings", () => {
  it("returns hard defaults for a null row", () => {
    const r = resolveAppSettings(null);
    expect(r.appName).toBe(DEFAULT_APP_SETTINGS.appName);
    expect(r.theme).toEqual(DEFAULT_THEME);
    expect(r.features).toEqual({});
    expect(r.currency).toBe("USD");
    expect(r.bookingConfig).toEqual(BOOKING_DEFAULTS);
    expect(r.themeMode).toBe("light");
  });

  it("prints no receipt footer until the store writes one", () => {
    // There is no universal returns policy: unset must stay unset, not become
    // someone else's "7 days with receipt" (CLAUDE.md rule 63).
    expect(resolveAppSettings(null).receiptFooter).toBeNull();
    expect(resolveAppSettings(row()).receiptFooter).toBeNull();
    expect(
      resolveAppSettings(row({ receiptFooter: "Returns within 30 days." })).receiptFooter,
    ).toBe("Returns within 30 days.");
  });

  it("resolves themeMode from theme.mode, defaulting light on anything else", () => {
    expect(resolveAppSettings(row({ theme: { mode: "dark" } })).themeMode).toBe("dark");
    expect(resolveAppSettings(row({ theme: { mode: "light" } })).themeMode).toBe("light");
    // unknown / missing / non-string never produce dark
    expect(resolveAppSettings(row({ theme: { mode: "neon" } })).themeMode).toBe("light");
    expect(resolveAppSettings(row({ theme: {} })).themeMode).toBe("light");
    expect(resolveAppSettings(row({ theme: null })).themeMode).toBe("light");
  });

  it("resolves bookingConfig from the row, falling back to defaults", () => {
    expect(resolveAppSettings(row({ bookingConfig: null })).bookingConfig).toEqual(
      BOOKING_DEFAULTS,
    );
    // partial config keeps its provided value and defaults the rest
    const partial = resolveAppSettings(row({ bookingConfig: { windowDays: 30 } })).bookingConfig;
    expect(partial.windowDays).toBe(30);
    expect(partial.slotMinutes).toBe(BOOKING_DEFAULTS.slotMinutes);
    // out-of-range is clamped by the shared parser
    expect(
      resolveAppSettings(row({ bookingConfig: { windowDays: 1000 } })).bookingConfig.windowDays,
    ).toBe(90);
  });

  it("merges a partial theme override over defaults", () => {
    const r = resolveAppSettings(row({ theme: { navy: "#111111", gold: "#ffcc00" } }));
    expect(r.theme.navy).toBe("#111111");
    expect(r.theme.gold).toBe("#ffcc00");
    // untouched keys keep defaults
    expect(r.theme.linen).toBe(DEFAULT_THEME.linen);
  });

  it("ignores non-string theme values", () => {
    const r = resolveAppSettings(row({ theme: { navy: 123, gold: null, linen: "#abcabc" } }));
    expect(r.theme.navy).toBe(DEFAULT_THEME.navy);
    expect(r.theme.gold).toBe(DEFAULT_THEME.gold);
    expect(r.theme.linen).toBe("#abcabc");
  });

  it("coerces feature flags to booleans", () => {
    const r = resolveAppSettings(row({ features: { warehousing: true, dispatch: 0, pos: "yes" } }));
    expect(r.features).toEqual({ warehousing: true, dispatch: false, pos: true });
  });

  it("falls back to defaults when string fields are blank", () => {
    const r = resolveAppSettings(row({ appName: "  ", currency: "", locale: null, timezone: " " }));
    expect(r.appName).toBe(DEFAULT_APP_SETTINGS.appName);
    expect(r.currency).toBe("USD");
    expect(r.locale).toBe("en-US");
    expect(r.timezone).toBe("America/New_York");
  });
});

describe("themeToCssVars", () => {
  it("emits RGB channel custom properties for every key", () => {
    const css = themeToCssVars(DEFAULT_THEME);
    // Out-specifies globals.css's `:root` defaults in either source order.
    expect(css.startsWith("html:root{")).toBe(true);
    expect(css).toContain("--brand-navy:0 38 62");
    expect(css).toContain("--brand-linen:247 245 241");
    expect(css).toContain("--brand-accent-blue:105 130 158");
  });

  it("expands 3-digit hex", () => {
    const css = themeToCssVars({ ...DEFAULT_THEME, navy: "#abc" });
    expect(css).toContain("--brand-navy:170 187 204");
  });

  it("skips invalid values so it cannot break out of a <style> block", () => {
    const css = themeToCssVars({ ...DEFAULT_THEME, navy: "</style><script>", gold: "red" });
    expect(css).not.toContain("script");
    expect(css).not.toContain("red");
    // valid siblings still emitted
    expect(css).toContain("--brand-linen:247 245 241");
  });

  it("returns an empty string when no value is valid", () => {
    const allBad: Theme = { ...DEFAULT_THEME };
    for (const key of Object.keys(allBad) as (keyof Theme)[]) allBad[key] = "nope";
    expect(themeToCssVars(allBad)).toBe("");
  });
});

describe("resolveAppSettings pricing (USE-04 markup fallback)", () => {
  it("defaults to no store-wide markup (null) for a null row or an unset column", () => {
    const unset = {
      defaultMarkup: null,
      markupPrecedence: "VENDOR_FIRST",
      retailRounding: "CENTS",
      tradeDiscountOnSaleItems: false,
    };
    expect(resolveAppSettings(null).pricing).toEqual(unset);
    expect(resolveAppSettings(row()).pricing).toEqual(unset);
    expect(resolveAppSettings(row({ pricing: null })).pricing).toEqual(unset);
  });

  it("honours a positive, finite markup", () => {
    expect(resolveAppSettings(row({ pricing: { defaultMarkup: 2.2 } })).pricing).toEqual({
      defaultMarkup: 2.2,
      markupPrecedence: "VENDOR_FIRST",
      retailRounding: "CENTS",
      tradeDiscountOnSaleItems: false,
    });
  });

  it("honours a known precedence and rounding rule (GAP-06)", () => {
    expect(
      resolveAppSettings(
        row({ pricing: { markupPrecedence: "CATEGORY_FIRST", retailRounding: "END_99" } }),
      ).pricing,
    ).toEqual({
      defaultMarkup: null,
      markupPrecedence: "CATEGORY_FIRST",
      retailRounding: "END_99",
      tradeDiscountOnSaleItems: false,
    });
  });

  it("applies a trade tier to sale prices only when the store says exactly true (GAP-06 part C)", () => {
    const onSale = (value: unknown) =>
      resolveAppSettings(row({ pricing: { tradeDiscountOnSaleItems: value } })).pricing
        .tradeDiscountOnSaleItems;
    expect(onSale(true)).toBe(true);
    expect(onSale(false)).toBe(false);
    expect(onSale("true")).toBe(false);
    expect(onSale(1)).toBe(false);
    expect(onSale(undefined)).toBe(false);
  });

  it("falls back to the defaults on an unknown precedence or rounding rule", () => {
    const pricing = resolveAppSettings(
      row({ pricing: { markupPrecedence: "category_first", retailRounding: "NICKELS" } }),
    ).pricing;
    expect(pricing.markupPrecedence).toBe("VENDOR_FIRST");
    expect(pricing.retailRounding).toBe("CENTS");
  });

  it("fails closed on a non-positive, non-finite, or wrong-typed markup", () => {
    // 0 and negatives are meaningless as a retail multiplier -> unset.
    expect(
      resolveAppSettings(row({ pricing: { defaultMarkup: 0 } })).pricing.defaultMarkup,
    ).toBeNull();
    expect(
      resolveAppSettings(row({ pricing: { defaultMarkup: -3 } })).pricing.defaultMarkup,
    ).toBeNull();
    // A string, NaN, empty object, or non-object is not a markup.
    expect(
      resolveAppSettings(row({ pricing: { defaultMarkup: "2.5" } })).pricing.defaultMarkup,
    ).toBeNull();
    expect(
      resolveAppSettings(row({ pricing: { defaultMarkup: Number.NaN } })).pricing.defaultMarkup,
    ).toBeNull();
    expect(resolveAppSettings(row({ pricing: {} })).pricing.defaultMarkup).toBeNull();
    expect(resolveAppSettings(row({ pricing: "nope" })).pricing.defaultMarkup).toBeNull();
  });
});

describe("resolveAppSettings portalTokenTtlHours (SEC-08 order-link lifetime)", () => {
  it("is unset (null) for a null row or an unset column, so the link's 48h default applies", () => {
    expect(resolveAppSettings(null).portalTokenTtlHours).toBeNull();
    expect(resolveAppSettings(row()).portalTokenTtlHours).toBeNull();
    expect(resolveAppSettings(row({ portalTokenTtlHours: null })).portalTokenTtlHours).toBeNull();
  });

  it("honours a whole number of hours from 1 up to the 7-day cap", () => {
    expect(resolveAppSettings(row({ portalTokenTtlHours: 1 })).portalTokenTtlHours).toBe(1);
    expect(resolveAppSettings(row({ portalTokenTtlHours: 24 })).portalTokenTtlHours).toBe(24);
    expect(
      resolveAppSettings(row({ portalTokenTtlHours: PORTAL_TOKEN_TTL_MAX_HOURS }))
        .portalTokenTtlHours,
    ).toBe(PORTAL_TOKEN_TTL_MAX_HOURS);
  });

  it("treats zero, negative, fractional, over-cap or wrong-typed values as unset", () => {
    // The links are not revocable: a stored value may shorten the window, never
    // stretch it, so anything past the cap falls back to the default.
    for (const bad of [0, -5, 1.5, PORTAL_TOKEN_TTL_MAX_HOURS + 1, 10_000, "48", Number.NaN]) {
      expect(resolveAppSettings(row({ portalTokenTtlHours: bad })).portalTokenTtlHours).toBeNull();
    }
  });
});

describe("resolveAppSettings google (VAL-04 Drive/Slides config)", () => {
  const STANDARD = ["Windows", "Rugs", "Fabrics", "Furniture", "Photos", "Presentation"];
  const UNCONFIGURED = {
    drive: { projectsRootFolderId: null, projectSubfolders: STANDARD },
    slides: { templatePresentationId: null },
  };

  it("fails closed -- no ids, standard subfolders -- for a null, unset or malformed column", () => {
    expect(resolveAppSettings(null).google).toEqual(UNCONFIGURED);
    expect(resolveAppSettings(row()).google).toEqual(UNCONFIGURED);
    expect(resolveAppSettings(row({ google: null })).google).toEqual(UNCONFIGURED);
    expect(resolveAppSettings(row({ google: "nope" })).google).toEqual(UNCONFIGURED);
  });

  it("reads trimmed ids and a cleaned subfolder list", () => {
    const g = resolveAppSettings(
      row({
        google: {
          drive: {
            projectsRootFolderId: "  root-1  ",
            projectSubfolders: [" Windows ", "", "Presentation", 7],
          },
          slides: { templatePresentationId: " deck-1 " },
        },
      }),
    ).google;
    expect(g.drive.projectsRootFolderId).toBe("root-1");
    expect(g.drive.projectSubfolders).toEqual(["Windows", "Presentation"]);
    expect(g.slides.templatePresentationId).toBe("deck-1");
  });

  it("treats blank or wrong-typed ids as unset, and an empty list as the standard set", () => {
    const g = resolveAppSettings(
      row({
        google: {
          drive: { projectsRootFolderId: "   ", projectSubfolders: [] },
          slides: { templatePresentationId: 42 },
        },
      }),
    ).google;
    expect(g.drive.projectsRootFolderId).toBeNull();
    expect(g.slides.templatePresentationId).toBeNull();
    expect(g.drive.projectSubfolders).toEqual(STANDARD);
  });

  it("hands each caller its own subfolder array, never the shared default", () => {
    resolveAppSettings(null).google.drive.projectSubfolders.push("Mutated");
    resolveAppSettings(row()).google.drive.projectSubfolders.push("Mutated");
    expect(resolveAppSettings(null).google.drive.projectSubfolders).toEqual(STANDARD);
    expect(resolveAppSettings(row()).google.drive.projectSubfolders).toEqual(STANDARD);
  });
});

describe("resolveAppSettings EDI identity (docs/domains/edi.md)", () => {
  it("is unset for a null row, an unset column, and half an identity", () => {
    expect(resolveAppSettings(null).ediIdentity).toBeNull();
    expect(resolveAppSettings(row()).ediIdentity).toBeNull();
    // Both parts or it addresses nothing: no EDI file is written on half of one.
    expect(resolveAppSettings(row({ ediQualifier: "ZZ", ediId: null })).ediIdentity).toBeNull();
    expect(
      resolveAppSettings(row({ ediQualifier: null, ediId: "HOLTHOME" })).ediIdentity,
    ).toBeNull();
  });

  it("is the stored pair, and unset when what is stored could not be one", () => {
    expect(resolveAppSettings(row({ ediQualifier: "ZZ", ediId: "holthome" })).ediIdentity).toEqual({
      qualifier: "ZZ",
      id: "HOLTHOME",
    });
    expect(
      resolveAppSettings(row({ ediQualifier: "99", ediId: "HOLTHOME" })).ediIdentity,
    ).toBeNull();
    expect(
      resolveAppSettings(row({ ediQualifier: "ZZ", ediId: "HOLT*HOME" })).ediIdentity,
    ).toBeNull();
  });
});

describe("resolveAppSettings numbering prefixes (USE-12)", () => {
  it("is unset (null) for a null row or an unset column, so the initials default applies", () => {
    expect(resolveAppSettings(null).orderNumberPrefix).toBeNull();
    expect(resolveAppSettings(row()).barcodePrefix).toBeNull();
    expect(resolveAppSettings(row({ orderNumberPrefix: null })).orderNumberPrefix).toBeNull();
  });

  it("honours a stored prefix, upper-cased", () => {
    const s = resolveAppSettings(row({ orderNumberPrefix: "hr", barcodePrefix: "BC1" }));
    expect(s.orderNumberPrefix).toBe("HR");
    expect(s.barcodePrefix).toBe("BC1");
  });

  it("treats a stored value that is not 1-6 letters or digits as unset", () => {
    for (const bad of ["", "TOOLONG", "H-R", 7]) {
      expect(resolveAppSettings(row({ orderNumberPrefix: bad })).orderNumberPrefix).toBeNull();
    }
  });
});

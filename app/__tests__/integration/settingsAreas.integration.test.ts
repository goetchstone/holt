// __tests__/integration/settingsAreas.integration.test.ts
//
// Each area of Admin › Settings saves on its own (lib/settings/settingsAreas.ts).
// Through the real settings route and database: what each area's page sends is
// accepted and comes back as it went, saving one area leaves every other as it
// was, and a save made over someone else's newer one is refused. Only the
// session readers are stood in for.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));
jest.mock("next/headers", () => ({ cookies: jest.fn(), headers: jest.fn() }));

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { getServerSession as getServerSessionNext } from "next-auth/next";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import {
  DEFAULT_ORG_ID,
  invalidateAppSettingsCache,
  type ResolvedAppSettings,
} from "@/lib/appSettings";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { SETTINGS_AREAS } from "@/lib/settings/settingsAreas";
import {
  areaValues,
  editsHere,
  saveBody,
  sameSettingValue,
  type AreaValues,
} from "@/lib/settings/areaValues";
import {
  DEFAULT_PORTAL_TOKEN_TTL_HOURS,
  PORTAL_TOKEN_TTL_MAX_HOURS,
} from "@/lib/portalLinkLifetime";
import settingsRoute from "@/pages/api/admin/settings/index";

type Route = (req: NextApiRequest, res: NextApiResponse) => unknown;

async function call(route: Route, method: string, body: object = {}) {
  const session = { user: { id: "owner", email: "owner@example.com" } };
  (getServerSession as jest.Mock).mockResolvedValue(session);
  (getServerSessionNext as jest.Mock).mockResolvedValue(session);
  let status = 200;
  let payload: unknown;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      payload = value;
      return this;
    },
    setHeader() {
      return this;
    },
    end() {
      return this;
    },
  };
  await route(
    { method, query: {}, body, cookies: {}, headers: {} } as unknown as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status, body: payload as Record<string, any> };
}

const AREAS = SETTINGS_AREAS.filter((a) => editsHere(a.slug)).map((a) => a.slug);

async function load(): Promise<{ settings: ResolvedAppSettings; version: string }> {
  invalidateAppSettingsCache();
  const res = await call(settingsRoute, "GET");
  expect(res.status).toBe(200);
  return { settings: res.body.settings, version: res.body.settingsVersion };
}

/** What every area shows, read from the settings as the route gives them. */
function everyArea(settings: ResolvedAppSettings): Record<string, AreaValues> {
  return Object.fromEntries(AREAS.map((slug) => [slug, areaValues(slug, settings)]));
}

/** Save one area as its page would: its own values, with the version it loaded. */
async function saveArea(slug: string, values: AreaValues, version: string) {
  return call(settingsRoute, "PUT", saveBody(slug, values, version));
}

beforeEach(async () => {
  await resetTestDb();
  await syncBuiltInRoles({ prisma });
  invalidateRoleGrantCache();
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Org", slug: "test-org" },
  });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, appName: "Holt" } });
  invalidateAppSettingsCache();
  await prisma.user.create({ data: { id: "owner", email: "owner@example.com" } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "SUPER_ADMIN" } });
  await prisma.staffMember.create({
    data: {
      userId: "owner",
      email: "owner@example.com",
      displayName: "Owner",
      role: "SUPER_ADMIN" as never,
      roleId: role.id,
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("each area's Save", () => {
  it("is accepted for every area, and its values come back as they went", async () => {
    let { settings, version } = await load();
    const before = everyArea(settings);
    for (const slug of AREAS) {
      const res = await saveArea(slug, before[slug], version);
      expect([slug, res.status, res.body.error]).toEqual([slug, 200, undefined]);
      version = res.body.settingsVersion;
    }
    ({ settings } = await load());
    const after = everyArea(settings);
    const moved = AREAS.filter((slug) => !sameSettingValue(before[slug], after[slug]));
    expect(moved).toEqual([]);
  });

  it("changes its own settings and leaves every other area's as they were", async () => {
    const changes: Record<string, (v: AreaValues) => AreaValues> = {
      general: (v) => ({
        ...v,
        companyName: "Harbor Home Goods",
        receiptFooter: "Returns in 14 days.",
      }),
      branding: (v) => ({ ...v, theme: { ...(v.theme as object), mode: "dark", gold: "#a9532f" } }),
      region: (v) => ({ ...v, timezone: "America/Chicago" }),
      numbering: (v) => ({ ...v, orderNumberPrefix: "HHG" }),
      "sales-with-no-payment": () => ({ allowSaleWithoutPayment: true }),
      "quote-holds": () => ({ quoteHoldMaxDays: 7 }),
      discounts: () => ({ discountLimitPercent: 12 }),
      pricing: (v) => ({ pricing: { ...(v.pricing as object), retailRounding: "END_99" } }),
      "split-sales": () => ({ defaultSplitPercent: 60 }),
      "till-counts": () => ({ tillVarianceNoteOver: 12.5, tillVarianceBlockOver: 250 }),
      "follow-ups": (v) => ({ ...v, followUpEmailHour: 7, outreachMinLifetimeSpend: 5000 }),
      "customer-links": () => ({ portalTokenTtlHours: 72 }),
      "online-booking": (v) => ({
        bookingConfig: { ...(v.bookingConfig as object), slotMinutes: 45 },
      }),
      "low-stock": () => ({ lowStockAlertEmails: "buyer@example.com", lowStockAlertHour: 6 }),
      "cost-code": () => ({ costCipherKey: "HOLTPRICES" }),
      edi: () => ({ ediQualifier: "ZZ", ediId: "HARBORHOME" }),
      "sign-out": () => ({ idleLogoffMinutes: 30 }),
      modules: (v) => {
        const features = v.features as Record<string, boolean>;
        return { features: { ...features, consignment: !features.consignment } };
      },
    };
    for (const [slug, change] of Object.entries(changes)) {
      const { settings, version } = await load();
      const before = everyArea(settings);
      const wanted = change(before[slug]);
      const res = await saveArea(slug, wanted, version);
      expect([slug, res.status, res.body.error]).toEqual([slug, 200, undefined]);

      const after = everyArea((await load()).settings);
      expect([slug, sameSettingValue(after[slug], before[slug])]).toEqual([slug, false]);
      for (const [key, value] of Object.entries(wanted)) {
        expect([slug, key, sameSettingValue((after[slug] as AreaValues)[key], value)]).toEqual([
          slug,
          key,
          true,
        ]);
      }
      const others = AREAS.filter((s) => s !== slug && !sameSettingValue(after[s], before[s]));
      expect([slug, others]).toEqual([slug, []]);
    }
  });

  it("is refused over a newer save, and says so", async () => {
    const first = await load();
    const second = await load();
    const ok = await saveArea("discounts", { discountLimitPercent: 5 }, first.version);
    expect(ok.status).toBe(200);
    const stale = await saveArea("quote-holds", { quoteHoldMaxDays: 9 }, second.version);
    expect(stale.status).toBe(409);
    expect(typeof stale.body.error).toBe("string");
    expect((await load()).settings.quoteHoldMaxDays).not.toBe(9);
  });
});

describe("Links sent to customers", () => {
  it("sets how long a link works, refuses more than a week, and empty goes back to the default", async () => {
    let { version } = await load();
    const tooLong = await saveArea(
      "customer-links",
      { portalTokenTtlHours: PORTAL_TOKEN_TTL_MAX_HOURS + 1 },
      version,
    );
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toEqual(expect.any(String));

    const set = await saveArea("customer-links", { portalTokenTtlHours: 72 }, version);
    expect(set.status).toBe(200);
    expect(set.body.settings.portalTokenTtlHours).toBe(72);
    version = set.body.settingsVersion;

    const cleared = await saveArea("customer-links", { portalTokenTtlHours: null }, version);
    expect(cleared.status).toBe(200);
    expect(cleared.body.settings.portalTokenTtlHours).toBeNull();
    // Unset is the default the links are signed with (lib/portalToken.ts).
    expect(DEFAULT_PORTAL_TOKEN_TTL_HOURS).toBe(48);
  });
});

// /app/__tests__/settingsAreaPage.test.ts
//
// What /app/admin/settings/[area] decides (its page.tsx), run for real with its
// gate and the settings read stood in: an area edited on the shared page gets
// that area's view; a module's page, which lived at /app/admin/settings/<module>
// until the areas had pages, is sent on to its address under Modules when that
// page exists; anything else is a 404. The page comes through
// helpers/pageWithoutClientViews.ts, so its client view is a stub and the test
// asserts on the element the page returns.

jest.mock("@/lib/auth/requirePage", () => ({ requirePage: jest.fn() }));
jest.mock("@/lib/appSettings", () => ({
  ...jest.requireActual("@/lib/appSettings"),
  getAppSettings: jest.fn(),
}));
jest.mock("next/navigation", () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
  notFound: jest.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

import { requirePage } from "@/lib/auth/requirePage";
import { DEFAULT_APP_SETTINGS, getAppSettings } from "@/lib/appSettings";
import { pageWithoutClientViews, type ServerPage } from "./helpers/pageWithoutClientViews";

let Page: ServerPage;
beforeAll(async () => {
  Page = await pageWithoutClientViews("@/app/(dashboard)/app/admin/settings/[area]/page");
});

const open = (area: string) => Page({ params: Promise.resolve({ area }) });
const withFeatures = (features: Record<string, boolean>) =>
  (getAppSettings as jest.Mock).mockResolvedValue({ ...DEFAULT_APP_SETTINGS, features });

beforeEach(() => {
  jest.clearAllMocks();
  withFeatures({});
});

it("asks for Change settings first, whatever the address", async () => {
  await open("discounts");
  await expect(open("no-such-area")).rejects.toThrow("NOT_FOUND");
  expect(requirePage).toHaveBeenCalledTimes(2);
  for (const call of (requirePage as jest.Mock).mock.calls) {
    expect(call).toEqual([undefined, { permission: "admin.settings" }]);
  }
});

it("gives an area edited on the shared page its view, by its address", async () => {
  expect((await open("sales-tax")).props).toEqual({ slug: "sales-tax" });
  expect((await open("customer-links")).props).toEqual({ slug: "customer-links" });
});

it("sends a module's old address on to its page under Modules", async () => {
  withFeatures({ dmarcTools: true });
  await expect(open("dmarcTools")).rejects.toThrow(
    "REDIRECT /app/admin/settings/modules/dmarcTools",
  );
});

it("is a 404 for a module that is switched off, as that module's own page is", async () => {
  await expect(open("dmarcTools")).rejects.toThrow("NOT_FOUND");
});

it("is a 404 for an area with a screen of its own, and for anything else", async () => {
  // Integrations has its own route, which Next serves before this one; this page
  // never draws it.
  await expect(open("integrations")).rejects.toThrow("NOT_FOUND");
  await expect(open("localization")).rejects.toThrow("NOT_FOUND");
});

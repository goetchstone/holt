// /app/__tests__/leavingLink.test.ts
//
// Which clicks leave a Settings page with unsaved changes, and so ask first
// (lib/settings/leavingLink.ts). Every link in the app counts, not only the
// settings menu's; a click the browser sends elsewhere doesn't.

import { pageLeftFor, type ClickedLink, type LinkClick } from "@/lib/settings/leavingLink";

const HERE = "https://holt.example/app/admin/settings/discounts";
const PLAIN: LinkClick = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};
const link = (href: string, more: Partial<ClickedLink> = {}): ClickedLink => ({
  href,
  target: "",
  download: false,
  ...more,
});

describe("a click that leaves the page", () => {
  it("is any link in the app to another page: the settings menu, a form's link, the app's menu", () => {
    expect(pageLeftFor(PLAIN, link("https://holt.example/app/admin/settings/pricing"), HERE)).toBe(
      "/app/admin/settings/pricing",
    );
    expect(pageLeftFor(PLAIN, link("https://holt.example/app/admin/setup/tax"), HERE)).toBe(
      "/app/admin/setup/tax",
    );
    expect(pageLeftFor(PLAIN, link("https://holt.example/app/sales"), HERE)).toBe("/app/sales");
  });

  it("keeps the query and the anchor it goes to", () => {
    expect(
      pageLeftFor(PLAIN, link("https://holt.example/app/sales/orders?status=OPEN#top"), HERE),
    ).toBe("/app/sales/orders?status=OPEN#top");
  });

  it("is the same page asked for with a different query", () => {
    expect(pageLeftFor(PLAIN, link(`${HERE}?tab=2`), HERE)).toBe(
      "/app/admin/settings/discounts?tab=2",
    );
  });

  it("is a link that opens in this tab by name", () => {
    expect(
      pageLeftFor(PLAIN, link("https://holt.example/app/sales", { target: "_self" }), HERE),
    ).toBe("/app/sales");
  });
});

describe("a click that doesn't leave the page", () => {
  it("is a place on the same page", () => {
    expect(pageLeftFor(PLAIN, link(`${HERE}#limits`), HERE)).toBeNull();
    expect(pageLeftFor(PLAIN, link(HERE), HERE)).toBeNull();
  });

  it("is a new tab or window, by the link or by a key held down", () => {
    const away = link("https://holt.example/app/sales");
    expect(pageLeftFor(PLAIN, { ...away, target: "_blank" }, HERE)).toBeNull();
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) {
      expect(pageLeftFor({ ...PLAIN, [key]: true }, away, HERE)).toBeNull();
    }
    expect(pageLeftFor({ ...PLAIN, button: 1 }, away, HERE)).toBeNull();
  });

  it("is a download", () => {
    expect(
      pageLeftFor(PLAIN, link("https://holt.example/api/export.csv", { download: true }), HERE),
    ).toBeNull();
  });

  it("is another site, where the browser's own prompt asks", () => {
    expect(pageLeftFor(PLAIN, link("https://other.example/dashboard"), HERE)).toBeNull();
  });

  it("is one something else on the page already handled", () => {
    expect(
      pageLeftFor({ ...PLAIN, defaultPrevented: true }, link("https://holt.example/app"), HERE),
    ).toBeNull();
  });
});

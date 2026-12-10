// app/__tests__/demoSeedBranding.test.ts
//
// The demo seed points the store's logo, sign-in logo and favicon at files in
// public/brand (DEMO_BRANDING in prisma/seed/demo/org.ts). A renamed or missing
// file would leave the demo with a broken image in the sidebar, on the sign-in
// card and at the head of every email, so each path must name a file that is
// served, of the kind its use needs.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_BRANDING } from "../prisma/seed/demo/org";

const PUBLIC_DIR = join(__dirname, "..", "public");
const served = (url: string) => join(PUBLIC_DIR, url);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RGBA = 6; // PNG colour type: truecolour with alpha

/** Width, height and colour type from a PNG's header (the IHDR chunk follows the signature). */
function pngHeader(url: string): { width: number; height: number; colourType: number } {
  const bytes = readFileSync(served(url));
  expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colourType: bytes[25] };
}

describe("demo seed branding", () => {
  it.each(Object.entries(DEMO_BRANDING))(
    "%s names a file the app serves from public/",
    (_field, url) => {
      expect(url.startsWith("/brand/")).toBe(true);
      expect(existsSync(served(url))).toBe(true);
    },
  );

  it("the logo is a square PNG with transparency, large enough for 3x screens", () => {
    // A PNG because the same logo heads emails, and Gmail and Outlook show no SVG.
    const { width, height, colourType } = pngHeader(DEMO_BRANDING.logoUrl);
    expect(width).toBeGreaterThanOrEqual(96);
    expect(height).toBe(width);
    expect(colourType).toBe(RGBA);
  });

  it("the favicon is a 32 px PNG with transparency", () => {
    expect(pngHeader(DEMO_BRANDING.faviconUrl)).toEqual({
      width: 32,
      height: 32,
      colourType: RGBA,
    });
  });

  it("the sign-in logo is an SVG drawn in a 100 by 100 box", () => {
    const svg = readFileSync(served(DEMO_BRANDING.loginLogoUrl), "utf8");
    expect(svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toMatch(/viewBox="0 0 100 100"/);
  });
});

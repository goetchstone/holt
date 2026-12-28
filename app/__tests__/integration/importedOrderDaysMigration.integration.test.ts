// /app/__tests__/integration/importedOrderDaysMigration.integration.test.ts
//
// The migration that moves imported orders' days to the instant the day began in the store's
// zone (prisma/migrations/20261228120000_imported_order_days_in_store_time). Integration tests
// build the schema with db push, so no migration runs here: this runs that file's SQL against
// seeded rows. An imported order has no createdBy and sits exactly on midnight UTC.

import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID } from "@/lib/appSettings";

const MIGRATION = readFileSync(
  path.join(
    __dirname,
    "../../prisma/migrations/20261228120000_imported_order_days_in_store_time/migration.sql",
  ),
  "utf8",
);
const migrate = () => prisma.$executeRawUnsafe(MIGRATION);

async function order(
  orderno: string,
  orderDate: string | null,
  createdBy: string | null,
  quoteDate: string | null = null,
) {
  await prisma.salesOrder.create({
    data: {
      orderno,
      status: "ORDER",
      orderDate: orderDate ? new Date(orderDate) : null,
      quoteDate: quoteDate ? new Date(quoteDate) : null,
      createdBy,
    },
  });
}

async function days() {
  const rows = await prisma.salesOrder.findMany({
    select: { orderno: true, orderDate: true, quoteDate: true },
    orderBy: { orderno: "asc" },
  });
  return Object.fromEntries(
    rows.map((r) => [
      r.orderno,
      [r.orderDate?.toISOString() ?? null, r.quoteDate?.toISOString() ?? null],
    ]),
  );
}

async function storeZone(timezone: string) {
  await prisma.organization.create({ data: { id: DEFAULT_ORG_ID, name: "Org", slug: "org" } });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, timezone } });
}

beforeEach(async () => {
  await resetTestDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("imported orders' days move to their start in the store's zone", () => {
  it("moves an imported order and its quote date, and nothing made in Holt", async () => {
    await order("IMP-SUMMER", "2026-04-21T00:00:00.000Z", null, "2026-04-20T00:00:00.000Z");
    await order("IMP-WINTER", "2026-01-21T00:00:00.000Z", null);
    await order("HOLT-MIDNIGHT", "2026-04-21T00:00:00.000Z", "floor@example.com");
    await order("HOLT-INSTANT", "2026-04-21T18:12:30.000Z", null);
    await order("STUB", null, null);

    await migrate();

    expect(await days()).toEqual({
      "HOLT-INSTANT": ["2026-04-21T18:12:30.000Z", null],
      "HOLT-MIDNIGHT": ["2026-04-21T00:00:00.000Z", null],
      // New York with no settings row: 4 hours in daylight time, 5 in standard.
      "IMP-SUMMER": ["2026-04-21T04:00:00.000Z", "2026-04-20T04:00:00.000Z"],
      "IMP-WINTER": ["2026-01-21T05:00:00.000Z", null],
      STUB: [null, null],
    });
  });

  it("changes nothing when run again", async () => {
    await order("IMP-1", "2026-04-21T00:00:00.000Z", null);
    await migrate();
    const once = await days();
    await migrate();
    expect(await days()).toEqual(once);
  });

  it("uses the store's time zone from Settings", async () => {
    await storeZone(" america/los_angeles ");
    await order("IMP-1", "2026-04-21T00:00:00.000Z", null);

    await migrate();

    expect((await days())["IMP-1"]).toEqual(["2026-04-21T07:00:00.000Z", null]);
  });

  it("falls back to New York when the setting names no zone, as the app does", async () => {
    await storeZone("Eastern");
    await order("IMP-1", "2026-04-21T00:00:00.000Z", null);

    await migrate();

    expect((await days())["IMP-1"]).toEqual(["2026-04-21T04:00:00.000Z", null]);
  });
});

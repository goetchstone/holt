// /app/__tests__/integration/importedPoReceiptPaymentInvoiceDaysMigration.integration.test.ts
//
// The migration that moves imported POs', receipts', payments' and invoices' days to the instant
// the day began in the store's zone
// (prisma/migrations/20261229120000_imported_po_receipt_payment_invoice_days). Integration tests
// build the schema with db push, so no migration runs here: this runs that file's SQL against
// seeded rows. A day sits exactly on midnight UTC; a row made in Holt holds its own moment.

import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID } from "@/lib/appSettings";

const MIGRATION = readFileSync(
  path.join(
    __dirname,
    "../../prisma/migrations/20261229120000_imported_po_receipt_payment_invoice_days/migration.sql",
  ),
  "utf8",
);
// The file holds four statements; Postgres takes them one at a time through a prepared query.
const migrate = async () => {
  for (const statement of MIGRATION.split(/;\s*\n/).filter((s) => /\bUPDATE\b/.test(s))) {
    await prisma.$executeRawUnsafe(statement);
  }
};

const DAY = "2026-01-21T00:00:00.000Z";
const SUMMER_DAY = "2026-04-21T00:00:00.000Z";
const MOMENT = "2026-01-21T18:12:30.000Z";

async function storeZone(timezone: string) {
  await prisma.organization.create({ data: { id: DEFAULT_ORG_ID, name: "Org", slug: "org" } });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, timezone } });
}

async function seed() {
  const vendor = await prisma.vendor.create({ data: { name: "V", pricingModel: "FLAT" } });
  await prisma.user.create({ data: { id: "r", email: "r@example.com" } });
  const expected = new Date("2026-02-01T00:00:00.000Z");
  const po = async (poNumber: string, orderDate: string) =>
    prisma.purchaseOrder.create({
      data: {
        poNumber,
        vendorId: vendor.id,
        orderDate: new Date(orderDate),
        expectedDelivery: expected,
        lineItems: { create: [{ orderedQuantity: 1, unitCost: 1 }] },
      },
      include: { lineItems: true },
    });
  const day = await po("PO-DAY", DAY);
  const summer = await po("PO-SUMMER", SUMMER_DAY);
  const moment = await po("PO-MOMENT", MOMENT);
  for (const [gip, at] of [
    ["RCV-DAY", DAY],
    ["RCV-MOMENT", MOMENT],
  ]) {
    await prisma.receivingRecord.create({
      data: {
        purchaseOrderId: day.id,
        purchaseOrderItemId: day.lineItems[0].id,
        quantityReceived: 1,
        receivedDate: new Date(at),
        receiverUserId: "r",
        externalGipNo: gip,
      },
    });
  }
  for (const [code, at] of [
    ["PAY-DAY", DAY],
    ["PAY-MOMENT", MOMENT],
  ]) {
    await prisma.payment.create({
      data: {
        paymentCode: code,
        paymentDate: new Date(at),
        paymentType: "Cash",
        paymentAmount: 10,
      },
    });
  }
  for (const [invoiceNo, at] of [
    ["INV-DAY", DAY],
    ["INV-MOMENT", MOMENT],
  ]) {
    await prisma.invoice.create({ data: { invoiceNo, invoiceDate: new Date(at), taxAmount: 0 } });
  }
  return { summer, moment };
}

async function days() {
  const [pos, receipts, payments, invoices] = await Promise.all([
    prisma.purchaseOrder.findMany({
      select: { poNumber: true, orderDate: true, expectedDelivery: true },
    }),
    prisma.receivingRecord.findMany({ select: { externalGipNo: true, receivedDate: true } }),
    prisma.payment.findMany({ select: { paymentCode: true, paymentDate: true } }),
    prisma.invoice.findMany({ select: { invoiceNo: true, invoiceDate: true } }),
  ]);
  return {
    ...Object.fromEntries(pos.map((p) => [p.poNumber, p.orderDate.toISOString()])),
    expected: [...new Set(pos.map((p) => p.expectedDelivery?.toISOString()))],
    ...Object.fromEntries(receipts.map((r) => [r.externalGipNo, r.receivedDate.toISOString()])),
    ...Object.fromEntries(payments.map((p) => [p.paymentCode, p.paymentDate.toISOString()])),
    ...Object.fromEntries(invoices.map((i) => [i.invoiceNo, i.invoiceDate.toISOString()])),
  };
}

beforeEach(async () => {
  await resetTestDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("imported POs', receipts', payments' and invoices' days move to their start in the store's zone", () => {
  it("moves each day and no moment, and leaves a PO's expected date a day", async () => {
    await seed();
    await migrate();

    expect(await days()).toEqual({
      // New York with no settings row: 5 hours in standard time, 4 in daylight time.
      "PO-DAY": "2026-01-21T05:00:00.000Z",
      "PO-SUMMER": "2026-04-21T04:00:00.000Z",
      "PO-MOMENT": MOMENT,
      expected: ["2026-02-01T00:00:00.000Z"],
      "RCV-DAY": "2026-01-21T05:00:00.000Z",
      "RCV-MOMENT": MOMENT,
      "PAY-DAY": "2026-01-21T05:00:00.000Z",
      "PAY-MOMENT": MOMENT,
      "INV-DAY": "2026-01-21T05:00:00.000Z",
      "INV-MOMENT": MOMENT,
    });
  });

  it("changes nothing when run again", async () => {
    await seed();
    await migrate();
    const once = await days();
    await migrate();
    expect(await days()).toEqual(once);
  });

  it("starts the day in the store's own zone, east of UTC on the evening before", async () => {
    await storeZone(" europe/berlin ");
    await seed();
    await migrate();
    expect(await days()).toMatchObject({
      "PO-DAY": "2026-01-20T23:00:00.000Z",
      "RCV-DAY": "2026-01-20T23:00:00.000Z",
      "PAY-DAY": "2026-01-20T23:00:00.000Z",
      "INV-DAY": "2026-01-20T23:00:00.000Z",
      "PO-MOMENT": MOMENT,
    });
  });
});

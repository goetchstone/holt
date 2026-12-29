// /app/__tests__/integration/posDaysImport.integration.test.ts
//
// The POS gives a purchase order's, a receipt's, a payment's and an invoice's day, never a time.
// Where the column holds moments the import stores the instant the day began in the store's zone;
// a PO's expected date holds only a day, so it is the day at UTC midnight, as Holt's own PO
// screens store one (posDay and posCalendarDay, lib/adapters/legacyPos/shared.ts).

import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { DEFAULT_ORG_ID, invalidateAppSettingsCache } from "@/lib/appSettings";
import {
  runInvoicesImport,
  runPaymentsImport,
  runPurchaseOrdersImport,
  runReceivedItemsImport,
} from "@/lib/adapters/legacyPos/runners";

async function storeZone(timezone: string) {
  await prisma.organization.create({ data: { id: DEFAULT_ORG_ID, name: "Org", slug: "org" } });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, timezone } });
  invalidateAppSettingsCache();
}

const poRow = (poNumber: string, extra: Record<string, unknown> = {}) => ({
  Pono: poNumber,
  Supplier: "Harbor Mills",
  Podate: "1/5/2026",
  Expecteddate: "2026-02-01",
  Postatus: "Ordered",
  ...extra,
});

beforeEach(async () => {
  await resetTestDb();
  invalidateAppSettingsCache();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the POS imports store the day each date names (real DB)", () => {
  it("starts a PO's order date in the store's zone and keeps its expected date a day", async () => {
    await runPurchaseOrdersImport([poRow("PO-100")]);
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { poNumber: "PO-100" } });
    // New York with no settings row, in standard time.
    expect(po.orderDate.toISOString()).toBe("2026-01-05T05:00:00.000Z");
    expect(po.expectedDelivery?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("starts a receipt's day in the store's zone, and a re-import finds the same receipt", async () => {
    const row = poRow("PO-200", {
      Gistatus: "Received",
      Porno: "POR-9",
      "Part No": "HM-1",
      Qty: 2,
      Receivedqty: 2,
      Receiveddate: "1/9/2026",
    });
    await runReceivedItemsImport([row]);
    const again = await runReceivedItemsImport([row]);

    const records = await prisma.receivingRecord.findMany();
    expect(records).toHaveLength(1);
    expect(records[0].externalGipNo).toBe("RCV-POR-9-20260109");
    expect(records[0].receivedDate.toISOString()).toBe("2026-01-09T05:00:00.000Z");
    expect(again.receivingRecordsSkipped).toBe(1);
  });

  it("starts a payment's and an invoice's day in the store's zone", async () => {
    await prisma.salesOrder.create({
      data: { orderno: "SO-1", status: "ORDER", orderDate: new Date() },
    });
    await runPaymentsImport([
      {
        "Order Number": "SO-1",
        "Payment Code": "PC-1",
        "Payment Date": "2026-03-15",
        Modeofpayment: "Cash",
        "Payment Amount": 100,
      },
    ]);
    await runInvoicesImport([
      {
        "Invoice No": "INV-1",
        "Invoice Date": "3/16/2026",
        Memo: "SO-1",
        "Product/Service Sales Tax": 0,
        "Product/Service Quantity": 1,
      },
    ]);

    const payment = await prisma.payment.findFirstOrThrow({ where: { paymentCode: "PC-1" } });
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { invoiceNo: "INV-1" } });
    // Daylight time from March 8.
    expect(payment.paymentDate.toISOString()).toBe("2026-03-15T04:00:00.000Z");
    expect(invoice.invoiceDate.toISOString()).toBe("2026-03-16T04:00:00.000Z");
  });

  it("names a receipt by its day east of UTC too, where the day starts the evening before", async () => {
    await storeZone("Europe/Berlin");
    const row = poRow("PO-210", {
      Gistatus: "Received",
      Porno: "POR-10",
      "Part No": "HM-2",
      Qty: 1,
      Receivedqty: 1,
      Receiveddate: "1/9/2026",
    });
    await runReceivedItemsImport([row]);
    await runReceivedItemsImport([row]);

    const records = await prisma.receivingRecord.findMany();
    expect(records.map((r) => [r.externalGipNo, r.receivedDate.toISOString()])).toEqual([
      ["RCV-POR-10-20260109", "2026-01-08T23:00:00.000Z"],
    ]);
  });

  it("starts the day in the store's own zone, east of UTC on the evening before", async () => {
    await storeZone("Europe/Berlin");
    await runPurchaseOrdersImport([poRow("PO-300")]);
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { poNumber: "PO-300" } });
    expect(po.orderDate.toISOString()).toBe("2026-01-04T23:00:00.000Z");
    expect(po.expectedDelivery?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });
});

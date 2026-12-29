// /app/__tests__/integration/storeDayPoTaxReports.integration.test.ts
//
// Reports that read a day out of a column that holds moments read it on the store's clock: the
// Tax Summary's months and window (Invoice.invoiceDate), and a PO's order date on Open Orders and
// PO Gaps. A PO's expected date holds only a day, so it is late once the store's today is past it.

import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { invalidateAppSettingsCache } from "@/lib/appSettings";
import { getTaxSummary } from "@/lib/reports/taxSummary";
import { getOpenOrdersReport } from "@/lib/reports/openOrders";
import { getPoGaps } from "@/lib/reports/poGaps";
import { addDays, businessDayKey, dayKeyToDbDate } from "@/lib/reports/businessDay";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { appRouter } from "@/server/trpc/routers/_app";
import { createCallerFactory } from "@/server/trpc/trpc";
import type { TrpcContext } from "@/server/trpc/context";

const NY = "America/New_York";

beforeEach(async () => {
  await resetTestDb();
  invalidateAppSettingsCache();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the Tax Summary counts store days (real DB)", () => {
  async function invoice(invoiceNo: string, at: string, tax: number) {
    const order = await prisma.salesOrder.create({
      data: { orderno: `SO-${invoiceNo}`, status: "ORDER", orderDate: new Date(at) },
    });
    await prisma.invoice.create({
      data: { invoiceNo, invoiceDate: new Date(at), taxAmount: tax, salesOrderId: order.id },
    });
  }

  it("puts an invoice made on a January evening in January, and windows by store day", async () => {
    // 23:30 on January 31 in New York is already February in UTC.
    await invoice("JAN-EVENING", "2026-02-01T04:30:00.000Z", 10);
    // February 1, as the import now stores a day: its start in New York.
    await invoice("FEB-FIRST", "2026-02-01T05:00:00.000Z", 3);

    const all = await getTaxSummary(prisma, {
      startDate: "2026-01-01",
      endDate: "2026-02-28",
      timeZone: NY,
    });
    expect(all.byMonth).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ month: "2026-01", taxCollected: 10, invoiceCount: 1 }),
        expect.objectContaining({ month: "2026-02", taxCollected: 3, invoiceCount: 1 }),
      ]),
    );

    const january = await getTaxSummary(prisma, {
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      timeZone: NY,
    });
    expect(january.totals).toMatchObject({ taxCollected: 10, invoiceCount: 1 });
    const february = await getTaxSummary(prisma, {
      startDate: "2026-02-01",
      endDate: "2026-02-28",
      timeZone: NY,
    });
    expect(february.totals).toMatchObject({ taxCollected: 3, invoiceCount: 1 });
  });
});

describe("a PO's dates on Open Orders and PO Gaps (real DB)", () => {
  async function po(poNumber: string, orderDate: Date, expected: string | null) {
    const vendor = await prisma.vendor.create({
      data: { name: `V-${poNumber}`, pricingModel: "FLAT" },
    });
    await prisma.purchaseOrder.create({
      data: {
        poNumber,
        vendorId: vendor.id,
        status: "CONFIRMED",
        orderDate,
        expectedDelivery: expected ? dayKeyToDbDate(expected) : null,
        lineItems: { create: [{ orderedQuantity: 1, unitCost: 5 }] },
      },
    });
  }

  it("is late only once the store's today is past the expected day", async () => {
    const today = businessDayKey(new Date(), NY);
    await po("DUE-TODAY", new Date(), today);
    await po("DUE-YESTERDAY", new Date(), addDays(today, -1));
    await po("DUE-TOMORROW", new Date(), addDays(today, 1));

    const report = await getOpenOrdersReport(prisma);
    const late = Object.fromEntries(report.purchaseOrders.map((p) => [p.poNumber, p.isOverdue]));
    expect(late).toEqual({ "DUE-TODAY": false, "DUE-YESTERDAY": true, "DUE-TOMORROW": false });
    expect(report.purchaseOrders.find((p) => p.poNumber === "DUE-TODAY")?.expectedDate).toBe(today);
  });

  it("gives the order date as the store's day: a PO made on an evening is that evening's day", async () => {
    // 22:00 on January 5 in New York is January 6 in UTC.
    await po("EVENING", new Date("2026-01-06T03:00:00.000Z"), "2026-02-01");

    const open = await getOpenOrdersReport(prisma);
    expect(open.purchaseOrders.find((p) => p.poNumber === "EVENING")).toMatchObject({
      orderDate: "2026-01-05",
      expectedDate: "2026-02-01",
    });
    const gaps = await getPoGaps(prisma);
    expect(gaps.rows.find((r) => r.poNumber === "EVENING")).toMatchObject({
      orderDate: "2026-01-05",
      expectedDelivery: "2026-02-01",
    });
  });
});

describe("the reports refuse a date that isn't a day (real DB)", () => {
  async function ownerReports() {
    invalidateRoleGrantCache();
    await syncBuiltInRoles({ prisma });
    await prisma.user.create({ data: { id: "ada", email: "ada@example.com" } });
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "ADMIN" } });
    await prisma.staffMember.create({
      data: {
        userId: "ada",
        displayName: "Ada",
        email: "ada@example.com",
        role: "ADMIN",
        roleId: role.id,
        isActive: true,
      },
    });
    const ctx: TrpcContext = {
      userId: "ada",
      userEmail: "ada@example.com",
      impersonate: null,
      headers: new Headers(),
    };
    return createCallerFactory(appRouter)(ctx).reports;
  }

  it("answers a malformed date with what's wrong, not a failure", async () => {
    const reports = await ownerReports();
    for (const call of [
      () => reports.taxSummary({ startDate: "2026-13-40" }),
      () => reports.taxSummary({ endDate: "last week" }),
      () => reports.unmappedPayments({ startDate: "2026/01/05" }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringMatching(/YYYY-MM-DD/),
      });
    }
    await expect(reports.taxSummary({ startDate: "2026-01-01" })).resolves.toMatchObject({
      dateRange: { start: "2026-01-01" },
    });
  });
});

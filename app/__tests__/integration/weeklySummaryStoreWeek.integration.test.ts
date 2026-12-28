// /app/__tests__/integration/weeklySummaryStoreWeek.integration.test.ts
//
// The Weekly Summary's week is Sunday to Saturday on the store's calendar (AppSettings.timezone;
// with no settings row, America/New_York). It ran Sunday 00:00 UTC to Saturday 00:00 UTC
// inclusive, so a register sale on Saturday, which stores its instant, was left out, and the
// previous Saturday evening's counted. An imported order stores the start of its day in the
// store's zone (posDay), so it lands on its own day too. Last year is the week 364 days back.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import weeklyRoute from "@/pages/api/dashboard/weekly";

const sessionMock = getServerSession as jest.Mock;

async function get(query: Record<string, string>) {
  const res = {
    statusCode: 200,
    body: undefined as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    setHeader() {
      return this;
    },
    end() {
      return this;
    },
  };
  const req = {
    method: "GET",
    query,
    body: {},
    cookies: {},
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
  await weeklyRoute(req, res as unknown as NextApiResponse);
  return res;
}

let n = 0;
let taxonomy: { departmentId: number; vendorId: number; categoryId: number };
async function sale(orderDate: string, netPrice: number, createdBy: string | null) {
  n += 1;
  const product = await prisma.product.create({
    data: { productNumber: `SW-${n}`, name: `Piece ${n}`, ...taxonomy },
  });
  await prisma.salesOrder.create({
    data: {
      orderno: `SW-${n}`,
      status: "FULFILLED",
      orderDate: new Date(orderDate),
      storeLocation: "Main Street",
      createdBy,
      lineItems: {
        create: [
          {
            lineNumber: 1,
            productId: product.id,
            netPrice,
            cost: 0,
            orderedQuantity: 1,
            lineItemStatus: "ACTIVE",
          },
        ],
      },
    },
  });
}

beforeEach(async () => {
  await resetTestDb();
  invalidateRoleGrantCache();
  sessionMock.mockReset();
  await syncBuiltInRoles({ prisma });
  await prisma.user.create({ data: { id: "owner", email: "owner@example.com" } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "SUPER_ADMIN" } });
  await prisma.staffMember.create({
    data: { userId: "owner", displayName: "Owner", role: "SUPER_ADMIN", roleId: role.id },
  });
  sessionMock.mockResolvedValue({ user: { id: "owner", email: "owner@example.com" } });
  const dept = await prisma.department.create({ data: { name: "Living" } });
  const vendor = await prisma.vendor.create({ data: { name: "Maker" } });
  const category = await prisma.category.create({ data: { name: "Sofas", departmentId: dept.id } });
  taxonomy = { departmentId: dept.id, vendorId: vendor.id, categoryId: category.id };

  // The week of Sunday 2026-06-07, in New York (EDT, UTC-4).
  await sale("2026-06-07T04:00:00.000Z", 100, null); // imported, Sunday: its day's start
  await sale("2026-06-13T18:00:00.000Z", 200, "floor@example.com"); // Saturday 2pm
  await sale("2026-06-14T00:30:00.000Z", 300, "floor@example.com"); // Saturday 8:30pm
  // Outside it: the Saturday before at 9pm, and the next Sunday, imported.
  await sale("2026-06-07T01:00:00.000Z", 50, "floor@example.com");
  await sale("2026-06-14T04:00:00.000Z", 70, null);
  // Last year's week, from Sunday 2025-06-08: its Saturday, imported, and the Sunday after.
  await sale("2025-06-14T04:00:00.000Z", 1000, null);
  await sale("2025-06-15T04:00:00.000Z", 5000, null);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the Weekly Summary's week, on the store's calendar", () => {
  it("counts all of Saturday and none of the Saturday before", async () => {
    const res = await get({ type: "company", wow: "1", startDate: "2026-06-10" });

    expect(res.statusCode).toBe(200);
    expect(res.body.weekStart).toBe("2026-06-07");
    expect(res.body.weekEnd).toBe("2026-06-13");
    expect(res.body.weekLabel).toBe("Jun 7 – Jun 13, 2026");
    const store = res.body.rows.find((r: { entityName: string }) => r.entityName === "Main Street");
    expect(store.actual).toBe(600);
    expect(store.lastYear).toBe(1000);
  });

  it("compares with the week 364 days back", async () => {
    const res = await get({ type: "company", wow: "1", startDate: "2026-06-07" });

    expect(res.body.lastYear).toEqual({
      weekStart: "2025-06-08",
      weekEnd: "2025-06-14",
      label: "Jun 8 – Jun 14, 2025",
    });
  });

  it("refuses a startDate that isn't a day", async () => {
    const res = await get({ type: "company", wow: "1", startDate: "2026-6-7" });

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "startDate must be a date written YYYY-MM-DD." });
  });
});

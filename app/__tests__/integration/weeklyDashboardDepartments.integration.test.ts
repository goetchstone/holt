// /app/__tests__/integration/weeklyDashboardDepartments.integration.test.ts
//
// The weekly dashboard filters by the departments a screen chose, names with "&" or ","
// included. The request goes the way a browser sends it: built by weeklyDashboardSearch, read
// back by Next's own parseUrl. A name like "Accessories & Decor" used to split the query
// string and empty the report.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { parseUrl } from "next/dist/shared/lib/router/utils/parse-url";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { weeklyDashboardSearch } from "@/lib/reports/weeklyDashboardQuery";
import weeklyRoute from "@/pages/api/dashboard/weekly";

const sessionMock = getServerSession as jest.Mock;

// A Wednesday inside the Sunday-aligned week from June 7.
const SALE_DAY = new Date("2026-06-10T16:00:00Z");
const WEEK = "2026-06-07";

async function get(departments: string[]) {
  const search = weeklyDashboardSearch({
    type: "department",
    departments,
    startDate: WEEK,
    wow: true,
  });
  const url = `/api/dashboard/weekly?${search}`;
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
    query: parseUrl(url).query,
    body: {},
    cookies: {},
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
  await weeklyRoute(req, res as unknown as NextApiResponse);
  return res;
}

const salesByDepartment = (rows: { entityName: string; actual: number }[]) =>
  Object.fromEntries(rows.filter((r) => r.actual !== 0).map((r) => [r.entityName, r.actual]));

async function sellOneIn(department: string, netPrice: number, n: number) {
  const dept = await prisma.department.create({ data: { name: department } });
  const vendor = await prisma.vendor.create({ data: { name: `Maker ${n}` } });
  const category = await prisma.category.create({
    data: { name: `Category ${n}`, departmentId: dept.id },
  });
  const product = await prisma.product.create({
    data: {
      productNumber: `WK-${n}`,
      name: `Piece ${n}`,
      vendorId: vendor.id,
      departmentId: dept.id,
      categoryId: category.id,
    },
  });
  await prisma.salesOrder.create({
    data: {
      orderno: `WK-${n}`,
      status: "FULFILLED",
      orderDate: SALE_DAY,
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

  await sellOneIn("Accessories & Decor", 100, 1);
  await sellOneIn("Tables, Chairs", 200, 2);
  await sellOneIn("Rugs", 400, 3);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the weekly dashboard's department filter", () => {
  it("keeps a chosen name whole when it holds '&' or ','", async () => {
    const res = await get(["Accessories & Decor", "Tables, Chairs"]);

    expect(res.statusCode).toBe(200);
    expect(salesByDepartment(res.body.rows)).toEqual({
      "Accessories & Decor": 100,
      "Tables, Chairs": 200,
    });
    expect(res.body.availableDepartments).toEqual([
      "Accessories & Decor",
      "Rugs",
      "Tables, Chairs",
    ]);
  });

  it("reports every department when none is chosen", async () => {
    const res = await get([]);

    expect(res.statusCode).toBe(200);
    expect(salesByDepartment(res.body.rows)).toEqual({
      "Accessories & Decor": 100,
      "Tables, Chairs": 200,
      Rugs: 400,
    });
  });
});

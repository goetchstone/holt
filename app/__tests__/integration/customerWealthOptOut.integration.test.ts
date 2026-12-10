// /app/__tests__/integration/customerWealthOptOut.integration.test.ts
//
// A customer can have their wealth data removed, and it stays removed: every
// path that could bring it back (the import, the export that feeds it, a merge)
// honours the request until someone allows it again.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { getServerSession as getServerSessionNext } from "next-auth/next";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { carryWealthOptOut } from "@/lib/customers/wealthOptOut";
import wealthRoute from "@/pages/api/customers/[id]/wealth";
import importRoute from "@/pages/api/customers/windfall-import";
import exportRoute from "@/pages/api/exports/windfall-customers";

type Route = (req: NextApiRequest, res: NextApiResponse) => unknown;

async function call(
  route: Route,
  who: string,
  {
    method = "POST",
    query = {},
    body = {},
  }: { method?: string; query?: Record<string, string>; body?: object } = {},
) {
  const session = { user: { id: who, email: `${who}@example.com` } };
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
    send(value: unknown) {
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
    { method, query, body, cookies: {}, headers: {} } as unknown as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  return { status, body: payload };
}

async function makeStaff(who: string, roleKey: string) {
  await prisma.user.create({ data: { id: who, email: `${who}@example.com` } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  await prisma.staffMember.create({
    data: {
      userId: who,
      email: `${who}@example.com`,
      displayName: who,
      role: roleKey as never,
      roleId: role.id,
    },
  });
}

/** A customer with a POS code the import matches on, and wealth data. */
async function enrichedCustomer(code: string) {
  const customer = await prisma.customer.create({
    data: { firstName: "Ada", lastName: code, externalIds: { create: { externalId: code } } },
  });
  await prisma.windfallEnrichment.create({
    data: { customerId: customer.id, windfallId: `wf-${code}`, netWorth: 2_000_000 },
  });
  return customer;
}

const importRow = (code: string) => ({
  customerCode: code,
  windfallId: `wf-${code}`,
  netWorth: 3_000_000,
  recentMover: true,
});

beforeEach(async () => {
  await resetTestDb();
  await syncBuiltInRoles({ prisma });
  invalidateRoleGrantCache();
  await makeStaff("owner", "SUPER_ADMIN");
  await makeStaff("mgr", "MANAGER");
});

describe("removing a customer's wealth data", () => {
  it("deletes it, records who asked when, and audits it", async () => {
    const c = await enrichedCustomer("C-1");
    const res = await call(wealthRoute, "owner", { method: "DELETE", query: { id: String(c.id) } });
    expect(res.status).toBe(200);

    expect(await prisma.windfallEnrichment.count({ where: { customerId: c.id } })).toBe(0);
    const after = await prisma.customer.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.wealthOptOutAt).toBeInstanceOf(Date);
    expect(after.wealthOptOutBy).toBe("owner@example.com");
    const entry = await prisma.auditEntry.findFirstOrThrow({
      where: { event: "CUSTOMER_WEALTH_REMOVED" },
    });
    expect(entry).toMatchObject({ targetType: "customer", targetId: String(c.id) });
  });

  it("the import then skips them, and enriches them again once allowed", async () => {
    const c = await enrichedCustomer("C-2");
    await call(wealthRoute, "owner", { method: "DELETE", query: { id: String(c.id) } });

    await call(importRoute, "owner", { body: { rows: [importRow("C-2")] } });
    expect(await prisma.windfallEnrichment.count({ where: { customerId: c.id } })).toBe(0);

    const allowed = await call(wealthRoute, "owner", { query: { id: String(c.id) } });
    expect(allowed.status).toBe(200);
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).wealthOptOutAt,
    ).toBeNull();

    await call(importRoute, "owner", { body: { rows: [importRow("C-2")] } });
    expect(
      await prisma.windfallEnrichment.findUniqueOrThrow({ where: { customerId: c.id } }),
    ).toMatchObject({ netWorth: 3_000_000, recentMover: true });
  });

  it("leaves them out of the customer list sent for enrichment", async () => {
    await enrichedCustomer("C-3");
    const removed = await enrichedCustomer("C-4");
    await call(wealthRoute, "owner", { method: "DELETE", query: { id: String(removed.id) } });

    const res = await call(exportRoute, "owner", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.body).toContain("C-3");
    expect(res.body).not.toContain("C-4");
  });

  it("is refused without See wealth data", async () => {
    const c = await enrichedCustomer("C-5");
    const res = await call(wealthRoute, "mgr", { method: "DELETE", query: { id: String(c.id) } });
    expect(res.status).toBe(403);
    expect(await prisma.windfallEnrichment.count({ where: { customerId: c.id } })).toBe(1);
  });

  it("answers 404 for a customer that doesn't exist", async () => {
    const res = await call(wealthRoute, "owner", { method: "DELETE", query: { id: "999999" } });
    expect(res.status).toBe(404);
  });
});

describe("merging a duplicate that asked for removal", () => {
  it("passes the request to the record kept and removes its wealth data", async () => {
    const kept = await enrichedCustomer("M-1");
    const dup = await prisma.customer.create({
      data: {
        firstName: "Ada",
        lastName: "M-1",
        wealthOptOutAt: new Date("2026-12-01T00:00:00Z"),
        wealthOptOutBy: "owner@example.com",
      },
    });

    await carryWealthOptOut(prisma, dup.id, kept.id);

    expect(await prisma.windfallEnrichment.count({ where: { customerId: kept.id } })).toBe(0);
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: kept.id } })).toMatchObject({
      wealthOptOutAt: new Date("2026-12-01T00:00:00Z"),
      wealthOptOutBy: "owner@example.com",
    });
  });

  it("leaves the record kept alone when the duplicate asked for nothing", async () => {
    const kept = await enrichedCustomer("M-2");
    const dup = await enrichedCustomer("M-3");

    await carryWealthOptOut(prisma, dup.id, kept.id);

    expect(await prisma.windfallEnrichment.count({ where: { customerId: dup.id } })).toBe(0);
    expect(await prisma.windfallEnrichment.count({ where: { customerId: kept.id } })).toBe(1);
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: kept.id } })).wealthOptOutAt,
    ).toBeNull();
  });
});

// /app/__tests__/integration/purchaseJournal.integration.test.ts
//
// The purchase journal (docs/domains/purchasing.md "The purchase journal"):
//
//   - What one receive call takes in is one delivery, a receiving log (RL).
//   - Entering the vendor's invoice on it writes its journal: each account
//     group's goods to its inventory account, the invoice's freight to the
//     freight account, the total owed to accounts payable.
//   - A draft journal follows the delivery (a corrected invoice, a take-back, a
//     landed charge); a posted one locks it, and the change is refused whole.
//   - A return to the vendor is a negative PO and RL: the units leave stock now
//     and its credit memo books everything the other way.
//   - The file for the books carries posted journals only, in the vendor-bill
//     layout, and the export is in the audit trail.
//
// Real routes, real permission gates, real database; next-auth's session is
// the only mock.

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
import { DEFAULT_ORG_ID, invalidateAppSettingsCache } from "@/lib/appSettings";
import { landingPlaceId } from "@/lib/inventory/places";
import { toQty } from "@/lib/inventory/quantity";
import receiveRoute from "@/pages/api/purchasing/orders/[id]/receive";
import chargesRoute from "@/pages/api/purchasing/orders/[id]/charges/index";
import unreceiveRoute from "@/pages/api/purchasing/receiving/[id]/unreceive";
import returnRoute from "@/pages/api/purchasing/orders/[id]/return-to-vendor";
import invoiceRoute from "@/pages/api/purchasing/receiving-logs/[id]/invoice";
import journalRoute from "@/pages/api/accounting/purchase-journal/index";
import postRoute from "@/pages/api/accounting/purchase-journal/post";
import exportRoute from "@/pages/api/accounting/purchase-journal/export";

type Route = (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;

async function call(
  route: Route,
  userId: string,
  {
    method = "GET",
    query = {},
    body = {},
  }: { method?: string; query?: object; body?: object } = {},
) {
  (getServerSession as jest.Mock).mockResolvedValue({
    user: { id: userId, email: `${userId}@example.com` },
  });
  let status = 200;
  let payload: unknown;
  let text = "";
  const headers: Record<string, string> = {};
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(p: unknown) {
      payload = p;
      return this;
    },
    send(t: string) {
      text = t;
      return this;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return this;
    },
    end() {
      return this;
    },
  } as unknown as NextApiResponse;
  await route({ method, query, body, cookies: {} } as unknown as NextApiRequest, res);
  return {
    status,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    body: JSON.parse(JSON.stringify(payload ?? null)) as any,
    text,
    headers,
  };
}

async function makeStaff(userId: string, roleKey: string, enumRole = roleKey) {
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  await prisma.staffMember.create({
    data: {
      userId,
      displayName: userId,
      email: `${userId}@example.com`,
      role: enumRole as never,
      roleId: role.id,
      isActive: true,
    },
  });
}

const w = {} as {
  vendorId: number;
  storeId: number;
  sofa: number;
  rug: number;
  gl: Record<string, number>;
};

async function gl(code: string, name: string, accountType: string) {
  const row = await prisma.gLAccount.create({ data: { code, name, accountType } });
  w.gl[code] = row.id;
  return row.id;
}

beforeEach(async () => {
  await resetTestDb();
  invalidateRoleGrantCache();
  await syncBuiltInRoles({ prisma });
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Co", slug: "test-co" },
  });
  await prisma.appSettings.create({ data: { organizationId: DEFAULT_ORG_ID, timezone: "UTC" } });
  invalidateAppSettingsCache();

  await makeStaff("mia", "MANAGER"); // purchasing, cost, adjust, accounting read and post
  await prisma.role.create({
    data: {
      key: "ORDER_CLERK",
      name: "Order clerk",
      isSystem: false,
      permissions: {
        create: ["purchasing.read", "purchasing.write", "accounting.read"].map((permission) => ({
          permission,
        })),
      },
    },
  });
  await makeStaff("oli", "ORDER_CLERK", "DATA_ENTRY"); // writes POs without seeing cost

  w.gl = {};
  await gl("1-1310", "Inventory: Upholstery", "ASSET");
  await gl("1-1320", "Inventory: Rugs", "ASSET");
  await gl("2-2000", "Accounts Payable", "LIABILITY");
  await gl("5-5300", "Freight on Purchases", "EXPENSE");
  const group = (name: string, code: string) =>
    prisma.accountGroup.create({ data: { name, inventoryAccountId: w.gl[code] } });
  const upholstery = await group("Upholstery", "1-1310");
  const rugs = await group("Rugs", "1-1320");
  await prisma.systemGLMapping.createMany({
    data: [
      { section: "INVENTORY_TRANSACTIONS", label: "Accounts Payable", glAccountId: w.gl["2-2000"] },
      { section: "INVENTORY_TRANSACTIONS", label: "Freight", glAccountId: w.gl["5-5300"] },
    ],
  });

  const vendor = await prisma.vendor.create({ data: { name: "Harbor Upholstery" } });
  const dept = await prisma.department.create({ data: { name: "Living" } });
  const category = (name: string, accountGroupId: number) =>
    prisma.category.create({
      data: { name, departmentId: dept.id, trackInventory: true, accountGroupId },
    });
  const seating = await category("Seating", upholstery.id);
  const floor = await category("Floor", rugs.id);
  const product = (n: string, categoryId: number, baseCost: number) =>
    prisma.product.create({
      data: {
        productNumber: n,
        name: n,
        vendorId: vendor.id,
        departmentId: dept.id,
        categoryId,
        baseCost,
        baseRetail: baseCost * 2,
      },
    });
  w.vendorId = vendor.id;
  w.sofa = (await product("Sofa", seating.id, 800)).id;
  w.rug = (await product("Rug", floor.id, 200)).id;
  w.storeId = (
    await prisma.storeLocation.create({ data: { name: "Main", code: "MAIN", type: "STORE" } })
  ).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function po(lines: [number, number, number][]) {
  return prisma.purchaseOrder.create({
    data: {
      poNumber: `PO-T-${Math.random().toString(36).slice(2, 8)}`,
      vendorId: w.vendorId,
      status: "CONFIRMED",
      lineItems: {
        create: lines.map(([productId, orderedQuantity, unitCost]) => ({
          productId,
          orderedQuantity,
          unitCost,
        })),
      },
    },
    include: { lineItems: { orderBy: { id: "asc" } } },
  });
}

type Po = Awaited<ReturnType<typeof po>>;

async function receive(p: Po, quantities: number[]) {
  const r = await call(receiveRoute, "mia", {
    method: "POST",
    query: { id: String(p.id) },
    body: {
      storeLocationId: w.storeId,
      items: p.lineItems
        .map((l, i) => ({ purchaseOrderItemId: l.id, quantityReceived: quantities[i] ?? 0 }))
        .filter((i) => i.quantityReceived > 0),
    },
  });
  expect(r.status).toBe(200);
  return r.body as { receivingLog: { id: number; number: string }; message: string };
}

const enterInvoice = (rlId: number, body: object, who = "mia") =>
  call(invoiceRoute, who, { method: "PUT", query: { id: String(rlId) }, body });

const journalOf = (receivingLogId: number) =>
  prisma.journalEntry.findUnique({
    where: { receivingLogId },
    include: {
      lines: { orderBy: { sortOrder: "asc" }, include: { glAccount: { select: { code: true } } } },
    },
  });

const linesOf = async (receivingLogId: number) =>
  ((await journalOf(receivingLogId))?.lines ?? []).map((l) => [
    l.glAccount.code,
    Number(l.debit),
    Number(l.credit),
  ]);

const free = async (productId: number) =>
  toQty(
    (
      await prisma.inventoryPosition.aggregate({
        where: { productId, salesOrderId: null },
        _sum: { quantity: true },
      })
    )._sum.quantity,
  );

describe("a delivery is a receiving log", () => {
  it("groups what one receive call took in, and names it in the answer and on the PO's receipts", async () => {
    const p = await po([
      [w.sofa, 2, 800],
      [w.rug, 3, 200],
    ]);
    const first = await receive(p, [2, 1]);
    expect(first.receivingLog.number).toMatch(/^RL\d{6}$/);
    expect(first.message).toContain(`on ${first.receivingLog.number}`);
    const second = await receive(p, [0, 2]);
    expect(second.receivingLog.id).not.toBe(first.receivingLog.id);

    const rows = await prisma.receivingRecord.findMany({
      where: { purchaseOrderId: p.id },
      orderBy: { id: "asc" },
      select: { receivingLogId: true },
    });
    expect(rows.map((r) => r.receivingLogId)).toEqual([
      first.receivingLog.id,
      first.receivingLog.id,
      second.receivingLog.id,
    ]);
  });
});

describe("entering the vendor's invoice", () => {
  it("writes a draft journal dated the invoice's day: goods per inventory account, freight, and what's owed", async () => {
    const p = await po([
      [w.sofa, 2, 800],
      [w.rug, 3, 200],
    ]);
    const { receivingLog } = await receive(p, [2, 3]);
    const r = await enterInvoice(receivingLog.id, {
      invoiceReference: "INV-4471",
      invoiceDate: "2026-12-09",
      freight: "48.50",
    });
    expect(r.status).toBe(200);

    const journal = await journalOf(receivingLog.id);
    expect(journal).toMatchObject({
      journalNumber: `PJ-${receivingLog.number}`,
      journalType: "PURCHASING",
      status: "DRAFT",
    });
    expect(journal?.journalDate.toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(Number(journal?.totalDebits)).toBe(2248.5);
    expect(Number(journal?.totalCredits)).toBe(2248.5);
    expect(await linesOf(receivingLog.id)).toEqual([
      ["1-1320", 600, 0],
      ["1-1310", 1600, 0],
      ["5-5300", 48.5, 0],
      ["2-2000", 0, 2248.5],
    ]);
  });

  it("stores every amount as exact cents, never a float's 17 digits", async () => {
    // Written as plain numbers, 904.56 and 8891.29 land as 904.5599999999999 and
    // 8891.290000000001 in a Decimal column with no scale.
    const p = await po([
      [w.sofa, 2, 452.28],
      [w.rug, 1, 8891.29],
    ]);
    const { receivingLog } = await receive(p, [2, 1]);
    await enterInvoice(receivingLog.id, { invoiceReference: "INV-5", invoiceDate: "2026-12-09" });
    const stored = await prisma.$queryRaw<{ amounts: string[] }[]>`
      SELECT array_agg(v::text ORDER BY v) AS amounts FROM (
        SELECT l.debit AS v FROM "JournalEntryLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
          WHERE j."receivingLogId" = ${receivingLog.id} AND l.debit <> 0
        UNION ALL SELECT l.credit FROM "JournalEntryLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
          WHERE j."receivingLogId" = ${receivingLog.id} AND l.credit <> 0
        UNION ALL SELECT "totalDebits" FROM "JournalEntry" WHERE "receivingLogId" = ${receivingLog.id}
      ) amounts`;
    expect(stored[0].amounts.map((a) => a.replace(/0+$/, ""))).toEqual([
      "904.56",
      "8891.29",
      "9795.85",
      "9795.85",
    ]);
  });

  it("rewrites the draft when the invoice is entered again", async () => {
    const p = await po([[w.sofa, 1, 800]]);
    const { receivingLog } = await receive(p, [1]);
    await enterInvoice(receivingLog.id, { invoiceReference: "INV-1", invoiceDate: "2026-12-09" });
    const r = await enterInvoice(receivingLog.id, {
      invoiceReference: "INV-1A",
      invoiceDate: "2026-12-10",
      freight: 20,
    });
    expect(r.status).toBe(200);
    expect(await prisma.journalEntry.count({ where: { journalType: "PURCHASING" } })).toBe(1);
    expect(await linesOf(receivingLog.id)).toEqual([
      ["1-1310", 800, 0],
      ["5-5300", 20, 0],
      ["2-2000", 0, 820],
    ]);
  });

  it("is refused, with nothing written, while accounts payable is unmapped", async () => {
    await prisma.systemGLMapping.updateMany({
      where: { label: "Accounts Payable" },
      data: { glAccountId: null },
    });
    const p = await po([[w.sofa, 1, 800]]);
    const { receivingLog } = await receive(p, [1]);
    const r = await enterInvoice(receivingLog.id, {
      invoiceReference: "INV-9",
      invoiceDate: "2026-12-09",
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Accounts Payable");
    const rl = await prisma.receivingLog.findUniqueOrThrow({ where: { id: receivingLog.id } });
    expect(rl.invoiceReference).toBeNull();
    expect(await journalOf(receivingLog.id)).toBeNull();
  });

  it("needs View cost, as a landed charge does", async () => {
    const p = await po([[w.sofa, 1, 800]]);
    const { receivingLog } = await receive(p, [1]);
    const r = await enterInvoice(
      receivingLog.id,
      { invoiceReference: "INV-2", invoiceDate: "2026-12-09" },
      "oli",
    );
    expect(r.status).toBe(403);
  });
});

describe("a draft follows the delivery; a posted journal locks it", () => {
  it("a take-back rewrites the draft, and once posted is refused with its stock untouched", async () => {
    const p = await po([[w.sofa, 3, 800]]);
    const { receivingLog } = await receive(p, [3]);
    await enterInvoice(receivingLog.id, { invoiceReference: "INV-3", invoiceDate: "2026-12-09" });
    const receipt = await prisma.receivingRecord.findFirstOrThrow({
      where: { receivingLogId: receivingLog.id },
    });

    const back = await call(unreceiveRoute, "mia", {
      method: "POST",
      query: { id: String(receipt.id) },
      body: { quantity: 1 },
    });
    expect(back.status).toBe(200);
    expect(await linesOf(receivingLog.id)).toEqual([
      ["1-1310", 1600, 0],
      ["2-2000", 0, 1600],
    ]);

    const posted = await call(postRoute, "mia", {
      method: "POST",
      body: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(posted.body).toEqual({ posted: 1 });
    const before = await free(w.sofa);
    const refused = await call(unreceiveRoute, "mia", {
      method: "POST",
      query: { id: String(receipt.id) },
      body: { quantity: 1 },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("posted");
    expect(await free(w.sofa)).toBe(before);
    expect(
      Number(
        (await prisma.receivingRecord.findUniqueOrThrow({ where: { id: receipt.id } }))
          .quantityReceived,
      ),
    ).toBe(2);
  });

  it("a landed charge moves the draft's goods line, and is refused once the journal is posted", async () => {
    const p = await po([[w.sofa, 2, 800]]);
    const { receivingLog } = await receive(p, [2]);
    await enterInvoice(receivingLog.id, { invoiceReference: "INV-4", invoiceDate: "2026-12-09" });
    const added = await call(chargesRoute, "mia", {
      method: "POST",
      query: { id: String(p.id) },
      body: { description: "Crating", amount: 60, splitBy: "VALUE" },
    });
    expect(added.status).toBe(201);
    expect(await linesOf(receivingLog.id)).toEqual([
      ["1-1310", 1660, 0],
      ["2-2000", 0, 1660],
    ]);

    await call(postRoute, "mia", {
      method: "POST",
      body: { from: "2026-12-09", to: "2026-12-09" },
    });
    const refused = await call(chargesRoute, "mia", {
      method: "POST",
      query: { id: String(p.id) },
      body: { description: "Duty", amount: 40, splitBy: "VALUE" },
    });
    expect(refused.status).toBe(409);
    expect(await prisma.purchaseOrderCharge.count({ where: { purchaseOrderId: p.id } })).toBe(1);
  });

  it("an RL left with nothing on it and no invoice goes", async () => {
    const p = await po([[w.sofa, 1, 800]]);
    const { receivingLog } = await receive(p, [1]);
    const receipt = await prisma.receivingRecord.findFirstOrThrow({
      where: { receivingLogId: receivingLog.id },
    });
    await call(unreceiveRoute, "mia", {
      method: "POST",
      query: { id: String(receipt.id) },
      body: { quantity: 1 },
    });
    expect(await prisma.receivingLog.findUnique({ where: { id: receivingLog.id } })).toBeNull();
  });
});

describe("a return to the vendor", () => {
  async function receivedSofas() {
    const p = await po([[w.sofa, 3, 800]]);
    await receive(p, [3]);
    const place = await landingPlaceId(prisma, w.storeId, "RECEIVING");
    return { p, place };
  }

  it("is a negative PO and RL: the units leave free stock now, and its credit books the other way", async () => {
    const { p, place } = await receivedSofas();
    const before = await free(w.sofa);
    const r = await call(returnRoute, "mia", {
      method: "POST",
      query: { id: String(p.id) },
      body: {
        storeLocationId: w.storeId,
        stockLocationId: place,
        lines: [{ purchaseOrderItemId: p.lineItems[0].id, quantity: 1 }],
        vendorReference: "RMA-77",
      },
    });
    expect(r.status).toBe(201);
    expect(await free(w.sofa)).toBe(before - 1);
    const returnPo = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: r.body.purchaseOrderId },
      include: { lineItems: true },
    });
    expect(returnPo).toMatchObject({
      isReturn: true,
      vendorReference: "RMA-77",
      vendorId: w.vendorId,
    });
    const rl = await prisma.receivingLog.findUniqueOrThrow({
      where: { id: r.body.receivingLog.id },
    });
    expect(rl.isReturn).toBe(true);
    const moved = await prisma.stockMovement.findFirst({
      where: { reason: "VENDOR_RETURN", sourceId: returnPo.id },
    });
    expect(Number(moved?.quantity)).toBe(1);

    const credit = await enterInvoice(rl.id, {
      invoiceReference: "CM-88",
      invoiceDate: "2026-12-10",
    });
    expect(credit.status).toBe(200);
    expect(await linesOf(rl.id)).toEqual([
      ["1-1310", 0, 800],
      ["2-2000", 800, 0],
    ]);

    // Its units went the other way: it is neither received nor taken back like a receipt.
    const receiveIt = await call(receiveRoute, "mia", {
      method: "POST",
      query: { id: String(returnPo.id) },
      body: {
        storeLocationId: w.storeId,
        items: [{ purchaseOrderItemId: returnPo.lineItems[0].id, quantityReceived: 1 }],
      },
    });
    expect(receiveIt.status).toBe(400);
    const receipt = await prisma.receivingRecord.findFirstOrThrow({
      where: { receivingLogId: rl.id },
    });
    const takeBack = await call(unreceiveRoute, "mia", {
      method: "POST",
      query: { id: String(receipt.id) },
      body: { quantity: 1 },
    });
    expect(takeBack.status).toBe(409);
  });

  it("refuses more than is free at the place, and writes nothing", async () => {
    const { p, place } = await receivedSofas();
    const r = await call(returnRoute, "mia", {
      method: "POST",
      query: { id: String(p.id) },
      body: {
        storeLocationId: w.storeId,
        stockLocationId: place,
        lines: [{ purchaseOrderItemId: p.lineItems[0].id, quantity: 5 }],
      },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("Only 3");
    expect(await prisma.purchaseOrder.count({ where: { isReturn: true } })).toBe(0);
  });
});

describe("the purchase journal screen and the file for the books", () => {
  it("lists deliveries awaiting an invoice, then exports posted journals only, a return negative, and audits it", async () => {
    const p = await po([
      [w.sofa, 2, 800],
      [w.rug, 1, 200],
    ]);
    const a = await receive(p, [2, 0]);
    const b = await receive(p, [0, 1]);

    const awaiting = await call(journalRoute, "mia", { query: { view: "awaiting" } });
    expect(awaiting.body.rows.map((r: { number: string }) => r.number)).toEqual([
      a.receivingLog.number,
      b.receivingLog.number,
    ]);

    await enterInvoice(a.receivingLog.id, {
      invoiceReference: "INV-10",
      invoiceDate: "2026-12-02",
      freight: 35,
    });
    await enterInvoice(b.receivingLog.id, {
      invoiceReference: "Paid by card",
      invoiceDate: "2026-12-03",
    });
    await call(postRoute, "mia", {
      method: "POST",
      body: { from: "2026-12-02", to: "2026-12-02" },
    });

    const file = await call(exportRoute, "mia", {
      query: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(file.status).toBe(200);
    expect(file.headers["x-drafts-left-out"]).toBe("1");
    expect(file.headers["content-disposition"]).toContain("PrchJrnl12312026.txt");
    expect(file.text.split("\r\n").filter(Boolean)).toEqual([
      `Harbor Upholstery\t\t\t12/02/2026\tINV-10\tRL# ${a.receivingLog.number}\t\t1-1310\t1600.00`,
      `Harbor Upholstery\t\t\t12/02/2026\tINV-10\tRL# ${a.receivingLog.number}\t\t5-5300\t35.00`,
    ]);
    const audited = await prisma.auditEntry.findFirst({ where: { event: "DATA_EXPORTED" } });
    expect(audited?.summary).toContain("Purchase journal");

    const journal = await call(journalRoute, "mia", {
      query: { view: "journal", from: "2026-12-01", to: "2026-12-31" },
    });
    expect(
      journal.body.rows.map((r: { number: string; journal: { status: string } }) => [
        r.number,
        r.journal.status,
      ]),
    ).toEqual([
      [a.receivingLog.number, "POSTED"],
      [b.receivingLog.number, "DRAFT"],
    ]);
  });
});

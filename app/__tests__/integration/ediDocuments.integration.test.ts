// /app/__tests__/integration/ediDocuments.integration.test.ts
//
// EDI on the purchasing flow (docs/domains/edi.md), against the real database
// and through the real routes and their gates:
//
//   - a purchase order written as an X12 850 file, numbered and kept;
//   - a vendor's file read back in: its acknowledgment (855) confirms the PO
//     with their order number and dates, its receipt (997) marks our file as
//     read by their system, and a receipt for THEIR file is written;
//   - every refusal that keeps a file from being written or applied wrongly;
//   - the store's and a vendor's EDI identity as settings.
//
// The files compared here are written out by hand from the documents' layouts.
// next-auth's session is the only mock.

jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(),
  getServerSession: jest.fn(),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import type { Prisma } from "@prisma/client";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { syncBuiltInRoles } from "@/lib/auth/builtInRoles";
import { invalidateRoleGrantCache } from "@/lib/auth/permissionResolver";
import { DEFAULT_ORG_ID, invalidateAppSettingsCache } from "@/lib/appSettings";
import { applyInbound, writePurchaseOrder850 } from "@/lib/edi/ediDocuments";
import { planVendorMerge } from "@/lib/vendors/mergeVendor";
import poEdiRoute from "@/pages/api/purchasing/orders/[id]/edi";
import documentRoute from "@/pages/api/purchasing/edi/[documentId]";
import inboundRoute from "@/pages/api/purchasing/edi/inbound";
import settingsRoute from "@/pages/api/admin/settings/index";
import vendorRoute from "@/pages/api/vendors/[id]";

type Route = (req: NextApiRequest, res: NextApiResponse) => Promise<unknown> | unknown;

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Record<string, unknown>;
}

async function call(
  route: Route,
  userId: string,
  {
    method = "GET",
    query = {},
    body = {},
  }: { method?: string; query?: object; body?: object } = {},
): Promise<Reply> {
  (getServerSession as jest.Mock).mockResolvedValue({
    user: { id: userId, email: `${userId}@example.com` },
  });
  let status = 200;
  let payload: unknown = null;
  const headers: Record<string, unknown> = {};
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(p: unknown) {
      payload = p;
      return this;
    },
    send(p: unknown) {
      payload = p;
      return this;
    },
    setHeader(name: string, value: unknown) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    end() {
      return this;
    },
  } as unknown as NextApiResponse;
  await route({ method, query, body, cookies: {}, headers: {} } as unknown as NextApiRequest, res);
  return { status, body: payload, headers };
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

const customRole = (key: string, permissions: string[]) =>
  prisma.role.create({
    data: {
      key,
      name: key,
      isSystem: false,
      permissions: { create: permissions.map((permission) => ({ permission })) },
    },
  });

const w = {} as {
  fern: { id: number };
  quarry: { id: number };
  harrow: { id: number };
  sofa: { id: number };
  chair: { id: number };
  lamp: { id: number };
  warehouse: { id: number };
};

/** When the store writes a file, and when it reads the vendor's. The store keeps UTC here. */
const WRITTEN = new Date("2026-11-28T15:00:00Z");
const READ = new Date("2026-11-30T10:00:00Z");

const file = (segments: string[]) => segments.map((s) => `${s}~`).join("");
const pad9 = (n: number) => String(n).padStart(9, "0");
const pad15 = (id: string) => id.padEnd(15, " ");

/** The 850 Holt writes for the standard PO below, by hand. */
const expected850 = (poNumber: string, control: number) =>
  file([
    `ISA*00*          *00*          *ZZ*LINDENROW      *01*123456789      *261128*1500*U*00401*${pad9(control)}*0*T*>`,
    `GS*PO*LINDENROW*123456789*20261128*1500*${control}*X*004010`,
    "ST*850*0001",
    `BEG*00*SA*${poNumber}**20261128`,
    "DTM*002*20261219",
    "N9*L1*NOTES",
    "MSG*Dock door 2",
    "N1*BY*Linden Row Home*91*FB-2207",
    "N1*ST*Linden Row Warehouse",
    "N3*400 Depot Street",
    "N4*Springfield*IL*62701",
    "PO1*1*2*EA*812**VP*SOFA-88*BP*FB-SOFA",
    "PID*F****Ashby sofa",
    "PO1*2*4*EA*400.5**VP*FB-CHAIR",
    "PID*F****Ashby chair",
    "CTT*2",
    "SE*15*0001",
    `GE*1*${control}`,
    `IEA*1*${pad9(control)}`,
  ]);

interface AckOptions {
  control?: number;
  type?: string;
  vendorOrder?: string;
  test?: boolean;
  sender?: string;
  senderQualifier?: string;
  receiver?: string;
}

/** One acknowledgment's lines, as a vendor's system writes them. */
const ackBody = (poNumber: string, set: string, type: string, vendorOrder: string) => [
  `ST*855*${set}`,
  `BAK*00*${type}*${poNumber}*20261128****${vendorOrder}*20261130`,
  "DTM*068*20261210",
  "PO1*1*2*EA*812**VP*SOFA-88",
  "ACK*IA*2*EA*068*20261210",
  "PO1*2*4*EA*400.5**VP*FB-CHAIR",
  "ACK*IB*4*EA*068*20261220",
  "CTT*2",
  `SE*9*${set}`,
];

/** A vendor's file holding an acknowledgment for each PO number given. */
function vendorFile(poNumbers: string[], options: AckOptions = {}): string {
  const {
    control = 777,
    type = "AC",
    vendorOrder = "SO-55012",
    test = true,
    sender = "123456789",
    senderQualifier = "01",
    receiver = "LINDENROW",
  } = options;
  return file([
    `ISA*00*          *00*          *${senderQualifier}*${pad15(sender)}*ZZ*${pad15(receiver)}*261130*0915*U*00401*${pad9(control)}*0*${test ? "T" : "P"}*>`,
    `GS*PR*${sender}*${receiver}*20261130*0915*${control}*X*004010`,
    ...poNumbers.flatMap((poNumber, i) =>
      ackBody(poNumber, String(i + 1).padStart(4, "0"), type, vendorOrder),
    ),
    `GE*${poNumbers.length}*${control}`,
    `IEA*1*${pad9(control)}`,
  ]);
}

/** Their system's receipt for OUR file number `answers`. */
const vendorReceipt = (answers: number, code = "A", control = 801) =>
  file([
    `ISA*00*          *00*          *01*123456789      *ZZ*LINDENROW      *261129*0800*U*00401*${pad9(control)}*0*T*>`,
    `GS*FA*123456789*LINDENROW*20261129*0800*${control}*X*004010`,
    "ST*997*0001",
    `AK1*PO*${answers}`,
    "AK2*850*0001",
    `AK5*${code}`,
    `AK9*${code}*1*1*1`,
    "SE*6*0001",
    `GE*1*${control}`,
    `IEA*1*${pad9(control)}`,
  ]);

let sequence = 0;
/** A purchase order to Fernbrook, as a buyer wrote it: two lines and one cancelled (zero) line. */
async function makePo(over: Partial<Prisma.PurchaseOrderUncheckedCreateInput> = {}) {
  sequence += 1;
  return prisma.purchaseOrder.create({
    data: {
      poNumber: `PO-EDI-${String(sequence).padStart(3, "0")}`,
      vendorId: w.fern.id,
      status: "SUBMITTED",
      orderDate: WRITTEN,
      expectedDelivery: new Date("2026-12-19T00:00:00Z"),
      shipToLocationId: w.warehouse.id,
      notes: "Dock door 2",
      lineItems: {
        create: [
          {
            productId: w.sofa.id,
            partNo: "SOFA-88",
            productName: "Ashby sofa",
            orderedQuantity: 2,
            unitCost: 812,
          },
          {
            productId: w.chair.id,
            partNo: "FB-CHAIR",
            productName: "Ashby chair",
            orderedQuantity: 4,
            unitCost: 400.5,
          },
          // Cancelled at source: a zero-quantity line (rule 31).
          {
            productId: w.chair.id,
            partNo: "FB-CHAIR",
            productName: "Ashby chair",
            orderedQuantity: 0,
            unitCost: 400.5,
          },
        ],
      },
      ...over,
    },
    select: { id: true, poNumber: true },
  });
}

const poNow = (id: number) =>
  prisma.purchaseOrder.findUniqueOrThrow({
    where: { id },
    select: {
      status: true,
      vendorAckNumber: true,
      vendorAckDate: true,
      estimatedShipDate: true,
      expectedDelivery: true,
    },
  });

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

async function storeIdentity(identity: { ediQualifier: string | null; ediId: string | null }) {
  await prisma.appSettings.update({ where: { organizationId: DEFAULT_ORG_ID }, data: identity });
  invalidateAppSettingsCache();
}

beforeAll(async () => {
  await resetTestDb();
  invalidateRoleGrantCache();
  await syncBuiltInRoles({ prisma });
  await prisma.organization.create({
    data: { id: DEFAULT_ORG_ID, name: "Test Co", slug: "test-co" },
  });
  await prisma.appSettings.create({
    data: {
      organizationId: DEFAULT_ORG_ID,
      companyName: "Linden Row Home",
      timezone: "UTC",
      ediQualifier: "ZZ",
      ediId: "LINDENROW",
    },
  });
  invalidateAppSettingsCache();

  // An admin on file, so the bootstrap safeguard is off and each refusal is a real one.
  await makeStaff("ada", "ADMIN");
  await makeStaff("wes", "WAREHOUSE");
  // Writes purchase orders without seeing cost.
  await customRole("ORDER_CLERK", ["purchasing.read", "purchasing.write"]);
  await makeStaff("oli", "ORDER_CLERK", "DATA_ENTRY");
  // Opens purchase orders and nothing more.
  await customRole("LOOKER", ["purchasing.read"]);
  await makeStaff("lou", "LOOKER", "DATA_ENTRY");
  invalidateRoleGrantCache();

  const dept = await prisma.department.create({ data: { name: "Living" } });
  const cat = await prisma.category.create({ data: { name: "Seating", departmentId: dept.id } });
  w.fern = await prisma.vendor.create({
    data: {
      name: "Fernbrook Upholstery",
      accountNumber: "FB-2207",
      ediQualifier: "01",
      ediId: "123456789",
    },
  });
  w.quarry = await prisma.vendor.create({ data: { name: "Quarry Hill" } });
  w.harrow = await prisma.vendor.create({
    data: { name: "Harrow Lighting", ediQualifier: "ZZ", ediId: "HARROW", ediLive: true },
  });
  const product = (vendorId: number, productNumber: string, name: string) =>
    prisma.product.create({
      data: {
        productNumber,
        name,
        vendorId,
        baseCost: 100,
        departmentId: dept.id,
        categoryId: cat.id,
      },
    });
  w.sofa = await product(w.fern.id, "FB-SOFA", "Ashby sofa");
  w.chair = await product(w.fern.id, "FB-CHAIR", "Ashby chair");
  w.lamp = await product(w.harrow.id, "HL-LAMP", "Harrow lamp");
  w.warehouse = await prisma.storeLocation.create({
    data: {
      name: "Linden Row Warehouse",
      code: "WH",
      type: "WAREHOUSE",
      address: "400 Depot Street",
      city: "Springfield",
      state: "IL",
      zip: "62701",
    },
  });
});

beforeEach(async () => {
  // Each case counts its files from 1.
  await prisma.ediDocument.deleteMany();
  await storeIdentity({ ediQualifier: "ZZ", ediId: "LINDENROW" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("a purchase order written as an EDI file", () => {
  it("is the PO as its vendor's system reads it, kept under the next number in the store's count", async () => {
    const po = await makePo();

    const first = await writePurchaseOrder850(po.id, "ada@example.com", true, WRITTEN);
    expect(first.content).toBe(expected850(po.poNumber, 1));
    expect(first.filename).toBe(`${po.poNumber}-850-1.edi`);

    // Written again, it is a new file with the next number: a vendor's system
    // refuses a number it has already seen.
    const second = await writePurchaseOrder850(po.id, "ada@example.com", true, WRITTEN);
    expect(second.content).toBe(expected850(po.poNumber, 2));

    const kept = await prisma.ediDocument.findMany({ orderBy: { id: "asc" } });
    expect(
      kept.map((d) => [d.direction, d.transactionSet, d.controlNumber, d.purchaseOrderId, d.test]),
    ).toEqual([
      ["OUTBOUND", "850", 1, po.id, true],
      ["OUTBOUND", "850", 2, po.id, true],
    ]);
    expect(kept[0].content).toBe(first.content);
    expect(kept[0].withCost).toBe(true);
    expect(kept[0].createdBy).toBe("ada@example.com");
    // Writing a file sends nothing: the PO is where it was.
    expect((await poNow(po.id)).status).toBe("SUBMITTED");
  });

  it("counts each vendor's files on its own, and marks a Live vendor's as live", async () => {
    await writePurchaseOrder850((await makePo()).id, null, true, WRITTEN);
    const harrowPo = await makePo({
      vendorId: w.harrow.id,
      notes: null,
      expectedDelivery: null,
      shipToLocationId: null,
      lineItems: {
        create: [
          {
            productId: w.lamp.id,
            partNo: "HL-LAMP",
            productName: "Harrow lamp",
            orderedQuantity: 3,
            unitCost: 60,
          },
        ],
      },
    });

    const live = await writePurchaseOrder850(harrowPo.id, null, true, WRITTEN);

    expect(live.content).toBe(
      file([
        "ISA*00*          *00*          *ZZ*LINDENROW      *ZZ*HARROW         *261128*1500*U*00401*000000001*0*P*>",
        "GS*PO*LINDENROW*HARROW*20261128*1500*1*X*004010",
        "ST*850*0001",
        `BEG*00*SA*${harrowPo.poNumber}**20261128`,
        "N1*BY*Linden Row Home",
        // The vendor's number and ours are the same: said once.
        "PO1*1*3*EA*60**VP*HL-LAMP",
        "PID*F****Harrow lamp",
        "CTT*1",
        "SE*7*0001",
        "GE*1*1",
        "IEA*1*000000001",
      ]),
    );
  });

  it("goes through the route for a writer, with prices only for one who may see cost", async () => {
    const po = await makePo();

    const withCost = await call(poEdiRoute, "ada", {
      method: "POST",
      query: { id: String(po.id) },
    });
    expect(withCost.status).toBe(201);
    expect(withCost.body.filename).toBe(`${po.poNumber}-850-1.edi`);

    const noCost = await call(poEdiRoute, "oli", { method: "POST", query: { id: String(po.id) } });
    expect(noCost.status).toBe(201);
    const stripped = await prisma.ediDocument.findUniqueOrThrow({ where: { id: noCost.body.id } });
    expect(stripped.withCost).toBe(false);
    // On the lines themselves: the file's own time of day can read "1812".
    expect(stripped.content.split("~").filter((segment) => segment.startsWith("PO1"))).toEqual([
      "PO1*1*2*EA***VP*SOFA-88*BP*FB-SOFA",
      "PO1*2*4*EA***VP*FB-CHAIR",
    ]);

    // Saved as a file, unchanged.
    const saved = await call(documentRoute, "oli", {
      query: { documentId: String(noCost.body.id) },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toBe(stripped.content);
    expect(saved.headers["content-disposition"]).toBe(
      `attachment; filename="${po.poNumber}-850-2.edi"`,
    );
    // The one written with costs is read back only with "View cost".
    const costly = await call(documentRoute, "oli", {
      query: { documentId: String(withCost.body.id) },
    });
    expect(costly.status).toBe(403);
    expect(costly.body.error).toMatch(/carries costs/);
    expect(
      (await call(documentRoute, "ada", { query: { documentId: String(withCost.body.id) } }))
        .status,
    ).toBe(200);
  });

  it("is refused to someone who only views purchase orders, who still sees what was exchanged", async () => {
    const po = await makePo();
    await writePurchaseOrder850(po.id, "ada@example.com", true, WRITTEN);

    expect(
      (await call(poEdiRoute, "lou", { method: "POST", query: { id: String(po.id) } })).status,
    ).toBe(403);
    expect(await prisma.ediDocument.count()).toBe(1);

    const page = await call(poEdiRoute, "lou", { query: { id: String(po.id) } });
    expect(page.status).toBe(200);
    expect(page.body.setupProblem).toBeNull();
    expect(page.body.test).toBe(true);
    expect(page.body.documents).toEqual([
      expect.objectContaining({
        direction: "OUTBOUND",
        transactionSet: "850",
        controlNumber: 1,
        test: true,
        receivedAt: null,
      }),
    ]);
  });

  it("is not written until the store and the vendor each have an EDI identity, and says where to set it", async () => {
    const po = await makePo();
    const quarryPo = await makePo({ vendorId: w.quarry.id });
    const post = (id: number) =>
      call(poEdiRoute, "ada", { method: "POST", query: { id: String(id) } });

    const noVendorId = await post(quarryPo.id);
    expect(noVendorId.status).toBe(409);
    expect(noVendorId.body.error).toBe(
      "Quarry Hill has no EDI id. Enter the one they gave you on the vendor (Inventory → Vendors).",
    );
    expect(
      (await call(poEdiRoute, "ada", { query: { id: String(quarryPo.id) } })).body.setupProblem,
    ).toBe(noVendorId.body.error);

    await storeIdentity({ ediQualifier: null, ediId: null });
    const noStoreId = await post(po.id);
    expect(noStoreId.status).toBe(409);
    expect(noStoreId.body.error).toBe(
      "Your store's EDI id isn't set. An admin enters it in Admin → Settings, under EDI with vendors.",
    );
    // Half an identity is none.
    await storeIdentity({ ediQualifier: "ZZ", ediId: null });
    expect((await post(po.id)).status).toBe(409);

    expect(await prisma.ediDocument.count()).toBe(0);
  });

  it("is refused for a PO that is not sent to a vendor as it stands", async () => {
    const post = (id: number) =>
      call(poEdiRoute, "ada", { method: "POST", query: { id: String(id) } });

    const cancelled = await post((await makePo({ status: "CANCELLED" })).id);
    expect([cancelled.status, cancelled.body.error]).toEqual([
      409,
      "A cancelled purchase order can't be sent.",
    ]);
    const vendorReturn = await post((await makePo({ isReturn: true })).id);
    expect([vendorReturn.status, vendorReturn.body.error]).toEqual([
      409,
      "A vendor return isn't sent as a purchase order.",
    ]);
    const empty = await post((await makePo({ lineItems: { create: [] } })).id);
    expect([empty.status, empty.body.error]).toEqual([
      409,
      "This purchase order has no lines to send.",
    ]);
    // A line nobody can order: no number of the vendor's and no catalog item.
    const unnamed = await post(
      (
        await makePo({
          lineItems: {
            create: [{ productName: "Custom ottoman", orderedQuantity: 1, unitCost: 300 }],
          },
        })
      ).id,
    );
    expect(unnamed.status).toBe(409);
    expect(unnamed.body.error).toMatch(/^Line 1 \(Custom ottoman\) has no part number/);
    expect((await post(999_999)).status).toBe(404);
    expect(await prisma.ediDocument.count()).toBe(0);
  });
});

describe("a vendor's file read back in", () => {
  it("is shown before it is applied: what it says, what it will do, and nothing written", async () => {
    const po = await makePo();

    const preview = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorFile([po.poNumber]) },
    });

    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({
      vendor: { id: w.fern.id, name: "Fernbrook Upholstery" },
      test: true,
      problems: [],
      items: [
        {
          kind: "ACKNOWLEDGMENT",
          purchaseOrder: { id: po.id, poNumber: po.poNumber },
          says: [
            `About purchase order ${po.poNumber}.`,
            "Accepted as their order SO-55012.",
            "Ships 2026-12-10.",
            "1 of 2 lines accepted as sent.",
            "Line 2 (FB-CHAIR): backordered 4, ships 2026-12-20",
          ],
          willDo: `Confirms ${po.poNumber} with their order number SO-55012, ship date 2026-12-10.`,
          problem: null,
        },
      ],
    });
    expect(await prisma.ediDocument.count()).toBe(0);
    expect(await poNow(po.id)).toMatchObject({ status: "SUBMITTED", vendorAckNumber: null });
  });

  it("confirms the PO with their number and dates, keeps the file, and writes the receipt to send back", async () => {
    const po = await makePo();
    await writePurchaseOrder850(po.id, "ada@example.com", true, WRITTEN);

    const applied = await applyInbound(vendorFile([po.poNumber]), "wes@example.com", READ);

    const now = await poNow(po.id);
    expect(now.status).toBe("CONFIRMED");
    expect(now.vendorAckNumber).toBe("SO-55012");
    expect(day(now.vendorAckDate)).toBe("2026-11-30");
    expect(day(now.estimatedShipDate)).toBe("2026-12-10");
    // The file gave no arrival date: the one the buyer asked for stands.
    expect(day(now.expectedDelivery)).toBe("2026-12-19");

    const kept = await prisma.ediDocument.findMany({ orderBy: { id: "asc" } });
    expect(
      kept.map((d) => [
        d.direction,
        d.transactionSet,
        d.controlNumber,
        d.purchaseOrderId,
        d.answers,
      ]),
    ).toEqual([
      ["OUTBOUND", "850", 1, po.id, null],
      ["INBOUND", "855", 777, po.id, null],
      // Ours, numbered in the store's own count to this vendor, answering their file.
      ["OUTBOUND", "997", 2, po.id, 777],
    ]);
    expect(kept[1].content).toBe(vendorFile([po.poNumber]));
    expect(kept[1].createdBy).toBe("wes@example.com");
    expect(applied.receiptDocumentId).toBe(kept[2].id);
    expect(kept[2].content).toBe(
      file([
        "ISA*00*          *00*          *ZZ*LINDENROW      *01*123456789      *261130*1000*U*00401*000000002*0*T*>",
        "GS*FA*LINDENROW*123456789*20261130*1000*2*X*004010",
        "ST*997*0001",
        "AK1*PR*777",
        "AK2*855*0001",
        "AK5*A",
        "AK9*A*1*1*1",
        "SE*6*0001",
        "GE*1*2",
        "IEA*1*000000002",
      ]),
    );
  });

  it("is applied through the route by someone who may record an acknowledgment, and by nobody else", async () => {
    const po = await makePo({ status: "DRAFT" });
    const send = (who: string) =>
      call(inboundRoute, who, {
        method: "POST",
        body: { content: vendorFile([po.poNumber]), apply: true },
      });

    expect((await send("lou")).status).toBe(403);
    expect(await prisma.ediDocument.count()).toBe(0);

    const applied = await send("wes");
    expect(applied.status).toBe(200);
    expect(typeof applied.body.receiptDocumentId).toBe("number");
    // Their own file is the proof the order reached them: a draft is confirmed too.
    expect(await poNow(po.id)).toMatchObject({ status: "CONFIRMED", vendorAckNumber: "SO-55012" });

    // The receipt is listed on the PO, to send back.
    const page = await call(poEdiRoute, "lou", { query: { id: String(po.id) } });
    expect(page.body.documents.map((d: { transactionSet: string }) => d.transactionSet)).toEqual([
      "855",
      "997",
    ]);
    // What the vendor said of each line stays on the PO's page after the file is applied.
    expect(page.body.documents[0].says).toEqual([
      "Accepted as their order SO-55012.",
      "Ships 2026-12-10.",
      "1 of 2 lines accepted as sent.",
      "Line 2 (FB-CHAIR): backordered 4, ships 2026-12-20",
    ]);
    expect(page.body.documents[1].says).toEqual([]);
  });

  it("is refused a second time, and nothing is changed again", async () => {
    const po = await makePo();
    await applyInbound(vendorFile([po.poNumber]), null, READ);
    await prisma.purchaseOrder.update({
      where: { id: po.id },
      data: { vendorAckNumber: "CHANGED-BY-HAND" },
    });

    const again = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorFile([po.poNumber]), apply: true },
    });

    // The day it was kept, by the database's own clock (the store keeps UTC here).
    const kept = await prisma.ediDocument.findFirstOrThrow({ where: { direction: "INBOUND" } });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe(
      `This file (number 777 from Fernbrook Upholstery) was already read on ${kept.created.toISOString().slice(0, 10)}.`,
    );
    expect(await prisma.ediDocument.count()).toBe(2);
    expect((await poNow(po.id)).vendorAckNumber).toBe("CHANGED-BY-HAND");
    // The preview says so before anyone presses Apply.
    const preview = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorFile([po.poNumber]) },
    });
    expect(preview.body.problems).toEqual([again.body.error]);
  });

  it("marks our file as read by their system when their receipt for it comes back", async () => {
    const po = await makePo();
    await writePurchaseOrder850(po.id, null, true, WRITTEN);

    const preview = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorReceipt(1) },
    });
    expect(preview.body.items).toEqual([
      {
        kind: "RECEIPT",
        purchaseOrder: { id: po.id, poNumber: po.poNumber },
        says: ["Their system's receipt for file number 1: read with no errors."],
        willDo: "Marks your Purchase order (850) as read with no errors by their system.",
        problem: null,
      },
    ]);

    const applied = await applyInbound(vendorReceipt(1), null, READ);

    // A receipt is not itself answered with a receipt.
    expect(applied.receiptDocumentId).toBeNull();
    const ours = await prisma.ediDocument.findFirstOrThrow({ where: { transactionSet: "850" } });
    expect(ours.receivedAt?.toISOString()).toBe(READ.toISOString());
    expect(ours.receivedAs).toBe("A");
    const page = await call(poEdiRoute, "lou", { query: { id: String(po.id) } });
    expect(page.body.documents).toEqual([
      expect.objectContaining({
        transactionSet: "850",
        receivedAs: "A",
        receivedAt: READ.toISOString(),
      }),
      expect.objectContaining({ transactionSet: "997", direction: "INBOUND" }),
    ]);
  });

  it("says so when a receipt answers a file Holt never sent, and marks nothing", async () => {
    const preview = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorReceipt(55, "R") },
    });
    expect(preview.body.items[0]).toMatchObject({
      says: ["Their system's receipt for file number 55: refused."],
      willDo: null,
      problem:
        "It answers file number 55, which Holt has no record of sending to Fernbrook Upholstery.",
    });
  });

  it("is not applied when it is not addressed to this store, or not from a vendor Holt knows", async () => {
    const po = await makePo();
    const refused = async (content: string) => {
      const preview = await call(inboundRoute, "wes", { method: "POST", body: { content } });
      const apply = await call(inboundRoute, "wes", {
        method: "POST",
        body: { content, apply: true },
      });
      expect(apply.status).toBe(409);
      expect(apply.body.error).toBe(preview.body.problems.join(" "));
      return preview.body.problems as string[];
    };

    expect(await refused(vendorFile([po.poNumber], { receiver: "SOMEONEELSE" }))).toEqual([
      "This file is addressed to SOMEONEELSE (ZZ), not to this store (LINDENROW, ZZ).",
    ]);
    expect(await refused(vendorFile([po.poNumber], { sender: "999999999" }))).toEqual([
      "No vendor here has the EDI id 999999999 (01). Enter it on the vendor it belongs to (Inventory → Vendors), then read the file again.",
    ]);
    // The same id under another kind of id is another identity.
    expect((await refused(vendorFile([po.poNumber], { senderQualifier: "ZZ" })))[0]).toMatch(
      /^No vendor here has the EDI id 123456789 \(ZZ\)/,
    );
    expect(await refused("PO number,Qty\nPO-1,2\n")).toEqual([
      "The file doesn't start with ISA, so it isn't an X12 EDI file.",
    ]);

    // An id names one vendor.
    await prisma.vendor.update({
      where: { id: w.quarry.id },
      data: { ediQualifier: "01", ediId: "123456789" },
    });
    expect(await refused(vendorFile([po.poNumber]))).toEqual([
      "Fernbrook Upholstery and Quarry Hill both carry the EDI id 123456789. An id names one vendor: take it off the one it isn't.",
    ]);
    await prisma.vendor.update({
      where: { id: w.quarry.id },
      data: { ediQualifier: null, ediId: null },
    });

    await storeIdentity({ ediQualifier: null, ediId: null });
    expect((await refused(vendorFile([po.poNumber])))[0]).toMatch(/^Your store's EDI id isn't set/);

    expect(await prisma.ediDocument.count()).toBe(0);
    expect((await poNow(po.id)).status).toBe("SUBMITTED");
  });

  it("does not apply a test file for a vendor that is Live, and does apply a live file", async () => {
    const po = await makePo({
      vendorId: w.harrow.id,
      lineItems: {
        create: [
          {
            productId: w.lamp.id,
            partNo: "HL-LAMP",
            productName: "Harrow lamp",
            orderedQuantity: 3,
            unitCost: 60,
          },
        ],
      },
    });
    const from = { sender: "HARROW", senderQualifier: "ZZ" };

    const test = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorFile([po.poNumber], { ...from, test: true }), apply: true },
    });
    expect(test.status).toBe(409);
    expect(test.body.error).toBe(
      "This is a test file, and Harrow Lighting is set to Live, so it is not applied. Turn Live off on the vendor to read test files.",
    );
    expect((await poNow(po.id)).status).toBe("SUBMITTED");

    const live = await applyInbound(
      vendorFile([po.poNumber], { ...from, test: false }),
      null,
      READ,
    );
    expect(live.test).toBe(false);
    expect((await poNow(po.id)).status).toBe("CONFIRMED");
    // A live file is answered with a live receipt.
    const receipt = await prisma.ediDocument.findUniqueOrThrow({
      where: { id: live.receiptDocumentId as number },
    });
    expect(receipt.test).toBe(false);
    expect(receipt.content).toContain("*0*P*>~");
  });

  it("keeps a rejection in the PO's history and leaves the order as it was", async () => {
    const po = await makePo();

    const preview = await call(inboundRoute, "wes", {
      method: "POST",
      body: { content: vendorFile([po.poNumber], { type: "RJ" }) },
    });
    expect(preview.body.items[0].says[1]).toBe("The vendor REJECTED this order.");
    expect(preview.body.items[0].willDo).toMatch(/^Kept in the purchase order's EDI history/);

    await applyInbound(vendorFile([po.poNumber], { type: "RJ" }), null, READ);

    expect(await poNow(po.id)).toMatchObject({ status: "SUBMITTED", vendorAckNumber: null });
    const kept = await prisma.ediDocument.findFirstOrThrow({ where: { direction: "INBOUND" } });
    expect(kept.purchaseOrderId).toBe(po.id);
  });

  it("changes nothing on a PO that is past being acknowledged, or is another vendor's, or isn't here", async () => {
    const received = await makePo({ status: "RECEIVED_FULL" });
    const cancelled = await makePo({ status: "CANCELLED" });
    const theirs = await makePo({ vendorId: w.quarry.id });
    const item = async (poNumber: string) =>
      (
        await call(inboundRoute, "wes", {
          method: "POST",
          body: { content: vendorFile([poNumber]) },
        })
      ).body.items[0];

    expect(await item(received.poNumber)).toMatchObject({
      willDo: null,
      problem: `Purchase order ${received.poNumber} is received, so an acknowledgment changes nothing on it.`,
    });
    expect((await item(cancelled.poNumber)).problem).toBe(
      `Purchase order ${cancelled.poNumber} is cancelled, so an acknowledgment changes nothing on it.`,
    );
    expect(await item(theirs.poNumber)).toMatchObject({
      purchaseOrder: null,
      problem: `Purchase order ${theirs.poNumber} is not one of Fernbrook Upholstery's.`,
    });
    expect((await item("PO-NOWHERE")).problem).toBe("There is no purchase order PO-NOWHERE here.");

    // Applied, such a file is kept and changes no purchase order.
    await applyInbound(vendorFile([received.poNumber, theirs.poNumber]), null, READ);
    expect((await poNow(received.id)).status).toBe("RECEIVED_FULL");
    expect(await poNow(theirs.id)).toMatchObject({ status: "SUBMITTED", vendorAckNumber: null });
    const kept = await prisma.ediDocument.findMany({
      where: { direction: "INBOUND" },
      orderBy: { id: "asc" },
    });
    expect(kept.map((d) => d.purchaseOrderId)).toEqual([received.id, null]);
  });

  it("confirms only with the vendor's own order number: the file's, else the one already on the PO", async () => {
    const bare = await makePo();
    const typed = await makePo({ vendorAckNumber: "BY-PHONE-9" });
    const content = vendorFile([bare.poNumber, typed.poNumber], { vendorOrder: "" });

    const preview = await call(inboundRoute, "wes", { method: "POST", body: { content } });
    expect(preview.body.items[0]).toMatchObject({
      willDo: null,
      problem:
        "The file gives no order number of the vendor's, and confirming a purchase order records one. Enter their number on the PO by hand.",
    });
    expect(preview.body.items[1].willDo).toBe(
      `Confirms ${typed.poNumber} with their order number BY-PHONE-9, ship date 2026-12-10.`,
    );

    await applyInbound(content, null, READ);

    expect(await poNow(bare.id)).toMatchObject({ status: "SUBMITTED", vendorAckNumber: null });
    expect(await poNow(typed.id)).toMatchObject({
      status: "CONFIRMED",
      vendorAckNumber: "BY-PHONE-9",
    });
  });

  it("applies a file about two orders to both, with one receipt each PO's page lists", async () => {
    const one = await makePo();
    const two = await makePo();

    const applied = await applyInbound(vendorFile([one.poNumber, two.poNumber]), null, READ);

    expect((await poNow(one.id)).status).toBe("CONFIRMED");
    expect((await poNow(two.id)).status).toBe("CONFIRMED");
    const receipt = await prisma.ediDocument.findUniqueOrThrow({
      where: { id: applied.receiptDocumentId as number },
    });
    // About two orders, so it belongs to neither alone; found by the file it answers.
    expect(receipt.purchaseOrderId).toBeNull();
    expect(receipt.content).toContain(
      "AK1*PR*777~AK2*855*0001~AK5*A~AK2*855*0002~AK5*A~AK9*A*2*2*2~",
    );
    for (const po of [one, two]) {
      const page = await call(poEdiRoute, "lou", { query: { id: String(po.id) } });
      expect(
        page.body.documents.map((d: { id: number; transactionSet: string }) => [
          d.transactionSet,
          d.id,
        ]),
      ).toEqual([
        ["855", expect.any(Number)],
        ["997", receipt.id],
      ]);
    }
  });

  it("says what it does not read yet, and applies the rest of the file", async () => {
    const po = await makePo();
    const mixed = file([
      "ISA*00*          *00*          *01*123456789      *ZZ*LINDENROW      *261130*0915*U*00401*000000810*0*T*>",
      "GS*IN*123456789*LINDENROW*20261130*0915*810*X*004010",
      "ST*810*0001",
      `BIG*20261130*INV-1**${po.poNumber}`,
      "SE*3*0001",
      "GE*1*810",
      "IEA*1*000000810",
    ]);

    const preview = await call(inboundRoute, "wes", { method: "POST", body: { content: mixed } });

    expect(preview.body.problems).toEqual([]);
    expect(preview.body.items).toEqual([
      {
        kind: "OTHER",
        purchaseOrder: null,
        says: ["Document 810."],
        willDo: null,
        problem:
          "Holt doesn't read this kind of document yet. It reads acknowledgments (855) and receipts (997).",
      },
    ]);
  });

  it("refuses a request with no file, and one too large to be a file", async () => {
    const post = (body: object) => call(inboundRoute, "wes", { method: "POST", body });
    expect((await post({})).status).toBe(400);
    expect((await post({ content: "" })).body.error).toBe("The file is empty.");
    expect((await post({ content: "x".repeat(200_001) })).body.error).toBe(
      "The file is larger than one EDI exchange should be.",
    );
    expect((await call(inboundRoute, "wes")).status).toBe(405);
  });
});

describe("the store's and a vendor's EDI identity", () => {
  it("is saved in Settings as a pair, upper-cased, and half of one is refused", async () => {
    const put = (body: object) => call(settingsRoute, "ada", { method: "PUT", body });

    const half = await put({ ediQualifier: "ZZ", ediId: "" });
    expect([half.status, half.body.error]).toEqual([
      400,
      "An EDI identity is both a kind of id and the id itself.",
    ]);
    expect((await put({ ediQualifier: "99", ediId: "LINDEN" })).body.error).toBe(
      "Choose the kind of EDI id from the list.",
    );
    expect((await put({ ediQualifier: "ZZ", ediId: "LINDEN*ROW" })).status).toBe(400);

    expect((await put({ ediQualifier: "12", ediId: " 8605550100 " })).status).toBe(200);
    invalidateAppSettingsCache();
    expect((await call(settingsRoute, "ada")).body.settings.ediIdentity).toEqual({
      qualifier: "12",
      id: "8605550100",
    });

    // Both empty clears it; a save that names neither leaves it alone.
    expect((await put({ companyName: "Linden Row Home" })).status).toBe(200);
    invalidateAppSettingsCache();
    expect((await call(settingsRoute, "ada")).body.settings.ediIdentity).not.toBeNull();
    expect((await put({ ediQualifier: null, ediId: null })).status).toBe(200);
    invalidateAppSettingsCache();
    expect((await call(settingsRoute, "ada")).body.settings.ediIdentity).toBeNull();
  });

  it("is saved on a vendor with whether its files are live", async () => {
    const patch = (body: object) =>
      call(vendorRoute, "ada", { method: "PATCH", query: { id: String(w.quarry.id) }, body });
    const quarry = () =>
      prisma.vendor.findUniqueOrThrow({
        where: { id: w.quarry.id },
        select: { ediQualifier: true, ediId: true, ediLive: true },
      });

    expect((await patch({ ediQualifier: "01", ediId: null })).status).toBe(400);
    expect((await patch({ ediQualifier: "01", ediId: "quarry-1", ediLive: true })).status).toBe(
      200,
    );
    expect(await quarry()).toEqual({ ediQualifier: "01", ediId: "QUARRY-1", ediLive: true });
    // Another field saved alone leaves the identity as it is.
    expect((await patch({ leadTimeDays: 14 })).status).toBe(200);
    expect((await quarry()).ediId).toBe("QUARRY-1");
    expect((await patch({ ediQualifier: null, ediId: null, ediLive: false })).status).toBe(200);
    expect(await quarry()).toEqual({ ediQualifier: null, ediId: null, ediLive: false });
  });

  it("keeps a vendor that has traded by EDI out of a merge, and carries an unused identity over", async () => {
    await writePurchaseOrder850((await makePo()).id, null, true, WRITTEN);

    const away = await planVendorMerge(prisma as never, w.fern.id, w.quarry.id);
    expect(away.problems).toContain(
      "Fernbrook Upholstery has an EDI file exchanged under its own EDI id. A vendor that has traded by EDI is kept, not merged away: merge the other one into it.",
    );

    // Harrow has an identity and no files: merged into a vendor with none, the identity goes along.
    const into = await planVendorMerge(prisma as never, w.harrow.id, w.quarry.id);
    expect(into.problems.join(" ")).not.toMatch(/EDI/);
    expect(into.takes).toEqual(expect.arrayContaining(["kind of EDI id", "EDI id"]));
  });
});

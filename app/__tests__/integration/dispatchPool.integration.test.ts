// /app/__tests__/integration/dispatchPool.integration.test.ts
//
// What the delivery screens list, through their real routes and gates, against
// real Postgres:
//
//   - the rest of a part delivery is back on the board's Unassigned, on Ready to
//     Deliver and in Add Stop's list: a completed stop is not "on a run"
//     (ON_A_RUN_DELIVERY_WHERE, lib/deliveryService.ts);
//   - putting it on a run from the board uses its waiting appointment, so it
//     leaves Add Stop's list too;
//   - Days Waiting counts from the last receipt, or the order date with no PO;
//   - the driver's screen asks for the caller's own runs (?driver=me);
//   - a run answers its pick lists, for the link to each;
//   - Awaiting Delivery is on Transfer stock and counts goods lines only.
//
// next-auth's session is the only mock.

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
import assignOrderRoute from "@/pages/api/dispatch/assign-order";
import ordersByZoneRoute from "@/pages/api/dispatch/orders-by-zone";
import readyToDeliverRoute from "@/pages/api/dispatch/ready-to-deliver";
import unassignedRoute from "@/pages/api/dispatch/unassigned";
import runsRoute from "@/pages/api/dispatch/runs";
import runRoute from "@/pages/api/dispatch/runs/[id]";
import awaitingDeliveryRoute from "@/pages/api/warehouse/awaiting-delivery";

const sessionMock = getServerSession as jest.Mock;
type Route = (req: NextApiRequest, res: NextApiResponse) => unknown;
const DAY = 24 * 60 * 60 * 1000;

interface TestRes extends NextApiResponse {
  statusCode: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function makeRes(): TestRes {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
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
  return res as unknown as TestRes;
}

async function call(
  route: Route,
  opts: { method?: string; query?: Record<string, string>; body?: unknown } = {},
) {
  const res = makeRes();
  const req = {
    method: opts.method ?? "GET",
    query: opts.query ?? {},
    body: opts.body ?? {},
    cookies: {},
  } as unknown as NextApiRequest;
  await route(req, res);
  return res;
}

async function makeStaff(userId: string, permissions: string[]) {
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
  const role = await prisma.role.create({
    data: {
      key: `CUSTOM_${userId.toUpperCase()}`,
      name: userId,
      isSystem: false,
      permissions: { create: permissions.map((permission) => ({ permission })) },
    },
  });
  const staff = await prisma.staffMember.create({
    data: { userId, displayName: userId, role: "DESIGNER", roleId: role.id },
  });
  // A new role reaches the resolver as the app's role editor makes it: by dropping the cache.
  invalidateRoleGrantCache();
  return staff;
}

function signInAs(userId: string) {
  sessionMock.mockResolvedValue({ user: { id: userId, email: `${userId}@example.com` } });
}

let seq = 0;
async function order(opts: { orderDate?: Date } = {}) {
  seq++;
  const customer = await prisma.customer.create({
    data: { firstName: `C${seq}`, lastName: "Test" },
  });
  return prisma.salesOrder.create({
    data: {
      orderno: `SO-${seq}`,
      status: "ORDER",
      orderDate: opts.orderDate ?? new Date(),
      customerId: customer.id,
      lineItems: {
        create: [
          { lineNumber: 1, productName: "Sofa", orderedQuantity: 1, netPrice: 1000, cost: 400 },
        ],
      },
    },
  });
}

async function run(runNumber: string, opts: { driverId?: number; status?: "IN_PROGRESS" } = {}) {
  const vehicle = await prisma.vehicle.create({ data: { name: `Truck ${runNumber}` } });
  return prisma.deliveryRun.create({
    data: {
      runNumber,
      runDate: new Date(),
      vehicleId: vehicle.id,
      driverId: opts.driverId,
      status: opts.status ?? "PLANNING",
    },
  });
}

/** A delivery appointment, on a stop of `onRun` in `stopStatus` when given. */
async function delivery(
  salesOrderId: number,
  opts: {
    status: "PENDING" | "SCHEDULED" | "COMPLETED";
    onRun?: { id: number };
    stopStatus?: "PENDING" | "COMPLETED";
  },
) {
  seq++;
  const appt = await prisma.serviceAppointment.create({
    data: {
      appointmentNumber: `APPT-${seq}`,
      type: "DELIVERY",
      status: opts.status,
      salesOrderId,
      scheduledDate: opts.onRun ? new Date() : null,
    },
  });
  if (opts.onRun) {
    await prisma.deliveryStop.create({
      data: {
        deliveryRunId: opts.onRun.id,
        serviceAppointmentId: appt.id,
        stopOrder: 1,
        status: opts.stopStatus ?? "PENDING",
      },
    });
  }
  return appt;
}

/** Order numbers the board lists as unassigned. */
function boardOrders(body: {
  zones: { customers: { orders: { orderno: string }[] }[] }[];
  unzoned: { orders: { orderno: string }[] }[];
}): string[] {
  return [...body.zones.flatMap((z) => z.customers), ...body.unzoned]
    .flatMap((c) => c.orders.map((o) => o.orderno))
    .sort();
}

/** Order numbers on Ready to Deliver, with their days waiting. */
function readyOrders(body: {
  zones: { orders: { orderno: string; daysWaiting: number | null }[] }[];
}): Record<string, number | null> {
  return Object.fromEntries(
    body.zones.flatMap((z) => z.orders.map((o) => [o.orderno, o.daysWaiting])),
  );
}

/** Order ids in Add Stop's list. */
function poolOrders(body: {
  zones: { deliveries: { salesOrder: { id: number } | null }[] }[];
  unzoned: { salesOrder: { id: number } | null }[];
}): number[] {
  return [...body.zones.flatMap((z) => z.deliveries), ...body.unzoned]
    .map((d) => d.salesOrder?.id ?? 0)
    .sort((a, b) => a - b);
}

beforeEach(async () => {
  await resetTestDb();
  invalidateRoleGrantCache();
  sessionMock.mockReset();
  await syncBuiltInRoles({ prisma });
  await makeStaff("disp", ["warehouse.operate"]);
  signInAs("disp");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the rest of a part delivery", () => {
  it("is back on the board, on Ready to Deliver and in Add Stop's list, and goes on a run once", async () => {
    // As completeStop leaves a part delivery (stockDelivery.integration.test.ts):
    // the stop completed, and a pending appointment with no stop for the rest.
    const partly = await order();
    const firstRun = await run("RUN-1", { status: "IN_PROGRESS" });
    await delivery(partly.id, { status: "COMPLETED", onRun: firstRun, stopStatus: "COMPLETED" });
    const rest = await delivery(partly.id, { status: "PENDING" });

    // On a run and still to do: off all three.
    const onRun = await order();
    await delivery(onRun.id, { status: "SCHEDULED", onRun: firstRun, stopStatus: "PENDING" });

    const board = await call(ordersByZoneRoute);
    expect(board.statusCode).toBe(200);
    expect(boardOrders(board.body)).toEqual([partly.orderno]);

    const ready = await call(readyToDeliverRoute);
    expect(Object.keys(readyOrders(ready.body))).toEqual([partly.orderno]);

    expect(poolOrders((await call(unassignedRoute)).body)).toEqual([partly.id]);

    // Dragged onto a run from the board: the waiting appointment goes on it.
    const nextRun = await run("RUN-2");
    const assigned = await call(assignOrderRoute, {
      method: "POST",
      body: { salesOrderId: partly.id, runId: nextRun.id },
    });
    expect(assigned.statusCode).toBe(201);
    expect(assigned.body.appointmentId).toBe(rest.id);
    expect(
      await prisma.serviceAppointment.findUniqueOrThrow({ where: { id: rest.id } }),
    ).toMatchObject({ status: "SCHEDULED" });
    expect(await prisma.serviceAppointment.count({ where: { salesOrderId: partly.id } })).toBe(2);

    expect(boardOrders((await call(ordersByZoneRoute)).body)).toEqual([]);
    expect(poolOrders((await call(unassignedRoute)).body)).toEqual([]);

    // And not twice.
    const again = await call(assignOrderRoute, {
      method: "POST",
      body: { salesOrderId: partly.id, runId: nextRun.id },
    });
    expect(again.statusCode).toBe(400);
  });

  it("an order never dispatched gets a new appointment on the run, as before", async () => {
    const fresh = await order();
    const target = await run("RUN-1");
    const assigned = await call(assignOrderRoute, {
      method: "POST",
      body: { salesOrderId: fresh.id, runId: target.id },
    });
    expect(assigned.statusCode).toBe(201);
    const appts = await prisma.serviceAppointment.findMany({
      where: { salesOrderId: fresh.id },
      include: { deliveryStop: true },
    });
    expect(appts).toHaveLength(1);
    expect(appts[0]).toMatchObject({ type: "DELIVERY", status: "SCHEDULED" });
    expect(appts[0].deliveryStop?.deliveryRunId).toBe(target.id);
  });
});

describe("Ready to Deliver's Days Waiting", () => {
  it("counts from the last receipt, from the order date with no PO, and says so when no receipt is on record", async () => {
    const now = Date.now();
    await prisma.user.create({ data: { id: "recv", email: "recv@example.com" } });
    const vendor = await prisma.vendor.create({ data: { name: "V", pricingModel: "FLAT" } });

    const received = await order({ orderDate: new Date(now - 30 * DAY) });
    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-1",
        vendorId: vendor.id,
        salesOrderId: received.id,
        status: "RECEIVED_FULL",
      },
    });
    const item = await prisma.purchaseOrderItem.create({
      data: { purchaseOrderId: po.id, orderedQuantity: 2 },
    });
    for (const daysAgo of [9, 2]) {
      await prisma.receivingRecord.create({
        data: {
          purchaseOrderId: po.id,
          purchaseOrderItemId: item.id,
          quantityReceived: 1,
          receivedDate: new Date(now - daysAgo * DAY - 60_000),
          receiverUserId: "recv",
        },
      });
    }

    const fromStock = await order({ orderDate: new Date(now - 10 * DAY - 60_000) });

    const imported = await order({ orderDate: new Date(now - 40 * DAY) });
    await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-2",
        vendorId: vendor.id,
        salesOrderId: imported.id,
        status: "RECEIVED_FULL",
      },
    });

    const res = await call(readyToDeliverRoute);
    expect(res.statusCode).toBe(200);
    expect(readyOrders(res.body)).toEqual({
      [received.orderno]: 2,
      [fromStock.orderno]: 10,
      [imported.orderno]: null,
    });
  });
});

describe("the driver's screen", () => {
  it("asks for the caller's own runs", async () => {
    const me = await prisma.staffMember.findFirstOrThrow({ where: { userId: "disp" } });
    const other = await makeStaff("other", ["warehouse.operate"]);
    const mine = await run("RUN-MINE", { driverId: me.id, status: "IN_PROGRESS" });
    await run("RUN-THEIRS", { driverId: other.id, status: "IN_PROGRESS" });
    await run("RUN-NOBODY", { status: "IN_PROGRESS" });

    const res = await call(runsRoute, { query: { status: "IN_PROGRESS", driver: "me" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.runs.map((r: { id: number }) => r.id)).toEqual([mine.id]);

    const all = await call(runsRoute, { query: { status: "IN_PROGRESS" } });
    expect(all.body.runs).toHaveLength(3);
  });
});

describe("a run's page", () => {
  it("answers the run's pick lists, for the link to each", async () => {
    const target = await run("RUN-1");
    const first = await prisma.pickList.create({
      data: { pickListNumber: "PL-1", deliveryRunId: target.id },
    });
    const second = await prisma.pickList.create({
      data: { pickListNumber: "PL-2", deliveryRunId: target.id },
    });

    const res = await call(runRoute, { query: { id: String(target.id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.pickLists).toEqual([
      { id: first.id, pickListNumber: "PL-1" },
      { id: second.id, pickListNumber: "PL-2" },
    ]);
  });
});

describe("Awaiting Delivery", () => {
  it("is on Transfer stock, as its page is, and counts goods lines only", async () => {
    const sold = await order();
    await prisma.orderLineItem.createMany({
      data: [
        {
          salesOrderId: sold.id,
          lineNumber: 2,
          productName: "Chair",
          orderedQuantity: 2,
          netPrice: 300,
          cost: 120,
        },
        {
          salesOrderId: sold.id,
          lineNumber: 3,
          productName: "Lamp",
          orderedQuantity: 1,
          netPrice: 80,
          cost: 30,
          lineItemStatus: "CANCELLED",
        },
        {
          salesOrderId: sold.id,
          lineNumber: 5,
          productName: "Ottoman",
          orderedQuantity: 0,
          netPrice: 0,
          cost: 0,
        },
        {
          salesOrderId: sold.id,
          lineNumber: 4,
          productName: "Gift card",
          orderedQuantity: 1,
          netPrice: 50,
          cost: 0,
          giftCardNumber: "GC-1",
        },
      ],
    });

    // An active admin turns off the safeguard that lets everyone in before one exists.
    await prisma.user.create({ data: { id: "boss", email: "boss@example.com" } });
    await prisma.staffMember.create({
      data: { userId: "boss", displayName: "Boss", role: "ADMIN", isActive: true },
    });
    await makeStaff("tess", ["inventory.transfer"]);
    signInAs("tess");
    const res = await call(awaitingDeliveryRoute);
    expect(res.statusCode).toBe(200);
    const row = res.body.items.find((o: { id: number }) => o.id === sold.id);
    expect(row.lineItemCount).toBe(2);
    expect(row).not.toHaveProperty("hasInvoice");

    await makeStaff("rex", ["purchasing.receive"]);
    signInAs("rex");
    expect((await call(awaitingDeliveryRoute)).statusCode).toBe(403);
  });
});

// /app/__tests__/integration/upboard.integration.test.ts
// The up-board against a real database: the rotation, the 9-hour expiry, and
// concurrent presses, which only the board lock keeps from racing.

import { prisma } from "@/lib/prisma";
import { resetTestDb } from "@/lib/testing/withTestDb";
import { act, clockIn, clockOut, readBoard, SHIFT_MAX_HOURS } from "@/lib/upboard";

const HOUR = 60 * 60 * 1000;

async function store(name: string) {
  return prisma.storeLocation.create({
    data: { name, code: name.toUpperCase().replace(/\W/g, ""), type: "STORE" },
  });
}

async function staff(n: number): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 1; i <= n; i++) {
    ids.push((await prisma.staffMember.create({ data: { displayName: `Seller ${i}` } })).id);
  }
  return ids;
}

/** The board as (staff id, status) in position order, after checking positions run 1..N. */
async function board(storeLocationId: number) {
  const rows = await prisma.upBoardEntry.findMany({
    where: { storeLocationId },
    orderBy: { position: "asc" },
  });
  expect(rows.map((r) => r.position)).toEqual(rows.map((_, i) => i + 1));
  return rows.map((r) => [r.staffMemberId, r.status]);
}

beforeEach(async () => {
  await resetTestDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the rotation", () => {
  it("puts the first in UP and the rest in line, and refuses a second clock-in", async () => {
    const main = await store("Main");
    const [a, b] = await staff(2);
    await clockIn({ staffMemberId: a, storeLocationId: main.id });
    await clockIn({ staffMemberId: b, storeLocationId: main.id });
    expect(await board(main.id)).toEqual([
      [a, "UP"],
      [b, "AVAILABLE"],
    ]);
    await expect(clockIn({ staffMemberId: a, storeLocationId: main.id })).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("refuses a store that isn't active", async () => {
    const closed = await prisma.storeLocation.create({
      data: { name: "Closed", code: "CLOSED", type: "STORE", isActive: false },
    });
    const [a] = await staff(1);
    await expect(clockIn({ staffMemberId: a, storeLocationId: closed.id })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("takes a customer, promotes the next, and sends the finisher to the bottom", async () => {
    const main = await store("Main");
    const [a, b, c] = await staff(3);
    for (const id of [a, b, c]) await clockIn({ staffMemberId: id, storeLocationId: main.id });

    const taken = await act({ staffMemberId: a, action: "take_customer", actorEmail: "t@x" });
    expect(taken.interactionId).not.toBeNull();
    expect(await board(main.id)).toEqual([
      [a, "WITH_CUSTOMER"],
      [b, "UP"],
      [c, "AVAILABLE"],
    ]);

    await act({ staffMemberId: a, action: "finish_customer", actorEmail: "t@x" });
    expect(await board(main.id)).toEqual([
      [b, "UP"],
      [c, "AVAILABLE"],
      [a, "AVAILABLE"],
    ]);
    const interaction = await prisma.customerInteraction.findUniqueOrThrow({
      where: { id: taken.interactionId! },
    });
    expect(interaction).toMatchObject({ isActive: false, storeLocationId: main.id });
  });

  it("refuses an action out of turn and an unknown one", async () => {
    const main = await store("Main");
    const [a, b] = await staff(2);
    for (const id of [a, b]) await clockIn({ staffMemberId: id, storeLocationId: main.id });
    await expect(
      act({ staffMemberId: b, action: "take_customer", actorEmail: null }),
    ).rejects.toMatchObject({ statusCode: 400 });
    for (const action of ["dance", "constructor", "toString", "__proto__"]) {
      await expect(act({ staffMemberId: b, action, actorEmail: null })).rejects.toMatchObject({
        statusCode: 400,
      });
    }
  });

  it("promotes the next when UP goes on break, and the returner joins at the bottom", async () => {
    const main = await store("Main");
    const [a, b] = await staff(2);
    for (const id of [a, b]) await clockIn({ staffMemberId: id, storeLocationId: main.id });
    await act({ staffMemberId: a, action: "go_on_break", actorEmail: null });
    expect(await board(main.id)).toEqual([
      [a, "ON_BREAK"],
      [b, "UP"],
    ]);
    await act({ staffMemberId: a, action: "return_from_break", actorEmail: null });
    expect(await board(main.id)).toEqual([
      [b, "UP"],
      [a, "AVAILABLE"],
    ]);
  });

  it("clocking out closes the shift and the gap", async () => {
    const main = await store("Main");
    const [a, b, c] = await staff(3);
    for (const id of [a, b, c]) await clockIn({ staffMemberId: id, storeLocationId: main.id });
    await clockOut(a);
    expect(await board(main.id)).toEqual([
      [b, "UP"],
      [c, "AVAILABLE"],
    ]);
    expect(await prisma.staffShift.count({ where: { staffMemberId: a, clockOut: null } })).toBe(0);
  });

  it("keeps two stores' boards apart", async () => {
    const [main, west] = [await store("Main"), await store("West")];
    const [a, b] = await staff(2);
    await clockIn({ staffMemberId: a, storeLocationId: main.id });
    await clockIn({ staffMemberId: b, storeLocationId: west.id });
    await act({ staffMemberId: a, action: "take_customer", actorEmail: null });
    expect(await board(main.id)).toEqual([[a, "WITH_CUSTOMER"]]);
    expect(await board(west.id)).toEqual([[b, "UP"]]);
  });
});

describe("concurrent presses", () => {
  it("clocks in six people at once into positions 1..6 with one UP", async () => {
    const main = await store("Main");
    const ids = await staff(6);
    await Promise.all(ids.map((id) => clockIn({ staffMemberId: id, storeLocationId: main.id })));
    const rows = await board(main.id);
    expect(rows).toHaveLength(6);
    expect(rows.filter(([, status]) => status === "UP")).toHaveLength(1);
  });

  it("closes a stale shift once when several readers find it together", async () => {
    const main = await store("Main");
    const [a, b] = await staff(2);
    const now = new Date();
    for (const id of [a, b]) await clockIn({ staffMemberId: id, storeLocationId: main.id });
    const clockInAt = new Date(now.getTime() - (SHIFT_MAX_HOURS + 1) * HOUR);
    await prisma.staffShift.updateMany({
      where: { staffMemberId: a },
      data: { clockIn: clockInAt },
    });

    await Promise.all([readBoard(main.id, now), readBoard(main.id, now), readBoard(main.id, now)]);

    const shift = await prisma.staffShift.findFirstOrThrow({ where: { staffMemberId: a } });
    // Closed at the limit, not at the read.
    expect(shift.clockOut?.getTime()).toBe(clockInAt.getTime() + SHIFT_MAX_HOURS * HOUR);
    expect(await board(main.id)).toEqual([[b, "UP"]]);
  });
});

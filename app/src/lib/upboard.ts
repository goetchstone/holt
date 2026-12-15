// /app/src/lib/upboard.ts
//
// The up-board: who takes the next walk-in, one board per store. Every change
// is one transaction under one lock, so concurrent presses can't race
// (docs/domains/upboard.md).

import type { Prisma, UpBoardStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/apiResponse";
import { logger } from "@/lib/logger";

type Tx = Prisma.TransactionClient;

/** A shift still open this long is closed this many hours after its clock-in. */
export const SHIFT_MAX_HOURS = 9;
const HOUR_MS = 60 * 60 * 1000;

/** One lock for all boards: a person's shift and entry can cross stores. */
const UPBOARD_LOCK_SPACE = 5_461_076;

async function lockBoards(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${UPBOARD_LOCK_SPACE}::int, 0)`;
}

export const UP_BOARD_ACTIONS = [
  "take_customer",
  "finish_customer",
  "go_on_break",
  "return_from_break",
] as const;
export type UpBoardAction = (typeof UP_BOARD_ACTIONS)[number];

/** A whole number above zero, or null: the shape of every id the routes take. */
export function parseId(raw: unknown): number | null {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

interface BoardSlot {
  id: number;
  position: number;
  status: UpBoardStatus;
}

export interface SlotChange {
  id: number;
  position?: number;
  status?: UpBoardStatus;
}

/** Positions renumbered 1..N, and exactly one UP: the first UP, else the first AVAILABLE. */
export function planCompaction(slots: readonly BoardSlot[]): SlotChange[] {
  const sorted = [...slots].sort((a, b) => a.position - b.position);
  const firstUp = sorted.find((s) => s.status === "UP");
  const promote = firstUp ? undefined : sorted.find((s) => s.status === "AVAILABLE");
  const changes: SlotChange[] = [];
  for (const [i, slot] of sorted.entries()) {
    const change: SlotChange = { id: slot.id };
    if (slot.position !== i + 1) change.position = i + 1;
    if (slot === promote) change.status = "UP";
    else if (slot.status === "UP" && slot !== firstUp) change.status = "AVAILABLE";
    if (change.position !== undefined || change.status !== undefined) changes.push(change);
  }
  return changes;
}

async function compactBoard(tx: Tx, storeLocationId: number, now: Date): Promise<void> {
  const slots = await tx.upBoardEntry.findMany({
    where: { storeLocationId },
    select: { id: true, position: true, status: true },
  });
  // Row by row in position order: the unique (store, position) index is checked per row.
  for (const change of planCompaction(slots)) {
    await tx.upBoardEntry.update({
      where: { id: change.id },
      data: {
        ...(change.position !== undefined && { position: change.position }),
        ...(change.status !== undefined && { status: change.status, statusSince: now }),
      },
    });
  }
}

/** Take these people off every board they are on, and close the gaps they leave. */
async function leaveBoards(tx: Tx, staffMemberIds: number[], now: Date): Promise<void> {
  const entries = await tx.upBoardEntry.findMany({
    where: { staffMemberId: { in: staffMemberIds } },
    select: { storeLocationId: true },
  });
  if (entries.length === 0) return;
  await tx.upBoardEntry.deleteMany({ where: { staffMemberId: { in: staffMemberIds } } });
  for (const storeLocationId of new Set(entries.map((e) => e.storeLocationId))) {
    await compactBoard(tx, storeLocationId, now);
  }
}

async function bottomPosition(tx: Tx, storeLocationId: number): Promise<number> {
  const last = await tx.upBoardEntry.aggregate({
    where: { storeLocationId },
    _max: { position: true },
  });
  return (last._max.position ?? 0) + 1;
}

const BOARD_INCLUDE = {
  staffMember: { select: { id: true, displayName: true, role: true } },
} satisfies Prisma.UpBoardEntryInclude;

function boardOf(tx: Tx, storeLocationId: number) {
  return tx.upBoardEntry.findMany({
    where: { storeLocationId },
    include: BOARD_INCLUDE,
    orderBy: { position: "asc" },
  });
}

export type BoardRow = Awaited<ReturnType<typeof boardOf>>[number];

/** Close shifts left open past the limit, at the limit, and take those people off the boards. */
export async function expireStaleShifts(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SHIFT_MAX_HOURS * HOUR_MS);
  const stale = { clockOut: null, clockIn: { lt: cutoff } };
  // Count first, so a read with nothing stale takes no lock.
  if ((await prisma.staffShift.count({ where: stale })) === 0) return 0;

  const closed = await prisma.$transaction(async (tx) => {
    await lockBoards(tx);
    const shifts = await tx.staffShift.findMany({ where: stale, select: { id: true } });
    if (shifts.length === 0) return [];
    // At the limit, not now, so a shift found a day later doesn't record a day.
    const rows = await tx.$queryRaw<{ staffMemberId: number }[]>`
      UPDATE "StaffShift"
      SET "clockOut" = "clockIn" + make_interval(hours => ${SHIFT_MAX_HOURS}::int)
      WHERE id = ANY(${shifts.map((s) => s.id)}::int[]) AND "clockOut" IS NULL
      RETURNING "staffMemberId"`;
    await leaveBoards(tx, [...new Set(rows.map((r) => r.staffMemberId))], now);
    return rows;
  });

  if (closed.length > 0) {
    logger.warn(`Closed ${closed.length} shift(s) left open past ${SHIFT_MAX_HOURS}h`);
  }
  return closed.length;
}

/** One store's board, after closing any shift left open past the limit. */
export async function readBoard(storeLocationId: number, now = new Date()): Promise<BoardRow[]> {
  await expireStaleShifts(now);
  return boardOf(prisma, storeLocationId);
}

/** Start a shift at a store and put the person at the bottom of its board. */
export async function clockIn(
  input: { staffMemberId: number; storeLocationId: number },
  now = new Date(),
) {
  return prisma.$transaction(async (tx) => {
    await lockBoards(tx);
    const store = await tx.storeLocation.findFirst({
      where: { id: input.storeLocationId, isActive: true },
      select: { id: true, name: true },
    });
    if (!store) throw new ApiError(404, "That store isn't an active store.");
    const staff = await tx.staffMember.findFirst({
      where: { id: input.staffMemberId, isActive: true },
      select: { id: true },
    });
    if (!staff) throw new ApiError(404, "That person isn't an active staff member.");
    const open = await tx.staffShift.findFirst({
      where: { staffMemberId: staff.id, clockOut: null },
      select: { id: true },
    });
    if (open) throw new ApiError(409, "Already clocked in.");

    const shift = await tx.staffShift.create({
      data: {
        staffMemberId: staff.id,
        storeLocation: store.name,
        storeLocationId: store.id,
        clockIn: now,
      },
    });
    // With no open shift, any entry they still have is left over.
    await leaveBoards(tx, [staff.id], now);
    await tx.upBoardEntry.create({
      data: {
        staffMemberId: staff.id,
        storeLocationId: store.id,
        position: await bottomPosition(tx, store.id),
        status: "AVAILABLE",
        statusSince: now,
      },
    });
    await compactBoard(tx, store.id, now);
    return { shift, board: await boardOf(tx, store.id) };
  });
}

/** End the person's shift and take them off the board. */
export async function clockOut(staffMemberId: number, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockBoards(tx);
    await tx.staffShift.updateMany({
      where: { staffMemberId, clockOut: null },
      data: { clockOut: now },
    });
    await leaveBoards(tx, [staffMemberId], now);
  });
}

type BoardEntryWithStore = Prisma.UpBoardEntryGetPayload<{
  include: { store: { select: { id: true; name: true } } };
}>;

interface ActionContext {
  tx: Tx;
  entry: BoardEntryWithStore;
  customerNote: string | null;
  actorEmail: string | null;
  now: Date;
}

/** Each action's own change; compaction after it closes gaps and settles who is UP. */
const HANDLERS: Record<UpBoardAction, (c: ActionContext) => Promise<number | null>> = {
  async take_customer({ tx, entry, customerNote, actorEmail, now }) {
    if (entry.status !== "UP") throw new ApiError(400, "Not currently UP.");
    await tx.upBoardEntry.update({
      where: { id: entry.id },
      data: { status: "WITH_CUSTOMER", statusSince: now, customerNote },
    });
    const interaction = await tx.customerInteraction.create({
      data: {
        staffMemberId: entry.staffMemberId,
        storeLocation: entry.store.name,
        storeLocationId: entry.store.id,
        source: "WALK_IN",
        isActive: true,
        createdBy: actorEmail,
      },
      select: { id: true },
    });
    return interaction.id;
  },

  async finish_customer({ tx, entry, actorEmail, now }) {
    if (entry.status !== "WITH_CUSTOMER") throw new ApiError(400, "Not with a customer.");
    await tx.upBoardEntry.update({
      where: { id: entry.id },
      data: {
        position: await bottomPosition(tx, entry.storeLocationId),
        status: "AVAILABLE",
        statusSince: now,
        customerNote: null,
      },
    });
    const active = await tx.customerInteraction.findFirst({
      where: { staffMemberId: entry.staffMemberId, isActive: true },
      orderBy: { startedAt: "desc" },
      select: { id: true, outcome: true },
    });
    if (active) {
      await tx.customerInteraction.update({
        where: { id: active.id },
        data: {
          isActive: false,
          endedAt: now,
          outcome: active.outcome ?? "BROWSING",
          updatedBy: actorEmail,
        },
      });
    }
    return null;
  },

  async go_on_break({ tx, entry, now }) {
    await tx.upBoardEntry.update({
      where: { id: entry.id },
      data: { status: "ON_BREAK", statusSince: now },
    });
    return null;
  },

  async return_from_break({ tx, entry, now }) {
    if (entry.status !== "ON_BREAK") throw new ApiError(400, "Not on a break.");
    await tx.upBoardEntry.update({
      where: { id: entry.id },
      data: {
        position: await bottomPosition(tx, entry.storeLocationId),
        status: "AVAILABLE",
        statusSince: now,
      },
    });
    return null;
  },
};

// A Map, so a requested name like "constructor" never reaches Object.prototype.
const ACTIONS = new Map(Object.entries(HANDLERS));

/** Move a person through the rotation; answers with their board as it now stands. */
export async function act(
  input: {
    staffMemberId: number;
    action: unknown;
    customerNote?: string | null;
    actorEmail: string | null;
  },
  now = new Date(),
): Promise<{ board: BoardRow[]; interactionId: number | null }> {
  const { action } = input;
  const run = typeof action === "string" ? ACTIONS.get(action) : undefined;
  if (typeof run !== "function") {
    throw new ApiError(
      400,
      `Unknown action: ${String(action)}. Use: ${UP_BOARD_ACTIONS.join(", ")}`,
    );
  }
  return prisma.$transaction(async (tx) => {
    await lockBoards(tx);
    const entry = await tx.upBoardEntry.findFirst({
      where: { staffMemberId: input.staffMemberId },
      include: { store: { select: { id: true, name: true } } },
    });
    if (!entry) throw new ApiError(404, "Not on any up-board. Clock in first.");
    const interactionId = await run({
      tx,
      entry,
      customerNote: input.customerNote?.trim() || null,
      actorEmail: input.actorEmail,
      now,
    });
    await compactBoard(tx, entry.storeLocationId, now);
    return { board: await boardOf(tx, entry.storeLocationId), interactionId };
  });
}

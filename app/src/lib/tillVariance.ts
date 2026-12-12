// /app/src/lib/tillVariance.ts
//
// What a till's cash difference (actual less expected) calls for, against the
// store's own limits (AppSettings, Settings › Till counts). Close and reconcile
// both judge with these (rule 42); open reads the register block they set. A
// difference counts either way: an overage still means the till doesn't match
// what was rung.

import type { Prisma } from "@prisma/client";

export interface TillVarianceLimits {
  /** A difference over this, either way, needs a note. */
  noteOver: number;
  /** Over this, the register is blocked until someone clears it. */
  blockOver: number;
}

/** The strict end a store starts at. */
export const DEFAULT_TILL_VARIANCE_LIMITS: TillVarianceLimits = { noteOver: 5, blockOver: 100 };

/** The limits as the store's settings hold them. */
export function tillLimitsFrom(settings: {
  tillVarianceNoteOver: number;
  tillVarianceBlockOver: number;
}): TillVarianceLimits {
  return { noteOver: settings.tillVarianceNoteOver, blockOver: settings.tillVarianceBlockOver };
}

/** The most either limit may be: a block past this would never fire. */
export const TILL_VARIANCE_LIMIT_MAX = 100_000;

/** Why these limits can't be saved, or null. */
export function tillVarianceLimitsProblem(limits: {
  noteOver: unknown;
  blockOver: unknown;
}): string | null {
  const { noteOver, blockOver } = limits;
  const isAmount = (n: unknown): n is number =>
    typeof n === "number" &&
    Number.isFinite(n) &&
    n >= 0 &&
    n <= TILL_VARIANCE_LIMIT_MAX &&
    Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
  if (!isAmount(noteOver) || !isAmount(blockOver)) {
    return `Till limits are amounts from 0 to ${TILL_VARIANCE_LIMIT_MAX.toLocaleString("en-US")}, to the cent.`;
  }
  if (blockOver <= noteOver) {
    return "The register is blocked over a bigger difference than the one that needs a note.";
  }
  return null;
}

export interface TillVarianceClassification {
  requiresNote: boolean;
  /** The register must refuse new tills until the block is cleared. */
  blocksRegister: boolean;
}

/** Each limit is "more than": a difference of exactly the limit doesn't reach it. */
export function classifyTillVariance(
  variance: number,
  limits: TillVarianceLimits,
): TillVarianceClassification {
  const magnitude = Math.abs(variance);
  return {
    requiresNote: magnitude > limits.noteOver,
    blocksRegister: magnitude > limits.blockOver,
  };
}

/** A note counts once trimmed, the same for close and reconcile. */
export function hasVarianceNote(note: string | null | undefined): boolean {
  return typeof note === "string" && note.trim().length > 0;
}

export function varianceNoteRequiredMessage(variance: number, limits: TillVarianceLimits): string {
  return (
    `The cash is $${Math.abs(variance).toFixed(2)} out, more than the ` +
    `$${limits.noteOver.toFixed(2)} your store allows without a note. Say why in the notes.`
  );
}

/** Minimal client shape this helper needs -- callers pass `prisma` or a `$transaction` tx. */
type RegisterBlockClient = Pick<Prisma.TransactionClient, "register">;

/**
 * Block the register when the classification calls for it, recording which till
 * and why. Idempotent, so reconcile may re-affirm what close set.
 */
export async function applyRegisterVarianceBlock(
  client: RegisterBlockClient,
  params: {
    registerId: number;
    tillId: number;
    variance: number;
    classification: TillVarianceClassification;
    limits: TillVarianceLimits;
  },
): Promise<void> {
  if (!params.classification.blocksRegister) return;

  const direction = params.variance >= 0 ? "overage" : "shortage";
  await client.register.update({
    where: { id: params.registerId },
    data: {
      blockedAt: new Date(),
      blockReason:
        `Till #${params.tillId} closed with a $${Math.abs(params.variance).toFixed(2)} ${direction}, ` +
        `over the $${params.limits.blockOver.toFixed(2)} limit. ` +
        `No till can be opened on this register until someone who may Adjust till counts ` +
        `clears the block on the Till screen.`,
    },
  });
}

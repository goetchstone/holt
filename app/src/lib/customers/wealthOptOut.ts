// /app/src/lib/customers/wealthOptOut.ts
//
// A customer's request to have their wealth data removed. Removal deletes their
// WindfallEnrichment row and records the request on the customer, and every
// path that could put the data back checks that record: the import skips them,
// and a merge carries the request to the record kept. The record stays until
// someone with See wealth data allows it again.

import type { Prisma, PrismaClient } from "@prisma/client";
import { auditLog } from "@/lib/audit";

type Db = PrismaClient | Prisma.TransactionClient;

function nameOf(c: { firstName: string | null; lastName: string | null }): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || "Customer";
}

/**
 * Delete the customer's wealth data and stop the import bringing it back.
 * False when there is no such customer.
 */
export async function removeWealthData(
  tx: Prisma.TransactionClient,
  customerId: number,
  actor: string,
): Promise<boolean> {
  const customer = await tx.customer.findUnique({
    where: { id: customerId },
    select: { firstName: true, lastName: true, wealthOptOutAt: true },
  });
  if (!customer) return false;
  await tx.windfallEnrichment.deleteMany({ where: { customerId } });
  if (!customer.wealthOptOutAt) {
    await tx.customer.update({
      where: { id: customerId },
      data: { wealthOptOutAt: new Date(), wealthOptOutBy: actor },
    });
  }
  await auditLog(
    "CUSTOMER_WEALTH_REMOVED",
    actor,
    {
      summary: `${nameOf(customer)}: wealth data removed; the import skips them`,
      target: { type: "customer", id: customerId },
    },
    tx,
  );
  return true;
}

/** Let the next import bring their wealth data back. False when no such customer. */
export async function allowWealthData(
  tx: Prisma.TransactionClient,
  customerId: number,
  actor: string,
): Promise<boolean> {
  const customer = await tx.customer.findUnique({
    where: { id: customerId },
    select: { firstName: true, lastName: true },
  });
  if (!customer) return false;
  await tx.customer.update({
    where: { id: customerId },
    data: { wealthOptOutAt: null, wealthOptOutBy: null },
  });
  await auditLog(
    "CUSTOMER_WEALTH_ALLOWED",
    actor,
    {
      summary: `${nameOf(customer)}: wealth data allowed again from the next import`,
      target: { type: "customer", id: customerId },
    },
    tx,
  );
  return true;
}

/**
 * Before a duplicate customer is merged away: its wealth data goes with it, and
 * a removal it asked for passes to the record kept. Otherwise the kept record,
 * which takes the duplicate's POS codes, would be enriched again on the next
 * import.
 */
export async function carryWealthOptOut(db: Db, fromId: number, toId: number): Promise<void> {
  const from = await db.customer.findUnique({
    where: { id: fromId },
    select: { wealthOptOutAt: true, wealthOptOutBy: true },
  });
  await db.windfallEnrichment.deleteMany({ where: { customerId: fromId } });
  if (!from?.wealthOptOutAt) return;
  await db.windfallEnrichment.deleteMany({ where: { customerId: toId } });
  await db.customer.updateMany({
    where: { id: toId, wealthOptOutAt: null },
    data: { wealthOptOutAt: from.wealthOptOutAt, wealthOptOutBy: from.wealthOptOutBy },
  });
}

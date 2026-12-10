// /app/src/pages/api/customers/merge-duplicates.ts

import { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth/requireAuth";
import { auditActor, auditLog } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { fillProfileGaps } from "@/lib/clientProfile";
import { carryWealthOptOut } from "@/lib/customers/wealthOptOut";

async function mergeClientProfile(duplicateId: number, masterId: number) {
  const [duplicateProfile, masterProfile] = await Promise.all([
    prisma.clientProfile.findUnique({ where: { customerId: duplicateId } }),
    prisma.clientProfile.findUnique({ where: { customerId: masterId } }),
  ]);
  if (!duplicateProfile) return;
  if (!masterProfile) {
    await prisma.clientProfile.update({
      where: { customerId: duplicateId },
      data: { customerId: masterId },
    });
    return;
  }
  await prisma.clientProfile.update({
    where: { customerId: masterId },
    data: fillProfileGaps(masterProfile, duplicateProfile),
  });
}

export default requirePermission(
  "admin.data",
  async (req: NextApiRequest, res: NextApiResponse, session) => {
    if (req.method !== "POST") {
      return res.status(405).json({ message: "Method not allowed" });
    }

    try {
      let mergedCount = 0;
      let duplicateRecordsDeleted = 0;

      const duplicateGroups = await prisma.customer.groupBy({
        by: ["firstName", "lastName"],
        _count: {
          id: true,
        },
        having: {
          id: {
            _count: {
              gt: 1,
            },
          },
        },
      });

      for (const group of duplicateGroups) {
        if (!group.firstName || !group.lastName) continue;

        const customersInGroup = await prisma.customer.findMany({
          where: {
            firstName: group.firstName,
            lastName: group.lastName,
          },
          include: {
            externalIds: true,
            addresses: true,
          },
        });

        // Designate the record with the most externalIds as the master
        customersInGroup.sort((a, b) => b.externalIds.length - a.externalIds.length);
        const masterCustomer = customersInGroup[0];
        const duplicates = customersInGroup.slice(1);

        mergedCount++;

        for (const duplicate of duplicates) {
          // Re-link the POS IDs from the duplicate to the master
          await prisma.customerExternalId.updateMany({
            where: { customerId: duplicate.id },
            data: { customerId: masterCustomer.id },
          });

          // Re-link Addresses from the duplicate to the master
          await prisma.customerAddress.updateMany({
            where: { customerId: duplicate.id },
            data: { customerId: masterCustomer.id },
          });

          // What a salesperson keeps on the client (GAP-36). Without this the notes lose
          // their customer and the profile cascades away with the duplicate.
          await prisma.customerInteraction.updateMany({
            where: { customerId: duplicate.id },
            data: { customerId: masterCustomer.id },
          });
          await mergeClientProfile(duplicate.id, masterCustomer.id);

          // Referrals (GAP-08): whoever the duplicate sent was sent by the
          // customer kept, and the kept record takes the duplicate's source and
          // referrer where it has none. Never a referral to itself: the CHECK
          // would refuse the merge.
          await moveReferrals(duplicate.id, masterCustomer.id);
          await carryWealthOptOut(prisma, duplicate.id, masterCustomer.id);

          // Now that relations are moved, delete the duplicate customer
          await prisma.customer.delete({
            where: { id: duplicate.id },
          });
          duplicateRecordsDeleted++;
        }
      }

      await auditLog("CUSTOMERS_MERGED", auditActor(session), {
        summary: `${mergedCount} groups of duplicate customers merged, ${duplicateRecordsDeleted} records removed`,
        details: { groups: mergedCount, removed: duplicateRecordsDeleted },
      });

      res.status(200).json({
        message: `Merge complete. ${mergedCount} groups of duplicates merged. ${duplicateRecordsDeleted} duplicate records deleted.`,
      });
    } catch (error) {
      logError("Unexpected error", error);
      res.status(500).json({ error: "Failed to merge duplicate customers." });
    }
  },
);

/** Move a merged-away customer's referral links onto the customer kept. */
async function moveReferrals(fromId: number, toId: number): Promise<void> {
  await prisma.customer.updateMany({
    where: { referredByCustomerId: fromId, NOT: { id: toId } },
    data: { referredByCustomerId: toId },
  });
  const [from, to] = await Promise.all([
    prisma.customer.findUniqueOrThrow({
      where: { id: fromId },
      select: { referralSourceId: true, referredByCustomerId: true },
    }),
    prisma.customer.findUniqueOrThrow({
      where: { id: toId },
      select: { referralSourceId: true, referredByCustomerId: true },
    }),
  ]);
  // The kept customer may have been referred by the duplicate (or by nobody).
  const referrer =
    to.referredByCustomerId === fromId
      ? null
      : (to.referredByCustomerId ?? from.referredByCustomerId);
  await prisma.customer.update({
    where: { id: toId },
    data: {
      referralSourceId: to.referralSourceId ?? from.referralSourceId,
      referredByCustomerId: referrer === toId ? null : referrer,
    },
  });
}

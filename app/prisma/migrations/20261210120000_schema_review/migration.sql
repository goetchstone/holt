-- Schema review fixes.
--
-- Customer: when their wealth data was removed at their request, and by whom.
-- The wealth-data import skips a customer with wealthOptOutAt set.
--
-- InventorySnapshot.quantity: Float to DECIMAL(12,3), the type of the
-- InventoryPosition column it is copied from. Values round to 3 places.
--
-- WindfallEnrichment: DESTRUCTIVE. Drops the twelve imported columns that no
-- code reads (political party, household debt, loan-to-value, and the
-- philanthropy and crypto details). Holt keeps only what it uses; the next
-- import would have the same columns in its file and now ignores them.
--
-- EmailQueueAttachment: DESTRUCTIVE. Deletes the files of emails already SENT.
-- They were kept only for a retry, and a sent email is not retried; from here
-- the send deletes them itself (lib/email/queue.ts).

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "wealthOptOutAt" TIMESTAMP(3),
ADD COLUMN     "wealthOptOutBy" TEXT;

-- AlterTable
ALTER TABLE "InventorySnapshot" ALTER COLUMN "quantity" SET DATA TYPE DECIMAL(12,3);

-- AlterTable
ALTER TABLE "WindfallEnrichment" DROP COLUMN "cryptoInterest",
DROP COLUMN "donorAdvisedFunds",
DROP COLUMN "foundationAssociation",
DROP COLUMN "foundationOfficer",
DROP COLUMN "hasHouseholdDebt",
DROP COLUMN "nonprofitBoardMember",
DROP COLUMN "nteeCodes",
DROP COLUMN "politicalParty",
DROP COLUMN "primaryPropertyLtv",
DROP COLUMN "regionalFocus",
DROP COLUMN "topPhilanthropicDonor",
DROP COLUMN "topPoliticalDonor";

-- Delete the attachments of sent emails
DELETE FROM "EmailQueueAttachment"
WHERE "emailId" IN (SELECT "id" FROM "EmailQueue" WHERE "status" = 'SENT');

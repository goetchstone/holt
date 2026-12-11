-- Receiving logs and the purchase journal (docs/domains/purchasing.md "The
-- purchase journal").
--
-- A receiving log (RL) is one delivery against a PO. The receipts that came in
-- together point at it, and the vendor's invoice for them is matched on it:
-- the invoice number or a reference, its date, and the freight it charged.
-- Matching writes the RL's PURCHASING journal (JournalEntry.receivingLogId).
-- Receipts written before this have no RL; nothing is backfilled, since no
-- receipt recorded which delivery it came with.
--
-- ReceivingRecord.invoiceNumber goes: nothing ever wrote it, and the RL is the
-- invoice's one home. AppSettings.giftCardsRefundable goes too: a gift card is
-- never refunded (owner, 2026-12-11; DECISIONS 57).

-- AlterTable
ALTER TABLE "AppSettings" DROP COLUMN "giftCardsRefundable";

-- AlterTable
ALTER TABLE "JournalEntry" ADD COLUMN     "receivingLogId" INTEGER;

-- AlterTable
ALTER TABLE "ReceivingRecord" DROP COLUMN "invoiceNumber",
ADD COLUMN     "receivingLogId" INTEGER;

-- CreateTable
CREATE TABLE "ReceivingLog" (
    "id" SERIAL NOT NULL,
    "purchaseOrderId" INTEGER NOT NULL,
    "storeLocationId" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receivedByUserId" TEXT NOT NULL,
    "isReturn" BOOLEAN NOT NULL DEFAULT false,
    "invoiceReference" TEXT,
    "invoiceDate" DATE,
    "freight" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "invoiceMatchedAt" TIMESTAMP(3),
    "invoiceMatchedBy" TEXT,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated" TIMESTAMP(3),

    CONSTRAINT "ReceivingLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReceivingLog_purchaseOrderId_idx" ON "ReceivingLog"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "ReceivingLog_invoiceDate_idx" ON "ReceivingLog"("invoiceDate");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_receivingLogId_key" ON "JournalEntry"("receivingLogId");

-- CreateIndex
CREATE INDEX "ReceivingRecord_receivingLogId_idx" ON "ReceivingRecord"("receivingLogId");

-- AddForeignKey
ALTER TABLE "ReceivingRecord" ADD CONSTRAINT "ReceivingRecord_receivingLogId_fkey" FOREIGN KEY ("receivingLogId") REFERENCES "ReceivingLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceivingLog" ADD CONSTRAINT "ReceivingLog_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceivingLog" ADD CONSTRAINT "ReceivingLog_storeLocationId_fkey" FOREIGN KEY ("storeLocationId") REFERENCES "StoreLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceivingLog" ADD CONSTRAINT "ReceivingLog_receivedByUserId_fkey" FOREIGN KEY ("receivedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_receivingLogId_fkey" FOREIGN KEY ("receivingLogId") REFERENCES "ReceivingLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Freight is entered as what the invoice charged; a return's journal turns it
-- the other way, so it is never stored negative. Mirrored in
-- prisma/testing/db-guards.sql.
ALTER TABLE "ReceivingLog" ADD CONSTRAINT "ReceivingLog_freight_not_negative" CHECK ("freight" >= 0);

-- The accounts a purchase journal books to besides the goods' own: what is owed
-- the vendor, and the invoice's freight. Unmapped until an admin maps them
-- (Admin > Setup > Accounting); an invoice is refused while one it needs is
-- unmapped, rather than booked to no account, as the fee rows are
-- (20261019120000_returns_money, 20261029180000_delivery_fee).
INSERT INTO "SystemGLMapping" ("section", "label", "updated")
VALUES ('INVENTORY_TRANSACTIONS', 'Accounts Payable', CURRENT_TIMESTAMP),
       ('INVENTORY_TRANSACTIONS', 'Freight', CURRENT_TIMESTAMP)
ON CONFLICT ("section", "label") DO NOTHING;

-- EDI with vendors (docs/domains/edi.md): the store's and each vendor's
-- identity in an X12 file's header, and a row for every document sent or read
-- (a purchase order 850, its acknowledgment 855, a receipt 997).
--
-- Additive: new nullable columns, one flag defaulting to false (a vendor's
-- files are test files until the store says otherwise), and a new table.
-- Nothing existing is rewritten.

-- CreateEnum
CREATE TYPE "EdiDirection" AS ENUM ('OUTBOUND', 'INBOUND');

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "ediId" TEXT,
ADD COLUMN     "ediLive" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ediQualifier" TEXT;

-- AlterTable
ALTER TABLE "AppSettings" ADD COLUMN     "ediId" TEXT,
ADD COLUMN     "ediQualifier" TEXT;

-- CreateTable
CREATE TABLE "EdiDocument" (
    "id" SERIAL NOT NULL,
    "direction" "EdiDirection" NOT NULL,
    "transactionSet" TEXT NOT NULL,
    "vendorId" INTEGER NOT NULL,
    "purchaseOrderId" INTEGER,
    "controlNumber" INTEGER NOT NULL,
    "setNumber" TEXT NOT NULL,
    "answers" INTEGER,
    "test" BOOLEAN NOT NULL,
    "withCost" BOOLEAN NOT NULL DEFAULT false,
    "content" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3),
    "receivedAs" TEXT,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT,

    CONSTRAINT "EdiDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EdiDocument_purchaseOrderId_idx" ON "EdiDocument"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "EdiDocument_direction_vendorId_controlNumber_setNumber_key" ON "EdiDocument"("direction", "vendorId", "controlNumber", "setNumber");

-- AddForeignKey
ALTER TABLE "EdiDocument" ADD CONSTRAINT "EdiDocument_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EdiDocument" ADD CONSTRAINT "EdiDocument_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

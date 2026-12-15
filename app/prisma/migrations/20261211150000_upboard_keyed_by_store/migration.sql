-- The up-board is keyed by its store's id rather than the store's name as
-- text. Entries are live rotation state, not history: one whose store can't be
-- found is dropped, and that person signs in again.

-- DropForeignKey
ALTER TABLE "UpBoardEntry" DROP CONSTRAINT "UpBoardEntry_storeLocationId_fkey";

-- DropIndex
DROP INDEX "UpBoardEntry_storeLocation_status_idx";

-- DropIndex
DROP INDEX "UpBoardEntry_storeLocation_position_key";

-- DropIndex
DROP INDEX "UpBoardEntry_staffMemberId_storeLocation_key";

-- Backfill: the text named the store by its name or by its name in a source system.
UPDATE "UpBoardEntry" e
SET "storeLocationId" = s.id
FROM "StoreLocation" s
WHERE e."storeLocationId" IS NULL
  AND (lower(s.name) = lower(e."storeLocation")
       OR lower(s."externalLocationName") = lower(e."storeLocation"));

DELETE FROM "UpBoardEntry" WHERE "storeLocationId" IS NULL;

-- Two spellings of one store were two boards: keep one entry per person per store.
DELETE FROM "UpBoardEntry" e
USING "UpBoardEntry" d
WHERE e."staffMemberId" = d."staffMemberId"
  AND e."storeLocationId" = d."storeLocationId"
  AND e.id > d.id;

-- Renumber each board 1..N so the new unique (store, position) index holds.
UPDATE "UpBoardEntry" e
SET position = r.rn
FROM (
  SELECT id, row_number() OVER (PARTITION BY "storeLocationId" ORDER BY position, id) AS rn
  FROM "UpBoardEntry"
) r
WHERE e.id = r.id AND e.position <> r.rn;

-- AlterTable
ALTER TABLE "UpBoardEntry" DROP COLUMN "storeLocation",
ALTER COLUMN "storeLocationId" SET NOT NULL;

-- CreateIndex
CREATE INDEX "UpBoardEntry_storeLocationId_status_idx" ON "UpBoardEntry"("storeLocationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "UpBoardEntry_storeLocationId_position_key" ON "UpBoardEntry"("storeLocationId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "UpBoardEntry_staffMemberId_storeLocationId_key" ON "UpBoardEntry"("staffMemberId", "storeLocationId");

-- AddForeignKey
ALTER TABLE "UpBoardEntry" ADD CONSTRAINT "UpBoardEntry_storeLocationId_fkey" FOREIGN KEY ("storeLocationId") REFERENCES "StoreLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

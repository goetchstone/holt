-- A store sets its own till cash-difference limits (Settings › Till counts):
-- over the note limit a close needs a note, over the block limit the register is
-- blocked. The defaults are the amounts that were fixed in code.
ALTER TABLE "AppSettings" ADD COLUMN "tillVarianceNoteOver" DECIMAL(12,2) NOT NULL DEFAULT 5,
ADD COLUMN "tillVarianceBlockOver" DECIMAL(12,2) NOT NULL DEFAULT 100;

-- The settings route refuses the rest; this is the floor under it.
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_tillVariance_limits"
  CHECK ("tillVarianceNoteOver" >= 0 AND "tillVarianceBlockOver" > "tillVarianceNoteOver");

-- Свалка (Caesar №215, 03.12): только добавления.
ALTER TYPE "ResourceLogReason" ADD VALUE IF NOT EXISTS 'DUMP_DIG';
ALTER TYPE "ItemLogAction" ADD VALUE IF NOT EXISTS 'FOUND_IN_DUMP';

CREATE TABLE "dump_digs" (
    "id" TEXT NOT NULL,
    "character_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "heap" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "item_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dump_digs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "dump_digs_character_id_day_idx" ON "dump_digs"("character_id", "day");
CREATE INDEX "dump_digs_character_id_created_at_idx" ON "dump_digs"("character_id", "created_at");
ALTER TABLE "dump_digs" ADD CONSTRAINT "dump_digs_character_id_fkey" FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

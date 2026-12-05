-- Свалка: серия дней со всей нормой и премия за неё (Дима 05.12). Только добавления.
ALTER TYPE "CurrencyLogReason" ADD VALUE IF NOT EXISTS 'DUMP_STREAK';

CREATE TABLE "dump_full_days" (
    "id" TEXT NOT NULL,
    "character_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "streak" INTEGER NOT NULL,
    "reward" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dump_full_days_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dump_full_days_character_id_day_key" ON "dump_full_days"("character_id", "day");
ALTER TABLE "dump_full_days" ADD CONSTRAINT "dump_full_days_character_id_fkey" FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

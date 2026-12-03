-- Билетик дня (Caesar №215, 03.12): только добавления.
ALTER TYPE "CurrencyLogReason" ADD VALUE IF NOT EXISTS 'DAILY_TICKET';
ALTER TYPE "DollarReason" ADD VALUE IF NOT EXISTS 'DAILY_TICKET';

CREATE TABLE "daily_tickets" (
    "id" TEXT NOT NULL,
    "character_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "slot" INTEGER NOT NULL,
    "prize_kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "daily_tickets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "daily_tickets_character_id_day_slot_key" ON "daily_tickets"("character_id", "day", "slot");
CREATE INDEX "daily_tickets_character_id_day_idx" ON "daily_tickets"("character_id", "day");
ALTER TABLE "daily_tickets" ADD CONSTRAINT "daily_tickets_character_id_fkey" FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Чёрный список чата (Дима 30.11): владелец не получает личку от того, кого добавил.
CREATE TABLE "chat_blocks" (
    "owner_id" TEXT NOT NULL,
    "blocked_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_blocks_pkey" PRIMARY KEY ("owner_id","blocked_id")
);

CREATE INDEX "chat_blocks_blocked_id_idx" ON "chat_blocks"("blocked_id");

ALTER TABLE "chat_blocks" ADD CONSTRAINT "chat_blocks_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "chat_blocks" ADD CONSTRAINT "chat_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Доска: замок на файлы задачи и следы выкладки (09.12). Только добавления.
ALTER TABLE "dev_board_items" ADD COLUMN IF NOT EXISTS "files" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "dev_board_items" ADD COLUMN IF NOT EXISTS "yield_to" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "dev_board_items" ADD COLUMN IF NOT EXISTS "last_push_at" TIMESTAMP(3);
ALTER TABLE "dev_board_items" ADD COLUMN IF NOT EXISTS "reminded_at" TIMESTAMP(3);

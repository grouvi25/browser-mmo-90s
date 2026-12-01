-- Метка «новое» у Новостей и Обновлений (01.12): что игрок дочитал, хранится за ним, а не в браузере.
ALTER TABLE "users" ADD COLUMN "seen_news_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "seen_patch_at" TIMESTAMP(3);

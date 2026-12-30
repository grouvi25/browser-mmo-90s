-- Временные вещи (Дима 30.12): подарок на 30 дней сам пропадает в срок. Пусто — вещь насовсем.
ALTER TABLE "item_instances" ADD COLUMN "expires_at" TIMESTAMP(3);
CREATE INDEX "item_instances_expires_at_idx" ON "item_instances"("expires_at");

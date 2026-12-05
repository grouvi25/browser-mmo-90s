-- Дима 03.12: игрок выбирает, на какую зону тела идёт броня вещи.
ALTER TABLE "item_instances" ADD COLUMN "armor_zone" TEXT;

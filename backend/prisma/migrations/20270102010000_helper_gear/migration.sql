-- Одежда боевого помощника (задача 231): вещь либо на хозяине, либо на помощнике.
ALTER TABLE "item_instances" ADD COLUMN "helper_id" TEXT;
CREATE INDEX "item_instances_helper_id_idx" ON "item_instances"("helper_id");
ALTER TABLE "item_instances" ADD CONSTRAINT "item_instances_helper_id_fkey" FOREIGN KEY ("helper_id") REFERENCES "helpers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

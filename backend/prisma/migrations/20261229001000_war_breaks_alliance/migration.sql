-- Объявленная вражда рвёт союз с обеих сторон (№296). До правки встречная запись о союзе
-- оставалась; убираем только те, что старше самой вражды: свежее предложение мира не трогаем.
DELETE FROM "clan_relations" a USING "clan_relations" h
WHERE a."type" = 'ALLIANCE' AND h."type" = 'HOSTILITY'
  AND a."from_clan_id" = h."to_clan_id" AND a."to_clan_id" = h."from_clan_id"
  AND a."updated_at" < h."updated_at";

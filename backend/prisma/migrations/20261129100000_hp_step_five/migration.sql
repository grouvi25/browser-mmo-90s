-- 29.11: урон и здоровье шагом 5 (Дима 28.11: «1 в конце быть не может, хп
-- кратно 5 — или 5, или 0»). Максимум — до ближайшего кратного 5 (как теперь
-- считает формула), текущее — тоже, не больше максимума; было больше нуля —
-- остаётся минимум 5.
UPDATE "characters"
SET "hp_max" = GREATEST(5, ROUND("hp_max" / 5.0)::int * 5),
    "hp_current" = LEAST(
      CASE WHEN "hp_current" > 0 THEN GREATEST(5, ROUND("hp_current" / 5.0)::int * 5) ELSE 0 END,
      GREATEST(5, ROUND("hp_max" / 5.0)::int * 5)
    );

-- 28.11 вечер: Дима — «хп зря подняли, надо вернуть». Возвращаем здоровье
-- персонажей к формуле справочника (обратно к 20261128120000_hp_full_scale).
-- Перевод точный: round(round(x × 100/35) × 0,35) = x для целых x.
UPDATE "characters"
SET "hp_max" = ROUND("hp_max" * 35.0 / 100)::int,
    "hp_current" = LEAST(ROUND("hp_current" * 35.0 / 100)::int, ROUND("hp_max" * 35.0 / 100)::int);

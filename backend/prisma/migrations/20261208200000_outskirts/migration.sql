-- Пригород (Дима 08.12): находки на карте пишутся в журнал сырья своей причиной.
ALTER TYPE "ResourceLogReason" ADD VALUE IF NOT EXISTS 'OUTSKIRTS';

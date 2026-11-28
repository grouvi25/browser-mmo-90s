-- Скупка на рынке (Дима 23.11 и 27.11): заявки покупателей на ресурсы.
-- Только новые таблицы и новые значения перечислений, старое не трогаем.
ALTER TYPE "CurrencyLogReason" ADD VALUE IF NOT EXISTS 'MARKET_ORDER_RESERVE';
ALTER TYPE "CurrencyLogReason" ADD VALUE IF NOT EXISTS 'MARKET_ORDER_REFUND';

CREATE TYPE "MarketBuyOrderStatus" AS ENUM ('ACTIVE', 'FILLED', 'CANCELLED', 'EXPIRED');

CREATE TABLE "market_buy_orders" (
    "id" TEXT NOT NULL,
    "buyer_character_id" TEXT NOT NULL,
    "resource_template_id" TEXT NOT NULL,
    "unit_price" INTEGER NOT NULL,
    "amount_total" INTEGER NOT NULL,
    "amount_filled" INTEGER NOT NULL DEFAULT 0,
    "reserved_money" INTEGER NOT NULL,
    "status" "MarketBuyOrderStatus" NOT NULL DEFAULT 'ACTIVE',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "market_buy_orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "market_buy_fills" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "seller_character_id" TEXT NOT NULL,
    "buyer_character_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "gross" INTEGER NOT NULL,
    "tax" INTEGER NOT NULL,
    "payout" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "market_buy_fills_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "market_buy_orders_status_expires_at_idx" ON "market_buy_orders"("status", "expires_at");
CREATE INDEX "market_buy_orders_buyer_character_id_status_idx" ON "market_buy_orders"("buyer_character_id", "status");
CREATE INDEX "market_buy_orders_resource_template_id_status_idx" ON "market_buy_orders"("resource_template_id", "status");
CREATE INDEX "market_buy_fills_order_id_idx" ON "market_buy_fills"("order_id");
CREATE INDEX "market_buy_fills_seller_character_id_buyer_character_id_cre_idx" ON "market_buy_fills"("seller_character_id", "buyer_character_id", "created_at");

ALTER TABLE "market_buy_fills" ADD CONSTRAINT "market_buy_fills_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "market_buy_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

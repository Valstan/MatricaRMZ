-- Карточки изделий — реплика строгой таблицы (заказ владельца 09.12.2026,
-- миграция сервера 0146).
--
-- Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
--
-- Принадлежность «ремфонд или заказ» полем НЕ едет: она выводится из
-- `contract_id` (null ⇒ на ремфонде, задан ⇒ по заказу) — по домену
-- `shared/src/domain/productItems.ts`. Хранимый флаг разошёлся бы с договором
-- при первом же переносе изделия из фонда в заказ.
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts) и в android-миграторе
-- (android-app/src/db/migrate.ts); журнал клиентской drizzle-цепочки не бампаем —
-- прецедент 0033–0042.

CREATE TABLE IF NOT EXISTS `erp_product_cards` (
  `id` text PRIMARY KEY NOT NULL,
  `product_number` text,
  `product_name` text,
  `product_kind` text,
  `nomenclature_id` text,
  `contract_id` text,
  `contract_section_number` text,
  `customer_id` text,
  `workshop_id` text,
  `arrival_date` integer,
  `shipping_date` integer,
  `current_stage_code` text,
  `current_stage_at` integer,
  `product_note` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_server_seq` integer,
  `deleted_at` integer,
  `sync_status` text NOT NULL DEFAULT 'synced'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `erp_product_cards_number_idx` ON `erp_product_cards` (`product_number`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `erp_product_cards_contract_idx` ON `erp_product_cards` (`contract_id`);

CREATE TABLE IF NOT EXISTS `erp_product_card_numbers` (
  `id` text PRIMARY KEY NOT NULL,
  `product_number` text NOT NULL,
  `product_id` text,
  `issued_year` integer,
  `issued_by` text,
  `issued_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_server_seq` integer,
  `deleted_at` integer,
  `sync_status` text NOT NULL DEFAULT 'synced'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `erp_product_card_numbers_number_idx` ON `erp_product_card_numbers` (`product_number`);

-- Изделие третьим видом позиции в строке плана. Nullable — ровно как на сервере.
ALTER TABLE `erp_production_program_rows` ADD COLUMN `product_id` text;
--> statement-breakpoint
ALTER TABLE `erp_production_program_rows` ADD COLUMN `product_name` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `erp_production_program_rows` ADD COLUMN `product_number` text NOT NULL DEFAULT '';

-- Карточка продукции: позиция номенклатуры, вид экземпляра, вид работ
-- (заказ владельца 17.12.2026, миграция сервера 0148).
--
-- Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts), в android-миграторе
-- (android-app/src/db/migrate.ts) и в веб-клиенте
-- (client-core/src/db/migrations/clientSchemaCompatible.ts, шаг 20→21);
-- журнал клиентской drizzle-цепочки не бампаем — прецедент 0033–0043.

ALTER TABLE `erp_engine_cards` ADD COLUMN `nomenclature_id` text;
--> statement-breakpoint
ALTER TABLE `erp_engine_cards` ADD COLUMN `product_type` text;
--> statement-breakpoint
ALTER TABLE `erp_engine_cards` ADD COLUMN `work_kind` text;

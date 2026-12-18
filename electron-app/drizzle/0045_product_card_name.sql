-- Наименование изделия в карточке продукции (заказ владельца 17.12.2026,
-- миграция сервера 0149).
--
-- Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
-- У карточки двигателя поля name нет (двигатель называется маркой); изделию
-- нужно своё имя.
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts), в android-миграторе
-- (android-app/src/db/migrate.ts) и в веб-клиенте
-- (client-core/src/db/migrations/clientSchemaCompatible.ts, шаг 21→22);
-- журнал клиентской drizzle-цепочки не бампаем — прецедент 0033–0044.

ALTER TABLE `erp_engine_cards` ADD COLUMN `product_name` text;

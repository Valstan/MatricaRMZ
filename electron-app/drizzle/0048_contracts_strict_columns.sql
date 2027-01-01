-- B6.2-1b-iii: строгие колонки договора в реплике (миграция сервера 0180).
--
-- Колонки nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
-- Значения перенесены из EAV бэкфиллом 0180: status (text), engine_count_total
-- (integer), contract_amount_rub (integer в SQLite; на сервере bigint).
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts), client-core, android-миграторе и
-- version-chained шаге 24→25; журнал клиентской drizzle-цепочки не бампаем —
-- прецедент 0033–0047.

ALTER TABLE `erp_contracts` ADD COLUMN `status` text;
--> statement-breakpoint
ALTER TABLE `erp_contracts` ADD COLUMN `engine_count_total` integer;
--> statement-breakpoint
ALTER TABLE `erp_contracts` ADD COLUMN `contract_amount_rub` integer;

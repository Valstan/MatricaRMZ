-- B6.2-1b-ii: вложения карточки двигателя в строгой реплике (миграция сервера 0179).
--
-- Колонки nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
-- Значение — JSON-текст списков FileRef: attachments, passport_attachments,
-- reclamation_attachments.
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts), client-core, android-миграторе и
-- version-chained шаге 23→24; журнал клиентской drizzle-цепочки не бампаем —
-- прецедент 0033–0046.

ALTER TABLE `erp_engine_cards` ADD COLUMN `attachments_json` text;
--> statement-breakpoint
ALTER TABLE `erp_engine_cards` ADD COLUMN `passport_attachments_json` text;
--> statement-breakpoint
ALTER TABLE `erp_engine_cards` ADD COLUMN `reclamation_attachments_json` text;

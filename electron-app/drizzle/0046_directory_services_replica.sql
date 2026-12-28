-- Реплика справочника услуг — pull-only (B5a, план track-b-b5-b6-design-2026-12).
--
-- Зеркало EAV `service` → `directory_services` (серверная миграция 0164): триггеры
-- пишут строку, публикатор словарей доводит её до журнала. Реплика не строже сервера
-- (0020): nullability ровно серверная.
--
-- Тот же DDL продублирован в `ensureClientSchemaParity`
-- (electron-app/src/main/database/migrate.ts), client-core и android-миграторе;
-- журнал клиентской drizzle-цепочки не бампаем — прецедент 0033–0042.

CREATE TABLE IF NOT EXISTS `directory_services` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `is_active` integer NOT NULL DEFAULT true,
  `metadata_json` text,
  `deprecated_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_server_seq` integer,
  `deleted_at` integer,
  `sync_status` text NOT NULL DEFAULT 'synced'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `directory_services_name_idx` ON `directory_services` (`name`);

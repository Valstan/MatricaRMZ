-- B5a-2 подшаг 2b-2 (план track-b-b5-b6-design-2026-12): строка приказа о ценах
-- ключуется на id карточки услуги (`directory_services.id` = `entities.id`).
-- На проде номенклатура услуг с карточками не связана (363 строки с
-- `directory_ref_id = NULL`, совпадений id — 0), поэтому старый ключ
-- `nomenclature_id` новой строке заполнить нечем. Колонка и её ограничения
-- остаются: строки, созданные до перехода, читаются как раньше.
ALTER TABLE service_price_history ADD COLUMN IF NOT EXISTS service_id uuid REFERENCES directory_services(id);
--> statement-breakpoint
ALTER TABLE service_price_history ALTER COLUMN nomenclature_id DROP NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS service_price_history_service_effective_idx ON service_price_history (service_id, effective_from);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS service_price_history_service_order_uq ON service_price_history (service_id, order_id) WHERE deleted_at IS NULL AND service_id IS NOT NULL;

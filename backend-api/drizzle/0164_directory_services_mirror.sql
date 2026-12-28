-- B5a (план track-b-b5-b6-design-2026-12): справочник услуг `directory_services`
-- становится pull-only зеркалом в контракте синка — по образцу `directory_engine_brands`
-- (0083 + 0102). EAV-тип `service` пока остаётся источником правды: триггеры зеркалят
-- имя/удаление в строгую строку, публикатор словарей доводит её до журнала.
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'synced';
--> statement-breakpoint
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS last_server_seq bigint;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_services_seq_idx ON directory_services (last_server_seq);
--> statement-breakpoint

-- Бэкфилл из EAV: догоняем услуги, заведённые после 0045 (id = entities.id — как в 0045).
INSERT INTO directory_services (id, name, is_active, metadata_json, legacy_service_entity_id, deprecated_at, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  COALESCE(
    (
      SELECT NULLIF(trim(both '"' from av.value_json::text), '')
      FROM attribute_values av
      INNER JOIN attribute_defs ad ON ad.id = av.attribute_def_id AND ad.deleted_at IS NULL
      WHERE av.entity_id = e.id
        AND av.deleted_at IS NULL
        AND lower(ad.code) IN ('name', 'title', 'label')
      ORDER BY
        CASE lower(ad.code)
          WHEN 'name' THEN 1
          WHEN 'title' THEN 2
          ELSE 3
        END
      LIMIT 1
    ),
    'Услуга'
  ),
  (e.deleted_at IS NULL),
  NULL,
  NULL,
  NULL,
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.deleted_at IS NULL
WHERE t.code = 'service'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  is_active = EXCLUDED.is_active,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending'
WHERE (directory_services.name, directory_services.is_active, directory_services.deleted_at)
  IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.is_active, EXCLUDED.deleted_at);
--> statement-breakpoint
-- Все строки — к публикации: у существующих last_server_seq = NULL, а `NULL > since` не TRUE.
UPDATE directory_services SET sync_status = 'pending';
--> statement-breakpoint

-- Зеркало сущности: создание/удаление/восстановление EAV-услуги → строка directory_services.
-- pending — только на реальном изменении (имя, активность, удаление), как в 0102.
CREATE OR REPLACE FUNCTION mirror_directory_service_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'service'
  ) THEN
    RETURN NEW;
  END IF;
  SELECT nullif(trim(both '"' from coalesce(av.value_json, '')), '') INTO v_name
    FROM attribute_values av
    JOIN attribute_defs ad ON ad.id = av.attribute_def_id AND ad.code = 'name'
   WHERE av.entity_id = NEW.id AND av.deleted_at IS NULL
   LIMIT 1;
  INSERT INTO directory_services (id, name, is_active, created_at, updated_at, deleted_at, sync_status)
  VALUES (NEW.id, coalesce(v_name, 'Услуга'), (NEW.deleted_at IS NULL), v_ms, v_ms, NEW.deleted_at, 'pending')
  ON CONFLICT (id) DO UPDATE
     SET name = coalesce(v_name, directory_services.name),
         is_active = (EXCLUDED.deleted_at IS NULL),
         deleted_at = EXCLUDED.deleted_at,
         updated_at = EXCLUDED.updated_at,
         sync_status = 'pending'
   WHERE (directory_services.name, directory_services.is_active, directory_services.deleted_at)
     IS DISTINCT FROM (coalesce(v_name, directory_services.name), (EXCLUDED.deleted_at IS NULL), EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- Зеркало имени: правка EAV-атрибута `name` услуги → имя в directory_services.
CREATE OR REPLACE FUNCTION mirror_directory_service_name_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW; -- снятое имя не затираем: у зеркала останется последнее известное
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM attribute_defs ad
      JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'service'
     WHERE ad.id = NEW.attribute_def_id AND ad.code = 'name'
  ) THEN
    RETURN NEW;
  END IF;
  v_name := nullif(trim(both '"' from coalesce(NEW.value_json, '')), '');
  IF v_name IS NULL THEN
    RETURN NEW;
  END IF;
  INSERT INTO directory_services (id, name, is_active, created_at, updated_at, sync_status)
  VALUES (NEW.entity_id, v_name, true, v_ms, v_ms, 'pending')
  ON CONFLICT (id) DO UPDATE
     SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at, sync_status = 'pending'
   WHERE directory_services.name IS DISTINCT FROM EXCLUDED.name;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_mirror_directory_service_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_service_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_directory_service_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_service_name_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_service_name_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_service_name_attr();

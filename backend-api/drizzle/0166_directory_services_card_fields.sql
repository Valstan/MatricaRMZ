-- B5a-2, часть 1 (план track-b-b5-b6-design-2026-12): строгая таблица услуг получает
-- поля карточки. Поведение не меняется: EAV-тип `service` остаётся источником правды,
-- триггеры зеркалят атрибуты в строгую строку, публикатор доводит её до журнала.
-- Флип писателей и читателей — часть 2.
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS description text;
--> statement-breakpoint
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS unit text;
--> statement-breakpoint
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS price double precision;
--> statement-breakpoint
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS engine_brand_ids_json text;
--> statement-breakpoint

-- Числовой помощник чтения EAV-атрибута (по образцу eav_attr_ms, без округления).
CREATE OR REPLACE FUNCTION eav_attr_num(p_entity uuid, p_code text)
RETURNS double precision AS $$
DECLARE v_txt text := eav_attr_text(p_entity, p_code);
BEGIN
  IF v_txt IS NULL THEN RETURN NULL; END IF;
  BEGIN
    RETURN v_txt::double precision;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint

-- Сырое значение атрибута (JSON как есть) — для engine_brand_ids.
CREATE OR REPLACE FUNCTION eav_attr_raw(p_entity uuid, p_code text)
RETURNS text AS $$
DECLARE v_raw text;
BEGIN
  SELECT av.value_json INTO v_raw
    FROM attribute_values av
    JOIN attribute_defs ad ON ad.id = av.attribute_def_id AND ad.code = p_code
   WHERE av.entity_id = p_entity AND av.deleted_at IS NULL
   LIMIT 1;
  RETURN nullif(v_raw, '');
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint

-- Бэкфилл из EAV. pending и бамп updated_at — только на реальном изменении колонок,
-- иначе миграция переписала бы updated_at всему справочнику.
WITH src AS (
  SELECT
    e.id AS id,
    eav_attr_text(e.id, 'description') AS description,
    eav_attr_text(e.id, 'unit') AS unit,
    eav_attr_num(e.id, 'price') AS price,
    eav_attr_raw(e.id, 'engine_brand_ids') AS engine_brand_ids_json
  FROM entities e
  INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'service'
)
UPDATE directory_services d
   SET description = src.description,
       unit = src.unit,
       price = src.price,
       engine_brand_ids_json = src.engine_brand_ids_json,
       updated_at = (extract(epoch from clock_timestamp()) * 1000)::bigint,
       sync_status = 'pending'
  FROM src
 WHERE d.id = src.id
   AND (d.description, d.unit, d.price, d.engine_brand_ids_json)
       IS DISTINCT FROM (src.description, src.unit, src.price, src.engine_brand_ids_json);
--> statement-breakpoint

-- Зеркало атрибутов карточки услуги (заменяет зеркало имени 0164).
CREATE OR REPLACE FUNCTION mirror_directory_service_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_raw text;
  v_txt text;
  v_num double precision;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'service'
   WHERE ad.id = NEW.attribute_def_id
     AND ad.code IN ('name', 'description', 'unit', 'price', 'engine_brand_ids');
  IF v_code IS NULL THEN
    RETURN NEW;
  END IF;

  v_raw := CASE WHEN NEW.deleted_at IS NULL THEN nullif(coalesce(NEW.value_json, ''), '') ELSE NULL END;
  v_txt := NULL;
  IF v_raw IS NOT NULL THEN
    BEGIN
      v_txt := v_raw::jsonb #>> '{}';
    EXCEPTION WHEN others THEN
      v_txt := v_raw;
    END;
  END IF;

  IF v_code = 'name' THEN
    IF v_txt IS NULL THEN
      RETURN NEW; -- снятое имя не затираем: у зеркала останется последнее известное
    END IF;
    INSERT INTO directory_services (id, name, is_active, created_at, updated_at, sync_status)
    VALUES (NEW.entity_id, v_txt, true, v_ms, v_ms, 'pending')
    ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at, sync_status = 'pending'
     WHERE directory_services.name IS DISTINCT FROM EXCLUDED.name;
    RETURN NEW;
  END IF;

  IF v_code = 'price' THEN
    v_num := NULL;
    IF v_txt IS NOT NULL THEN
      BEGIN
        v_num := v_txt::double precision;
      EXCEPTION WHEN others THEN
        v_num := NULL;
      END;
    END IF;
    UPDATE directory_services
       SET price = v_num, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND price IS DISTINCT FROM v_num;
    RETURN NEW;
  END IF;

  IF v_code = 'engine_brand_ids' THEN
    UPDATE directory_services
       SET engine_brand_ids_json = v_raw, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND engine_brand_ids_json IS DISTINCT FROM v_raw;
    RETURN NEW;
  END IF;

  IF v_code = 'description' THEN
    UPDATE directory_services
       SET description = v_txt, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND description IS DISTINCT FROM v_txt;
    RETURN NEW;
  END IF;

  UPDATE directory_services
     SET unit = v_txt, updated_at = v_ms, sync_status = 'pending'
   WHERE id = NEW.entity_id AND unit IS DISTINCT FROM v_txt;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_mirror_directory_service_name_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_service_name_attr();
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_service_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_service_attr();

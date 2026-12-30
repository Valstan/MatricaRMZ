-- B5b-1 (план track-b-b5-b6-design-2026-12): строгие зеркала складских справочников
-- nomenclature_group / unit / stock_write_off_reason + pull-only контракт синка.
-- EAV пока остаётся источником правды: триггеры держат строгие строки синхронными,
-- публикатор словарей доводит их до журнала. Флип писателей/читателей и заморозка EAV —
-- следующий подшаг B5b-2.

CREATE TABLE IF NOT EXISTS directory_nomenclature_groups (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  kind text,
  is_active boolean DEFAULT true NOT NULL,
  metadata_json text,
  deprecated_at bigint,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_nomenclature_groups_name_idx ON directory_nomenclature_groups (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_nomenclature_groups_seq_idx ON directory_nomenclature_groups (last_server_seq);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS directory_units (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  short_code text,
  is_active boolean DEFAULT true NOT NULL,
  metadata_json text,
  deprecated_at bigint,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_units_name_idx ON directory_units (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_units_seq_idx ON directory_units (last_server_seq);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS directory_stock_write_off_reasons (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  code text,
  reason_class text,
  is_active boolean DEFAULT true NOT NULL,
  metadata_json text,
  deprecated_at bigint,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_stock_write_off_reasons_name_idx ON directory_stock_write_off_reasons (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_stock_write_off_reasons_code_idx ON directory_stock_write_off_reasons (code);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_stock_write_off_reasons_seq_idx ON directory_stock_write_off_reasons (last_server_seq);
--> statement-breakpoint

-- Бэкфилл из EAV. Включая soft-deleted: id-тождество нужно будущим FK.
INSERT INTO directory_nomenclature_groups (id, name, kind, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), 'Без названия'),
  eav_attr_text(e.id, 'kind'),
  (e.deleted_at IS NULL),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'nomenclature_group'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  kind = EXCLUDED.kind,
  is_active = EXCLUDED.is_active,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';
--> statement-breakpoint

INSERT INTO directory_units (id, name, short_code, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), 'Без названия'),
  eav_attr_text(e.id, 'short_code'),
  (e.deleted_at IS NULL),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'unit'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  short_code = EXCLUDED.short_code,
  is_active = EXCLUDED.is_active,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';
--> statement-breakpoint

INSERT INTO directory_stock_write_off_reasons (id, name, code, reason_class, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), 'Без названия'),
  eav_attr_text(e.id, 'code'),
  eav_attr_text(e.id, 'reason_class'),
  (e.deleted_at IS NULL),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'stock_write_off_reason'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  code = EXCLUDED.code,
  reason_class = EXCLUDED.reason_class,
  is_active = EXCLUDED.is_active,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';
--> statement-breakpoint

-- ── Зеркало группы номенклатуры ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION mirror_directory_nomenclature_group_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
  v_kind text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'nomenclature_group'
  ) THEN
    RETURN NEW;
  END IF;
  v_name := eav_attr_text(NEW.id, 'name');
  v_kind := eav_attr_text(NEW.id, 'kind');
  INSERT INTO directory_nomenclature_groups (id, name, kind, is_active, created_at, updated_at, deleted_at, sync_status)
  VALUES (NEW.id, coalesce(v_name, 'Без названия'), v_kind, (NEW.deleted_at IS NULL), v_ms, v_ms, NEW.deleted_at, 'pending')
  ON CONFLICT (id) DO UPDATE
     SET name = coalesce(v_name, directory_nomenclature_groups.name),
         kind = coalesce(v_kind, directory_nomenclature_groups.kind),
         is_active = (EXCLUDED.deleted_at IS NULL),
         deleted_at = EXCLUDED.deleted_at,
         updated_at = EXCLUDED.updated_at,
         sync_status = 'pending'
   WHERE (directory_nomenclature_groups.name, directory_nomenclature_groups.kind,
          directory_nomenclature_groups.is_active, directory_nomenclature_groups.deleted_at)
     IS DISTINCT FROM
     (coalesce(v_name, directory_nomenclature_groups.name),
      coalesce(v_kind, directory_nomenclature_groups.kind),
      (EXCLUDED.deleted_at IS NULL), EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mirror_directory_nomenclature_group_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_raw text;
  v_txt text;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'nomenclature_group'
   WHERE ad.id = NEW.attribute_def_id AND ad.code IN ('name', 'kind');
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
      RETURN NEW;
    END IF;
    INSERT INTO directory_nomenclature_groups (id, name, kind, is_active, created_at, updated_at, deleted_at, sync_status)
    VALUES (NEW.entity_id, v_txt, NULL, true, v_ms, v_ms, NULL, 'pending')
    ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at, sync_status = 'pending'
     WHERE directory_nomenclature_groups.name IS DISTINCT FROM EXCLUDED.name;
    RETURN NEW;
  END IF;
  UPDATE directory_nomenclature_groups
     SET kind = v_txt, updated_at = v_ms, sync_status = 'pending'
   WHERE id = NEW.entity_id AND kind IS DISTINCT FROM v_txt;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_nomenclature_group_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_nomenclature_group_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_directory_nomenclature_group_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_nomenclature_group_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_nomenclature_group_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_nomenclature_group_attr();
--> statement-breakpoint

-- ── Зеркало единицы измерения ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION mirror_directory_unit_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
  v_short text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'unit'
  ) THEN
    RETURN NEW;
  END IF;
  v_name := eav_attr_text(NEW.id, 'name');
  v_short := eav_attr_text(NEW.id, 'short_code');
  INSERT INTO directory_units (id, name, short_code, is_active, created_at, updated_at, deleted_at, sync_status)
  VALUES (NEW.id, coalesce(v_name, 'Без названия'), v_short, (NEW.deleted_at IS NULL), v_ms, v_ms, NEW.deleted_at, 'pending')
  ON CONFLICT (id) DO UPDATE
     SET name = coalesce(v_name, directory_units.name),
         short_code = coalesce(v_short, directory_units.short_code),
         is_active = (EXCLUDED.deleted_at IS NULL),
         deleted_at = EXCLUDED.deleted_at,
         updated_at = EXCLUDED.updated_at,
         sync_status = 'pending'
   WHERE (directory_units.name, directory_units.short_code,
          directory_units.is_active, directory_units.deleted_at)
     IS DISTINCT FROM
     (coalesce(v_name, directory_units.name),
      coalesce(v_short, directory_units.short_code),
      (EXCLUDED.deleted_at IS NULL), EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mirror_directory_unit_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_raw text;
  v_txt text;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'unit'
   WHERE ad.id = NEW.attribute_def_id AND ad.code IN ('name', 'short_code');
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
      RETURN NEW;
    END IF;
    INSERT INTO directory_units (id, name, short_code, is_active, created_at, updated_at, deleted_at, sync_status)
    VALUES (NEW.entity_id, v_txt, NULL, true, v_ms, v_ms, NULL, 'pending')
    ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at, sync_status = 'pending'
     WHERE directory_units.name IS DISTINCT FROM EXCLUDED.name;
    RETURN NEW;
  END IF;
  UPDATE directory_units
     SET short_code = v_txt, updated_at = v_ms, sync_status = 'pending'
   WHERE id = NEW.entity_id AND short_code IS DISTINCT FROM v_txt;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_unit_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_unit_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_directory_unit_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_unit_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_unit_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_unit_attr();
--> statement-breakpoint

-- ── Зеркало причины списания ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION mirror_directory_stock_write_off_reason_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
  v_code text;
  v_class text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'stock_write_off_reason'
  ) THEN
    RETURN NEW;
  END IF;
  v_name := eav_attr_text(NEW.id, 'name');
  v_code := eav_attr_text(NEW.id, 'code');
  v_class := eav_attr_text(NEW.id, 'reason_class');
  INSERT INTO directory_stock_write_off_reasons (id, name, code, reason_class, is_active, created_at, updated_at, deleted_at, sync_status)
  VALUES (NEW.id, coalesce(v_name, 'Без названия'), v_code, v_class, (NEW.deleted_at IS NULL), v_ms, v_ms, NEW.deleted_at, 'pending')
  ON CONFLICT (id) DO UPDATE
     SET name = coalesce(v_name, directory_stock_write_off_reasons.name),
         code = coalesce(v_code, directory_stock_write_off_reasons.code),
         reason_class = coalesce(v_class, directory_stock_write_off_reasons.reason_class),
         is_active = (EXCLUDED.deleted_at IS NULL),
         deleted_at = EXCLUDED.deleted_at,
         updated_at = EXCLUDED.updated_at,
         sync_status = 'pending'
   WHERE (directory_stock_write_off_reasons.name, directory_stock_write_off_reasons.code,
          directory_stock_write_off_reasons.reason_class,
          directory_stock_write_off_reasons.is_active, directory_stock_write_off_reasons.deleted_at)
     IS DISTINCT FROM
     (coalesce(v_name, directory_stock_write_off_reasons.name),
      coalesce(v_code, directory_stock_write_off_reasons.code),
      coalesce(v_class, directory_stock_write_off_reasons.reason_class),
      (EXCLUDED.deleted_at IS NULL), EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mirror_directory_stock_write_off_reason_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_raw text;
  v_txt text;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'stock_write_off_reason'
   WHERE ad.id = NEW.attribute_def_id AND ad.code IN ('name', 'code', 'reason_class');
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
      RETURN NEW;
    END IF;
    INSERT INTO directory_stock_write_off_reasons (id, name, code, reason_class, is_active, created_at, updated_at, deleted_at, sync_status)
    VALUES (NEW.entity_id, v_txt, NULL, NULL, true, v_ms, v_ms, NULL, 'pending')
    ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at, sync_status = 'pending'
     WHERE directory_stock_write_off_reasons.name IS DISTINCT FROM EXCLUDED.name;
    RETURN NEW;
  END IF;
  IF v_code = 'code' THEN
    UPDATE directory_stock_write_off_reasons
       SET code = v_txt, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND code IS DISTINCT FROM v_txt;
    RETURN NEW;
  END IF;
  UPDATE directory_stock_write_off_reasons
     SET reason_class = v_txt, updated_at = v_ms, sync_status = 'pending'
   WHERE id = NEW.entity_id AND reason_class IS DISTINCT FROM v_txt;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_stock_write_off_reason_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_stock_write_off_reason_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_directory_stock_write_off_reason_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_stock_write_off_reason_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_stock_write_off_reason_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_stock_write_off_reason_attr();
--> statement-breakpoint

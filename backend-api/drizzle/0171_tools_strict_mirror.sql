-- B5c-1 (план track-b-b5-b6-design-2026-12): строгие зеркала инструмента (EAV `tool`)
-- и справочника свойств (`tool_property`) + pull-only контракт синка. EAV пока источник
-- правды: триггеры держат строгие строки синхронными, публикатор словарей доводит их до
-- журнала. Флип писателей/читателей и заморозка EAV — следующий подшаг B5c-2.

CREATE TABLE IF NOT EXISTS erp_tool_instances (
  id uuid PRIMARY KEY NOT NULL,
  name text,
  tool_number text,
  serial_number text,
  description text,
  nomenclature_id uuid REFERENCES erp_nomenclature(id),
  department_id uuid,
  received_at bigint,
  retired_at bigint,
  retire_reason text,
  properties_json text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_tool_instances_tool_number_idx ON erp_tool_instances (tool_number);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_tool_instances_nomenclature_idx ON erp_tool_instances (nomenclature_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_tool_instances_seq_idx ON erp_tool_instances (last_server_seq);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS directory_tool_properties (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  params text,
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
CREATE INDEX IF NOT EXISTS directory_tool_properties_name_idx ON directory_tool_properties (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_tool_properties_seq_idx ON directory_tool_properties (last_server_seq);
--> statement-breakpoint

-- Бэкфилл из EAV. Включая soft-deleted: id-тождество нужно будущим FK.
INSERT INTO erp_tool_instances (
  id, name, tool_number, serial_number, description, nomenclature_id, department_id,
  received_at, retired_at, retire_reason, properties_json,
  created_at, updated_at, deleted_at, sync_status
)
SELECT
  e.id,
  eav_attr_text(e.id, 'name'),
  eav_attr_text(e.id, 'tool_number'),
  eav_attr_text(e.id, 'serial_number'),
  eav_attr_text(e.id, 'description'),
  (
    SELECT n.id
      FROM erp_nomenclature n
     WHERE n.directory_kind = 'tool'
       AND n.deleted_at IS NULL
       AND n.directory_ref_id::text = eav_attr_text(e.id, 'tool_catalog_id')
     LIMIT 1
  ),
  eav_attr_uuid(e.id, 'department_id'),
  eav_attr_ms(e.id, 'received_at'),
  eav_attr_ms(e.id, 'retired_at'),
  eav_attr_text(e.id, 'retire_reason'),
  eav_attr_raw(e.id, 'properties'),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'tool'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  tool_number = EXCLUDED.tool_number,
  serial_number = EXCLUDED.serial_number,
  description = EXCLUDED.description,
  nomenclature_id = EXCLUDED.nomenclature_id,
  department_id = EXCLUDED.department_id,
  received_at = EXCLUDED.received_at,
  retired_at = EXCLUDED.retired_at,
  retire_reason = EXCLUDED.retire_reason,
  properties_json = EXCLUDED.properties_json,
  updated_at = EXCLUDED.updated_at,
  deleted_at = EXCLUDED.deleted_at,
  sync_status = 'pending';
--> statement-breakpoint

INSERT INTO directory_tool_properties (id, name, params, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  COALESCE(eav_attr_text(e.id, 'name'), 'Без названия'),
  eav_attr_text(e.id, 'params'),
  (e.deleted_at IS NULL),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'tool_property'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  params = EXCLUDED.params,
  is_active = EXCLUDED.is_active,
  updated_at = EXCLUDED.updated_at,
  deleted_at = EXCLUDED.deleted_at,
  sync_status = 'pending';
--> statement-breakpoint

-- ── Зеркало экземпляра инструмента ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION mirror_erp_tool_instance_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'tool'
  ) THEN
    RETURN NEW;
  END IF;
  INSERT INTO erp_tool_instances (
    id, name, tool_number, serial_number, description, nomenclature_id, department_id,
    received_at, retired_at, retire_reason, properties_json,
    created_at, updated_at, deleted_at, sync_status
  ) VALUES (
    NEW.id,
    eav_attr_text(NEW.id, 'name'),
    eav_attr_text(NEW.id, 'tool_number'),
    eav_attr_text(NEW.id, 'serial_number'),
    eav_attr_text(NEW.id, 'description'),
    (
      SELECT n.id FROM erp_nomenclature n
       WHERE n.directory_kind = 'tool' AND n.deleted_at IS NULL
         AND n.directory_ref_id::text = eav_attr_text(NEW.id, 'tool_catalog_id')
       LIMIT 1
    ),
    eav_attr_uuid(NEW.id, 'department_id'),
    eav_attr_ms(NEW.id, 'received_at'),
    eav_attr_ms(NEW.id, 'retired_at'),
    eav_attr_text(NEW.id, 'retire_reason'),
    eav_attr_raw(NEW.id, 'properties'),
    COALESCE(NEW.created_at, v_ms),
    v_ms,
    NEW.deleted_at,
    'pending'
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    tool_number = EXCLUDED.tool_number,
    serial_number = EXCLUDED.serial_number,
    description = EXCLUDED.description,
    nomenclature_id = EXCLUDED.nomenclature_id,
    department_id = EXCLUDED.department_id,
    received_at = EXCLUDED.received_at,
    retired_at = EXCLUDED.retired_at,
    retire_reason = EXCLUDED.retire_reason,
    properties_json = EXCLUDED.properties_json,
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    sync_status = 'pending'
  WHERE (erp_tool_instances.name, erp_tool_instances.tool_number, erp_tool_instances.serial_number,
         erp_tool_instances.description, erp_tool_instances.nomenclature_id, erp_tool_instances.department_id,
         erp_tool_instances.received_at, erp_tool_instances.retired_at, erp_tool_instances.retire_reason,
         erp_tool_instances.properties_json, erp_tool_instances.deleted_at)
    IS DISTINCT FROM
        (EXCLUDED.name, EXCLUDED.tool_number, EXCLUDED.serial_number,
         EXCLUDED.description, EXCLUDED.nomenclature_id, EXCLUDED.department_id,
         EXCLUDED.received_at, EXCLUDED.retired_at, EXCLUDED.retire_reason,
         EXCLUDED.properties_json, EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION mirror_erp_tool_instance_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_txt text;
  v_nom uuid;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'tool'
   WHERE ad.id = NEW.attribute_def_id
     AND ad.code IN ('name', 'tool_number', 'serial_number', 'description', 'tool_catalog_id',
                     'department_id', 'received_at', 'retired_at', 'retire_reason', 'properties');
  IF v_code IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_code = 'properties' THEN
    UPDATE erp_tool_instances
       SET properties_json = eav_attr_raw(NEW.entity_id, 'properties'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id
       AND properties_json IS DISTINCT FROM eav_attr_raw(NEW.entity_id, 'properties');
  ELSIF v_code = 'received_at' OR v_code = 'retired_at' THEN
    UPDATE erp_tool_instances
       SET received_at = CASE WHEN v_code = 'received_at' THEN eav_attr_ms(NEW.entity_id, 'received_at') ELSE received_at END,
           retired_at = CASE WHEN v_code = 'retired_at' THEN eav_attr_ms(NEW.entity_id, 'retired_at') ELSE retired_at END,
           updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id
       AND ((v_code = 'received_at' AND received_at IS DISTINCT FROM eav_attr_ms(NEW.entity_id, 'received_at'))
         OR (v_code = 'retired_at' AND retired_at IS DISTINCT FROM eav_attr_ms(NEW.entity_id, 'retired_at')));
  ELSIF v_code = 'department_id' THEN
    UPDATE erp_tool_instances
       SET department_id = eav_attr_uuid(NEW.entity_id, 'department_id'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND department_id IS DISTINCT FROM eav_attr_uuid(NEW.entity_id, 'department_id');
  ELSIF v_code = 'tool_catalog_id' THEN
    v_txt := eav_attr_text(NEW.entity_id, 'tool_catalog_id');
    SELECT n.id INTO v_nom FROM erp_nomenclature n
     WHERE n.directory_kind = 'tool' AND n.deleted_at IS NULL AND n.directory_ref_id::text = v_txt
     LIMIT 1;
    UPDATE erp_tool_instances
       SET nomenclature_id = v_nom, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND nomenclature_id IS DISTINCT FROM v_nom;
  ELSIF v_code = 'name' THEN
    UPDATE erp_tool_instances
       SET name = eav_attr_text(NEW.entity_id, 'name'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND name IS DISTINCT FROM eav_attr_text(NEW.entity_id, 'name');
  ELSIF v_code = 'tool_number' THEN
    UPDATE erp_tool_instances
       SET tool_number = eav_attr_text(NEW.entity_id, 'tool_number'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND tool_number IS DISTINCT FROM eav_attr_text(NEW.entity_id, 'tool_number');
  ELSIF v_code = 'serial_number' THEN
    UPDATE erp_tool_instances
       SET serial_number = eav_attr_text(NEW.entity_id, 'serial_number'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND serial_number IS DISTINCT FROM eav_attr_text(NEW.entity_id, 'serial_number');
  ELSIF v_code = 'description' THEN
    UPDATE erp_tool_instances
       SET description = eav_attr_text(NEW.entity_id, 'description'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND description IS DISTINCT FROM eav_attr_text(NEW.entity_id, 'description');
  ELSE
    UPDATE erp_tool_instances
       SET retire_reason = eav_attr_text(NEW.entity_id, 'retire_reason'), updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND retire_reason IS DISTINCT FROM eav_attr_text(NEW.entity_id, 'retire_reason');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- ── Зеркало справочника свойств инструмента ─────────────────────────────────
CREATE OR REPLACE FUNCTION mirror_directory_tool_property_entity()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_name text;
  v_params text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'tool_property'
  ) THEN
    RETURN NEW;
  END IF;
  v_name := COALESCE(eav_attr_text(NEW.id, 'name'), 'Без названия');
  v_params := eav_attr_text(NEW.id, 'params');
  INSERT INTO directory_tool_properties (id, name, params, is_active, created_at, updated_at, deleted_at, sync_status)
  VALUES (NEW.id, v_name, v_params, (NEW.deleted_at IS NULL), COALESCE(NEW.created_at, v_ms), v_ms, NEW.deleted_at, 'pending')
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    params = EXCLUDED.params,
    is_active = EXCLUDED.is_active,
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    sync_status = 'pending'
  WHERE (directory_tool_properties.name, directory_tool_properties.params,
         directory_tool_properties.is_active, directory_tool_properties.deleted_at)
    IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.params, EXCLUDED.is_active, EXCLUDED.deleted_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION mirror_directory_tool_property_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_code text;
  v_txt text;
BEGIN
  SELECT ad.code INTO v_code
    FROM attribute_defs ad
    INNER JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'tool_property'
   WHERE ad.id = NEW.attribute_def_id AND ad.code IN ('name', 'params');
  IF v_code IS NULL THEN
    RETURN NEW;
  END IF;
  v_txt := eav_attr_text(NEW.entity_id, v_code);
  IF v_code = 'name' THEN
    IF v_txt IS NULL THEN
      RETURN NEW; -- снятое имя не затираем: у зеркала останется последнее известное
    END IF;
    UPDATE directory_tool_properties
       SET name = v_txt, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND name IS DISTINCT FROM v_txt;
  ELSE
    UPDATE directory_tool_properties
       SET params = v_txt, updated_at = v_ms, sync_status = 'pending'
     WHERE id = NEW.entity_id AND params IS DISTINCT FROM v_txt;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_mirror_erp_tool_instance_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_erp_tool_instance_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_erp_tool_instance_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_erp_tool_instance_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_erp_tool_instance_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_erp_tool_instance_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_tool_property_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_tool_property_entity
AFTER INSERT OR UPDATE OF deleted_at ON entities
FOR EACH ROW EXECUTE FUNCTION mirror_directory_tool_property_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_tool_property_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_directory_tool_property_attr
AFTER INSERT OR UPDATE OF value_json, deleted_at ON attribute_values
FOR EACH ROW EXECUTE FUNCTION mirror_directory_tool_property_attr();

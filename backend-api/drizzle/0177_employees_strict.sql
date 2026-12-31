-- B6.1a: HR-карточка сотрудника — строгая employees (id = entities.id), pull-only на первом шаге.
-- EAV employee остаётся источником правды; триггеры держат employees зеркалом до флипа B6.1c.

CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY NOT NULL,
  last_name text,
  first_name text,
  middle_name text,
  full_name text,
  role text,
  employment_status text,
  birth_date bigint,
  hire_date bigint,
  termination_date bigint,
  personnel_number text,
  workshop_id uuid,
  department_id uuid,
  category_id uuid,
  section_id uuid,
  ceh integer,
  attachments_json text,
  transfers_json text,
  ppe_size_clothes text,
  ppe_height text,
  ppe_size_shoes text,
  telegram_login text,
  max_login text,
  merged_into uuid,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employees_personnel_number_idx ON employees (personnel_number);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employees_full_name_idx ON employees (full_name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employees_department_idx ON employees (department_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employees_workshop_idx ON employees (workshop_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employees_seq_idx ON employees (last_server_seq);
--> statement-breakpoint

CREATE OR REPLACE FUNCTION rebuild_employees(p_id uuid)
RETURNS void AS $$
DECLARE
  v_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_created bigint;
  v_updated bigint;
  v_deleted bigint;
  v_found boolean;
  v_ceh integer;
BEGIN
  SELECT true, e.created_at, e.updated_at, e.deleted_at
    INTO v_found, v_created, v_updated, v_deleted
    FROM entities e
    JOIN entity_types t ON t.id = e.type_id AND t.code = 'employee'
   WHERE e.id = p_id;
  IF v_found IS DISTINCT FROM true THEN RETURN; END IF;
  BEGIN
    v_ceh := round(eav_attr_num(p_id, 'ceh')::numeric)::integer;
  EXCEPTION WHEN others THEN
    v_ceh := NULL;
  END;
  INSERT INTO employees (
    id, last_name, first_name, middle_name, full_name, role, employment_status,
    birth_date, hire_date, termination_date, personnel_number,
    workshop_id, department_id, category_id, section_id, ceh,
    attachments_json, transfers_json, ppe_size_clothes, ppe_height, ppe_size_shoes,
    telegram_login, max_login, merged_into,
    created_at, updated_at, deleted_at, sync_status
  ) VALUES (
    p_id,
    eav_attr_text(p_id, 'last_name'),
    eav_attr_text(p_id, 'first_name'),
    eav_attr_text(p_id, 'middle_name'),
    eav_attr_text(p_id, 'full_name'),
    eav_attr_text(p_id, 'role'),
    eav_attr_text(p_id, 'employment_status'),
    eav_attr_ms(p_id, 'birth_date'),
    eav_attr_ms(p_id, 'hire_date'),
    eav_attr_ms(p_id, 'termination_date'),
    eav_attr_text(p_id, 'personnel_number'),
    eav_attr_uuid(p_id, 'workshop_id'),
    eav_attr_uuid(p_id, 'department_id'),
    eav_attr_uuid(p_id, 'category_id'),
    eav_attr_uuid(p_id, 'section_id'),
    v_ceh,
    eav_attr_raw(p_id, 'attachments'),
    eav_attr_raw(p_id, 'transfers'),
    eav_attr_text(p_id, 'ppe_size_clothes'),
    eav_attr_text(p_id, 'ppe_height'),
    eav_attr_text(p_id, 'ppe_size_shoes'),
    eav_attr_text(p_id, 'telegram_login'),
    eav_attr_text(p_id, 'max_login'),
    eav_attr_uuid(p_id, 'merged_into'),
    coalesce(v_created, v_ms), v_ms, v_deleted, 'pending'
  )
  ON CONFLICT (id) DO UPDATE SET
    last_name = EXCLUDED.last_name,
    first_name = EXCLUDED.first_name,
    middle_name = EXCLUDED.middle_name,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    employment_status = EXCLUDED.employment_status,
    birth_date = EXCLUDED.birth_date,
    hire_date = EXCLUDED.hire_date,
    termination_date = EXCLUDED.termination_date,
    personnel_number = EXCLUDED.personnel_number,
    workshop_id = EXCLUDED.workshop_id,
    department_id = EXCLUDED.department_id,
    category_id = EXCLUDED.category_id,
    section_id = EXCLUDED.section_id,
    ceh = EXCLUDED.ceh,
    attachments_json = EXCLUDED.attachments_json,
    transfers_json = EXCLUDED.transfers_json,
    ppe_size_clothes = EXCLUDED.ppe_size_clothes,
    ppe_height = EXCLUDED.ppe_height,
    ppe_size_shoes = EXCLUDED.ppe_size_shoes,
    telegram_login = EXCLUDED.telegram_login,
    max_login = EXCLUDED.max_login,
    merged_into = EXCLUDED.merged_into,
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    sync_status = 'pending'
  WHERE (
      employees.last_name, employees.first_name, employees.middle_name, employees.full_name,
      employees.role, employees.employment_status, employees.birth_date, employees.hire_date,
      employees.termination_date, employees.personnel_number, employees.workshop_id,
      employees.department_id, employees.category_id, employees.section_id, employees.ceh,
      employees.attachments_json, employees.transfers_json, employees.ppe_size_clothes,
      employees.ppe_height, employees.ppe_size_shoes, employees.telegram_login,
      employees.max_login, employees.merged_into, employees.deleted_at
    ) IS DISTINCT FROM (
      EXCLUDED.last_name, EXCLUDED.first_name, EXCLUDED.middle_name, EXCLUDED.full_name,
      EXCLUDED.role, EXCLUDED.employment_status, EXCLUDED.birth_date, EXCLUDED.hire_date,
      EXCLUDED.termination_date, EXCLUDED.personnel_number, EXCLUDED.workshop_id,
      EXCLUDED.department_id, EXCLUDED.category_id, EXCLUDED.section_id, EXCLUDED.ceh,
      EXCLUDED.attachments_json, EXCLUDED.transfers_json, EXCLUDED.ppe_size_clothes,
      EXCLUDED.ppe_height, EXCLUDED.ppe_size_shoes, EXCLUDED.telegram_login,
      EXCLUDED.max_login, EXCLUDED.merged_into, EXCLUDED.deleted_at
    );
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION mirror_employees_entity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM employees WHERE id = OLD.id;
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT 1 FROM entity_types t WHERE t.id = NEW.type_id AND t.code = 'employee') THEN
    PERFORM rebuild_employees(NEW.id);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_employees_entity ON entities;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_employees_entity
  AFTER INSERT OR UPDATE OR DELETE ON entities
  FOR EACH ROW EXECUTE FUNCTION mirror_employees_entity();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION mirror_employees_attr()
RETURNS TRIGGER AS $$
DECLARE
  v_attr uuid;
  v_entity uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_attr := OLD.attribute_def_id;
    v_entity := OLD.entity_id;
  ELSE
    v_attr := NEW.attribute_def_id;
    v_entity := NEW.entity_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM attribute_defs ad
    JOIN entity_types t ON t.id = ad.entity_type_id AND t.code = 'employee'
    WHERE ad.id = v_attr
  ) THEN
    PERFORM rebuild_employees(v_entity);
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_employees_attr ON attribute_values;
--> statement-breakpoint
CREATE TRIGGER trg_mirror_employees_attr
  AFTER INSERT OR UPDATE OR DELETE ON attribute_values
  FOR EACH ROW EXECUTE FUNCTION mirror_employees_attr();
--> statement-breakpoint

-- Бэкфилл: все employee-сущности, включая soft-deleted (id-тождество для ссылок).
WITH src AS (
  SELECT
    e.id,
    eav_attr_text(e.id, 'last_name') AS last_name,
    eav_attr_text(e.id, 'first_name') AS first_name,
    eav_attr_text(e.id, 'middle_name') AS middle_name,
    eav_attr_text(e.id, 'full_name') AS full_name,
    eav_attr_text(e.id, 'role') AS role,
    eav_attr_text(e.id, 'employment_status') AS employment_status,
    eav_attr_ms(e.id, 'birth_date') AS birth_date,
    eav_attr_ms(e.id, 'hire_date') AS hire_date,
    eav_attr_ms(e.id, 'termination_date') AS termination_date,
    eav_attr_text(e.id, 'personnel_number') AS personnel_number,
    eav_attr_uuid(e.id, 'workshop_id') AS workshop_id,
    eav_attr_uuid(e.id, 'department_id') AS department_id,
    eav_attr_uuid(e.id, 'category_id') AS category_id,
    eav_attr_uuid(e.id, 'section_id') AS section_id,
    round(eav_attr_num(e.id, 'ceh')::numeric)::integer AS ceh,
    eav_attr_raw(e.id, 'attachments') AS attachments_json,
    eav_attr_raw(e.id, 'transfers') AS transfers_json,
    eav_attr_text(e.id, 'ppe_size_clothes') AS ppe_size_clothes,
    eav_attr_text(e.id, 'ppe_height') AS ppe_height,
    eav_attr_text(e.id, 'ppe_size_shoes') AS ppe_size_shoes,
    eav_attr_text(e.id, 'telegram_login') AS telegram_login,
    eav_attr_text(e.id, 'max_login') AS max_login,
    eav_attr_uuid(e.id, 'merged_into') AS merged_into,
    COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint) AS created_at,
    COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint) AS updated_at,
    e.deleted_at
  FROM entities e
  INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'employee'
)
INSERT INTO employees (
  id, last_name, first_name, middle_name, full_name, role, employment_status,
  birth_date, hire_date, termination_date, personnel_number,
  workshop_id, department_id, category_id, section_id, ceh,
  attachments_json, transfers_json, ppe_size_clothes, ppe_height, ppe_size_shoes,
  telegram_login, max_login, merged_into,
  created_at, updated_at, deleted_at, sync_status
)
SELECT
  id, last_name, first_name, middle_name, full_name, role, employment_status,
  birth_date, hire_date, termination_date, personnel_number,
  workshop_id, department_id, category_id, section_id, ceh,
  attachments_json, transfers_json, ppe_size_clothes, ppe_height, ppe_size_shoes,
  telegram_login, max_login, merged_into,
  created_at, updated_at, deleted_at, 'pending'
FROM src
ON CONFLICT (id) DO UPDATE SET
  last_name = EXCLUDED.last_name,
  first_name = EXCLUDED.first_name,
  middle_name = EXCLUDED.middle_name,
  full_name = EXCLUDED.full_name,
  role = EXCLUDED.role,
  employment_status = EXCLUDED.employment_status,
  birth_date = EXCLUDED.birth_date,
  hire_date = EXCLUDED.hire_date,
  termination_date = EXCLUDED.termination_date,
  personnel_number = EXCLUDED.personnel_number,
  workshop_id = EXCLUDED.workshop_id,
  department_id = EXCLUDED.department_id,
  category_id = EXCLUDED.category_id,
  section_id = EXCLUDED.section_id,
  ceh = EXCLUDED.ceh,
  attachments_json = EXCLUDED.attachments_json,
  transfers_json = EXCLUDED.transfers_json,
  ppe_size_clothes = EXCLUDED.ppe_size_clothes,
  ppe_height = EXCLUDED.ppe_height,
  ppe_size_shoes = EXCLUDED.ppe_size_shoes,
  telegram_login = EXCLUDED.telegram_login,
  max_login = EXCLUDED.max_login,
  merged_into = EXCLUDED.merged_into,
  updated_at = EXCLUDED.updated_at,
  deleted_at = EXCLUDED.deleted_at,
  sync_status = 'pending';

-- B5b-2: флип складских справочников на строгие таблицы.
-- 1) страховочные строки для ссылок erp_nomenclature, которых нет в строгих таблицах;
-- 2) перевес FK group_id/unit_id с entities(id) на directory_nomenclature_groups / directory_units;
-- 3) снос триггеров/функций зеркала EAV поимённо (без CASCADE).

INSERT INTO directory_nomenclature_groups (id, name, kind, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT DISTINCT n.group_id, 'Неизвестная группа (восстановлено 0170)', NULL, false,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       'pending'
  FROM erp_nomenclature n
  LEFT JOIN directory_nomenclature_groups d ON d.id = n.group_id
 WHERE n.group_id IS NOT NULL AND d.id IS NULL;
--> statement-breakpoint
INSERT INTO directory_units (id, name, short_code, is_active, created_at, updated_at, deleted_at, sync_status)
SELECT DISTINCT n.unit_id, 'Неизвестная единица (восстановлено 0170)', NULL, false,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       (extract(epoch from clock_timestamp()) * 1000)::bigint,
       'pending'
  FROM erp_nomenclature n
  LEFT JOIN directory_units d ON d.id = n.unit_id
 WHERE n.unit_id IS NOT NULL AND d.id IS NULL;
--> statement-breakpoint

-- Старые FK ищем по колонке через pg_constraint, не по имени: имена могли дрейфовать.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass::text AS tbl
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.contype = 'f'
       AND c.confrelid = 'entities'::regclass
       AND c.conrelid = 'erp_nomenclature'::regclass
       AND a.attname IN ('group_id', 'unit_id')
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END;
$$;
--> statement-breakpoint
ALTER TABLE "erp_nomenclature"
  ADD CONSTRAINT "erp_nomenclature_group_dir_fk"
  FOREIGN KEY ("group_id") REFERENCES "directory_nomenclature_groups"("id");
--> statement-breakpoint
ALTER TABLE "erp_nomenclature"
  ADD CONSTRAINT "erp_nomenclature_unit_dir_fk"
  FOREIGN KEY ("unit_id") REFERENCES "directory_units"("id");
--> statement-breakpoint

-- Зеркало больше не нужно: строгие таблицы стали источником правды, EAV-коды заморожены.
DROP TRIGGER IF EXISTS trg_mirror_directory_nomenclature_group_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_nomenclature_group_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_nomenclature_group_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_nomenclature_group_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_unit_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_unit_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_unit_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_unit_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_stock_write_off_reason_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_stock_write_off_reason_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_stock_write_off_reason_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_stock_write_off_reason_entity();
--> statement-breakpoint

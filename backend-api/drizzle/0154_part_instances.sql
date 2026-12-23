-- Реестр экземпляров деталей (этап B плана engine-visits-and-part-instances-2026-12).
--
-- Номерной физический экземпляр детали — строка erp_part_instances (уникальность
-- (nomenclature_id, serial_number) среди живых); события его жизни — журнал
-- erp_part_instance_events. Детали без серийного номера остаются количественным
-- учётом по остатку — экземпляр не создаётся.
--
-- Старые repair_fund_instance (operations) переезжают сюда: id экземпляра = id
-- операции, провенанс (двигатель/заезд) сохраняется, классификация — в поле
-- classification, статус — в новый статус реестра. Строки помечаются
-- sync_status='pending' и доводятся до журнала публикатором зеркала.

CREATE TABLE IF NOT EXISTS erp_part_instances (
  id uuid PRIMARY KEY,
  nomenclature_id uuid NOT NULL,
  serial_number text NOT NULL,
  part_id text,
  part_label text,
  source_visit_id uuid,
  source_engine_entity_id uuid,
  classification text,
  status text NOT NULL DEFAULT 'in_fund',
  location text NOT NULL DEFAULT 'repair_fund',
  created_by text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text NOT NULL DEFAULT 'synced',
  last_server_seq bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS erp_part_instances_nomenclature_serial_uq
  ON erp_part_instances (nomenclature_id, serial_number)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_nomenclature_idx ON erp_part_instances (nomenclature_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_serial_idx ON erp_part_instances (serial_number);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_status_idx ON erp_part_instances (status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_visit_idx ON erp_part_instances (source_visit_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_engine_idx ON erp_part_instances (source_engine_entity_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_seq_idx ON erp_part_instances (last_server_seq);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS erp_part_instance_events (
  id uuid PRIMARY KEY,
  instance_id uuid NOT NULL,
  event_type text NOT NULL,
  visit_id uuid,
  engine_entity_id uuid,
  note text,
  payload_json text,
  created_by text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text NOT NULL DEFAULT 'synced',
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instance_events_instance_idx ON erp_part_instance_events (instance_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instance_events_visit_idx ON erp_part_instance_events (visit_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instance_events_seq_idx ON erp_part_instance_events (last_server_seq);
--> statement-breakpoint
-- Бэкфилл: один живой экземпляр на (номенклатура, номер без учёта регистра);
-- при дублях берём последнюю операцию (updated_at/created_at).
WITH src AS (
  SELECT
    o.id AS op_id,
    o.engine_entity_id,
    o.visit_id,
    o.created_at,
    o.updated_at,
    o.meta_json::jsonb ->> 'nomenclatureId' AS nomenclature_id,
    trim(o.meta_json::jsonb ->> 'stampedNumber') AS serial_number,
    o.meta_json::jsonb ->> 'partId' AS part_id,
    o.meta_json::jsonb ->> 'partLabel' AS part_label,
    o.meta_json::jsonb ->> 'classification' AS classification,
    o.meta_json::jsonb ->> 'status' AS legacy_status,
    o.meta_json::jsonb ->> 'capturedBy' AS captured_by,
    NULLIF(o.meta_json::jsonb ->> 'capturedAt', '')::bigint AS captured_at
  FROM operations o
  WHERE o.operation_type = 'repair_fund_instance'
    AND o.deleted_at IS NULL
    AND o.meta_json IS NOT NULL
    AND trim(COALESCE(o.meta_json::jsonb ->> 'nomenclatureId', '')) <> ''
    AND (o.meta_json::jsonb ->> 'nomenclatureId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND trim(COALESCE(o.meta_json::jsonb ->> 'stampedNumber', '')) <> ''
),
ranked AS (
  SELECT *, row_number() OVER (
    PARTITION BY trim(nomenclature_id), lower(serial_number)
    ORDER BY updated_at DESC, created_at DESC, op_id
  ) AS rn
  FROM src
)
INSERT INTO erp_part_instances (
  id, nomenclature_id, serial_number, part_id, part_label, source_visit_id, source_engine_entity_id,
  classification, status, location, created_by, created_at, updated_at, deleted_at, sync_status
)
SELECT
  r.op_id,
  trim(r.nomenclature_id)::uuid,
  r.serial_number,
  r.part_id,
  r.part_label,
  COALESCE(
    r.visit_id,
    (SELECT ev.id FROM erp_engine_visits ev
      WHERE ev.engine_id = r.engine_entity_id AND ev.deleted_at IS NULL AND ev.arrival_date IS NOT NULL
      ORDER BY ev.arrival_date ASC, ev.seq ASC LIMIT 1)
  ),
  r.engine_entity_id,
  r.classification,
  CASE
    WHEN r.legacy_status IN ('scrapped', 'replaced') THEN 'scrapped'
    WHEN r.legacy_status = 'repaired' THEN 'in_fund'
    WHEN r.legacy_status = 'in_fund' THEN 'in_fund'
    WHEN r.classification IN ('scrap', 'replace') THEN 'scrapped'
    ELSE 'in_fund'
  END,
  'repair_fund',
  r.captured_by,
  COALESCE(r.captured_at, r.created_at),
  r.updated_at,
  NULL,
  'pending'
FROM ranked r
WHERE r.rn = 1
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
-- Событие миграции на каждый переехавший экземпляр (payload — исходный meta_json).
INSERT INTO erp_part_instance_events (
  id, instance_id, event_type, visit_id, engine_entity_id, note, payload_json,
  created_by, created_at, updated_at, deleted_at, sync_status
)
SELECT
  gen_random_uuid(),
  i.id,
  CASE
    WHEN i.classification = 'scrap' THEN 'scrap'
    WHEN i.classification = 'replace' THEN 'classification'
    ELSE 'receipt'
  END,
  i.source_visit_id,
  i.source_engine_entity_id,
  'Миграция из repair_fund_instance',
  o.meta_json,
  i.created_by,
  i.created_at,
  i.updated_at,
  NULL,
  'pending'
FROM erp_part_instances i
JOIN operations o ON o.id = i.id AND o.operation_type = 'repair_fund_instance'
WHERE NOT EXISTS (SELECT 1 FROM erp_part_instance_events e WHERE e.instance_id = i.id);
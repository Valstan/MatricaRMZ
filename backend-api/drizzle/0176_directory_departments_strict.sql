-- B5d: подразделения — строгая directory_departments (pull-only синк), EAV department остаётся архивом.
-- Бэкфилл из EAV (id = entities.id), включая soft-deleted: id-тождество нужно входящим ссылкам.

CREATE TABLE IF NOT EXISTS directory_departments (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  code text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_departments_name_idx ON directory_departments (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_departments_seq_idx ON directory_departments (last_server_seq);
--> statement-breakpoint

INSERT INTO directory_departments (id, name, code, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), ''),
  eav_attr_text(e.id, 'code'),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'department'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  code = EXCLUDED.code,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';

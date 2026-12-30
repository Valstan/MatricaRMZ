-- B5d: должности — строгая directory_positions (pull-only синк), EAV position_ref остаётся архивом.
-- Бэкфилл из EAV (id = entities.id), включая soft-deleted: id-тождество нужно входящим ссылкам.

CREATE TABLE IF NOT EXISTS directory_positions (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  category text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_positions_name_idx ON directory_positions (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_positions_seq_idx ON directory_positions (last_server_seq);
--> statement-breakpoint

INSERT INTO directory_positions (id, name, category, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), ''),
  eav_attr_text(e.id, 'category'),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'position_ref'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  category = EXCLUDED.category,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';

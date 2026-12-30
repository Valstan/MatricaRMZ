-- B5d: категории — строгая directory_categories (pull-only синк), EAV category остаётся архивом.
-- Бэкфилл из EAV (id = entities.id), включая soft-deleted: id-тождество нужно входящим ссылкам.

CREATE TABLE IF NOT EXISTS directory_categories (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  parent_id uuid,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_categories_name_idx ON directory_categories (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_categories_parent_idx ON directory_categories (parent_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS directory_categories_seq_idx ON directory_categories (last_server_seq);
--> statement-breakpoint

INSERT INTO directory_categories (id, name, parent_id, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), ''),
  nullif(eav_attr_text(e.id, 'parent_id'), '')::uuid,
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'category'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  parent_id = EXCLUDED.parent_id,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';

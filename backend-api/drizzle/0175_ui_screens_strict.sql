-- B5d: экраны конструктора — строгая ui_screens (push клиента), EAV ui_screen остаётся архивом.
-- Бэкфилл из EAV (id = entities.id), включая soft-deleted: id-тождество нужно входящим ссылкам.

CREATE TABLE IF NOT EXISTS ui_screens (
  id uuid PRIMARY KEY NOT NULL,
  name text NOT NULL,
  section_id text NOT NULL,
  spec_json text NOT NULL DEFAULT '{}',
  created_by text NOT NULL DEFAULT '',
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text DEFAULT 'synced' NOT NULL,
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ui_screens_section_idx ON ui_screens (section_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ui_screens_name_idx ON ui_screens (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ui_screens_seq_idx ON ui_screens (last_server_seq);
--> statement-breakpoint

INSERT INTO ui_screens (id, name, section_id, spec_json, created_by, created_at, updated_at, deleted_at, sync_status)
SELECT
  e.id,
  coalesce(eav_attr_text(e.id, 'name'), ''),
  coalesce(eav_attr_text(e.id, 'section_id'), ''),
  coalesce(eav_attr_text(e.id, 'spec_json'), '{}'),
  coalesce(eav_attr_text(e.id, 'created_by'), ''),
  COALESCE(e.created_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  COALESCE(e.updated_at, (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint),
  e.deleted_at,
  'pending'
FROM entities e
INNER JOIN entity_types t ON t.id = e.type_id AND t.code = 'ui_screen'
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  section_id = EXCLUDED.section_id,
  spec_json = EXCLUDED.spec_json,
  created_by = EXCLUDED.created_by,
  deleted_at = EXCLUDED.deleted_at,
  updated_at = EXCLUDED.updated_at,
  sync_status = 'pending';

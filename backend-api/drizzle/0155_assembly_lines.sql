-- Сборка заезда (этап C плана engine-visits-and-part-instances-2026-12): строки
-- «собран из деталей». Номерная деталь ссылается на экземпляр erp_part_instances,
-- количественная — на номенклатуру и количество. Статусы: reserved → installed →
-- removed (снята/возвращена/в утиль); активные строки одного экземпляра не
-- дублируются (частичный уникальный индекс).

CREATE TABLE IF NOT EXISTS erp_assembly_lines (
  id uuid PRIMARY KEY,
  visit_id uuid NOT NULL,
  engine_entity_id uuid NOT NULL,
  nomenclature_id uuid NOT NULL,
  part_instance_id uuid,
  qty integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'reserved',
  note text,
  created_by text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_assembly_lines_visit_idx ON erp_assembly_lines (visit_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_assembly_lines_engine_idx ON erp_assembly_lines (engine_entity_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_assembly_lines_instance_idx ON erp_assembly_lines (part_instance_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_assembly_lines_status_idx ON erp_assembly_lines (status);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS erp_assembly_lines_active_instance_uq
  ON erp_assembly_lines (part_instance_id)
  WHERE deleted_at IS NULL AND part_instance_id IS NOT NULL AND status IN ('reserved', 'installed');

-- Этап D плана engine-visits-and-part-instances-2026-12: отметки переходов строки
-- сборки, чтобы отчёты "за период" считали по дате установки/снятия, а не по
-- последнему изменению строки.

ALTER TABLE erp_assembly_lines ADD COLUMN IF NOT EXISTS installed_at bigint;
--> statement-breakpoint
ALTER TABLE erp_assembly_lines ADD COLUMN IF NOT EXISTS removed_at bigint;
--> statement-breakpoint
ALTER TABLE erp_assembly_lines ADD COLUMN IF NOT EXISTS removed_reason text;

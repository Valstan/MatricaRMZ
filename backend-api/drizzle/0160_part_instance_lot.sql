-- Номерной экземпляр детали внутри партии (решение владельца 25.12.2026):
-- экземпляр — ярлык внутри партии, количество ведёт журнал партии. Привязка
-- ставится при приходе по договору и может правиться вручную.

ALTER TABLE erp_part_instances
  ADD COLUMN IF NOT EXISTS lot_id uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_instances_lot_idx
  ON erp_part_instances (lot_id)
  WHERE lot_id IS NOT NULL;

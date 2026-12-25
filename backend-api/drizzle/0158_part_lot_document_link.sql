-- Связка партии деталей со складским документом (этап 2 плана part-lots).
--
-- Приход по складскому документу с договором автоматически ложится в партию этой
-- позиции договора. Чтобы повторное проведение/повторный вызов не удвоили приход,
-- движение хранит id документа-источника; одна живая строка на (документ, партия).
-- Разные строки одного документа с одной номенклатурой агрегируются в одно движение.

ALTER TABLE erp_part_lot_movements
  ADD COLUMN IF NOT EXISTS source_document_id uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_lot_movements_source_document_idx
  ON erp_part_lot_movements (source_document_id)
  WHERE source_document_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS erp_part_lot_movements_source_document_lot_uq
  ON erp_part_lot_movements (source_document_id, lot_id)
  WHERE source_document_id IS NOT NULL AND deleted_at IS NULL;

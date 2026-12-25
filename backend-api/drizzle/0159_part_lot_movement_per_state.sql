-- Списание брака/утиля партии недоговорным складским документом (T13, решение
-- владельца 25.12.2026): в одном документе одна партия может списываться с разных
-- этапов. Прежний уникальный индекс (документ, партия) запрещал второе движение,
-- поэтому идемпотентность держим по (документ, партия, этап-источник, этап-приёмник).

DROP INDEX IF EXISTS erp_part_lot_movements_source_document_lot_uq;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS erp_part_lot_movements_source_document_lot_state_uq
  ON erp_part_lot_movements (source_document_id, lot_id, COALESCE(from_state, ''), to_state)
  WHERE source_document_id IS NOT NULL AND deleted_at IS NULL;

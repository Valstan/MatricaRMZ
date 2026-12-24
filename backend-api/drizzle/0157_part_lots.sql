-- Партии деталей по позиции договора (решение владельца 25.12.2026).
--
-- Партия = ПОЗИЦИЯ ДОГОВОРА: «люлька 1 — 24 шт» — одна карточка, приходы копятся
-- в ней, а степень готовности ведётся количеством по этапам (журнал движений).
-- Карточка на каждую деталь не заводится: у взаимозаменяемых деталей нет номера.
--
-- Таблицы СЕРВЕРНЫЕ: ведёт серверная дверь `partLotService` (REST), клиент читает
-- через IPC/REST — как строки сборки (`erp_assembly_lines`), в sync-контракт не входят.

CREATE SEQUENCE IF NOT EXISTS erp_part_lot_no_seq START WITH 1;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS erp_part_lots (
  id uuid PRIMARY KEY,
  lot_no text NOT NULL,
  contract_id uuid,
  contract_section text,
  nomenclature_id uuid NOT NULL,
  planned_qty integer NOT NULL DEFAULT 0,
  note text,
  created_by text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS erp_part_lots_lot_no_uq
  ON erp_part_lots (lot_no)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
-- Одна живая партия на позицию договора: приходы копятся в ней, а не плодят карточки.
CREATE UNIQUE INDEX IF NOT EXISTS erp_part_lots_contract_nomenclature_uq
  ON erp_part_lots (contract_id, nomenclature_id)
  WHERE deleted_at IS NULL AND contract_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_lots_nomenclature_idx ON erp_part_lots (nomenclature_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_lots_contract_idx ON erp_part_lots (contract_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS erp_part_lot_movements (
  id uuid PRIMARY KEY,
  lot_id uuid NOT NULL,
  movement_type text NOT NULL,
  qty integer NOT NULL,
  from_state text,
  to_state text NOT NULL,
  occurred_at bigint NOT NULL,
  document_ref text,
  note text,
  created_by text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_lot_movements_lot_idx ON erp_part_lot_movements (lot_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_part_lot_movements_occurred_idx ON erp_part_lot_movements (occurred_at);

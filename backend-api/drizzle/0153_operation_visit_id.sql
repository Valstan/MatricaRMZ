-- Заезд операции: visit_id у operations (этап A плана engine-visits-and-part-instances-2026-12).
--
-- Акт (engine_inventory), история ремонта и прочие операции двигателя получают
-- привязку к заезду. Для новых строк visit_id проставляет триггер (BEFORE INSERT):
-- последний начавшийся заезд (arrival_date <= момент операции), иначе первый заезд.
-- Бэкфилл существующих — тем же правилом. Неоднозначные (несколько заездов с
-- одинаковой датой прихода) разводятся по seq (поздний заезд — приоритетнее).
--
-- Колонка аддитивная и nullable: операции без двигателя/без заездов (заявки,
-- контейнеры нарядов) остаются без visit_id. Клиентский push присылает visit_id,
-- если он известен; COALESCE в applyPushBatch не даёт пустому значению затереть
-- уже проставленный.

ALTER TABLE operations ADD COLUMN IF NOT EXISTS visit_id uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS operations_visit_idx ON operations (visit_id);
--> statement-breakpoint
-- Индекс под поиск заезда по (engine_id, arrival_date) — им пользуются бэкфилл и триггер.
CREATE INDEX IF NOT EXISTS erp_engine_visits_engine_arrival_idx ON erp_engine_visits (engine_id, arrival_date);
--> statement-breakpoint
-- Бэкфилл, проход 1: последний начавшийся заезд двигателя на момент операции.
UPDATE operations o
   SET visit_id = (
     SELECT ev.id
       FROM erp_engine_visits ev
      WHERE ev.engine_id = o.engine_entity_id
        AND ev.deleted_at IS NULL
        AND ev.arrival_date IS NOT NULL
        AND ev.arrival_date <= COALESCE(o.performed_at, o.created_at)
      ORDER BY ev.arrival_date DESC, ev.seq DESC
      LIMIT 1
   )
 WHERE o.visit_id IS NULL;
--> statement-breakpoint
-- Бэкфилл, проход 2: события раньше первого прихода — в первый заезд двигателя.
UPDATE operations o
   SET visit_id = (
     SELECT ev.id
       FROM erp_engine_visits ev
      WHERE ev.engine_id = o.engine_entity_id
        AND ev.deleted_at IS NULL
        AND ev.arrival_date IS NOT NULL
      ORDER BY ev.arrival_date ASC, ev.seq ASC
      LIMIT 1
   )
 WHERE o.visit_id IS NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fill_operation_visit_id()
RETURNS TRIGGER AS $$
DECLARE
  v_at bigint;
  v_id uuid;
BEGIN
  IF NEW.visit_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  v_at := COALESCE(NEW.performed_at, NEW.created_at);
  SELECT ev.id INTO v_id
    FROM erp_engine_visits ev
   WHERE ev.engine_id = NEW.engine_entity_id
     AND ev.deleted_at IS NULL
     AND ev.arrival_date IS NOT NULL
     AND ev.arrival_date <= v_at
   ORDER BY ev.arrival_date DESC, ev.seq DESC
   LIMIT 1;
  IF v_id IS NULL THEN
    SELECT ev.id INTO v_id
      FROM erp_engine_visits ev
     WHERE ev.engine_id = NEW.engine_entity_id
       AND ev.deleted_at IS NULL
       AND ev.arrival_date IS NOT NULL
     ORDER BY ev.arrival_date ASC, ev.seq ASC
     LIMIT 1;
  END IF;
  NEW.visit_id := v_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_fill_operation_visit_id ON operations;
--> statement-breakpoint
CREATE TRIGGER trg_fill_operation_visit_id
  BEFORE INSERT ON operations
  FOR EACH ROW EXECUTE FUNCTION fill_operation_visit_id();
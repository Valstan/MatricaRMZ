-- Реестр заездов двигателя (этап A плана engine-visits-and-part-instances-2026-12).
--
-- Один заезд — одна учётная единица и одна карточка списка (обычный / повторный /
-- по рекламации). Строки реестра ведут триггеры из карточки двигателя
-- (erp_engine_cards) и очереди рекламаций (erp_engine_reclamations): их данные —
-- пока источник правды, реестр — общий конверт заезда с собственным id для
-- привязки актов, истории и деталей на следующих шагах плана.
--
-- Server-write / pull-only: строки получают sync_status='pending', публикатор
-- зеркала (engineVisitSyncPublisherService) доводит их до журнала синка.

CREATE TABLE IF NOT EXISTS erp_engine_visits (
  id uuid PRIMARY KEY,
  engine_id uuid NOT NULL,
  kind text NOT NULL,
  seq integer NOT NULL DEFAULT 1,
  engine_number text,
  engine_brand text,
  arrival_date bigint,
  shipping_date bigint,
  contract_id uuid,
  customer_id uuid,
  arrival_invoice text,
  shipment_invoice text,
  source text NOT NULL DEFAULT 'engine_card',
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  deleted_at bigint,
  sync_status text NOT NULL DEFAULT 'synced',
  last_server_seq bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_engine_visits_engine_idx ON erp_engine_visits (engine_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_engine_visits_engine_seq_idx ON erp_engine_visits (engine_id, seq);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS erp_engine_visits_seq_idx ON erp_engine_visits (last_server_seq);
--> statement-breakpoint
-- Заезд-строка карточки двигателя: основной (main) или повторный (repeat) по
-- флагу repeat_arrival_flag. Карточка изделия (product/part) заездов не заводит.
CREATE OR REPLACE FUNCTION sync_engine_visit_from_card()
RETURNS TRIGGER AS $$
DECLARE
  v_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM erp_engine_visits WHERE id = OLD.id AND source = 'engine_card';
    RETURN OLD;
  END IF;

  IF COALESCE(NEW.product_type, 'engine') <> 'engine' THEN
    RETURN NEW;
  END IF;

  v_kind := CASE WHEN NEW.repeat_arrival_flag THEN 'repeat' ELSE 'main' END;

  INSERT INTO erp_engine_visits (
    id, engine_id, kind, seq, engine_number, engine_brand, arrival_date, shipping_date,
    contract_id, customer_id, arrival_invoice, shipment_invoice, source,
    created_at, updated_at, deleted_at, sync_status
  )
  VALUES (
    NEW.id, NEW.id, v_kind, 1, NEW.engine_number, NEW.engine_brand, NEW.arrival_date,
    NEW.status_customer_sent_date, NEW.contract_id, NEW.customer_id, NEW.arrival_invoice,
    NEW.shipment_invoice, 'engine_card', NEW.created_at, NEW.updated_at, NEW.deleted_at, 'pending'
  )
  ON CONFLICT (id) DO UPDATE SET
    engine_id = EXCLUDED.engine_id,
    kind = EXCLUDED.kind,
    seq = 1,
    engine_number = EXCLUDED.engine_number,
    engine_brand = EXCLUDED.engine_brand,
    arrival_date = EXCLUDED.arrival_date,
    shipping_date = EXCLUDED.shipping_date,
    contract_id = EXCLUDED.contract_id,
    customer_id = EXCLUDED.customer_id,
    arrival_invoice = EXCLUDED.arrival_invoice,
    shipment_invoice = EXCLUDED.shipment_invoice,
    source = 'engine_card',
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    sync_status = 'pending'
  WHERE (
    erp_engine_visits.engine_id, erp_engine_visits.kind, erp_engine_visits.seq,
    erp_engine_visits.engine_number, erp_engine_visits.engine_brand,
    erp_engine_visits.arrival_date, erp_engine_visits.shipping_date,
    erp_engine_visits.contract_id, erp_engine_visits.customer_id,
    erp_engine_visits.arrival_invoice, erp_engine_visits.shipment_invoice,
    erp_engine_visits.source, erp_engine_visits.deleted_at
  ) IS DISTINCT FROM (
    EXCLUDED.engine_id, EXCLUDED.kind, EXCLUDED.seq,
    EXCLUDED.engine_number, EXCLUDED.engine_brand,
    EXCLUDED.arrival_date, EXCLUDED.shipping_date,
    EXCLUDED.contract_id, EXCLUDED.customer_id,
    EXCLUDED.arrival_invoice, EXCLUDED.shipment_invoice,
    EXCLUDED.source, EXCLUDED.deleted_at
  );

  -- Номер и марка — общий снимок всех заездов двигателя, включая рекламации.
  UPDATE erp_engine_visits
     SET engine_number = NEW.engine_number,
         engine_brand = NEW.engine_brand,
         updated_at = NEW.updated_at,
         sync_status = 'pending'
   WHERE engine_id = NEW.id
     AND source = 'reclamation'
     AND (engine_number IS DISTINCT FROM NEW.engine_number OR engine_brand IS DISTINCT FROM NEW.engine_brand);

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_sync_engine_visit_card ON erp_engine_cards;
--> statement-breakpoint
CREATE TRIGGER trg_sync_engine_visit_card
  AFTER INSERT OR UPDATE OR DELETE ON erp_engine_cards
  FOR EACH ROW EXECUTE FUNCTION sync_engine_visit_from_card();
--> statement-breakpoint
-- Заезд по рекламации: свой id, вид reclamation, seq = 1 + queue_no. Подробности
-- рекламации (дефект, акт) остаются в erp_engine_reclamations под тем же id.
CREATE OR REPLACE FUNCTION sync_engine_visit_from_reclamation()
RETURNS TRIGGER AS $$
DECLARE
  v_number text;
  v_brand text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM erp_engine_visits WHERE id = OLD.id AND source = 'reclamation';
    RETURN OLD;
  END IF;

  SELECT c.engine_number, c.engine_brand INTO v_number, v_brand
    FROM erp_engine_cards c WHERE c.id = NEW.engine_id;

  INSERT INTO erp_engine_visits (
    id, engine_id, kind, seq, engine_number, engine_brand, arrival_date, shipping_date,
    contract_id, customer_id, arrival_invoice, shipment_invoice, source,
    created_at, updated_at, deleted_at, sync_status
  )
  VALUES (
    NEW.id, NEW.engine_id, 'reclamation', 1 + NEW.queue_no, v_number, v_brand, NEW.accepted_at,
    NEW.shipped_at, NEW.contract_id, NEW.customer_id, NEW.arrival_invoice, NEW.shipment_invoice,
    'reclamation', NEW.created_at, NEW.updated_at, NEW.deleted_at, 'pending'
  )
  ON CONFLICT (id) DO UPDATE SET
    engine_id = EXCLUDED.engine_id,
    kind = 'reclamation',
    seq = EXCLUDED.seq,
    engine_number = EXCLUDED.engine_number,
    engine_brand = EXCLUDED.engine_brand,
    arrival_date = EXCLUDED.arrival_date,
    shipping_date = EXCLUDED.shipping_date,
    contract_id = EXCLUDED.contract_id,
    customer_id = EXCLUDED.customer_id,
    arrival_invoice = EXCLUDED.arrival_invoice,
    shipment_invoice = EXCLUDED.shipment_invoice,
    source = 'reclamation',
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    sync_status = 'pending'
  WHERE (
    erp_engine_visits.engine_id, erp_engine_visits.kind, erp_engine_visits.seq,
    erp_engine_visits.engine_number, erp_engine_visits.engine_brand,
    erp_engine_visits.arrival_date, erp_engine_visits.shipping_date,
    erp_engine_visits.contract_id, erp_engine_visits.customer_id,
    erp_engine_visits.arrival_invoice, erp_engine_visits.shipment_invoice,
    erp_engine_visits.source, erp_engine_visits.deleted_at
  ) IS DISTINCT FROM (
    EXCLUDED.engine_id, EXCLUDED.kind, EXCLUDED.seq,
    EXCLUDED.engine_number, EXCLUDED.engine_brand,
    EXCLUDED.arrival_date, EXCLUDED.shipping_date,
    EXCLUDED.contract_id, EXCLUDED.customer_id,
    EXCLUDED.arrival_invoice, EXCLUDED.shipment_invoice,
    EXCLUDED.source, EXCLUDED.deleted_at
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_sync_engine_visit_reclamation ON erp_engine_reclamations;
--> statement-breakpoint
CREATE TRIGGER trg_sync_engine_visit_reclamation
  AFTER INSERT OR UPDATE OR DELETE ON erp_engine_reclamations
  FOR EACH ROW EXECUTE FUNCTION sync_engine_visit_from_reclamation();
--> statement-breakpoint
-- Бэкфилл: каждая карточка двигателя — заезд (основной или повторный), каждая
-- строка очереди рекламаций — заезд по рекламации. Идемпотентно; строки уходят
-- в pending, чтобы публикатор зеркала выдал им номер журнала.
INSERT INTO erp_engine_visits (
  id, engine_id, kind, seq, engine_number, engine_brand, arrival_date, shipping_date,
  contract_id, customer_id, arrival_invoice, shipment_invoice, source,
  created_at, updated_at, deleted_at, sync_status
)
SELECT
  c.id, c.id,
  CASE WHEN c.repeat_arrival_flag THEN 'repeat' ELSE 'main' END,
  1, c.engine_number, c.engine_brand, c.arrival_date, c.status_customer_sent_date,
  c.contract_id, c.customer_id, c.arrival_invoice, c.shipment_invoice, 'engine_card',
  c.created_at, c.updated_at, c.deleted_at, 'pending'
FROM erp_engine_cards c
WHERE COALESCE(c.product_type, 'engine') = 'engine'
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
INSERT INTO erp_engine_visits (
  id, engine_id, kind, seq, engine_number, engine_brand, arrival_date, shipping_date,
  contract_id, customer_id, arrival_invoice, shipment_invoice, source,
  created_at, updated_at, deleted_at, sync_status
)
SELECT
  r.id, r.engine_id, 'reclamation', 1 + r.queue_no, c.engine_number, c.engine_brand,
  r.accepted_at, r.shipped_at, r.contract_id, r.customer_id, r.arrival_invoice,
  r.shipment_invoice, 'reclamation', r.created_at, r.updated_at, r.deleted_at, 'pending'
FROM erp_engine_reclamations r
LEFT JOIN erp_engine_cards c ON c.id = r.engine_id
ON CONFLICT (id) DO NOTHING;
-- B6.2-1b: строгие колонки карточки двигателя и услуги + бэкфилл из EAV.
--
-- Что добавляет:
--   1) карточке двигателя — фазу (`engine_phase`), резерв (`engine_reservation`), дату
--      приёмки (`acceptance_at`), заказчика (легаси-поле карточки, `counterparty_id`) и
--      три списка вложений (`attachments`, `passport_attachments`,
--      `reclamation_attachments`) — те самые коды, что жили в EAV;
--   2) услуге — `part_ids_json` (список деталей услуги; в EAV код `part_ids`, 361 строка).
--
-- Перенос значений:
--   • НОВЫЕ колонки: значение есть только в EAV — переносим безусловно, иначе колонка
--     осталась бы пустой навсегда.
--   • СУЩЕСТВУЮЩИЕ колонки (`arrival_date`, `contract_id`, …): только там, где строгая
--     строка ещё не трогалась дверью (строка старше заморозки EAV — миграция 0162, метка
--     1798448376270). У таких строк NULL значит «не задано»; у строк, которых касалась дверь,
--     NULL — это «оператор снял», и воскресить его нельзя.
--
-- Миграция аддитивная: колонки nullable, ничего не удаляется и не перезаписывается.

ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS engine_phase text;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS engine_reservation text;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS acceptance_at bigint;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS counterparty_id uuid;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS attachments_json text;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS passport_attachments_json text;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS reclamation_attachments_json text;
--> statement-breakpoint
ALTER TABLE directory_services ADD COLUMN IF NOT EXISTS part_ids_json text;
--> statement-breakpoint

-- Перенос значений НОВЫХ колонок карточки из живых EAV-строк.
UPDATE erp_engine_cards c
   SET engine_phase = COALESCE(c.engine_phase, eav_attr_text(c.id, 'engine_phase')),
       engine_reservation = COALESCE(c.engine_reservation, eav_attr_text(c.id, 'engine_reservation')),
       acceptance_at = COALESCE(c.acceptance_at, eav_attr_ms(c.id, 'acceptance_at')),
       counterparty_id = COALESCE(c.counterparty_id, eav_attr_uuid(c.id, 'counterparty_id')),
       attachments_json = COALESCE(c.attachments_json, eav_attr_raw(c.id, 'attachments')),
       passport_attachments_json = COALESCE(c.passport_attachments_json, eav_attr_raw(c.id, 'passport_attachments')),
       reclamation_attachments_json = COALESCE(c.reclamation_attachments_json, eav_attr_raw(c.id, 'reclamation_attachments'))
 WHERE c.engine_phase IS NULL
    OR c.engine_reservation IS NULL
    OR c.acceptance_at IS NULL
    OR c.counterparty_id IS NULL
    OR c.attachments_json IS NULL
    OR c.passport_attachments_json IS NULL
    OR c.reclamation_attachments_json IS NULL;
--> statement-breakpoint

-- Перенос `part_ids` услуги из EAV (сущность услуги — её legacy-идентификатор).
UPDATE directory_services s
   SET part_ids_json = COALESCE(s.part_ids_json, eav_attr_raw(s.legacy_service_entity_id, 'part_ids'))
 WHERE s.part_ids_json IS NULL
   AND s.legacy_service_entity_id IS NOT NULL;
--> statement-breakpoint

-- Добор ПРОБЕЛОВ существующих колонок: только строки, которых дверь не касалась.
-- Три прохода по типам (текст / дата / ссылка): тип колонки задан самим UPDATE, поэтому
-- приводить ветви к общему типу (как в CASE) не нужно.
DO $$
DECLARE
  m record;
BEGIN
  FOR m IN
    SELECT * FROM (VALUES
      ('engine_number', 'engine_number'),
      ('engine_internal_number', 'engine_internal_number'),
      ('engine_brand', 'engine_brand'),
      ('contract_section_number', 'contract_section_number'),
      ('scrap_reason', 'scrap_reason'),
      ('engine_note', 'engine_note'),
      ('arrival_invoice', 'arrival_invoice'),
      ('shipment_invoice', 'shipment_invoice'),
      ('docs_state', 'docs_state'),
      ('docs_note', 'docs_note')
    ) AS t(code, col)
  LOOP
    EXECUTE format(
      'UPDATE erp_engine_cards c
          SET %1$I = eav_attr_text(c.id, $1)
        WHERE c.%1$I IS NULL
          AND c.updated_at < $2',
      m.col)
      USING m.code, 1798448376270::bigint;
  END LOOP;

  FOR m IN
    SELECT * FROM (VALUES
      ('engine_internal_number_year', 'engine_internal_number_year'),
      ('arrival_date', 'arrival_date')
    ) AS t(code, col)
  LOOP
    EXECUTE format(
      'UPDATE erp_engine_cards c
          SET %1$I = eav_attr_ms(c.id, $1)
        WHERE c.%1$I IS NULL
          AND c.updated_at < $2',
      m.col)
      USING m.code, 1798448376270::bigint;
  END LOOP;

  FOR m IN
    SELECT * FROM (VALUES
      ('engine_brand_id', 'engine_brand_id'),
      ('customer_id', 'customer_id'),
      ('contract_id', 'contract_id'),
      ('workshop_id', 'workshop_id')
    ) AS t(code, col)
  LOOP
    EXECUTE format(
      'UPDATE erp_engine_cards c
          SET %1$I = eav_attr_uuid(c.id, $1)
        WHERE c.%1$I IS NULL
          AND c.updated_at < $2',
      m.col)
      USING m.code, 1798448376270::bigint;
  END LOOP;
END $$;

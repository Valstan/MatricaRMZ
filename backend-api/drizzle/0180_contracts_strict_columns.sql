-- B6.2-1b-iii: строгие колонки договора, которых не было в erp_contracts.
--
-- В EAV договора эти коды есть (по замеру 01.01.2027 — 5 строк), в строгой
-- таблице колонок под них не было. Миграция аддитивная: колонки nullable,
-- существующие значения не перезаписываются; бэкфилл — только для строк,
-- где колонки реально меняются, с sync_status='pending' и бампом updated_at,
-- чтобы публикатор словарей довёз их до парка (образец — 0166).

ALTER TABLE erp_contracts ADD COLUMN IF NOT EXISTS status text;
--> statement-breakpoint
ALTER TABLE erp_contracts ADD COLUMN IF NOT EXISTS engine_count_total integer;
--> statement-breakpoint
ALTER TABLE erp_contracts ADD COLUMN IF NOT EXISTS contract_amount_rub bigint;
--> statement-breakpoint

WITH src AS (
  SELECT
    c.id AS id,
    eav_attr_text(c.id, 'status') AS status,
    round(eav_attr_num(c.id, 'engine_count_total')::numeric)::integer AS engine_count_total,
    round(eav_attr_num(c.id, 'contract_amount_rub')::numeric)::bigint AS contract_amount_rub
  FROM erp_contracts c
)
UPDATE erp_contracts c
   SET status = src.status,
       engine_count_total = src.engine_count_total,
       contract_amount_rub = src.contract_amount_rub,
       updated_at = (extract(epoch from clock_timestamp()) * 1000)::bigint,
       sync_status = 'pending'
  FROM src
 WHERE c.id = src.id
   AND (c.status, c.engine_count_total, c.contract_amount_rub)
       IS DISTINCT FROM (src.status, src.engine_count_total, src.contract_amount_rub);

-- Перекрёстная сверка рекламаций: набор SQL, прогонявшийся на проде 09.12.2026 (база matricarmz).
-- Каждый блок самодостаточен; запускается: psql -f <файл>

-- ==== q1_cards ====
WITH inp(ord, num, note) AS (VALUES
 (1,'Х02АТ6721','реклам'),
 (2,'2Ж11АТ1789',''),
 (3,'Ю05АТ4198','пр3'),
 (4,'Е02АТ5382',''),
 (5,'Ш05КТ7623',''),
 (6,'2В04АТ0555',''),
 (7,'5П06АТ0959',''),
 (8,'5Л06АТ0907',''),
 (9,'Ю860400195',''),
 (10,'Ж11АТ6962',''),
 (11,'Ж11АТ7036','реклам'),
 (12,'Ж12АТ9172',''),
 (13,'2Е04АТ0654',''),
 (14,'0804К41224','реклам'),
 (15,'8808К85720',''),
 (16,'0110К38327',''),
 (17,'7311К78432',''),
 (18,'2И12КТ2513',''),
 (19,'2Х10КТ4764',''),
 (20,'Я04АТ6210',''),
 (21,'У03АТ5410','реклам'),
 (22,'608И043 (55)','реклам'),
 (23,'7807289','реклам'),
 (24,'А0061838','реклам')
)
SELECT inp.ord, inp.num, inp.note,
       coalesce(c.engine_number,'(НЕТ КАРТОЧКИ)') AS db_num,
       coalesce(c.id::text,'-') AS card_id,
       coalesce(to_char(to_timestamp(c.arrival_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS arrival,
       coalesce(to_char(to_timestamp(c.created_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS created,
       coalesce(to_char(to_timestamp(c.updated_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS updated,
       coalesce(c.deleted_at::text,'живая') AS deleted,
       c.reclamation_flag AS flag,
       coalesce(to_char(to_timestamp(c.reclamation_accepted_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS flag_accept,
       coalesce(to_char(to_timestamp(c.reclamation_shipped_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS flag_ship,
       coalesce(c.arrival_invoice,'-') AS arrival_inv,
       coalesce(c.shipment_invoice,'-') AS ship_inv,
       coalesce(c.engine_brand,'-') AS brand,
       c.status_customer_sent AS sent_cust, c.status_repair_started AS rep_start, c.status_repaired AS repaired, c.status_scrap_confirmed AS scrap,
       coalesce(c.reclamation_repair_status,'-') AS rep_status,
       coalesce(c.reclamation_verdict,'-') AS verdict,
       coalesce(c.reclamation_act_number,'-') AS act,
       coalesce(c.reclamation_comment,'-') AS comment,
       coalesce((SELECT string_agg(r.queue_no::text||'/'||coalesce(r.accepted_at::text,'-')||'/'||coalesce(r.shipped_at::text,'-'),' ' ORDER BY r.queue_no) FROM erp_engine_reclamations r WHERE r.engine_id=c.id AND r.deleted_at IS NULL),'-') AS queue
FROM inp
LEFT JOIN erp_engine_cards c
  ON replace(upper(btrim(coalesce(c.engine_number,''))),' ','') = replace(upper(btrim(coalesce(inp.num,''))),' ','')
ORDER BY inp.ord, c.deleted_at NULLS FIRST;


-- ==== q1b_fuzzy ====
WITH inp(ord, num, note) AS (VALUES
 (1,'Х02АТ6721','реклам'),
 (2,'2Ж11АТ1789',''),
 (3,'Ю05АТ4198','пр3'),
 (4,'Е02АТ5382',''),
 (5,'Ш05КТ7623',''),
 (6,'2В04АТ0555',''),
 (7,'5П06АТ0959',''),
 (8,'5Л06АТ0907',''),
 (9,'Ю860400195',''),
 (10,'Ж11АТ6962',''),
 (11,'Ж11АТ7036','реклам'),
 (12,'Ж12АТ9172',''),
 (13,'2Е04АТ0654',''),
 (14,'0804К41224','реклам'),
 (15,'8808К85720',''),
 (16,'0110К38327',''),
 (17,'7311К78432',''),
 (18,'2И12КТ2513',''),
 (19,'2Х10КТ4764',''),
 (20,'Я04АТ6210',''),
 (21,'У03АТ5410','реклам'),
 (22,'608И043 (55)','реклам'),
 (23,'7807289','реклам'),
 (24,'А0061838','реклам')
)
SELECT inp.ord, inp.num, inp.note, c.engine_number AS db_num, c.id::text AS card_id,
       c.reclamation_flag AS flag, coalesce(c.deleted_at::text,'живая') AS deleted,
       coalesce(to_char(to_timestamp(c.arrival_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS arrival
FROM inp
JOIN erp_engine_cards c
  ON (replace(upper(btrim(coalesce(c.engine_number,''))),' ','') LIKE replace(upper(btrim(coalesce(inp.num,''))),' ','')||'%'
   OR replace(upper(btrim(coalesce(inp.num,''))),' ','') LIKE replace(upper(btrim(coalesce(c.engine_number,''))),' ','')||'%')
WHERE NOT EXISTS (
  SELECT 1 FROM erp_engine_cards c2
  WHERE replace(upper(btrim(coalesce(c2.engine_number,''))),' ','') = replace(upper(btrim(coalesce(inp.num,''))),' ','')
)
ORDER BY inp.ord, c.engine_number;


-- ==== q3_db_reclamations ====
WITH inp(ord, num, note) AS (VALUES
 (1,'Х02АТ6721','реклам'),
 (2,'2Ж11АТ1789',''),
 (3,'Ю05АТ4198','пр3'),
 (4,'Е02АТ5382',''),
 (5,'Ш05КТ7623',''),
 (6,'2В04АТ0555',''),
 (7,'5П06АТ0959',''),
 (8,'5Л06АТ0907',''),
 (9,'Ю860400195',''),
 (10,'Ж11АТ6962',''),
 (11,'Ж11АТ7036','реклам'),
 (12,'Ж12АТ9172',''),
 (13,'2Е04АТ0654',''),
 (14,'0804К41224','реклам'),
 (15,'8808К85720',''),
 (16,'0110К38327',''),
 (17,'7311К78432',''),
 (18,'2И12КТ2513',''),
 (19,'2Х10КТ4764',''),
 (20,'Я04АТ6210',''),
 (21,'У03АТ5410','реклам'),
 (22,'608И043 (55)','реклам'),
 (23,'7807289','реклам'),
 (24,'А0061838','реклам')
)
SELECT coalesce(c.engine_number,'(НЕТ НОМЕРА)') AS db_num,
       c.id::text AS card_id,
       c.reclamation_flag AS flag,
       (c.deleted_at IS NOT NULL) AS card_deleted,
       coalesce(to_char(to_timestamp(c.arrival_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS arrival,
       coalesce(to_char(to_timestamp(c.reclamation_accepted_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS flag_accept,
       coalesce(to_char(to_timestamp(c.reclamation_shipped_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS flag_ship,
       coalesce(c.arrival_invoice,'-') AS arrival_inv,
       coalesce(c.shipment_invoice,'-') AS ship_inv,
       coalesce(c.engine_brand,'-') AS brand,
       c.status_customer_sent AS sent_cust, c.status_repair_started AS rep_start, c.status_repaired AS repaired, c.status_scrap_confirmed AS scrap,
       coalesce(c.reclamation_repair_status,'-') AS rep_status,
       coalesce(c.reclamation_verdict,'-') AS verdict,
       coalesce(c.reclamation_act_number,'-') AS act,
       (SELECT count(*) FROM erp_engine_reclamations r WHERE r.engine_id=c.id AND r.deleted_at IS NULL) AS queue_n,
       coalesce((SELECT string_agg(i.ord::text,',') FROM inp i WHERE replace(upper(btrim(coalesce(i.num,''))),' ','')=replace(upper(btrim(coalesce(c.engine_number,''))),' ','')),'НЕТ В СПИСКЕ') AS in_list
FROM erp_engine_cards c
WHERE c.reclamation_flag
   OR EXISTS (SELECT 1 FROM erp_engine_reclamations r WHERE r.engine_id=c.id AND r.deleted_at IS NULL)
ORDER BY in_list, db_num;


-- ==== q4_queue ====
SELECT coalesce(c.engine_number,'(НЕТ КАРТОЧКИ)') AS db_num,
       r.engine_id::text AS engine_id,
       (c.id IS NULL) AS orphan,
       (c.deleted_at IS NOT NULL) AS card_deleted,
       r.queue_no,
       coalesce(to_char(to_timestamp(r.accepted_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS accepted,
       coalesce(to_char(to_timestamp(r.shipped_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS shipped,
       coalesce(r.arrival_invoice,'-') AS arrival_inv,
       coalesce(r.shipment_invoice,'-') AS ship_inv,
       coalesce(r.act_number,'-') AS act,
       coalesce(r.act_date::text,'-') AS act_date,
       coalesce(r.defect_nature,'-') AS defect_nature,
       coalesce(r.customer_reason,'-') AS customer_reason,
       coalesce(r.actual_defect,'-') AS actual_defect,
       coalesce(r.comment,'-') AS comment
FROM erp_engine_reclamations r
LEFT JOIN erp_engine_cards c ON c.id=r.engine_id
WHERE r.deleted_at IS NULL
ORDER BY coalesce(c.engine_number,''), r.engine_id, r.queue_no;


-- ==== q5_eav ====
SELECT 'eav_reclamation_flag_true' AS what,
       count(*)::text AS all_rows,
       count(*) FILTER (WHERE av.deleted_at IS NULL)::text AS live_rows,
       count(*) FILTER (WHERE e.deleted_at IS NULL)::text AS live_entities
FROM attribute_values av
JOIN attribute_defs ad ON ad.id=av.attribute_def_id
JOIN entities e ON e.id=av.entity_id
JOIN entity_types et ON et.id=e.type_id
WHERE ad.code='reclamation_flag' AND et.code='engine' AND av.value_json IN ('true','"true"','1')
UNION ALL
SELECT 'cards_flag_true',
       count(*)::text,
       count(*) FILTER (WHERE deleted_at IS NULL)::text,
       count(*) FILTER (WHERE deleted_at IS NOT NULL)::text
FROM erp_engine_cards WHERE reclamation_flag
UNION ALL
SELECT 'cards_total',
       count(*)::text,
       count(*) FILTER (WHERE deleted_at IS NULL)::text,
       count(*) FILTER (WHERE engine_number IS NULL)::text
FROM erp_engine_cards
UNION ALL
SELECT 'cards_id_is_entity_id',
       count(*)::text,
       count(*) FILTER (WHERE e.id IS NOT NULL)::text,
       count(*) FILTER (WHERE c.deleted_at IS NULL AND e.id IS NOT NULL)::text
FROM erp_engine_cards c LEFT JOIN entities e ON e.id=c.id
UNION ALL
SELECT 'queue_live',
       (SELECT count(*)::text FROM erp_engine_reclamations WHERE deleted_at IS NULL),
       (SELECT count(*)::text FROM erp_engine_reclamations r JOIN erp_engine_cards c ON c.id=r.engine_id WHERE r.deleted_at IS NULL),
       (SELECT count(*)::text FROM erp_engine_reclamations r LEFT JOIN erp_engine_cards c ON c.id=r.engine_id WHERE r.deleted_at IS NULL AND c.id IS NULL)
UNION ALL
SELECT 'engine_entities',
       (SELECT count(*)::text FROM entities e JOIN entity_types et ON et.id=e.type_id WHERE et.code='engine'),
       (SELECT count(*)::text FROM entities e JOIN entity_types et ON et.id=e.type_id WHERE et.code='engine' AND e.deleted_at IS NULL),
       '-';


-- ==== q6_suspects ====
SELECT c.engine_number, c.id::text AS card_id,
       coalesce(c.engine_internal_number,'-') AS internal_no,
       coalesce(to_char(to_timestamp(c.created_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY HH24:MI'),'-') AS created,
       coalesce(to_char(to_timestamp(c.updated_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY HH24:MI'),'-') AS updated,
       coalesce(to_char(to_timestamp(c.arrival_date/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS arrival,
       coalesce(c.engine_brand,'-') AS brand,
       coalesce(c.arrival_invoice,'-') AS arrival_inv,
       coalesce(c.shipment_invoice,'-') AS ship_inv,
       coalesce(c.customer_id::text,'-') AS customer, coalesce(c.contract_id::text,'-') AS contract,
       c.repeat_arrival_flag AS repeat, c.number_collision_flag AS collision,
       coalesce(c.previous_arrival_id::text,'-') AS prev_arrival, coalesce(c.merged_into::text,'-') AS merged_into,
       c.reclamation_flag AS flag,
       coalesce(c.engine_note,'-') AS note,
       (SELECT count(*) FROM erp_engine_reclamations r WHERE r.engine_id=c.id AND r.deleted_at IS NULL) AS queue_n
FROM erp_engine_cards c
WHERE c.engine_number IN ('Ш05КТ7623','Ж05КТ7623','608И043','608И043 (55)','5П06АТ0959','Ж11АТ6962','Х02АТ6721','0804К41224','8808К85720','0110К38327','2В04АТ0555','Я04АТ6210')
ORDER BY c.engine_number, c.created_at;


-- ==== q7_ops ====
SELECT c.engine_number, o.operation_type,
       coalesce(to_char(to_timestamp(o.performed_at/1000) at time zone 'Europe/Moscow','DD.MM.YYYY'),'-') AS performed,
       coalesce(o.note,'-') AS note,
       left(replace(replace(coalesce(o.meta_json,''),'  ',' '),E'\n',' '),300) AS meta
FROM erp_engine_cards c
JOIN operations o ON o.engine_entity_id = c.id AND o.deleted_at IS NULL
WHERE c.engine_number IN ('Х02АТ6721','Ш05КТ7623','2В04АТ0555','5П06АТ0959','Ж11АТ6962','0804К41224','8808К85720','0110К38327','Я04АТ6210','608И043 (55)')
ORDER BY c.engine_number, o.performed_at;


-- ==== q8_eav_attrs ====
SELECT c.engine_number, ad.code, ad.name,
       left(replace(coalesce(av.value_json,''),'  ',' '),220) AS value
FROM erp_engine_cards c
JOIN attribute_values av ON av.entity_id = c.id AND av.deleted_at IS NULL
JOIN attribute_defs ad ON ad.id = av.attribute_def_id
WHERE c.engine_number IN ('Х02АТ6721','Ш05КТ7623','2В04АТ0555','5П06АТ0959','Ж11АТ6962','0804К41224','8808К85720','0110К38327','Я04АТ6210','608И043 (55)')
  AND (ad.code LIKE '%reclam%' OR ad.code LIKE '%act%' OR ad.code LIKE '%defect%' OR ad.code LIKE '%comment%' OR ad.code LIKE '%note%')
ORDER BY c.engine_number, ad.code;


-- ==== q9_typos ====
WITH recl AS (
  SELECT DISTINCT replace(upper(btrim(coalesce(c.engine_number,''))),' ','') AS num
  FROM erp_engine_cards c
  WHERE c.reclamation_flag OR EXISTS (SELECT 1 FROM erp_engine_reclamations r WHERE r.engine_id=c.id AND r.deleted_at IS NULL)
),
cards AS (
  SELECT DISTINCT replace(upper(btrim(coalesce(engine_number,''))),' ','') AS num
  FROM erp_engine_cards WHERE engine_number IS NOT NULL AND btrim(engine_number) <> ''
)
SELECT a.num AS recl_num, b.num AS card_num,
       (SELECT count(*) FROM generate_series(1,length(a.num)) g WHERE substr(a.num,g,1) <> substr(b.num,g,1)) AS diff_chars
FROM recl a JOIN cards b
  ON a.num <> b.num AND length(a.num)=length(b.num)
 AND (SELECT count(*) FROM generate_series(1,length(a.num)) g WHERE substr(a.num,g,1) <> substr(b.num,g,1)) <= 2
ORDER BY a.num, b.num;


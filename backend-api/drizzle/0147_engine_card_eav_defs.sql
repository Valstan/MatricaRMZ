-- EAV-определения полей карточки двигателя — на сервере, своими руками.
--
-- СИМПТОМ (аудит модуля «Умный перенос данных двигателей», 10.12.2026): клиент
-- пишет в карточку флаг этапа «отгружен заказчику» (status_customer_sent) вместе
-- с датой отгрузки, а на сервере флаг остаётся false — при том, что дата отгрузки
-- и строка этапа «Отгрузка двигателя заказчику» есть. Карточка противоречива.
--
-- ПРИЧИНА. Строгая карточка двигателя на сервере — ЗЕРКАЛО EAV: триггер
-- `trg_mirror_engine_card_attr` пересобирает строку `erp_engine_cards` из живых
-- атрибутов (`rebuild_erp_engine_card`), и «снятие атрибута чистит колонку».
-- Значит, значение доживает до сервера только если оно лежит в EAV.
--
--   1) Клиент шлёт строку карточки — сервер пишет `erp_engine_cards` (значение
--      есть), и по следу (EAV-трейл, `writeEngineCardEavTrail`) кладёт изменённые
--      коды в EAV.
--   2) След пишется через `setEntityAttribute`, а тот требует ЖИВОЙ
--      `attribute_defs` для кода. Флагов статусов на сервере не было: их
--      заводит клиент, когда оператор ОТКРЫВАЕТ карточку (`ensureAttributeDefs`).
--      Пока карточку не открыли — следа нет: сервер пишет
--      «Неизвестный атрибут: status_customer_sent» и молча едет дальше.
--   3) След ДАТЫ (`status_customer_sent_date`) проходит — определение есть с
--      самого начала (его сеет клиентский seed). Его запись в EAV зажигает
--      триггер зеркала → карточка пересобирается из EAV, где флага нет, и
--      `status_customer_sent` становится false. Дата при этом остаётся.
--
-- Именно так выглядит наблюдённая картина: дата есть, этап есть, флага нет.
--
-- ЛЕЧЕНИЕ. Определения полей карточки должны быть на сервере — независимо от
-- того, открывал ли кто-нибудь карточку. Этот список — те же коды и те же
-- имена, что у карточки (`ENGINE_FLAT_FIELDS`, `STATUS_LABELS`), иначе след
-- писался бы, но поле называлось бы в интерфейсе не так.
--
-- Вид двигателя (`engine_kind`) здесь НЕ создаётся: он живёт только в строгой
-- колонке (миграция 0133), в EAV-след не входит и зеркало его не трогает.
--
-- Миграция идемпотентна: определение, которое уже есть, не трогается; мягко
-- удалённое — оживает (след пишется только в живой определение).

DO $$
DECLARE
  v_engine_type uuid;
  v_ts bigint := (extract(epoch from now()) * 1000)::bigint;
  v_def RECORD;
BEGIN
  SELECT id INTO v_engine_type
    FROM entity_types
   WHERE code = 'engine' AND deleted_at IS NULL
   LIMIT 1;

  IF v_engine_type IS NULL THEN
    RETURN;
  END IF;

  FOR v_def IN
    SELECT * FROM (VALUES
      -- Флаги статусов: их имена — STATUS_LABELS (shared/src/domain/contract.ts).
      ('status_storage_received', 'Принят на хранение', 'boolean', 60),
      ('status_repair_started', 'Начат ремонт', 'boolean', 62),
      ('status_repaired', 'Отремонтирован', 'boolean', 64),
      ('status_customer_sent', 'Отправлен заказчику', 'boolean', 66),
      ('status_customer_accepted', 'Принято заказчиком', 'boolean', 68),
      ('status_scrap_confirmed', 'Признан утильным', 'boolean', 70),
      ('status_rework_sent', 'Утиль — отправлен заказчику', 'boolean', 72),
      ('status_rejected', 'Забракован', 'boolean', 74),
      -- Даты статусов (могут уже быть — определение не трогаем).
      ('status_storage_received_date', 'Дата Принят на хранение', 'date', 61),
      ('status_repair_started_date', 'Дата Начат ремонт', 'date', 63),
      ('status_repaired_date', 'Дата Отремонтирован', 'date', 65),
      ('status_customer_sent_date', 'Дата Отправлен заказчику', 'date', 67),
      ('status_customer_accepted_date', 'Дата Принято заказчиком', 'date', 69),
      ('status_scrap_confirmed_date', 'Дата Признан утильным', 'date', 71),
      ('status_rework_sent_date', 'Дата Утиль — отправлен заказчику', 'date', 73),
      ('status_rejected_date', 'Дата Забракован', 'date', 75),
      -- Вкладка «Основное» (shared/src/domain/engineFlatFields.ts).
      ('arrival_invoice', 'Номер накладной (приход)', 'text', 51),
      ('shipment_invoice', 'Номер накладной (отгрузка)', 'text', 71),
      ('engine_note', 'Примечание', 'text', 79),
      -- Вкладка «Отчётные документы».
      ('docs_state', 'Состояние', 'text', 100),
      ('docs_aspvr_contractor_date', 'Подписан АСПВР исполнителем', 'date', 101),
      ('docs_vp_sent_date', 'Отправка ВП', 'date', 102),
      ('docs_vp_returned_date', 'Возврат ВП', 'date', 103),
      ('docs_aspvr_customer_scan_date', 'АСПВР заказчику — скан', 'date', 104),
      ('docs_aspvr_customer_original_date', 'АСПВР заказчику — оригинал', 'date', 105),
      ('docs_track_or_act', 'Трек-номер или акт приёма-передачи', 'text', 106),
      ('docs_aspvr_signed_customer_date', 'Подписан АСПВР заказчиком', 'date', 107),
      ('docs_aspvr_customer_received', 'Получен', 'boolean', 108),
      ('docs_return_scan_date', 'Возврат от заказчика — скан', 'date', 109),
      ('docs_return_original_date', 'Возврат от заказчика — оригинал', 'date', 110),
      ('docs_note', 'Примечание по документам', 'text', 111),
      -- Рекламация (вкладка «Рекламация» карточки).
      ('reclamation_flag', 'Рекламационный', 'boolean', 80),
      ('reclamation_accepted_date', 'Дата приёмки по рекламации', 'date', 81),
      ('reclamation_customer_reason', 'Описание дефекта изделия', 'text', 82),
      ('reclamation_actual_defect', 'Фактически установленный дефект', 'text', 83),
      ('reclamation_defect_nature', 'Установленный характер дефекта', 'text', 84),
      ('reclamation_act_number', 'Номер акта исследования', 'text', 85),
      ('reclamation_verdict_date', 'Дата акта исследования', 'date', 86),
      ('reclamation_shipped_date', 'Дата отправки после рекламации', 'date', 87),
      ('reclamation_comment', 'Комментарий по рекламации', 'text', 88),
      ('reclamation_verdict', 'Вердикт по рекламации', 'text', 89),
      ('reclamation_repair_status', 'Статус ремонта по рекламации', 'text', 90),
      -- Утиль и заезды.
      ('scrap_reason', 'Причина утиля', 'text', 78),
      ('repeat_arrival_flag', 'Повторный заезд', 'boolean', 92),
      ('number_collision_flag', 'Коллизия номера', 'boolean', 93),
      ('previous_arrival_id', 'Прежний заезд (ссылка)', 'text', 94),
      ('merged_into', 'Слит с (ссылка)', 'text', 95)
    ) AS t(code, name, data_type, sort_order)
  LOOP
    -- Мягко удалённое определение оживает: след пишется только в живой.
    UPDATE attribute_defs
       SET deleted_at = NULL, updated_at = v_ts
     WHERE entity_type_id = v_engine_type
       AND code = v_def.code
       AND deleted_at IS NOT NULL;

    INSERT INTO attribute_defs (
      id, entity_type_id, code, name, data_type, is_required,
      sort_order, meta_json, created_at, updated_at, deleted_at, sync_status
    )
    SELECT md5('engine_card_eav:' || v_def.code)::uuid,
           v_engine_type,
           v_def.code,
           v_def.name,
           v_def.data_type,
           false,
           v_def.sort_order,
           NULL,
           v_ts,
           v_ts,
           NULL,
           'synced'
     WHERE NOT EXISTS (
       SELECT 1 FROM attribute_defs
        WHERE entity_type_id = v_engine_type AND code = v_def.code
     );
  END LOOP;
END $$;

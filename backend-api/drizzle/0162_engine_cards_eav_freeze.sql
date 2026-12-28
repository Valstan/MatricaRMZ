-- E5 (D-281): заморозка EAV-записи карточки двигателя.
--
-- Ядро карточки пишется строкой `erp_engine_cards` (двери/карточный push);
-- EAV-триггеры больше не пересобирают строгую строку. Запись в EAV закрыта на
-- всех слоях гейтом `isFrozenEavAttr` (C5/E5). Вложения остаются в EAV; аудит
-- смены статусов переехал на strict-путь (`auditEngineStatusChanges`).
DROP TRIGGER IF EXISTS trg_mirror_engine_card_entity ON entities;
DROP TRIGGER IF EXISTS trg_mirror_engine_card_attr ON attribute_values;
DROP FUNCTION IF EXISTS rebuild_erp_engine_card(uuid);

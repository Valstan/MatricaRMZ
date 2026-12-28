-- C5 (D-281): заморозка EAV-записи договоров и контрагентов.
--
-- Ядро этих карточек пишется строгими дверями (`contractStrictService`) в
-- `erp_contracts` / `erp_counterparties`; EAV-триггеры больше не пересобирают
-- строгие строки. Сама запись в EAV закрыта на всех слоях (сервер, клиент,
-- push старых клиентов) гейтом `isFrozenEavAttr` в коде.
--
-- Вложения/`has_files` остаются в EAV; платежи (`contract_payments`) закрываются
-- отдельным шагом 5 плана `contract-payments-strict-2026-10`.
DROP TRIGGER IF EXISTS trg_mirror_customer_contract_entity ON entities;
DROP TRIGGER IF EXISTS trg_mirror_customer_contract_attr ON attribute_values;
DROP FUNCTION IF EXISTS rebuild_erp_contract(uuid);
DROP FUNCTION IF EXISTS rebuild_erp_counterparty(uuid);

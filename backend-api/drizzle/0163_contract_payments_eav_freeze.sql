-- Шаг 5 (D-281): заморозка EAV-записи платежей договора.
--
-- Платежи живут в строгих `erp_contract_payment_slots` / `erp_contract_payments`
-- (push/pull через синк). EAV-атрибут `contract_payments` закрыт гейтом
-- `isFrozenEavAttr` на всех слоях — сервер, клиент, push старых клиентов.
-- Триггер зеркала EAV→strict снимается: иначе старый клиент мог бы переписать
-- strict-таблицы полной заменой JSON.
DROP TRIGGER IF EXISTS trg_mirror_contract_payments_attr ON attribute_values;
DROP FUNCTION IF EXISTS mirror_contract_payments_attr();
DROP FUNCTION IF EXISTS sync_contract_payments(uuid, text);

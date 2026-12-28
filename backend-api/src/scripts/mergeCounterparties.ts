// C5 (D-281): EAV-ядро договоров и контрагентов закрыто — карточки пишутся только
// строгими дверями в erp_contracts / erp_counterparties, триггеры EAV→strict сняты.
// Скрипт исторический (store → customer и dedupe по EAV) и писал attribute_values
// напрямую, в обход двери; после заморозки он развёл бы EAV и strict. Выведен.
console.error('counterparties:merge выведен на C5: EAV-запись договоров/контрагентов закрыта');
process.exit(1);

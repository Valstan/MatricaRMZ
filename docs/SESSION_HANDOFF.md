# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5b-warehouse-flip` (B5b-2; основана на B5b-1 `feat/track-b-b5b-warehouse-mirror`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги) закрыта по коду:** PR #2644 (2a),
#2645 (2b-1), #2646 (2b-2a), #2647 (2b-2b), #2648 (2c). **B5b (складские справочники) закрыт
по коду:** B5b-1 — зеркало и читатели (PR #2649), **B5b-2 — флип писателей, FK, заморозка**
(этот PR). Все PR открыты, мерж по слову владельца снизу вверх.

## Что сделано в этой сессии

- **B5b-2 — флип складских справочников.** Миграция
  `0170_warehouse_dictionaries_flip.sql` перевешивает FK `erp_nomenclature.group_id`/`unit_id`
  с `entities.id` на `directory_nomenclature_groups`/`directory_units` (защитные placeholder-строки
  для битых ссылок, старые FK ищутся через `pg_constraint`) и сносит триггеры/функции зеркала
  поимённо. В `eavFreeze.ts` заморожены `nomenclature_group` (`name/kind`), `unit`
  (`name/short_code`), `stock_write_off_reason` (`name/code/reason_class`) и `warehouse_ref`
  (`name/code/address`).
- **Двери для клиента:** `POST /warehouse/nomenclature-groups`, `/units`, `/stock-write-off-reasons`
  под `erp.dictionary.edit` (`warehouseDictionaryStrictService.ts`); IPC
  `warehouse:nomenclatureGroup:create` / `warehouse:unit:create` / `warehouse:writeoffReason:create`
  (`register/warehouseDictionaries.ts`) с write-through в локальные реплики; зарегистрированы
  в десктопе, планшете и вебе.
- **Писатели переведены:** сервер — `warehouseService.ensureNomenclatureGroupByName`,
  `ensureContractWriteoffReasonSeeded`/`resolveContractWriteoffReasonId`, скрипты
  `seedNomenclatureGroups`, `seedNomenclatureVerifyFixture`, `seedPortfolioDemo`,
  `importZamenaKrBomNorms`, `migrateDirectoriesToNomenclature`; клиент — quick-create
  `NomenclatureDetailsPage` (группа/единица), `masterdataClassicPreset`,
  `AdminPage.createLookupEntity`.
- **`warehouse_ref` выведен из клиентских путей:** убраны quick-create из
  `NomenclatureDetailsPage` (склад по умолчанию и склад экземпляра) и пресет `Склады` из
  `masterdataClassicPreset`; EAV-коды заморожены.
- **Read-only сверка на проде 30.12.2026:** 22 живых группы (23 всего), 29 живых единиц (56),
  6 причин; дублей имён/кодов нет; все 1661 ссылок `group_id` — типа `nomenclature_group`,
  все 1398 `unit_id` — типа `unit`; 464/713 позиций без группы/единицы — null допустим.
- Тесты: `eavFreeze.test.ts` (7), `warehouseDictionaries.test.ts` (3); сторожа связей — ack.

## Следующий шаг

**B5c — инструмент** (план §1.3): строгая `erp_tool_instances` (id = `entities.id`) с полями
карточки и ссылкой на `erp_nomenclature`, движения остаются в `operations`
(`operation_type='tool_movement'`), свойства экземпляра — в `properties_json`, справочник
`tool_property` сохраняется отдельной малой строгой таблицей (решение владельца 29.12 —
подтверждение по `tool_property` ещё открыто). После B5c — B5d (четыре типа; до него закрыть
дыру `ui_screen` в `ledgerAuthz`), затем B6.

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.2–1.3.
- Открытые PR: #2644 → #2645 → #2646 → #2647 → #2648 → #2649 → этот PR (B5b-2).
- Прод: v3.176.0; миграции `0166`–`0170` на прод не накатывались.

## Не забыть

- **6 «призрачных» строк `warehouse_ref`** в EAV на проде не удалялись — только выведены из
  клиентских путей и заморожены. Удаление/архивирование — отдельным решением владельца.
- **Generic `AdminPage`** для замороженных типов (service, nomenclature_group, unit,
  stock_write_off_reason, warehouse_ref) на сохранении получает `forbidden:frozen_eav_attr:*`
  (как contract/engine после C5/E5) — generic-редактор не переводился.
- **`warehouseService.ts:2155-2199`** вставляет directory-строки без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — проверить отдельно.
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.

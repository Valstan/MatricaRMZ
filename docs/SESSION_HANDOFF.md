# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5d закрыт → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-31 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5d-departments`
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги)** — PR #2644–#2648, **B5b (складские
справочники)** — #2649–#2650, **B5c-1 (зеркала инструмента и свойств)** — #2651, **B5c-2** — #2652,
**дыра `ui_screen` в `ledgerAuthz`** — #2654, **B5d `category`** — #2655, **`position_ref`** — #2656,
**`ui_screen`** — #2657: всё в `main`.
**B5d — `department` (этот PR):** строгая `directory_departments` (id = `entities.id`, `name`, `code`),
миграция `0176` с бэкфиллом EAV (без триггеров); pull-only синк; дверь `/departments`
(суперадмин — как прежнее EAV-правило department), публикатор словарей; клиентская реплика
`directoryDepartmentsReplica` и маршруты `admin:entities:*`/`employees:departments:list`; EAV-коды
`department.name/code` заморожены, `attachments` остаются в EAV и дочитываются в реплику.
Читатели переведены: отчёты (`loadSnapshot`), карточки сотрудника/СИЗ, заявки в снабжение,
инструмент, табели, AI `get_organization_structure`, импорт ЗУП, скрипты импорта CSV и слияния цехов.

## Что сделано в этой сессии

- **B5d — `department`:** строгая таблица, миграция `0176`, серверная дверь `/departments`
  (`directoryDepartmentStrictService`), публикатор словарей и sync-карты, заморозка EAV `department`,
  клиентская реплика `directoryDepartmentsReplica` (включая EAV-остаток `attachments`),
  перевод всех читателей EAV-сущности `department` на строгую реплику/таблицу.
- **Тесты:** `eavFreeze.test.ts` (department), `dictionaryPublisher.test.ts` (department),
  `directoryDepartmentsReplica.test.ts`; фикстуры отчётов и AI обновлены под строгую таблицу.
- Read-only замер прода 31.12.2026 (из прошлого handoff): живых `department` 23 (всего 38),
  атрибуты `name` 23 / `code` 9 / `attachments` 2; ссылок `employee.department_id` 475,
  `tool.department_id` 2, `timesheets.department_id` 3, `ppe_employee_cards.department_id` 154.

## Следующий шаг

**B6 — вывод четырёх EAV-таблиц из синка** (план §2): снять `entity_types`, `entities`,
`attribute_defs`, `attribute_values` из `SyncTableName`/леджера; рычаг 426 + cold rebuild
отставшим; снять переходные EAV-ветки. Перед стартом прочитать план §2 и решения владельца
29.12.2026 (EAV-таблицы в PG остаются архивом). B5d после мержа этого PR закрыт — новых
читателей EAV `department` не заводить.

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.4, §2.
- Открытые PR: нет; #2654–#2657 в `main`, B5d `department` — этим PR.
- Прод: v3.176.0; миграции `0166`–`0176` на прод не накатывались.

## Не забыть

- **`tool_catalog`** остаётся EAV-карточкой-источником позиции номенклатуры; `directory_tools` —
  зеркало. Фото/вложения инструмента (`photos`, `attachments`) остаются в EAV.
- **6 «призрачных» строк `warehouse_ref`** в EAV на проде не удалялись — только выведены из
  клиентских путей и заморожены. Удаление/архивирование — отдельным решением владельца.
- **Generic `AdminPage`** для замороженных типов (service, nomenclature_group, unit,
  stock_write_off_reason, warehouse_ref, tool, tool_property) на сохранении получает
  `forbidden:frozen_eav_attr:*` — generic-редактор не переводился.
- **`warehouseService.ts:2155-2199`** вставляет directory-строки без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — проверить отдельно.
- **`department`:** имя и код живут в `directory_departments`, вложения — в EAV (2 строки на проде);
  дверь `/departments` — только суперадмин, как и прежнее EAV-правило.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.

# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-31 (DeepSeek Harness, PC79)
**Branch:** `main`
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги)** — PR #2644–#2648, **B5b (складские
справочники)** — #2649–#2650, **B5c-1 (зеркала инструмента и свойств)** — #2651: всё в `main`.
**B5c-2 — флип инструмента и свойств** — PR #2652.
**Дыра `ui_screen` в `ledgerAuthz`** — закрыта PR #2654 (построчный editor по `section_id` для всех ролей, кроме суперадмина).
**B5d — `category`** — PR #2655: строгая `directory_categories`, дверь `/categories`, клиентская реплика, EAV `category` заморожен.
**B5d — `position_ref`** — PR #2656: строгая `directory_positions`, дверь `/positions`, реплика, EAV `position_ref` заморожен.
**B5d — `ui_screen`** — PR #2657: строгая `ui_screens`, push клиента, editor по `section_id` в ledger/authz и applyPushBatch, EAV `ui_screen` заморожен.

## Что сделано в этой сессии

- **B5c-2 — флип инструмента и свойств.** `toolsService.ts` читает/пишет строгие реплики
  `erp_tool_instances` и `directory_tool_properties` (id = `entities.id`); `photos` и
  `attachments` остаются в EAV. `tool_catalog` остаётся EAV; `tool_catalog_id` в карточке
  резолвится в `erp_nomenclature.directory_ref_id`.
- Клиенты пишут обе таблицы **push-ом** (офлайн, как было у EAV): `ledgerAuthz` owner
  permission + `masterdata.edit`; обработчики в `applyPushBatch`; `syncService.collectPending`
  и `errorRecovery`; миграция `0172_tools_eav_freeze.sql` сносит триггеры зеркала 0171.
- EAV-коды `tool` (name/tool_number/serial_number/description/tool_catalog_id/department_id/
  received_at/retired_at/retire_reason/properties) и `tool_property` (name/params) заморожены
  в `eavFreeze.ts`; старые клиенты отбиваются push-backstop'ом.
- `AdminPage.createLookupEntity` для `tool`/`tool_property` идёт через `tools.create`/
  `tools.properties.create`; отчёт `buildToolsInventoryReport` читает строгую реплику.
- Владелец подтвердил 30.12.2026: справочник `tool_property` остаётся отдельной малой строгой
  таблицей `directory_tool_properties`.
- Тесты: `eavFreeze.test.ts` расширен набором B5c-2.

## Следующий шаг

**B5d — четыре типа** (см. план §1.4): дыра `ui_screen` в `ledgerAuthz` закрыта PR #2654,
`category` — PR #2655, `position_ref` — PR #2656, `ui_screen` — PR #2657 (строгая `ui_screens`,
push клиента, editor по `section_id`, EAV заморожен). Остался `department` (самый большой:
отчёты, AI SQL, СИЗ, строгий FK `timesheets.department_id`) — следующий отдельный PR.
Read-only замер прода 31.12: живых `department` 23 (всего 38), атрибуты `name` 23 / `code` 9 /
`attachments` 2; ссылок `employee.department_id` 475, `tool.department_id` 2, `timesheets.department_id` 3,
`ppe_employee_cards.department_id` 154.
После B5d — B6 (вывод EAV из синка, 426 + cold rebuild отставшим).

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.3–1.4.
- Открытые PR: нет; #2644–#2652 уже в `main`.
- Прод: v3.176.0; миграции `0166`–`0172` на прод не накатывались.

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
- **`ui_screen` в `ledgerAuthz`** — закрыто PR #2654; `ui_screen` ещё предстоит перевести в
  строгую таблицу в B5d. `position_ref` — тоже fail-open.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.

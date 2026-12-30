# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5c-tool-instances` (B5c-1; основана на B5b-2 `ab7c9bd5`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги)** — PR #2644 (2a), #2645 (2b-1),
#2646 (2b-2a), #2647 (2b-2b), #2648 (2c), #2649 (B5b-1), #2650 (B5b-2) уже в `main`.
**B5c-1 — строгие зеркала инструмента и свойств** — PR #2651.

## Что сделано в этой сессии

- **B5c-1 — строгие зеркала `erp_tool_instances` и `directory_tool_properties`.** Миграция
  `0171_tools_strict_mirror.sql`: `erp_tool_instances` (id = `entities.id`, поля карточки:
  name/tool_number/serial_number/description/nomenclature_id/department_id/received_at/
  retired_at/retire_reason/properties_json; `nomenclature_id` → `erp_nomenclature`) и
  `directory_tool_properties` (id = `entities.id`, name/params). Бэкфилл EAV + триггеры
  `mirror_erp_tool_instance_*` и `mirror_directory_tool_property_*`. `photos` и вложения
  остаются в EAV.
- Pull-only синк: `SyncTableName.ErpToolInstances` / `DirectoryToolProperties`, DTO/реестр,
  `ledgerAuthz` (owner server, superadmin), `syncTableDomains`, публикатор словарей
  (`toToolInstanceInput`/`toToolPropertyInput`), карты pull/снапшота, сторож неопубликованных,
  реплики electron/android/client-core, `syncService`, `errorRecovery`.
- **Read-only замер прода 30.12.2026:** tool — 3 (2 живых), tool_property — 4, tool_catalog — 3,
  tool_movement — 1; 2 живых инструмента привязаны к номенклатуре («Шуруповерт», «Лопата»),
  в `directory_tools` 2 строки — id самих инструментов (легаси 0045).
- Тесты: `dictionaryPublisher.test.ts` расширен двумя таблицами.

## Следующий шаг

**B5c-2 — флип инструмента и свойств:** перевести читателей/писателей
`electron-app/src/main/services/toolsService.ts` на строгие реплики; для `tool_property`
завести серверную дверь + write-through в локальную реплику (как у складских справочников);
снести триггеры 0171 по имени; заморозить EAV-коды `tool` (name, tool_number, serial_number,
description, tool_catalog_id, department_id, received_at, retired_at, retire_reason, properties —
`photos`/`attachments` оставить) и `tool_property` (name, params) в `eavFreeze.ts`; push
старого клиента — backstop. После B5c — B5d (сначала закрыть дыру `ui_screen` в `ledgerAuthz`),
затем B6.

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.3.
- Открытые PR: #2651 (B5c-1); #2644–#2650 уже в `main`.
- Прод: v3.176.0; миграции `0166`–`0171` на прод не накатывались.

## Не забыть

- **`tool_property`:** справочник сохранён отдельной малой строгой таблицей
  `directory_tool_properties`; явного подтверждения владельца в этой сессии не было — вынести
  в отчёт.
- **EAV-коды `tool`/`tool_property`** пока не заморожены — это B5c-2.
- **6 «призрачных» строк `warehouse_ref`** в EAV на проде не удалялись — только выведены из
  клиентских путей и заморожены. Удаление/архивирование — отдельным решением владельца.
- **Generic `AdminPage`** для замороженных типов (service, nomenclature_group, unit,
  stock_write_off_reason, warehouse_ref) на сохранении получает `forbidden:frozen_eav_attr:*`
  — generic-редактор не переводился.
- **`warehouseService.ts:2155-2199`** вставляет directory-строки без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — проверить отдельно.
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.

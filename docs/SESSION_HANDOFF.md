# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B6.1a → B6.1c → B6.2–B6.5)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-31 (DeepSeek Harness, PC79)
**Branch:** `main`
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги)** — PR #2644–#2648, **B5b (складские
справочники)** — #2649–#2650, **B5c-1 (зеркала инструмента и свойств)** — #2651, **B5c-2** — #2652,
**дыра `ui_screen` в `ledgerAuthz`** — #2654, **B5d `category`** — #2655, **`position_ref`** — #2656,
**`ui_screen`** — #2657: всё в `main`.
**B5d — `department` (PR #2658):** строгая `directory_departments` (id = `entities.id`, `name`, `code`),
миграция `0176` с бэкфиллом EAV (без триггеров); pull-only синк; дверь `/departments`
(суперадмин — как прежнее EAV-правило department), публикатор словарей; клиентская реплика
`directoryDepartmentsReplica` и маршруты `admin:entities:*`/`employees:departments:list`; EAV-коды
`department.name/code` заморожены, `attachments` остаются в EAV и дочитываются в реплику.
Читатели переведены: отчёты (`loadSnapshot`), карточки сотрудника/СИЗ, заявки в снабжение,
инструмент, табели, AI `get_organization_structure`, импорт ЗУП, скрипты импорта CSV и слияния цехов.
**B6 — план** (PR #2659): [`plans/b6-eav-sync-cutover-2026-12.md`](plans/b6-eav-sync-cutover-2026-12.md) +
[`plans/b6-eav-readers-appendix-2026-12.md`](plans/b6-eav-readers-appendix-2026-12.md); владелец
подтвердил дефолты (§6: новая `employees`, типы со строгой целью добить, легаси без читателей —
v3-only, вложения в строгие колонки, серверу архив разрешён).
**B6.1a — строгая `employees`:** таблица HR-карточки (id = `entities.id`), миграция `0177` с бэкфиллом
и триггерами EAV→employees, pull-only синк, публикатор, клиентская реплика. EAV `employee` пока
источник правды; читатели/писатели — B6.1b/c.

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

**B6.1b-1 (PR #2661) — клиентские читатели HR-карточки:** `employeeService.listEmployeesSummary`
и `employees:get` читают `employees` через `employeeReplica`; локальные EAV-записи сотрудника
зеркалятся в `employees` (`entityService` → `mirrorEmployeeReplicaFromEav`), пока строгая реплика
пуста — переходный фолбэк на EAV.
**B6.1b-2 (в текущем PR) — reports snapshot:** `loadSnapshot` заменяет EAV-сотрудников строгой
`employees` (legacy-атрибуты сохраняются, login — из `users`).
**B6.1b-3 — остальные читатели:** серверные `employeeAuthService`/dedupe/merge,
`sectionGate`/membership (после 426), AdminPage/глобальный поиск, импорт ЗУП/CSV — читать
ФИО/HR-поля из `employees`, auth/настройки из `users`/`user_settings`, доступы из
`user_section_access`.
**B6.1c — перевести писателей и заморозить EAV `employee`:** клиентские `employees:setAttr`/
`employees:card:save` и серверные двери — push `employees` (ownership/permission как у EAV
`employee`), снять триггеры зеркала 0177, заморозить HR-коды в `eavFreeze`, затем B6.2–B6.5.
B5d закрыт (#2658) — новых читателей EAV `department` не заводить.

## Контекст

- План B5: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.4, §2.
- План B6: [`plans/b6-eav-sync-cutover-2026-12.md`](plans/b6-eav-sync-cutover-2026-12.md).
- Открытые PR: нет; #2654–#2660 в `main`.
- Прод: v3.176.0; миграции `0166`–`0177` на прод не накатывались.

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
- **`employees` (B6.1a):** auth/настройки — в `users`/`user_credentials`/`user_section_access`/
  `user_settings`; `employees` — только HR-поля, пока pull-only; push и заморозка — B6.1c.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.

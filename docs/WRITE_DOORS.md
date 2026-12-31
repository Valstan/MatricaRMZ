# Двери записи и права — таблица к мандату D-096 (идея #015)

> Отвечает на вопрос «через какую дверь можно записать строку X и кто это проверяет». Заведена 21.09.2026; полная версия — к **16.10** (календарь `PENDING_FOLLOWUPS`). Правило проекта: все серверные записи в sync-таблицы идут через `writeSyncChanges` (`AGENTS.md` §Project overview); эта таблица проверяет, где правило держится гейтом, а где — привычкой.

## Покрытие (честно: N из M)

| Дверь | Всего | Разобрано | Статус |
|---|---|---|---|
| **Ledger push** (`POST /ledger/tx/submit` → `applyLedgerTxs` → `partitionLedgerInputsByAuthz` → `writeSyncChanges`) | 55 таблиц в карте владения | **32** | ✅ механизм `SYNC_TABLE_OWNERSHIP` + два сторожа; ⏳ таблица ниже — снимок: добавлена ПП, не разобраны ещё 23 (СИЗ, рекламации, дети/организация, номера РМЗ) |
| **`/changes/:id/apply`** (та же цепочка через `applyLedgerTxs`) | 1 | 1 | ✅ тот же гейт (`changesApplyAuthz.test.ts`) |
| **REST-ручки записи** (`router.post/put/patch/delete` в `backend-api/src/routes/`) | 171 обработчик в 33 файлах (снимок 21.09) | **5** (ПП) | ⏳ к 16.10; ПП разобран ниже |
| **Скрипты-импортёры / обслуживание** (`backend-api/src/scripts/`) | 94 файла; 18 пишут через `writeSyncChanges`, 14 — прямым `db.insert/update/delete` | **0** | ⏳ к 16.10; прямые записи в sync-таблицы — кандидаты на M6/M15 |
| **Фоновые задачи** (сервисы с `setInterval`/расписанием) | 10 | **0** | ⏳ к 16.10 |

Не смотрели и почему: три нижних строки — отдельный проход по каждому обработчику с вопросом «какой actor, какой гейт, идёт ли через `writeSyncChanges`»; за один день 21.09 закрыт механизм ledger-двери, потому что именно она принимает строки от всего парка без участия человека.

## Ledger push — 30 таблиц контракта

Источник правды — `shared/src/domain/ledgerAuthz.ts` (`SYNC_TABLE_OWNERSHIP`, `TABLE_REQUIREMENT`, `ENTITY_TYPE_REQUIREMENT`, `OPERATION_TYPE_REQUIREMENT`). Таблица ниже — снимок 21.09; расхождение снимка с кодом ловят сторожа `syncTableOwnership.guard.test.ts` (shared: карта ↔ requirement ↔ backstop; backend: карта ↔ проверки в `applyPushBatch`).

Порядок гейтов на пути одной строки: `ensureSyncTable` (имя вне 30 → отказ всего батча) → backstop server-managed (любая роль, включая суперадмина) → backstop `ui_screen`/`ui_screens` (editor раздела по `section_id` для всех ролей, кроме суперадмина) → backstop строки этапа работ → backstop строки единого списка этапов (шаг 8/4: `work_sheets.edit` ИЛИ `operations.edit`) → backstop защищённых атрибутов → advisory-резерв двигателя → закрытые наряды → editor-уровень раздела → **обход для не-операторских ролей** → requirement по типу/таблице для операторов → подпись в журнал → построчные проверки в `applyPushBatch`.

| Таблица | Владение | Кто проверяет | Что клиент может |
|---|---|---|---|
| `entity_types` | schema | requirement `open` | регистрировать типы (ensureAttributeDefs) |
| `attribute_defs` | schema | `open` + backstop по коду (`system_role`, `login`, …) | регистрировать атрибуты; защищённые коды режутся |
| `entities` | type (entity_type) | `ENTITY_TYPE_REQUIREMENT` для операторов; резерв, разделы; для `ui_screen` — editor раздела по `section_id` (все роли, кроме суперадмина) | по праву типа |
| `attribute_values` | type (entity_type) | то же + backstop защищённых кодов, `section_access` — суперадмин; `ui_screen` — editor раздела по `section_id` | по праву типа |
| `operations` | type (operation_type) | `OPERATION_TYPE_REQUIREMENT`, строка этапа работ — `work_sheets.edit` для всех ролей, строка единого списка этапов — `work_sheets.edit` ИЛИ `operations.edit` для всех ролей, закрытые наряды — владелец | по праву типа |
| `audit_log` | **append_only** (с 21.09) | `applyPushBatch`: актор из сессии, `deleted_at` не принимается, существующая строка не перезаписывается | только добавить запись |
| `chat_messages` | row `sender_user_id` | `sync_policy_denied: chat_message_sender` | свои сообщения |
| `chat_reads` | row `user_id` | `sync_policy_denied: chat_room_member` | свои отметки |
| `chat_rooms` | row `owner_user_id` | `sync_policy_denied: chat_room_owner` | свои комнаты |
| `user_presence` | **session** | сервер штампует heartbeat сам; payload клиента не читается | ничего (строка подтверждается) |
| `notes` | row `owner_user_id` | `sync_policy_denied: note_owner` | свои заметки |
| `note_shares` | row `recipient_user_id` | `sync_policy_denied: note_share` | свои шаринги |
| `card_drafts` | row `owner_user_id` | `sync_policy_denied: card_draft_owner` | свои черновики |
| `ai_chat_requests` | row `user_id` | `applyAiChatPushPolicy` (владелец + rate-limit) | свои запросы |
| `erp_nomenclature` | permission | `parts.edit` | по праву |
| `erp_engine_assembly_bom` / `_lines` / `_brand_links` | permission | `masterdata.edit` | по праву |
| `erp_engine_instances` | permission | `engines.edit` | по праву |
| `erp_engine_inventory_lines` | permission | `operations.edit` | по праву |
| `erp_reg_stock_balance` | **server** (с 21.09) | backstop server-managed | ничего |
| `erp_reg_stock_movements` | **server** (с 21.09) | backstop server-managed | ничего |
| `warehouse_locations` | server | backstop server-managed | ничего |
| `erp_counterparties` | server | backstop server-managed | ничего |
| `erp_contracts` | server | backstop server-managed | ничего |
| `directory_engine_brands` | server | backstop server-managed | ничего |
| `directory_services` | server | backstop server-managed + дверь `POST /services` (`services.edit`) | ничего push'ем; запись карточки — только серверной дверью; EAV-коды `service` заморожены, триггеры зеркала сняты (B5a-2 2c) |
| `directory_nomenclature_groups` | server | backstop server-managed + дверь `POST /warehouse/nomenclature-groups` (`erp.dictionary.edit`) | ничего push'ем; запись — дверью; EAV `nomenclature_group` заморожен, зеркало снято (B5b-2) |
| `directory_units` | server | backstop server-managed + дверь `POST /warehouse/units` (`erp.dictionary.edit`) | ничего push'ем; запись — дверью; EAV `unit` заморожен, зеркало снято (B5b-2) |
| `directory_stock_write_off_reasons` | server | backstop server-managed + дверь `POST /warehouse/stock-write-off-reasons` (`erp.dictionary.edit`) | ничего push'ем; запись — дверью; EAV `stock_write_off_reason` заморожен, зеркало снято (B5b-2) |
| `erp_tool_instances` | permission | `masterdata.edit` | по праву (офлайн-push, как было у EAV); EAV `tool` заморожен, триггеры 0171 сняты (B5c-2) |
| `directory_tool_properties` | permission | `masterdata.edit` | по праву (офлайн-push); EAV `tool_property` заморожен, триггеры 0171 сняты (B5c-2) |
| `directory_categories` | server | backstop server-managed + дверь `POST /categories` / `/categories/:id/patch` / `/categories/:id/delete` (`masterdata.edit`) | ничего push'ем; запись только дверью; EAV `category` заморожен (B5d) |
| `directory_positions` | server | backstop server-managed + дверь `POST /positions` (создание: `masterdata.edit` ИЛИ `employees.create`/`employees.position.edit`), `/positions/:id/patch` и `/positions/:id/delete` (`masterdata.edit`) | ничего push'ем; запись только дверью; EAV `position_ref` заморожен (B5d) |
| `directory_departments` | server | backstop server-managed + дверь `POST /departments` / `:id/patch` / `:id/delete` (суперадмин) | ничего push'ем; запись только дверью; EAV `department.name/code` заморожены, `attachments` остаются EAV (B5d) |
| `employees` | server (B6.1a) | backstop server-managed + триггеры EAV `employee` → `employees` + публикатор словарей | ничего push'ем на первом шаге; EAV пока источник правды; флип писателей — B6.1c |
| `ui_screens` | row `section_id` | editor раздела по `section_id` в `ledgerAuthzGuard` (все роли, кроме суперадмина) + повторно `sync_policy_denied: ui_screen_section` в `applyPushBatch` | push клиента (офлайн-конструктор); EAV `ui_screen` заморожен (B5d) |
| `users` | server | backstop server-managed | ничего |
| `user_section_access` | server | backstop server-managed | ничего |
| `erp_contract_payment_slots` | permission | `contracts.edit` | по праву (бухгалтерия и планшет в цеху, офлайн) |
| `erp_contract_payments` | permission | `contracts.edit` | по праву |
| `erp_engine_cards` | permission | `engines.edit` | по праву (цех с планшета, офлайн); гейты дублей — pre-sign партицией, не правом |
| `erp_production_programs` / `erp_production_program_rows` | **server** (с 20.11) | backstop server-managed; вторая линия — requirement `superadmin` | ничего: крафт плана с клиента в журнал не уходит |

## ПП: серверная дверь записи (промты КАРМАНА #54 + #55, решение владельца 21.11.2026)

План производства **читает всяк, кто работает в программе** (`production_program.view` — в базе оператора), а **вести его могут только трое**, названные владельцем поимённо. Право на ведение — `production_program.edit`: **ни одна роль его не даёт** (в том числе `admin` и легаси `user` — кламп в `defaultPermissionsForRole`), выдаётся персональным override'ом (`user_permissions.allowed = true`), скриптом `perm:grant-pp-trio`. Плитка ПП в меню привязана к **собственному разделу** `production_program` (уточнение владельца 21.11: «ПП для всех» ≠ «двигатели и номенклатура для всех»); каналы ПП на клиенте закрыты этим же разделом (IPC-гейт `productionProgram:` → `production_program`).

| Дверь | Что делает | Кто проверяет | Кто может |
|---|---|---|---|
| `POST /production-program` | создать план | `requirePermission(ProductionProgramEdit)` | трое редакторов |
| `PATCH /production-program/:id` | правка шапки плана | то же | трое |
| `PUT /production-program/:id/rows` | полная замена набора строк | то же | трое |
| `PATCH /production-program/:id/rows/:rowId/operator-note` | отметка оператора на строке | то же | трое |
| `DELETE /production-program/:id` | удалить план | то же | трое |
| `GET /production-program`, `GET /production-program/:id` | чтение | `requirePermission(ProductionProgramView)` | все, кто работает в программе |

**Проверок прав внутри `productionProgramService.ts` нет** — вся авторизация живёт в роуте, это и есть единственная точка отказа: ослабление `requirePermission` снимает защиту целиком.

## Что в ledger-двери ещё открыто

1. **Обход для не-операторских ролей** (`ledgerAuthzGuard.ts`, ветка `if (!operatorScoped)`): admin / легаси `user` / pending / employee проходят мимо requirement'ов по типу. Все backstop'ы стоят выше неё именно поэтому. Снятие обхода — вместе с B6 и прогретой офлайн-очередью парка (легаси-строки).
2. **Неизвестный тип сущности падает open** (`ENTITY_TYPE_REQUIREMENT[code] ?? open`). Таблицы с 21.09 закрыты (`?? superadmin`), типы — нет: тот же переворот, что п.1.
3. **Семь построчных проверок стоят после подписи в журнал** (класс M34): строка, отвергнутая `sync_policy_denied`, уже в `ledger_tx_index`. Их место — в `partitionLedgerInputsByAuthz`, до подписи; это отдельный шаг, потому что проверки читают существующие строки внутри транзакции применения.

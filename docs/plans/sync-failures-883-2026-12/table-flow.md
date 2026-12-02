# Таблицы синхронизации: что идёт, в какую сторону, что не идёт

**Источник истины — карта владения `SYNC_TABLE_OWNERSHIP`**
(`shared/src/domain/ledgerAuthz.ts:71`): она покрывает РОВНО все таблицы
контракта (`Record<SyncTableName, …>` + сторож `syncTableOwnership.guard.test.ts`).
Ниже — сверка этой карты с фактическими обработчиками: push (сервер), pull (клиент),
реестр полей (что сервер публикует) и реплика клиента.

**Снято:** 03.12.2026, стенд `matricarmz_dev_lane1` (backend 3002).

## Сводка

| Направление | Таблиц |
|---|---:|
| сервер → клиент | 37 |
| обе стороны | 18 |
| **Всего в контракте** | **55** |

Неучтённых таблиц (без владения, без потока): **0**.

## Полный список

| Таблица | Владелец | Направление | Клиент шлёт | Сервер принимает | Pull-case | Поля реестра | Почему так |
|---|---|---|---|---|---|---:|---|
| `ai_chat_requests` | row | обе стороны | да | да | нет | 17 | клиент пишет push, сервер отдаёт pull |
| `attribute_defs` | schema | обе стороны | да | да | нет | 13 | то же; защищённые коды режет backstop по коду атрибута |
| `attribute_values` | type | обе стороны | да | да | нет | 9 | клиент пишет push, сервер отдаёт pull |
| `audit_log` | append_only | обе стороны | да | да | нет | 11 | журнал действий: сервер штампует актора, существующую строку не перезаписывает |
| `card_drafts` | row | обе стороны | да | да | нет | 13 | клиент пишет push, сервер отдаёт pull |
| `chat_messages` | row | обе стороны | да | да | нет | 13 | клиент пишет push, сервер отдаёт pull |
| `chat_reads` | row | обе стороны | да | да | нет | 9 | клиент пишет push, сервер отдаёт pull |
| `chat_rooms` | row | обе стороны | да | да | нет | 9 | клиент пишет push, сервер отдаёт pull |
| `directory_engine_brands` | server | сервер → клиент | нет | да | нет | 10 | триггеры mirror_engine_brand_* + публикатор словарей |
| `entities` | type | обе стороны | да | да | нет | 7 | клиент пишет push, сервер отдаёт pull |
| `entity_types` | schema | обе стороны | да | да | нет | 8 | клиент регистрирует типы при первом открытии раздела (ensureAttributeDefs) |
| `erp_contract_payment_slots` | permission | обе стороны | да | да | нет | 11 | клиент пишет push, сервер отдаёт pull |
| `erp_contract_payments` | permission | обе стороны | да | да | нет | 12 | клиент пишет push, сервер отдаёт pull |
| `erp_contracts` | server | сервер → клиент | нет | да | нет | 20 | триггер rebuild_erp_contract + публикатор словарей |
| `erp_counterparties` | server | сервер → клиент | нет | да | нет | 14 | триггер rebuild_erp_counterparty + публикатор словарей |
| `erp_employee_cards` | server | сервер → клиент | нет | да | нет | 10 | ppeImportService + публикатор зеркала |
| `erp_employee_children` | server | сервер → клиент | нет | да | нет | 12 | childrenService + публикатор зеркала |
| `erp_engine_assembly_bom` | permission | сервер → клиент | нет | нет | нет | 14 | BOM ведёт REST-дверь, клиент его только читает |
| `erp_engine_assembly_bom_brand_links` | permission | сервер → клиент | нет | нет | нет | 10 | связи BOM↔марки ведёт REST-дверь, клиент их только читает |
| `erp_engine_assembly_bom_lines` | permission | сервер → клиент | нет | нет | нет | 17 | строки BOM ведёт REST-дверь, клиент их только читает |
| `erp_engine_cards` | permission | обе стороны | да | да | нет | 64 | клиент пишет push, сервер отдаёт pull |
| `erp_engine_instances` | permission | сервер → клиент | нет | нет | нет | 11 | экземпляры двигателей ведёт REST-дверь склада, клиент их только читает |
| `erp_engine_inventory_lines` | permission | обе стороны | да | да | нет | 33 | клиент пишет push, сервер отдаёт pull |
| `erp_engine_numbers` | server | сервер → клиент | нет | да | нет | 13 | reconcileEngineNumbers + публикатор зеркала |
| `erp_engine_reclamations` | server | сервер → клиент | нет | да | нет | 20 | engineReclamationService + публикатор зеркала |
| `erp_gift_records` | server | сервер → клиент | нет | да | нет | 15 | organizationService + публикатор зеркала |
| `erp_nomenclature` | permission | сервер → клиент | нет | нет | нет | 24 | номенклатуру ведёт REST-дверь склада, клиент её только читает |
| `erp_org_events` | server | сервер → клиент | нет | да | нет | 11 | organizationService + публикатор зеркала |
| `erp_production_program_rows` | server | сервер → клиент | нет | да | нет | 19 | productionProgramService + публикатор зеркала |
| `erp_production_programs` | server | сервер → клиент | нет | да | нет | 14 | productionProgramService + публикатор зеркала |
| `erp_reg_stock_balance` | server | сервер → клиент | нет | нет | нет | 7 | регистр считает сервер по проведённым документам |
| `erp_reg_stock_movements` | server | сервер → клиент | нет | нет | нет | 15 | регистр считает сервер по проведённым документам |
| `note_shares` | row | обе стороны | да | да | нет | 10 | клиент пишет push, сервер отдаёт pull |
| `notes` | row | обе стороны | да | да | нет | 13 | клиент пишет push, сервер отдаёт pull |
| `operations` | type | обе стороны | да | да | нет | 13 | клиент пишет push, сервер отдаёт pull |
| `ppe_absences` | server | сервер → клиент | нет | да | нет | 10 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_card_norms` | server | сервер → клиент | нет | да | нет | 9 | ppeService + публикатор зеркала |
| `ppe_collective_lines` | server | сервер → клиент | нет | да | нет | 10 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_collectives` | server | сервер → клиент | нет | да | нет | 10 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_employee_cards` | server | сервер → клиент | нет | да | нет | 31 | ppeOrderNormsService + публикатор зеркала |
| `ppe_group_members` | server | сервер → клиент | нет | да | нет | 8 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_group_norms` | server | сервер → клиент | нет | да | нет | 8 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_groups` | server | сервер → клиент | нет | да | нет | 7 | ppeService + публикатор зеркала (фаза 2) |
| `ppe_issue_cards` | server | сервер → клиент | нет | да | нет | 10 | ppeService + публикатор зеркала |
| `ppe_issue_entries` | server | сервер → клиент | нет | да | нет | 14 | ppeService + публикатор зеркала |
| `ppe_norm_line_specs` | server | сервер → клиент | нет | да | нет | 20 | ppeOrderNormsService + публикатор зеркала |
| `ppe_norm_lines` | server | сервер → клиент | нет | да | нет | 13 | ppeService + публикатор зеркала |
| `ppe_norm_sets` | server | сервер → клиент | нет | да | нет | 18 | ppeService + публикатор зеркала |
| `ppe_occupation_ref` | server | сервер → клиент | нет | да | нет | 13 | ppeOrderNormsService + публикатор зеркала |
| `ppe_print_templates` | server | сервер → клиент | нет | да | нет | 13 | ppeOrderNormsService + публикатор зеркала |
| `signature_defaults` | server | сервер → клиент | нет | да | нет | 8 | signatureDefaultsService + публикатор зеркала |
| `user_presence` | session | обе стороны | да | да | нет | 8 | heartbeat пишется сервером из сессии пуша; клиентский payload не читается |
| `user_section_access` | server | сервер → клиент | нет | да | нет | 9 | setEmployeeSectionAccess + публикатор зеркала (B3/R3) |
| `users` | server | сервер → клиент | нет | да | нет | 11 | setEmployeeAuth + публикатор зеркала (B3/R3) |
| `warehouse_locations` | server | сервер → клиент | нет | да | нет | 13 | warehouseLocationsService + публикатор зеркала |

## Таблицы без клиентского push — намеренно

У этих таблиц клиентского пуша не существует: их строки кладут серверные REST-двери
прямо в PG, клиент только читает. Список заморожен сторожем
`backend-api/src/services/sync/syncTableAppliers.guard.test.ts` (`NO_PUSH_APPLIER`) —
новая таблица обязана прийти либо с обработчиком, либо со строкой и причиной.

- `erp_nomenclature` — номенклатуру ведёт REST-дверь склада, клиент её только читает
- `erp_engine_assembly_bom` — BOM ведёт REST-дверь, клиент его только читает
- `erp_engine_assembly_bom_lines` — строки BOM ведёт REST-дверь, клиент их только читает
- `erp_engine_assembly_bom_brand_links` — связи BOM↔марки ведёт REST-дверь, клиент их только читает
- `erp_engine_instances` — экземпляры двигателей ведёт REST-дверь склада, клиент их только читает
- `erp_reg_stock_balance` — регистр остатков считает сервер по проведённым документам
- `erp_reg_stock_movements` — регистр движений считает сервер по проведённым документам

## Проверка схем (все таблицы, а не одна)

Сверены **все 55 таблиц контракта**:

1. серверный снимок схемы (`GET /diagnostics/sync-schema`) против клиентской реплики — по колонкам;
2. контракт ↔ реестр (`shared/src/sync/registry.ts`) — публикуемые поля есть в реплике;
3. **холодная БД клиента**, поднятая с нуля настоящим мигратором drizzle +
   `ensureClientSchemaParity`, против контракта.

**Результат: расхождений нет.** Каждая таблица контракта создаётся на холодной БД,
каждая публикуемая колонка на месте. Безусловный путь паритета добавляет 24 объекта
(38 → 62 таблицы) — ради этого он и сделан безусловным, до синка и до авторизации.

Колонки, что есть в серверном снимке, но нет в реплике клиента
(`erp_engine_instances.contract_section_number`, `erp_nomenclature.component_type_id`),
— **не расхождение**: их нет в реестре синхронизации, сервер их не публикует.

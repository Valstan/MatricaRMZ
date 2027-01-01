# Разведчик — отчётный снапшот (`loadSnapshot`) и его EAV-зависимости

> Факты на 01.01.2027, только чтение. Пути — от корня репозитория.

## 1. Точка входа

`loadSnapshot(db)` — `electron-app/src/main/services/reports/context.ts:204-313`.
Форма результата `Snapshot` — `context.ts:45-55`: `entityTypeIdByCode`, `entitiesById`, `attrsByEntity`, `rmzByEngineId`.

Восемь параллельных чтений (`context.ts:205-242`):

| Источник | Строка | Роль |
|---|---|---|
| `entity_types` (EAV) | `:206` | код типа → id |
| `entities` (EAV) | `:207` | id → typeId |
| `attribute_defs` (EAV) | `:208` | id дефа → код |
| `attribute_values` (EAV) | `:209` | `attrsByEntity[entityId][code] = JSON.parse(value_json)` (`:249-259`) |
| `erp_engine_numbers` | `:212-216` | сквозной № РМЗ, `.catch(() => [])` |
| `directory_departments` (строгая) | `:218-227` | оверлей `department` (B5d), `.catch(() => null)` |
| `employees` (строгая) | `:230-234` | оверлей `employee` (B6.1b-2), `.catch(() => null)` |
| `users` | `:236-241` | `login` сотрудникам |

Уже переведённые типы накладываются **поверх** EAV-остатков с сохранением легаси-атрибутов:
`department` — `context.ts:260-279`, `employee` — `context.ts:280-306`.
Хелперы: `getIdsByType` `:315-323`, `getIdsByTypeCodes` `:325-331`.

## 2. Какие EAV-типы реально читаются через снапшот

`engine`, `contract`, `engine_brand`, `part_engine_brand`, `part`, `product`, `counterparty`+`customer`,
`employee`, `department`; точечно `service` (только `part_ids`).

- Опции фильтров: `reports/options.ts:200` (engine), `:252` (contract), `:295` (engine_brand),
  `:306` (part_engine_brand), `:324` (part), `:370` (counterparty/customer), `:581` (employee), `:582` (department).
- Пресеты: `presets/engines.ts:78,227,402,732,971`; `presets/contracts.ts:72,160,245`;
  `presets/catalogs.ts:47,171,251,330,378,414,535`; `presets/workOrders.ts:213,304,618,807`;
  `presets/workSheets.ts:99`; `presets/warehouse.ts:408,731,947`; `presets/ppe.ts:77,432`;
  `presets/payments.ts:107,243`; `presets/engineFlowByCounterparty.ts:135`;
  `presets/assemblyForecast.ts:469`; `presets/assembly.ts:108,168,232,323`;
  `presets/children.ts:34`; `presets/partLots.ts:86`.
- Вне отчётов: `services/ppeJournalService.ts:49,93,142`, `services/ppeIssueCoverageService.ts:51,115,177-182,407`.

## 3. Какие EAV-коды читаются (по типам)

- `engine`: `engine_number`, `engine_internal_number(+_year)`, `engine_brand_id`, `engine_brand`, `contract_id`,
  `contract_section_number`, `customer_id`, `counterparty_id` (фолбэк `context.ts:410`), `arrival_date`,
  `acceptance_at`, `engine_phase`, `defect_date` (`engineService.ts:846-851`), 8 флагов `status_*` и их даты
  (`shared/src/domain/contract.ts:112-121`), `scrap_reason`.
- `contract`: `contract_sections` (`parseContractSections`), `number`/`contract_number`/`name`, `internal_number`,
  `goz_igk`/`igk`, `separate_account`/`separate_account_number`, `date`, `due_date`, `customer_id`, `status`,
  `engine_count_total`, `contract_amount_rub`.
- `employee`: ФИО, `role`, `position`, `employment_status`, даты, `personnel_number`, `workshop_id`,
  `department_id`, `department` (текст), `login`, размеры СИЗ (`shared/src/domain/ppe.ts:541`).
- `department`: `name`, `code`, `short_name`, `description`.
- `engine_brand`: `name`, `code`, `short_name`, `display_name`.
- `part`: `name`, `article`, `supplier_id`, `shop`, `engine_brand`, `engine_brand_ids`, `engine_brand_qty_map`,
  `assembly_unit_number`, `unit`, `price`, `part_ids` (`catalogs.ts:332-343,445-466`; `options.ts:324-341`; `warehouse.ts:957`).
- `part_engine_brand`: `part_id`, `engine_brand_id`, `quantity`, `assembly_unit_number` (`options.ts:306-321`; `catalogs.ts:420-438`).
- `product`: `name`, `article`, `unit`, `price` (`catalogs.ts:381-388`).
- `counterparty`/`customer`: `name`/`display_name` (`reports/format.ts:281-287`), `inn`, `kpp`, `address`, `email`,
  `phone`, `contact_person` (`options.ts:373-388`).
- `service`: только `part_ids` (`catalogs.ts:342-343`).

## 4. Покрытие строгими таблицами

| EAV-тип | Строгая таблица/реплика | Колонки под читаемые коды | Не покрыто |
|---|---|---|---|
| `employee` | `employees` (`electron-app/src/main/database/schema.ts:1104-1143`) | HR-поля (`employeeReplica.ts:162-188`) + `login` из `users` (`context.ts:289-303`) | `position`, `department` текстом (`options.ts:86,88`) |
| `department` | `directory_departments` (`schema.ts:1540-1549`) | `name`, `code` (`context.ts:273-277`) | `short_name`, `description` (`options.ts:146-153`) |
| `engine` | `erp_engine_cards` (`schema.ts:425-505`) | 62 кода `CODE_TO_COL` (`engineCardsReplica.ts:22-88`) | `engine_phase`, `defect_date`, `acceptance_at`, `counterparty_id` |
| `contract` | `erp_contracts` (`schema.ts:359-383`) | `number`, `internal_number`, `goz_*`, `signed_at`, `due_at`, `customer_id`, `comment`, `sections_json`, `execution_parts_json`, `payments_json` | `status`, `engine_count_total`, `contract_amount_rub`, алиасы `igk`/`separate_account`/`contract_number` |
| `counterparty`/`customer` | `erp_counterparties` (`schema.ts:339-357`) | `name`, `short_name`, `inn`, `kpp`, `address`, `email`, `phone`, `engine_kind` | `contact_person` (`options.ts:377,388`) |
| `engine_brand` | `directory_engine_brands` (`schema.ts:1448-1459`) | `name` | `short_name`, `code`, `display_name` (`options.ts:131-138`) |
| `service` | `directory_services` (`schema.ts:1463-1479`) | `name`, `description`, `unit`, `price`, `engine_brand_ids_json` | `part_ids` |
| `part` | клиентской реплики нет; детали — `erp_nomenclature` + `directory_parts` | у `erp_nomenclature` колонок детали нет | все читаемые коды |
| `part_engine_brand` | клиентской реплики нет; серверный `erp_nomenclature_engine_brand` в синк не входит | — | все атрибуты |
| `product` | подходящей клиентской таблицы нет (`erp_product_cards` — карточки изделий, не каталог) | — | `name`, `article`, `unit`, `price` |

`erp_engine_cards` / `erp_contracts` / `erp_counterparties` / `erp_product_cards` / `directory_engine_brands`
в синк-контракт входят, но `loadSnapshot` их **не читает** (кроме `employees` и `directory_departments`).

## 5. Блокеры (нет строгого аналога)

1. Фундамент снапшота: `entityTypeIdByCode`/`entitiesById` строятся из `entity_types`/`entities`
   (`context.ts:206-207,243-248`); строгие ветки `department`/`employee` сами требуют `entityTypeIdByCode`
   (`context.ts:260,280`).
2. `engine`: `engine_phase`, `defect_date`, `acceptance_at`, `counterparty_id`.
3. `contract`: `status`, `engine_count_total`, `contract_amount_rub`, легаси-алиасы.
4. `engine_brand`: `short_name`, `code`, `display_name`.
5. `counterparty`: `contact_person`.
6. `part` — вся читаемая карточка детали.
7. `part_engine_brand` — все атрибуты.
8. `product` — `name/article/unit/price`.
9. `service.part_ids` — осознанно в EAV.
10. `employee`: `position`, `department` текстом.

## 6. Прямые EAV-читатели вне снапшота

- `reports/presets/warehouse.ts:94-97` — `buildPartsDemandReport` (пресет `parts_demand`): `attribute_defs` +
  `attribute_values` по кодам `contract_id`/`engine_brand_id`/`engine_brand`/`name`/`number`/`contract_number` (`:100-152`).
- `reportService.ts:218-225` — `buildDefectSupplyReport` (IPC `reports:defectSupplyPreview`/`…Pdf`,
  `ipc/register/reports.ts:780-790`, `:410-454`).
- `reportService.ts:551-568` — `buildPeriodStagesCsvByLink` (IPC `reports:periodStagesByLinkCsv`,
  `ipc/register/reports.ts:774-778`).

## 7. Образец уже сделанного перехода (B6.1b-2, `employees`)

- Строгая реплика читается с защитным `.catch(() => null)` (`context.ts:230-234`).
- Ветка подмены срабатывает, только если таблица есть **и непуста** (`context.ts:281`): EAV-сущности типа
  вырезаются с сохранением атрибутов в `legacyEmployeeAttrs` (`:282-288`); по каждой живой строке `employees`
  собирается `attrs = {...legacy, ...employeeAttributesFromRow(row)}` (`:298-301`), `login` — из `users` (`:289-293,302-303`).
- Маппинг кодов: `employeeReplica.ts:162-188`; оверлей обратно и список `EMPLOYEE_HR_CODES` — `:190-215`.
- Тест образца: `electron-app/src/main/services/reports/employeesSnapshot.test.ts:40-43`.
- Второй образец — `department` (B5d): `context.ts:260-279`.
- Родственные образцы слияния strict/EAV: `engineCardsReplica.ts:222-246` (побеждает более свежий `updatedAt`),
  `contractPaymentsReplica.ts:18-27` (EAV новее — читаем EAV).

## 8. Не проверено

- Существование серверных триггеров-зёрен `erp_engine_cards`/`erp_contracts`/`erp_counterparties` для всех
  перечисленных колонок — не проверялось.
- Целевая строгая таблица для `product` в плане не названа; `erp_nomenclature_engine_brand` есть только на
  сервере (миграция `0036`) и в синк-контракт не входит.

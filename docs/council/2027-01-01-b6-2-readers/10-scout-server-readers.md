# Разведчик — серверные читатели EAV: AI, аудит, deleted-readers, прочие

> Факты на 01.01.2027, только чтение. Пути — от корня репозитория.
> Замороженные пары (тип, атрибут) — `shared/src/domain/eavFreeze.ts:16-127` (engine, contract, customer,
> service, nomenclature_group, unit, stock_write_off_reason, warehouse_ref, tool, tool_property, category,
> position_ref, department, ui_screen). `employee` в заморозке **нет** (до B6.1c).
> `engine_phase` и `engine_reservation` в заморозку не входят (`shared/src/domain/engineReservation.ts:19`,
> `shared/src/domain/humanLabels.ts:120`).

## 1. AI-контур

| Что читает | Файл:строка | Строгий аналог |
|---|---|---|
| tool `get_engine_details`: `entities`+`entity_types` для `engine`/`engine_instance` и **все** `attribute_values`+`attribute_defs` | `backend-api/src/services/ai/llmTools.ts:243-263` (tool `:977-990`) | частично: `erp_engine_cards` покрывает замороженные коды (`backend-api/src/database/schema.ts:953-1063`), произвольные атрибуты и вложения — нет |
| tool `find_entity`: поиск по `attribute_values` всех типов на `SEARCHABLE_IDENTIFIER_CODES` | `llmTools.ts:301-362` (tool `:992-1011`) | нет единого аналога; по типам — строгие таблицы |
| `getReclamations`: EAV-атрибуты двигателя `engine_number`, `engine_internal_number`, `engine_brand`, `engine_brand_id`, `contract_id`, `customer_id` (`:397-402`); имя заказчика из EAV как фолбэк после `erp_counterparties` (`:433-438`); строгие `erp_counterparties` (`:423-425`), `erp_contracts` (`:454-456`), `erp_engine_reclamations` (`:465-469`) | `llmTools.ts:370-492` (tool `:1013-1031`) | частично |
| tool `get_employees_list`: сущности `employee` и **все** их `attribute_values` | `llmTools.ts:494-529` (tool `:1033-1048`) | частично: `employees` (`schema.ts:1160-1200`) покрывает HR-поля; auth/custom/attachments — вне строгой |
| `loadEmployeeStructureAttrs` (`get_organization_structure`): сначала строгая `employees`, затем EAV-фолбэк | `llmTools.ts:536-620` (tool `:1050-1065`) | да: `employees` |
| `buildAllowedTablesFromPerms` + `execute_safe_sql`: разрешает прямые SELECT по четырём EAV-таблицам и выполняет их | `llmTools.ts:713-799` (tool `:1119-1152`; описание модели `:1141` — «двигатели/детали/сотрудники — EAV») | нет (generic SQL) |
| AI-аналитика: `buildAccessPolicy` разрешает EAV-таблицы; эвристики количества `engine`/`employee` через `entities`+`entity_types`; `proposeSql` — произвольный SELECT | `backend-api/src/services/ai/analyticsService.ts:62-87,154-171,177-219` | нет (generic SQL); счётчики — да |
| `reportSuggestService` — EAV-таблиц не читает | `services/ai/reportSuggestService.ts:105-112` | — |
| `minimaxWorker` — прямых чтений БД нет (HTTP-прокси к Karman) | `backend-api/src/minimaxWorker/*` | — |

## 2. Аудит / история / диагностика

| Что читает | Файл:строка | Строгий аналог |
|---|---|---|
| `resolveEntityTypes`: `entities`+`entity_types` по id строк аудита, включая мёртвые | `backend-api/src/services/auditObjectService.ts:75-87` (использование `:153,174-178`) | нет generic-реестра типов |
| `resolveEntityNames`: `attribute_values`+`attribute_defs` по `NAME_ATTRIBUTE_CODES` для id без строгого имени | `auditObjectService.ts:90-108` | частично: `resolveStrictNames` (`:114-144`) читает `erp_engine_cards`, `erp_contracts`, `erp_counterparties`, `erp_employee_cards`, `directory_parts`, `directory_tools`, `erp_document_headers`, `file_assets` (для employee — `erp_employee_cards`, не `employees`) |
| `resolveDeletedObjectIds`: удалённость по строгим таблицам, EAV не читает | `auditObjectService.ts:209-321` | да |
| `statisticsAuditService`: `leftJoin entities` ради `entities.deletedAt` | `services/statisticsAuditService.ts:615-631` | частично |
| `/row-history`: читает `ledger_tx_index`, EAV напрямую не читает | `services/rowHistoryService.ts:43-51`; `routes/ledger.ts:639-705` | не применимо (журнал) |
| `diagnosticsConsistencyService`: читает **журнал** (`forEachLedgerRow`), не EAV-проекции | `services/diagnosticsConsistencyService.ts:181-329` | не применимо |
| `diagnosticsSyncPipelineService`: считает строки EAV-проекций (`deleted_at is null`, max `last_server_seq`) | `services/diagnosticsSyncPipelineService.ts:9-24,179-211,297` | нет (health синка EAV) |
| `analyticsService.getEngineOutputAnalytics`: EAV-атрибуты двигателей, имена `engine_brand`, сводка цеха | `services/analyticsService.ts:32-220` | да: все читаемые коды заморожены и есть в `erp_engine_cards` |
| `routes/reports.ts`: конструктор отчётов объявляет 4 EAV-таблицы, хелперы имён/типов, PII-фильтр по коду атрибута | `backend-api/src/routes/reports.ts:110-212,601-636` | нет generic |

## 3. Deleted-readers

| Что и зачем | Файл:строка | Строгий аналог |
|---|---|---|
| `listRecentlyDeleted`: удалённые EAV-сущности видов `supply_request`, `work_order`, `masterdata`, `employee` (`EAV_KIND_BY_TYPE_CODE` `:63-68`) по `entities.deleted_at >= since`, имена из `attribute_values` | `backend-api/src/services/deletedObjectsService.ts:234-304` (имена `:120-138,288`) | частично: `operations`, `employees`; для `masterdata` — generic EAV |
| `deletedObjectName` / `describeDeletedObject`: `entities`, `entity_types`, имена из `attribute_values` | `deletedObjectsService.ts:198-228, 519-579` | частично |
| `restoreDeletedObject`: EAV-ветка снимает `entities.deleted_at` и пишет sync-change `Entities` | `deletedObjectsService.ts:378-409` | для employee — `employees`; work_order/supply_request — `operations` |
| `restoreStrictRow` + `restoreEntityRow`: после восстановления строгой записи снимает метку в `entities` («иначе список, читающий entities, объект не увидит») | `deletedObjectsService.ts:311-372` | да, но EAV-дубль метки поддерживается |
| `purgeDeletedObject` / `purgeExpiredDeletedObjects`: EAV-ветка читает `entities`/`attribute_values`, пишет tombstone, удаляет строки | `deletedObjectsService.ts:415-512, 586-675` | для строгих видов — удаление строгой строки (`:431-455, 590-651`) |
| `softDeleteEntity`: `entities`, `entity_types`, входящие EAV-ссылки `findIncomingLinkRows`, каскад метки в `erp_counterparties`/`erp_contracts` | `backend-api/src/services/adminMasterdataService.ts:536-598, 1669-1731` | каскад есть; гейт ссылок — EAV |
| `detachIncomingLinksAndSoftDeleteEntity`: читает/обнуляет `attribute_values` ссылок | `adminMasterdataService.ts:1761-1839` | — |
| `getEntityTypeDeleteInfo`, `getAttributeDefDeleteInfo`, `deleteEntityType`, `deleteAttributeDef`, `getIncomingLinksForEntity` — подсчёт зависимостей/ссылок | `adminMasterdataService.ts:795-883, 1020-1110, 1733-1759` | нет (generic EAV) |
| `entityReferenceGuard.buildReferenceResolver`: отдельно выбирает `entities` с `isNotNull(deletedAt)`, чтобы помечать ссылку на удалённую цель | `backend-api/src/services/sync/entityReferenceGuard.ts:157-199` | частично (строгие таблицы `:168-170,176-178`) |
| `engineDedupeService.repointStrayOperations`: soft-deleted двигатели с `merged_into` через `entities.deleted_at` join `erp_engine_cards` | `services/engineDedupeService.ts:169-205` | да, но джойн через `entities` |
| `engineNumbersService.markDeletedNumbers`: `leftJoin entities` + `or(isNull(entities.id), isNotNull(entities.deletedAt))` | `services/engineNumbersService.ts:219-237` | да (`erp_engine_cards.deleted_at`), но проверка по `entities` |
| `ppeEmployeeMirror.loadDirectoryEmployees`: EAV-фолбэк удалённых `employee`; строгая ветка — `listDeletedStrictEmployeeIds` | `services/ppeEmployeeMirror.ts:350-430`; `services/employeeStrictReadService.ts:62-72` | частично |
| `engineDeleteReasonGuard`: `entity_types` код `engine` + `audit_log` | `services/sync/engineDeleteReasonGuard.ts:38-90` | тип-реестр EAV |

## 4. Прочие серверные читатели (вне мигрированных доменов)

Generic EAV-admin / masterdata / отчёты / заявки:

- `adminMasterdataService.ts` — generic CRUD по всем четырём EAV-таблицам: `listEntityTypes` `:750-752`,
  `upsertEntityType` `:754-793`, `listAttributeDefsByEntityType` `:885-902`, `upsertAttributeDef` `:924-952`,
  `listEntitiesByType` `:1112-1236`, `createEntity` `:1238-1260`, `getEntityDetails` `:1262-1377`,
  `setEntityAttribute` `:1477-1667`, `auditEngineStatusChanges` `:1453-1475`. Аналога нет.
- `baseMasterdataService.ts:18-102` — `entityTypes` по коду, `attributeDefs` по коду, поиск сущности по имени.
- `masterdataSyncService.ts:128-253` — эмиссия полного EAV-снимка (`emitSnapshotAllRows` `:243-246`).
- `emptyCardsService.ts:55-103` — детекторы пустых карточек `engine`, `contract`, `employee` по EAV.
- `routes/adminMasterdata.ts:193-260` — generic-роуты; `routes/changes.ts:148-218` — лента изменений
  (`entities`, `entityTypes`, `attributeDefs`, `attributeValues`); `routes/ledger.ts:63-81` — снапшот схемы синка.

Sync-протокол (EAV как контракт синка): `sync/applyPushBatch.ts:913-1056,1082-1268,1287-1439,1489-1600,3234-3236,3840-3842`;
`sync/pullChangesSince.ts:101-104`; `sync/pgSyncTables.ts:85-88`; `sync/syncWriteService.ts:337-347`;
`sync/ledgerAuthzGuard.ts:101-103,143-145,181-194,313-328`; `sync/pullReadFilter.ts:66-74`;
`sync/syncUnpublishedRowsGuard.ts:123-126`; `sync/entityReferenceGuard.ts:162-182`.
`restrictedWorkOrders.ts`, `clientVersionGate.ts`, `syncPipelineSupervisorService.ts` прямых чтений EAV не имеют.

Производство / продукция / детали / СИЗ / табели / файлы:

| Что читает | Файл:строка | Строгий аналог |
|---|---|---|
| `assemblyPlanningService.resolveEngineBrandId`: EAV `engine.engine_brand_id` | `services/assemblyPlanningService.ts:39-52` | да (`erp_engine_cards`) |
| `workshopStatsService`: имя двигателя из EAV (`entities`+`entity_types`+`attribute_defs` `name`+`attribute_values`) | `services/workshopStatsService.ts:159-165` | колонки `name` у `erp_engine_cards` нет (есть `product_name`, `schema.ts:1051`) |
| `productService.resolveProductItemTypeId` (`entity_types` `product_item`), `createProductCard` вставляет `entities` | `services/productService.ts:139-141, 600-611` | `erp_product_cards` (`schema.ts:3158`) |
| `productCardNumbersService`: join `entities`+`entityTypes` `engine` с `erpEngineCards` | `services/productCardNumbersService.ts:69-87` | да |
| `partScrapCriterion`: `entity_types` `part`, деф критерия, `entities`, `attribute_values` | `services/partScrapCriterion.ts:29-75` | нет (критерий брака — EAV) |
| `ppeImportService`: id типа `department` из `entity_types` + строгие `erp_employee_cards`/`directory_departments` | `services/ppeImportService.ts:755-766, 846` | `directory_departments` есть |
| `ppeCardsOverview.loadSizes`, `ppeOrderNormsService.loadEmployeeRequisites` (`gender` только в EAV), `ppeEmployeeMirror`, `timesheetService.resolveEmployeeNames` | `services/ppeCardsOverview.ts:227-262`; `services/ppeOrderNormsService.ts:249-281`; `services/ppeEmployeeMirror.ts:350-430`; `services/timesheetService.ts:85-104` | да: `employees` |
| `signatureDefaultsService.setSignatureDefault`: `erp_employee_cards`, затем `entities` | `services/signatureDefaultsService.ts:44-66` | да |
| `fileAccessService`: `attribute_values`+`entities`+`entity_types`+`attribute_defs` по `valueJson LIKE` id файла | `services/fileAccessService.ts:100-102, 253-268` | нет (вложения осознанно в EAV, `eavFreeze.ts:8-10`) |
| `warehouseService`: governance-лукапы `nomenclature_item_type`/`nomenclature_property`/`nomenclature_template` и `employee`; orphan-backfill имён из EAV для `part`, `tool_catalog`/`tool`, `product`, `service`, `engine_brand` | `services/warehouseService.ts:612-659, 1352, 1583-1585, 2097-2145` | `nomenclature_property`/`template` — строгой таблицы нет (план §3); остальные — есть |
| `warehouseForecastService`: имена `engine_brand` из EAV | `services/warehouseForecastService.ts:448-466` | да: `directory_engine_brands` |
| `warehouseRepairTemplateService`, `bomBrandPartSync`, `partFieldMirror` — прямых SQL-чтений EAV нет (только комментарии) | `:113`, `:6`, `:9,21,101` | — |

## 5. Чтения EAV для уже мигрированных/замороженных доменов (stale-чтение)

Двигатели:

- `services/ai/llmTools.ts:246-258, 397-402, 330-339`; `services/ai/analyticsService.ts:160,168`;
  `services/analyticsService.ts:54-124,146-193` — все читаемые коды заморожены.
- `services/engineNumberGuard.ts:38-50,64-72,108-116,147-167,207-219` — `engine_number`, флаги дедупликации.
- `services/engineDedupeService.ts:259-285,503-536,731-741` — все атрибуты `engine` для поиска дублей; `:170-180` —
  `entities.deletedAt` + `erp_engine_cards.merged_into`.
- `services/engineNumbersService.ts:150-175,226-233` — принадлежность к типу и удалённость через `entities`.
- `services/assemblyPlanningService.ts:39-52`; `services/workshopStatsService.ts:159-165`;
  `services/productCardNumbersService.ts:69-87`; `services/emptyCardsService.ts:55-59,69-103`.
- `services/enginePhaseService.ts:38-48,83-121,154-160` (`engine_phase`, не заморожен);
  `services/engineReservationService.ts:54-116,148-170` и `services/engineReservationGuard.ts:31-78`
  (`engine_reservation`, не заморожен).
- `services/engineStrictService.ts:386-388` — проверка живости id через `entities`;
  `services/sync/engineDeleteReasonGuard.ts:52-54`.

Договоры / контрагенты:

- `services/ai/llmTools.ts:330-339, 433-438`; `services/emptyCardsService.ts:55-58,69-103`;
  `services/auditObjectService.ts:75-108`; `services/adminMasterdataService.ts:1669-1720`;
  `services/contractStrictService.ts:93-95,236-250,405-419` (читает `entity_types` и пишет shell-строку
  `entities` — «списки читают entities», комментарии `:193,391`).

Услуги и справочники:

- `services/servicePricingService.ts:541-546` — `service.price` из EAV (код заморожен, `eavFreeze.ts:96`).
- `services/warehouseService.ts:2110-2145` — orphan-backfill имён для `service`, `tool`/`tool_catalog`, `part`,
  `product`, `engine_brand`.
- `services/ppeImportService.ts:760,846` — id типа `department` из `entity_types`.
- `services/sync/ledgerAuthzGuard.ts:313-328` — `ui_screen.section_id` из `attribute_values`
  (код заморожен, строгая колонка есть — `schema.ts:1459-1465`).
- `services/serviceStrictService.ts:52-54,180`, `services/directoryDepartmentStrictService.ts:45-47,93`,
  `services/directoryPositionStrictService.ts:47-49,95`, `services/directoryCategoryStrictService.ts:50-52,103` —
  читают `entity_types` и создают shell-строку `entities`.
- `services/deletedObjectsService.ts:275-296,386-402,569-576,656-672` — `masterdata`/EAV-виды.

Сотрудники (EAV пока источник правды, фолбэки объявлены переходными до B6.1c):
`employeeAuthService.ts:172-207,290-371,399-478,556-570,765-789,983-989,1034-1075,1215-1217,1313-1315,1592-1594`;
`employeeDedupeService.ts:136-198,325-331,632-640,692-694,821-823,1024-1026`; `employeeMergeService.ts:64-93`;
`employeeReferenceRepoint.ts:317-330`; `baseMasterdataService.ts:18-26,93-102`; `timesheetService.ts:96-101`;
`ppeCardsOverview.ts:244-251`; `ppeOrderNormsService.ts:264-277`; `ppeEmployeeMirror.ts:389-403`;
`warehouseService.ts:1352`; `signatureDefaultsService.ts:58-63`; `ai/llmTools.ts:494-529,556-563,330-339`;
`ai/analyticsService.ts:168`; `deletedObjectsService.ts:63-68,275-296,386-402,569-576,656-672`;
`emptyCardsService.ts:58-59,69-103`; `fileAccessService.ts:253-268`; `ai/llmTools.ts:713-724`;
`ai/analyticsService.ts:66-75`.

## 6. Не проверено

- `backend-api/src/scripts/*` (импорт/бэкфилл/проверки) и `*.test.ts` построчно не разбирались — их читатели EAV
  могут добавить stale-мест.
- Состояние прод-БД не проверялось; вывод о «замороженности» основан на `eavFreeze.ts` и плане.
- Для `engine.name` и незамороженных атрибутов (`attachments`, `engine_phase`, `engine_reservation`, `gender`)
  строгих колонок нет — прямого аналога нет.

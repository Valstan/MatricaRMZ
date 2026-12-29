# Разведчик (`scout`) — B5c (инструмент) и B5d (четыре типа)

> Факты по коду и миграциям, только чтение. Количество строк в БД не измерялось.

## 1. EAV-тип `tool` (экземпляр инструмента)

- 11 кодов атрибутов заводятся в `backend-api/src/services/baseMasterdataService.ts:155,229-259`:
  `tool_number`, `name`, `serial_number`, `description`, `tool_catalog_id` (Link→`tool_catalog`),
  `department_id` (Link→`department`), `received_at`, `retired_at`, `retire_reason`, `properties`, `photos`.
  `cleanupToolMirrors.ts:34` считает содержательными 8 из них; `listTools` дополнительно читает
  `attachments` (`toolsService.ts:345`).
- Пишут: `createTool` (`electron-app/src/main/services/toolsService.ts:659-678`), `setToolAttribute`
  (`:684-699`, IPC `tools:setAttr` — `electron-app/src/main/ipc/register/tools.ts:75-82`),
  карточка `ToolDetailsPage.tsx:270-289`, copy-to-new `:218-223,512-515`, `deleteTool` (`toolsService.ts:701-708`).
- Читают: `toolsService.ts:335-346,390-423` (`listTools`), `:491-497,537-580` (отчёт),
  `:191-225,247-261` (доступ по `department_id`), `:648-657`, `:1208-1290` (PDF карточки);
  renderer `ToolDetailsPage.tsx:99-123,144-183`, `SupplyToolMovementsPage.tsx:113,126-133`,
  `globalSearchSources.ts:68`; отчёт `tools_inventory`
  (`electron-app/src/main/services/reports/presets/catalogs.ts:241-316`, пресет
  `shared/src/domain/reports.ts:1145-1163`, `reports/dispatch.ts:102-103`).

## 2. Движения инструмента — только `operations`, EAV-дублей нет

- `operations` — `backend-api/src/database/schema.ts:100-121` (`operation_type` text, `engine_entity_id` — FK на
  `entities.id`); `tool_movement` — `shared/src/domain/enums.ts:66`; в синке — `shared/src/sync/tables.ts:9`,
  `shared/src/sync/registry.ts:952-959`.
- Клиент: `addToolMovement` (`toolsService.ts:1043-1084`), `updateToolMovement` (`:1086-1127`),
  `deleteToolMovement` (`:1129-1141`), списки `:853-924`; UI `ToolDetailsPage.tsx:133,383-436`,
  `SupplyToolMovementsPage.tsx:113,206-214,232,274`. Субъект движения — `tool` **или** `product`
  (`ensureMovementSubjectAccess`, `toolsService.ts:264-306`).
- Права: `tool_movement` не в `OPERATION_TYPE_REQUIREMENT`, попадает в `OperationsEdit`
  (`shared/src/domain/ledgerAuthz.ts:272-277,488-489`).
- **EAV-хранилища движений не найдено** — атрибутов движений у типа `tool` нет.

## 3. `tool_catalog` и `tool_property`

- `tool_catalog` — EAV-тип с единственным дефом `name` (`baseMasterdataService.ts:157,181`); создание
  `createToolCatalogItem` (`toolsService.ts:802-813`) и сценарий «источник + позиция номенклатуры»
  (`ToolDetailsPage.tsx:591-617`, `createWarehouseNomenclatureFromDirectory.ts:12-18,270-285`);
  чтение `listToolCatalog` (`toolsService.ts:758-800`), фолбэк сервера `warehouseService.ts:2094-2172`.
  Скрипт `migrateToolCatalogToNomenclature.ts:9-30,210-225` перевёл каталог в
  `tool_catalog → directory_tools → erp_nomenclature`; в EAV остались сущности `tool_catalog` и их `name`.
- `tool_property` — EAV-тип с дефами `name`, `params` (`baseMasterdataService.ts:156,179-180`);
  сервис `toolsService.ts:710-756,815-851`, IPC `register/tools.ts:175-214`, UI
  `ToolPropertiesPage.tsx:62,144,169`, `ToolPropertyDetailsPage.tsx:29,63,95-98,119-122`,
  `ToolDetailsPage.tsx:146,350,740-759`; **имена свойств резолвит PDF-экспорт карточки**
  (`toolsService.ts:1223-1227`); глобальный поиск `globalSearchSources.ts:69`.
  Строгой таблицы для `tool_property` нет; право EAV-типа — `MasterDataEdit` (`ledgerAuthz.ts:244`).

## 4. `directory_tools` — зеркало/резолвер, не источник правды

Создана `0039_recover_directories_nomenclature_phase1.sql:34-44` (схема `schema.ts:1174-1189`); `0045` набила её
из EAV `tool` (ошибочно экземплярами — `migrateToolCatalogToNomenclature.ts:13-18`); скрипт перезаписывает
строки из `tool_catalog`. Читают `warehouseService.ts:2041-2044` (+ авто-создание зеркала `:2094-2201`),
`auditObjectService.ts:137,292`. `erp_nomenclature.directory_ref_id` — uuid **без FK** (`schema.ts:1552`).

## 5. Четыре типа B5d

### `category`
- Создание: `baseMasterdataService.ts:154,177`, клиентский сид `electron-app/src/main/database/seed.ts:70,218-227`,
  скрипт `seedBaseCategories.ts:71-86` (`name`, `parent_id` + 3 записи).
- Link-атрибут `category_id` заведён у 10 EAV-типов (`seed.ts:234,251,278,305,317,328,340,353,401,423`),
  у `employee` — `baseMasterdataService.ts:193-203`; UI `AdminPage.tsx:301,1670-1671,2009`.
- **Специализированных читателей нет** (ни отчётов, ни печатных форм, ни серверных сервисов).
  Строгих FK нет: `erp_nomenclature.category` — текст (`schema.ts:1550`).

### `ui_screen`
- Создание/чтение — только клиент: `uiScreenService.ts:102-121` (запись), `:41-100` (чтение);
  IPC `register/uiScreens.ts:26-129` (проверка доступа по `section_id` — `:42-52,88-101`);
  renderer `ScreenEditorPage.tsx:377,668,691`, `UserScreensPage.tsx:37`, `UserScreenViewPage.tsx:163`,
  `App.tsx:4489`; оболочки `client-core/src/platform/web/ipcWiring.ts:76,194`,
  `android-app/src/core/ipcWiring.ts:68,233`. Сид типа — `seed.ts:77,448-451`
  (`name`, `spec_json`, `section_id`, `created_by`).
- **В `backend-api` — 0 упоминаний; в отчётах и печатных формах — 0; строгих таблиц/FK — 0.**
- **Находка:** тип не замаплен в `ledgerAuthz` (`ledgerAuthz.ts:225-270,477`) ⇒ **fail-open** по владению.

### `position_ref`
- Создание: пресет `masterdataClassicPreset.ts:93-109` (7 записей; запуск `AdminPage.tsx:1037`),
  узкая дверь `employees:positions:create` с дедупом по имени
  (`electron-app/src/main/ipc/register/employees.ts:246-275`, preload `preload/index.ts:677-678`),
  бэкфилл из `role` сотрудников `backend-api/src/scripts/backfillEmployeePositions.ts:93-135`.
- Чтение: `employees:positions:list` (`employees.ts:246-252`) → `EmployeeDetailsPage.tsx:1020`;
  в карточке должность хранится **свободным текстом в атрибуте `role`**
  (`EmployeeDetailsPage.tsx:486,837-849,878,1508`), `position_ref` — только справочник для подсказок.
- Строгих FK нет; в `ledgerAuthz` тип отсутствует ⇒ fail-open (комментарий `employees.ts:244-245`).
  Соседние таблицы: `ppe_occupation_ref` (`schema.ts:2259-2280`) — профессии СИЗ, не общий справочник.

### `department`
- Создание: `baseMasterdataService.ts:152,175`, `seed.ts:66,337-346`, пресет
  `masterdataClassicPreset.ts:57-73`, `ToolDetailsPage.tsx:297-315`, `quickCreateEntity.ts:34-55`
  (вызов `ToolDetailsPage.tsx:658-668`), `ppeImportService.ts:870-894`, `importEmployeesCsv.ts:508-515`,
  dev `seedDevFixtures.ts:168-193`; скрипт `migrateWorkshopDepartmentsToCanonical.ts` переносит дубли
  «Цех № N» в `directory_workshops`.
- Читают: `toolsService.ts:135-152`, `employeeService.ts:238-307`, `register/employees.ts:230-236`,
  `supplyRequestService.ts:224`, `timesheetService.ts:249,289-…`, `ppeImportService.ts:762-780`,
  `ppeOrderNormsService.ts:291`, AI SQL `llmTools.ts:540-590`, отчёты `reports/options.ts:145,582`,
  `reports/presets/catalogs.ts:45,172,249`, `reports/presets/workOrders.ts:308,808`,
  UI-пикеры `ToolDetailsPage.tsx:175-183`, `EmployeeDetailsPage.tsx:490,1726`,
  `SupplyRequestDetailsPage.tsx:582`.
- **Строгих ссылок ровно одна:** `timesheets.department_id` → `entities.id` (`schema.ts:1399`, миграция `0067`).
  Без FK: `ppe_collectives.department_id` (`schema.ts:2643`), `ppe_norm_sets.department_id` (`:2335`),
  `ppe_occupation_ref.department_id` (`:2268`), `ppe_employee_cards.department_id` (`:2410`),
  `erp_document_headers.department_id` (текст, `:1502`). EAV-`department_id`: `employee`
  (`seed.ts:431`, `baseMasterdataService.ts:208`), `tool` (`baseMasterdataService.ts:248`),
  динамический `supply_request`. Право типа — `superadmin` (`ledgerAuthz.ts:267`).

## 6. Строгих таблиц-кандидатов для четырёх типов нет

`departments`, `positions`, `categories`, `ui_screens` в `schema.ts` и миграциях отсутствуют.
Ближайшие: `directory_workshops` (`schema.ts:1234`) — только цеха; `ppe_occupation_ref` — профессии СИЗ;
`access_sections` (`schema.ts:2120`) — разделы доступа, но `ui_screen.section_id` хранится текстом в EAV.

## 7. Механизм-образец (сводка)

Заморозка — `shared/src/domain/eavFreeze.ts:76-111`; миграции `0083` / `0102` / `0164`; публикатор
`dictionarySyncPublisherService.ts:120-131,259-286,301-307`; контракт `shared/src/sync/tables.ts:4-136`,
`registry.ts:919-959,1105-1145`; владение `shared/src/domain/ledgerAuthz.ts:71-160,185-190,319-323`;
клиентский pull `syncService.ts:2847,2861,5090-5106`; реплики `electron-app/drizzle/0029|0046|0024`,
`electron-app/src/main/database/migrate.ts:368-394`, `android-app/src/db/migrate.ts:259-285`,
`client-core/src/db/migrate.ts:259-285`, `clientSchemaMigrations.ts:59` (`CURRENT_CLIENT_SCHEMA_VERSION = 23`).

**Находка о клиентском пути:** `electron-app/drizzle/meta/_journal.json` заканчивается на
`0032_erp_engine_cards_replica` — файлы `0033…0046` в журнале **не зарегистрированы**. Реплика
`directory_services` создаётся идемпотентным DDL в `ensureClientSchemaParity`
(`electron-app/src/main/database/migrate.ts:382-394`), а не drizzle-миграцией. Значит, новые таблицы
реплики добавляются в parity-DDL (electron + android + client-core), а не в журнал drizzle.

## Не проверено

Прямой renderer-вызов `tools:report`; объём строк в БД по типам; поведение клиента на холодном старте
при появлении новой таблицы.

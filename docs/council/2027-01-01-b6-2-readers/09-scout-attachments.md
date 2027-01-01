# Разведчик — вложения: `attachments` / `photos` / `part_ids` и файловый механизм

> Факты на 01.01.2027, только чтение. Пути — от корня репозитория.

## 1. Формат значения

Все файловые значения — JSON-массив `FileRef[]`; `FileRef = { id, name, size, mime, sha256, createdAt, isObsolete? }` —
`shared/src/domain/fileStorage.ts:4-13`. Разбор: `Array.isArray(v)` + фильтр по `typeof id === 'string' && typeof name === 'string'`
(`renderer/src/ui/components/AttachmentsPanel.tsx:26-33`, `AttachmentsModule.tsx:21-24`).
`has_files` — булев (`toBoolValue`). `part_ids` — JSON-массив строк-id сущностей `part`.

## 2. Атрибут → читатели → писатели

| Атрибут (тип) | Читает | Пишет | Файл:строка |
|---|---|---|---|
| `attachments` (engine; также `passport_attachments`, `reclamation_attachments`) | `engineService.ts`, `EngineDetailsPage.tsx`, `fileAccessService.ts` (EAV-ветка) | `EngineDetailsPage.tsx` (`saveAttr`), `ipc/fileSearch.ts` (`setEngineAttribute`), `enginePhotoCollectService.ts` | def `database/seed.ts:195`; чтение `engineService.ts:1296,1357,1610-1611`, `EngineDetailsPage.tsx:404,3275-3276,3933-3942`; passport `:1935-1940,2146,3949-3957`; reclamation `:1969-1971,2145,4018-4022`, `shared/src/domain/reclamation.ts:23`; запись `:1924-1926,1938-1940,1969-1971`, `fileSearch.ts:962-968`, `enginePhotoCollectService.ts:25,312-315,356,384,424-427`; защита `backend-api/src/services/fileAccessService.ts:66,257-277`; не заморожено `shared/src/domain/eavFreeze.ts:8-9` |
| `attachments` (customer) | `CounterpartyDetailsPage.tsx`, `fileAccessService.ts` | `CounterpartyDetailsPage.tsx` через `admin.entities.setAttr` | def `seed.ts:257`, `CounterpartyDetailsPage.tsx:245`; чтение/запись `:269,356,432,600-614`; права `fileAccessService.ts:99-101` |
| `attachments` (contract) | `ContractDetailsPage.tsx`, `fileAccessService.ts` | `ContractDetailsPage.tsx` (`setContractAttr` → `doorFieldFor` не содержит `attachments` → fallback `admin.entities.setAttr`) | def `seed.ts:284`; `:1754-1766,1798-1817,4482-4486`; «остаётся в EAV» `backend-api/src/services/contractStrictService.ts:24-25`, `eavFreeze.ts:8-9` |
| `has_files` (contract) | `ContractDetailsPage.tsx` | `ContractDetailsPage.tsx`, `backend-api/src/scripts/importContractsGoz.ts` | def `importContractsGoz.ts:327`; чтение `ContractDetailsPage.tsx:261,3511,4366-4370`; запись `:3111`, `importContractsGoz.ts:580`; не заморожено `eavFreeze.test.ts:15` |
| `attachments` (employee) | `EmployeeDetailsPage.tsx`, EAV-зеркало в `employeeReplica.ts`/`employeeService.ts` | `EmployeeDetailsPage.tsx`, триггер `0177` (EAV→`employees.attachments_json`) | def `seed.ts:439`, `backend-api/src/services/baseMasterdataService.ts:227`; UI `EmployeeDetailsPage.tsx:885,993,1404-1418,2068-2090`; читатели `employeeService.ts:213,274,321`, `employeeReplica.ts:113,147,179`; бэкфилл/триггер `backend-api/drizzle/0177_employees_strict.sql:21,72,222,240,268` |
| `attachments` (engine_brand; legacy `drawings`, `tech_docs`) | `EngineBrandDetailsPage.tsx` (сливает `drawings`+`tech_docs`+`attachments`) | `EngineBrandDetailsPage.tsx` (пишет `attachments`, зануляет legacy) | def `seed.ts:240`, `EngineBrandDetailsPage.tsx:400`; чтение/слияние `:412-423`; запись `:651-662`; legacy `fileAccessService.ts:64-66` |
| `attachments` + `photos` (service, product — «простые справочники») | `SimpleMasterdataDetailsPage.tsx`, `NomenclatureDirectoryPage.tsx` (счётчик вложений услуги) | `SimpleMasterdataDetailsPage.tsx` (`saveFiles` → `setOwnAttr` → `admin.entities.setAttr`) | def `seed.ts:408`, `SimpleMasterdataDetailsPage.tsx:395-398`; запись `:439-449,907,967,1104-1105`; счётчик `NomenclatureDirectoryPage.tsx:575-592`; маршрутизация типов `App.tsx:6176,6180`; «в EAV остаются только вложения и `part_ids`» `SimpleMasterdataDetailsPage.tsx:469-489`, `backend-api/src/services/serviceStrictService.ts:18-19`, `eavFreeze.ts:94-96` |
| `attachments` (tool) | `toolsService.ts` (список/карточка), `ToolDetailsPage.tsx` | `toolsService.setToolAttribute`, `ToolDetailsPage.tsx` (`photos` в `saveAllFields`) | def `baseMasterdataService.ts:259` (`photos`), `adminService.ts:132-150` (`attachments`); чтение `toolsService.ts:275-293,295-313,538-549,562-574`; запись `:852-854`, `ToolDetailsPage.tsx:270-287,1002-1013`; `photos` у tool `eavFreeze.test.ts:72-73` |
| `photos` (product и прочие «простые справочники») | `SimpleMasterdataDetailsPage.tsx` | `SimpleMasterdataDetailsPage.tsx` (`saveFiles`) | `:396-398,907,949,967,1272-1273`; `fileAccessService.ts:66` |
| `attachments` (department, category, position и любые новые типы) | `directoryDepartmentsReplica.ts` (EAV-остаток поверх strict), generic `getEntityDetails` | `admin:entities:setAttr` (`ipc/register/admin.ts:258-320`) | def `seed.ts:346,323,334`; дочитывание `directoryDepartmentsReplica.ts:14,72-98,121,141`; авто-def `adminService.ts:132-150`; запись `admin.ts:301,319` |
| `attachments` (part; legacy `drawings`, `tech_docs`) | `PartDetailsPage.tsx`, `backend-api/src/services/partFieldMirror.ts` (EAV → `directory_parts.metadata_json`) | `PartDetailsPage.tsx`, backfill-скрипты | `PartDetailsPage.tsx:76-105,673,686,1030-1036`; зеркало `partFieldMirror.ts:43-45,132-134,166-168`; блоб `shared/src/domain/part.ts:98-112`; бэкфилл `backend-api/src/scripts/backfillDirectoryPartsMetadata.ts:117,131` |
| `part_ids` (service) | `PartDetailsPage.tsx`, `workOrderRefsCache.ts`, отчёт `catalogs.ts` | `WorkOrderDetailsPage.tsx` (быстрое создание услуги из наряда) | def `seed.ts:407`; запись `WorkOrderDetailsPage.tsx:1649-1659`; чтение `PartDetailsPage.tsx:500-509`, `workOrderRefsCache.ts:107-112`, `catalogs.ts:341-343`; дверь услуги отвергает `serviceStrictService.ts:18-19`, `serviceStrictService.test.ts:98-99`; не заморожено `eavFreeze.test.ts:44-45` |
| признак файла при авторизации | `fileAccessService.ts` (`FILE_BEARING_ATTR_CODES`, `metaJson.ui === 'files'`) | — | `fileAccessService.ts:62-85,112-119` |

Прочие писатели-скрипты (сервер): `scripts/migrateToolCatalogToNomenclature.ts:46`,
`scripts/cleanupToolMirrors.ts:34` считают `photos` значимым атрибутом инструмента;
`scripts/importEnginesFromCompletenessCsv.ts:1173,1237` и `scripts/restoreEmployeesFromDrafts.ts:93` пишут
`attachments` в payload черновиков, а не в EAV-атрибут.

Записи на сервер: EAV-строки `attribute_values` приезжают обычным push-путём
(`backend-api/src/services/sync/applyPushBatch.ts:1279-1395`), заморозка проверяется по `eavFreeze.ts`.

## 3. Существующий механизм файлов

- Хранилище: `file_assets` — `backend-api/src/database/schema.ts:360-399` (`id`, `created_at`,
  `created_by_user_id`, `name`, `mime`, `size`, `sha256`, `storage_kind`, `local_rel_path`, `yandex_disk_path`,
  `local_cached_at`, `access_count`, `last_accessed_at`, `preview_*`, `deleted_at`; уникальность `sha256` среди
  живых строк `:397`). **Колонки владельца/карточки нет** — связь «файл ↔ карточка» живёт только в JSON-значении.
- Авторизация чтения файла: `backend-api/src/services/fileAccessService.ts` — `jsonContainsId` (`:33-60`),
  `attrDefHoldsFiles` (`:73-85`), `eavRowGrantsFileAccess` (`:115-119`); ветки EAV-вложений (`:248-277`),
  `directory_parts.metadata_json` (`:298-308`), `erp_production_programs.attachments` (`:310-323`),
  чат/заметки/операции/AI-чат (`:188-296`).
- Транспорт: сервер `backend-api/src/routes/files.ts` (`:120,146,176,223,340,375,505,562,582`);
  клиент `electron-app/src/main/ipc/register/files.ts:38-336` (`files:upload`, `files:pick`, `files:registerDropped`,
  `files:meta`, `files:rename`, `files:download`, `files:open`, `files:delete`, `files:copyToFolder`,
  `files:revealForShare`, `files:stageForShare`, `files:assemblePdf`, `files:openObjectDir`, `files:print`,
  `files:printWizard`). При загрузке передаётся `scope: { ownerType, ownerId, category }` (`:38`) — влияет на имя
  папки/контекст, не на хранение связи.
- UI: `AttachmentsPanel.tsx` (`writeMode: 'immediate' | 'onClose'` `:137-147`, честные исходы записи `:160-200`,
  удаление файла после `onChange` `:87-112`); `AttachmentsModule.tsx:11-17,144-193` — единый модуль
  «галерея + список» над одним массивом `attachments`. Конфиг областей по умолчанию —
  `shared/src/domain/desktop.ts:762-767` (`engine`, `contract`, `employee`, `engine_brand` → `attachments`;
  `counterparty` → `customer`/`attachments`; `tool` → `photos`).
- Сбор фото и сканирование: `enginePhotoCollectService.ts:25,312-315,356,384,424-427`; `scannerService.ts:27-29`
  (использует `objectFilesFolder` из `fileService.ts`); печать — `photoPrint.ts`.

Чего механизм не делает: нет таблицы-связи «карточка ↔ файл»; права на конкретный файл выводятся сканированием
JSON-колонок; удаление файла и «отвязка» от карточки — две отдельные операции
(`AttachmentsModule.tsx:87-112`).

## 4. Строгие колонки под вложения, которые уже есть

| Колонка | Тип | Файл:строка |
|---|---|---|
| `employees.attachments_json` | `text`, JSON `FileRef[]` | `backend-api/src/database/schema.ts:1179`; миграция `0177_employees_strict.sql:21` (бэкфилл `:222`, триггер `:72,118-142,240-268`); DTO `shared/src/sync/dto.ts:734`; sync `shared/src/sync/registry.ts:860`; публикатор `backend-api/src/services/sync/dictionarySyncPublisherService.ts:193,213`; клиент `electron-app/src/main/database/schema.ts:1123`, `employeeReplica.ts:113,147,179` |
| `erp_production_programs.attachments` | `text`, JSON `FileRef[]` | `backend-api/src/database/schema.ts:3007`; клиент `electron-app/src/main/database/schema.ts:909`; миграция `0145_production_program_attachments.sql:21`; DTO `shared/src/sync/dto.ts:761`; sync `registry.ts:894`; `productionProgramService.ts:57,122,241,552-568,932`; публикатор `productionProgramSyncPublisherService.ts:64`; дверь `backend-api/src/routes/productionProgram.ts:64`; UI `ProductionProgramPage.tsx:1462,4653`; гварды `productionProgramFiles.guard.test.ts:24-69` |
| `erp_engine_inventory_lines.photos_json` | `text`, JSON `FileRef[]` (мета-ключ `__photos`) | `backend-api/src/database/schema.ts:2417`; клиент `electron-app/src/main/database/schema.ts:1666`, `migrate.ts:223`; миграция `0090_engine_inventory_lines.sql:41`; DTO `shared/src/sync/erpDto.ts:125`; sync `registry.ts:376`; домен `shared/src/domain/engineInventoryLines.ts:49,63,123,152,195-197,289`; клиентский push `syncService.ts:3997,5755` |
| `directory_parts.metadata_json` (внутри `attachments`, `drawings`, `techDocs`) | `text`, JSON `PartMetadata` | `backend-api/src/database/schema.ts:1229`; тип `shared/src/domain/part.ts:98-112`; `partFieldMirror.ts:43-45,132-134,166-168`; дверь `backend-api/src/routes/warehouse.ts:462-464,499-521`; чтение файлов `fileAccessService.ts:298-308` |

Строгих колонок под вложения **нет** у: `erp_contracts`, `erp_counterparties`
(`contractStrictService.ts:24-25`), `directory_services` (`serviceStrictService.ts:18-19`),
`erp_tool_instances` (`docs/CODEBASE_MAP.md:45`, `eavFreeze.ts:103`), `directory_departments`
(`directoryDepartmentsReplica.ts:14`), `erp_engine_cards` (`eavFreeze.ts:8-9,126` — вложения двигателя не заморожены).
У `employees` есть только `attachments_json` (не `photos`).

## 5. Не проверено / риски

- Полный список EAV-типов с фактически заполненным `attachments` на проде — только запрос к живой БД; в коде
  видны лишь засеянные defs (`seed.ts`) и авто-добавление для новых типов (`adminService.ts:132-150`).
- `photos` у `product`/`service`-подобных типов создаётся лениво из UI
  (`SimpleMasterdataDetailsPage.tsx:396-398`), а не из `seed.ts` — фактическое наличие def по типам не проверено.
- Читатели `attachments`/`photos` через `loadSnapshot` в пресетах, кроме `part_ids` в `catalogs.ts:341-343`,
  не проверялись.
- `fileAccessService.ts` не упоминает `employees.attachments_json` и `erp_engine_inventory_lines.photos_json`:
  файлы, привязанные только к этим колонкам (если EAV-строка уже удалена), по коду доступа не найдутся —
  наблюдение по отсутствию упоминаний, тестом не проверено.

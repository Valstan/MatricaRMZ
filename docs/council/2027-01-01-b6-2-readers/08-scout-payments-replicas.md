# Разведчик — платежи договоров, клиентские реплики мигрированных доменов, отчёты

> Факты на 01.01.2027, только чтение. Пути — от корня репозитория.

## 1. Платежи договоров — `contractPaymentsReplica`

Файл: `electron-app/src/main/services/contractPaymentsReplica.ts`.

- Строгая реплика: `erp_contract_payment_slots` (`:105-108`) + `erp_contract_payments` (`:109-116`),
  сборка `toContractPayments` (`:63-97`), `maxUpdatedAt` — максимум `updatedAt` слотов и платежей (`:70-76`).
- EAV-фолбэк: `readEavFreshness` (`:32-61`) — `attribute_values ⋈ attribute_defs ⋈ entity_types` по
  `entityTypes.code='contract'` (`:45`) и `attributeDefs.code = CONTRACT_PAYMENTS_ATTR_CODE` (`:44`,
  `'contract_payments'` — `shared/src/domain/payments.ts:10`), `attributeValues.deletedAt IS NULL` (`:46`).
- Условие: `eav && eav.updatedAt > strict.maxUpdatedAt` → `parseContractPayments(eav.raw)` (`:118-119`);
  иначе строгий результат (`:120`). Ошибка чтения EAV гасится `.catch(() => null)` (`:118`).
- Запись — только в strict со `syncStatus='pending'` (`:150-277`), EAV не пишется.
- Вызовы: `ipc/register/contractPayments.ts:26,42`; отчёты `reports/presets/payments.ts:124,251`.
- Дополнительный EAV-фолбэк платежей в ссылках: `services/entityService.ts:797-851` — атрибут `contract_payments`
  читается для договоров без strict-слота (`if (withStrict.has(...)) continue` — `:836`).

## 2. Домены §3 плана → реплика → условие EAV-фолбэка

| Домен | Файл | EAV-фолбэк | Файл:строка |
|---|---|---|---|
| contract payments | `services/contractPaymentsReplica.ts` | EAV новее strict по `updatedAt` | `:32-61,118-119` |
| engine | `services/engineCardsReplica.ts` + `engineService.ts` | EAV-база всегда + «посвежее побеждает»; strict нет/удалён ⇒ только EAV; EAV-подложка при записи, если strict-строки нет | `engineCardsReplica.ts:232-246,268-297,353-354`; `engineService.ts:1983-1995,1999-2000` |
| service | `services/directoryServicesReplica.ts` | В реплике EAV нет (только `directory_services`) | `:31-51`; EAV остаётся: `part_ids` в отчёте `reports/presets/catalogs.ts:341-343`; дверь поднимает `entities` для EAV-вложений `ipc/register/services.ts:88-113`; generic-путь `ipc/register/admin.ts:213-219` → `entityService.ts:129-206` |
| contract | `ipc/register/contracts.ts` (не `*Replica`) | Фолбэка в файле нет (только strict); EAV остаётся в `getContractCustomerMap` (EAV-база + strict поверх), `getContractSignedAtMap` (только EAV), `getDisplayNameMap` (EAV-список + strict-имена), `contract_sections` в ссылках | `ipc/register/contracts.ts:188-193,230-255`; `engineService.ts:256-274,173-248,141-147`; `entityService.ts:759-795` |
| customer | `ipc/register/contracts.ts`, `erpService.ts`, `engineService.ts` | Списки/карточка — strict (`erp_counterparties`); `getDisplayNameMap` — сначала EAV-список, затем strict-имена; отчёты — EAV-снапшот | `ipc/register/contracts.ts:322-327,360-386`; `erpService.ts:740-748`; `engineService.ts:134-157` |
| department | `services/directoryDepartmentsReplica.ts` | Ядро (`name`/`code`) — strict, но «extras» (все прочие атрибуты, в т.ч. `attachments`) читаются из EAV **всегда**; проверка существования падает на `entities`; карточка при отсутствии strict-строки уходит в EAV `getEntityDetails` | `:73-98,121,141,61-70`; `ipc/register/admin.ts:216-218,254-256` |
| unit | `services/erpService.ts` (нет `*Replica.ts`) | EAV нет; при пустых лукапах — HTTP `/warehouse/lookups` | `erpService.ts:685-707,808-809,842-859`; запись `ipc/register/warehouseDictionaries.ts:116-131` |
| nomenclature_group | `services/erpService.ts` | EAV нет (strict `directory_nomenclature_groups`) | `erpService.ts:677-683,693-699,808`; запись `warehouseDictionaries.ts:69-84` |
| stock_write_off_reason | `services/erpService.ts` | EAV нет (strict `directory_stock_write_off_reasons`) | `erpService.ts:709-717,810`; запись `warehouseDictionaries.ts:166-182` |
| tool | `services/toolsService.ts` | Strict `erp_tool_instances` — чтение; EAV: `photos`/`attachments` читаются **всегда**; EAV-подложка при первой записи, если strict-строки нет; доступ по `product` читает EAV `department_id` | `toolsService.ts:240-247,524-535`; EAV-файлы `:275-293,298,538-550`; legacy-подложка `:315-336,371`; доступ `:479-489` |
| tool_property | `services/toolsService.ts` | Strict `directory_tool_properties`; EAV — подложка при вставке без strict-строки (+ `createEntity` в EAV при создании) | `toolsService.ts:906-925,983-1011,338-349,414,1012-1016` |
| warehouse_ref | отдельной реплики нет; заменён `warehouse_locations` | В main EAV-чтений нет; из отчётов удалён | `erpService.ts:801-807`; `reports/options.ts:654-663`; упоминания только `renderer/.../AdminPage.tsx:112,145,266` и `database/seed.ts:387` |
| position_ref | `services/directoryPositionsReplica.ts` | В реплике EAV нет; список — strict; карточка без strict-строки — EAV `getEntityDetails` | `:27-59,61-106`; `ipc/register/admin.ts:217,225,252-256` |
| category | `services/directoryCategoriesReplica.ts` | В реплике EAV нет; карточка без strict-строки — EAV `getEntityDetails` | `:28-60,62-118`; `ipc/register/admin.ts:216,224,250-256` |
| ui_screen | `services/uiScreenService.ts` | EAV нет (только strict `ui_screens`) | `:29-41,43+` |
| section membership | `services/employeeService.ts` (строгая `user_section_access`, не EAV-тип `section`) | Реплика `users ⋈ user_section_access` первая; EAV-фолбэк `section_access` у EAV-`employee` только если `users` ИЛИ `user_section_access` пусты; источник помечается `legacy_eav` | `employeeService.ts:391-446,506-557`; `getSectionMembershipByUserId` — только строгая, `null` при отсутствии/ошибке (`:454-476`); потребители `ipc/sectionGate.ts:25,399,517`, `ipc/register/employees.ts:308-313`, `ipc/register/uiScreens.ts:16,38` |

Справка по B6.1: `employee` — `services/employeeReplica.ts:217-230` (`listEmployeeRowsReplica` → `null` при
отсутствии/пустой таблице ⇒ фолбэк на EAV), `reports/context.ts:280-306`, `entityService.ts:102-127,319-322`.

## 3. Отчёты и печатные формы, читающие EAV

Прямо (без снапшота):

- `services/reportService.ts` — `buildDefectSupplyReport`: `attributeDefs` `:218`, `attributeValues` `:225`;
  читает `contract_id`, `engine_brand_id`, `engine_brand`, подписи договоров (`:229-263`).
- `services/reportService.ts` — `buildPeriodStagesCsvByLink`: `attributeDefs` `:551`, `attributeValues` `:557`,
  `entities` `:568` (`:549-581`).
- `reports/presets/warehouse.ts` — `buildPartsDemandReport`: `attributeDefs` `:94-97`, `attributeValues` `:96`,
  подписи договоров `:151-159` (`:85-159`).

Через `loadSnapshot` — см. [`06-scout-reports-snapshot.md`](06-scout-reports-snapshot.md).

Печатные формы: `ipc/register/printForms.ts` — только REST (`/print-forms/...`), локальные таблицы/EAV не читает
(`:1-25,29-80`). `cardExportService.ts`, `listExportService.ts`, `exportCommon.ts`, `photoPrint.ts`,
`clientOpsArchive.ts`, `customReportService.ts`, `reportsBuilderService.ts` — запросов к EAV не найдено.

## 4. Что уже без EAV-фолбэка

- `directoryServicesReplica.ts:31-51` (список/карточка услуги).
- `directoryCategoriesReplica.ts:62-118`, `directoryPositionsReplica.ts:61-106` (EAV — лишь вышестоящий
  `getEntityDetails` в `admin.ts:250-256`).
- `directoryDepartmentsReplica.ts:100-131,133-155` — ядро strict (EAV — только «extras» `:73-98`).
- `uiScreenService.ts:29-41`.
- `erpService.ts:677-717,740-785` — `unit`, `nomenclature_group`, `stock_write_off_reason`, `counterparty`,
  `contract`, `engine_brand` (фолбэк только HTTP, `:842-859`).
- `ipc/register/contracts.ts:188-193,230-255,322-327,360-386` — договоры/контрагенты только strict.
- `toolsService.ts:906-925,983-1011` (tool_property), `:524-535` (ядро списка инструментов); EAV — только
  вложения и подложка записи.
- `contractPaymentsReplica.ts:150-277` — запись платежей только strict.
- Реплики без EAV-импортов: `nomenclatureReplica.ts`, `warehouseLookupsReplica.ts` (только комментарии `:6-7`),
  `engineReclamationReplica.ts:6`, `engineVisitReplica.ts:6`, `engineInventoryLinesReplica.ts:17`,
  `partInstanceReplica.ts:11`.

## 5. Риски и расхождения в коде

- Комментарии `ipc/register/contracts.ts:224-225` и `:355` заявляют «EAV остаётся запасным путём», но кода
  фолбэка в файле нет — фактический фолбэк только вышестоящий generic (`entityService`) и отчёты.
- EAV-тип `section` (план §3 строка 47) строгой цели не имеет; клиентская «section membership» — это
  `user_section_access`, не EAV `section`.
- `attachments`/`photos`/`part_ids` у `service`/`tool`/`department` читаются безусловно
  (`directoryDepartmentsReplica.ts:73-98`, `toolsService.ts:275-293,538-550`, `catalogs.ts:341-343`).
- `engineService.ts:256-274` строит карту «договор→заказчик» с EAV-базой (`getContractCustomerMapFromEav`),
  strict только перекрывает.

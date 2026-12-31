# 21 — Разведка: серверная сторона B6.1c (read-only, main @ b32893f7)

**Задание:** строгая `employees`, серверные писатели EAV `employee`, механизм заморозки, прецеденты
дверей, права. **Метод:** чтение кода и `git show`, без правок.

## 1. Строгая `employees`

- `backend-api/drizzle/0177_employees_strict.sql`
  - таблица `:4-34` (id = `entities.id`; ФИО, `role`, `employment_status`, даты мс, `personnel_number`,
    `workshop_id/department_id/category_id/section_id`, `ceh`, `attachments_json`, `transfers_json`,
    размеры СИЗ, `telegram_login`, `max_login`, `merged_into`, `created_at/updated_at/deleted_at`,
    `sync_status default 'synced'`, `last_server_seq`); индексы `:36-45`.
  - `rebuild_employees(p_id)` `:47-147`: читает `entities + entity_types.code='employee'` `:57-62`,
    `ceh` через `round(eav_attr_num)` с `EXCEPTION` `:63-67`, `INSERT … sync_status='pending'` `:68-100`,
    `ON CONFLICT … WHERE (24 колонки) IS DISTINCT FROM` `:102-145`.
    **Зеркалит 23 кода:** `last_name, first_name, middle_name, full_name, role, employment_status,
    birth_date, hire_date, termination_date, personnel_number, workshop_id, department_id, category_id,
    section_id, ceh, attachments, transfers, ppe_size_clothes, ppe_height, ppe_size_shoes,
    telegram_login, max_login, merged_into` (`:77-99`).
  - `mirror_employees_entity()` + `trg_mirror_employees_entity` `:150-168`: DELETE → удалить строку
    `employees`; INSERT/UPDATE → `rebuild_employees` для типа `employee`.
  - `mirror_employees_attr()` + `trg_mirror_employees_attr` `:171-200`: **любая** запись любого атрибута
    сотрудника (включая `login`, `system_role`, `chat_display_name`, custom) пересобирает строку из EAV.
  - бэкфилл всех employee-сущностей, включая soft-deleted `:204-278`.
- Схема: `backend-api/src/database/schema.ts:1158-1200`. Синк-контур готов с B6.1a:
  `pgSyncTables.ts:261-265`, `pullChangesSince.ts:249-251`, `applyPushBatch.ts:113-171` (`Employees:115`),
  `routes/changes.ts:322`.

**При снятии триггеров:** `employees` перестаёт следовать за EAV — создание сотрудника через
`createEmployeeEntity` и `softDeleteEntity` для `employee` перестанут отражаться в строгой таблице
(каскад есть только для `customer`/`contract` — `adminMasterdataService.ts:1710-1720`).

## 2. Серверные писатели EAV `employee`

| Файл | Что пишет | Что нужно |
|---|---|---|
| `employeeAuthService.ts:1030-1079` `upsertAttrValue` | **прямой** insert/update `attribute_values` + `insertChange`, мимо `setEntityAttribute` и гейта заморозки | развести на strict-дверь; `chat_display_name` — EAV |
| `employeeAuthService.ts:1557-1569` | `full_name`, `chat_display_name` | `full_name` → strict |
| `employeeAuthService.ts:1632-1673` `setEmployeeProfile` | `full_name`, `chat_display_name`, `telegram_login`, `max_login`, `role`, `section_id` + `ensureSectionEntity` (`:188-262`, тип `section` вне B6.1c) | 5 HR-полей → strict |
| `employeeAuthService.ts:1675-1692` | `last_name/first_name/middle_name` | → strict |
| `employeeAuthService.ts:297-318` `createEmployeeEntity` | только `entities` + change log | дверь создаёт и строку `employees` |
| `routes/adminUsers.ts:50, 346, 359, 511, 612, 640, 651, 674` | создание/патч сотрудника, перенос профиля pending-учётки | → дверь, права сохранить |
| `routes/auth.ts:130, 191-198, 609` | саморегистрация и свой профиль | → дверь |
| `employeeDedupeService.ts:308-502` `mergeEmployees` | перенос пустых полей (`:449-460`), `merged_into` (`:424-431`, tombstone `:477`), `softDeleteEntity(loser)` (`:485`); `PROTECTED_CODES` ~`:63-71`; репойнт `:399-447` | перенос HR-полей и `merged_into` — в строгую строку |
| `employeeMergeService.ts:105-232` | `createEntity` (`:206`) + `setEntityAttribute` (`:164, 176`) по 8 HR-кодам; вызов из `routes/adminMasterdata.ts:453` | → strict-дверь |
| `employeeReferenceRepoint.ts:313-359, 598-685` | репойнт EAV-значений и серверных колонок | HR-коды после заморозки репойнтить нельзя — blocker |
| `scripts/importEmployeesCsv.ts:505-562` | `valueRows` EAV (`:540-547`) + `recordSyncChanges` (`:550-560`); отделы — уже `directory_departments` (`:528-531`) | apply → strict `employees` |
| `scripts/addWorkshopEmployees.ts:302-336` | `createEmployeeEntity` + 4 HR-кода | → дверь |
| `scripts/backfillEmployeePositions.ts` | сотрудников не пишет | — |
| `createUser.ts:70-98`, `seedDevFixtures.ts:266-277`, `seedPortfolioDemo.ts:376-389`, `checkEmployeeSelfRegisterMerge.ts:179`, `backfillSectionAccess.ts:230` | HR-поля в EAV; `section_access` — EAV | HR-части → дверь |
| `services/ai/llmTools.ts` | писателей нет | — |
| `adminMasterdataService.ts:1477-1660` `setEntityAttribute` | EAV + гейт заморозки (`:1502`) + protected (`:1493`) | закроет HR-коды всем вызовам после добавления в список |
| `adminMasterdataService.ts:1669-1731` `softDeleteEntity` | soft-delete `entities` + каскад customer/contract | добавить ветку `employee` |
| `routes/employees.ts:33-65` | `POST /:id/delete` (`EmployeesCreate`) через `detachIncomingLinksAndSoftDeleteEntity` | поедет на каскаде |
| `deletedObjectsService.ts:509, 669` | удаляет `attribute_values` при purge | проверить |

## 3. Заморозка EAV

- `shared/src/domain/eavFreeze.ts`: `FROZEN_EAV_ATTRS` `:76-127` (образец `department: ['name','code']`
  `:122-123`), `isFrozenEavAttrCode` `:135-137`, `isFrozenEavAttr` `:140-143`, `frozenEavAttrReason`
  `:146-148` → `forbidden:frozen_eav_attr:<type>.<code>`.
- Слои проверки: сервер `adminMasterdataService.ts:1502`; push старых клиентов
  `sync/ledgerAuthzGuard.ts:513-520` (резолв типа `:404-407`); клиент `entityService.ts:467, 473`,
  `engineService.ts:2317`.
- Тест `shared/src/domain/eavFreeze.test.ts:96-101` (образец department); `:18` и `:92` **явно
  фиксируют, что `employee.name`/`employee.role` не заморожены** — их надо поменять.
- Образец B5d (`department`, коммит `50f0557e`): `eavFreeze.ts` +2 строки, тест +7,
  `ledgerAuthz.ts` (`owner:'server'` + `TABLE_REQUIREMENT`), регистрация таблицы, миграция `0176`,
  дверь `routes/departments.ts` + `directoryDepartmentStrictService.ts`, публикатор, клиентская реплика.
  **Отличие:** у `employee` есть триггеры-зеркала — в миграцию-флип нужны `DROP TRIGGER/FUNCTION`.

## 4. Прецеденты дверей

- Серверная дверь pull-only: `directoryDepartmentStrictService.ts:71-177` (create `:71-119` — валидация,
  идемпотентность по имени `:83-87`, `insert(entities)` `:92-95` + `recordSyncChanges` `:96-104`,
  строгая строка `sync_status:'pending'` `:105-116`; patch `:130-161` с
  `updatedAt = max(now, cur.updatedAt+1)` `:153`; delete `:163-177`) + `routes/departments.ts:15-24`
  (`requireAuth` + `requireSuperadmin`, как прежнее EAV-правило `ledgerAuthz.ts:287`).
- Push по праву с офлайном: `erp_tool_instances` / `directory_tool_properties`
  (`0172_tools_eav_freeze.sql:1-21` — снятие триггеров `0171` по имени; EAV-коды заморожены; фото и
  вложения остаются EAV).
- Публикатор `employees` готов: `dictionarySyncPublisherService.ts:193-226` (`toEmployeeInput`),
  список `:438-439`; `syncUnpublishedRowsGuard.ts:166` (kind `'mirror'`).
- Клиентский push строгих таблиц с `owner:'server'` отбивается
  `isServerManagedSyncTable` (`ledgerAuthzGuard.ts:386-392`) — `forbidden:server_managed_table:<table>`.

## 5. Права на запись EAV `employee` сейчас

- Ledger: `shared/src/domain/ledgerAuthz.ts:282` — `employee: { kind:'own_employee', code: EmployeesCreate }`
  (оператор пишет чужие карточки по `employees.create`, свою — всегда, `:542-544`).
- Узкие права по полям (`:486-507`): `role` → `create | position.edit` (`:489-497`);
  `EMPLOYEE_SIZE_ATTR_CODES` (`:231-241`) → `create | sizes.edit` (`:498-506`).
- Backstop'ы `ledgerAuthzGuard.ts`: server-only коды (`:521-528`); суперадмин-only `system_role`,
  `section_access`, `delete_requested*` (`:532-539`); защита определений (`:559-576`); frozen (`:513-520`);
  server-managed таблицы (`:386-392`).
- REST: `/admin/masterdata/entities/:id/set-attr` (`routes/adminMasterdata.ts:222-235`,
  `blockLegacyEavWrites` `:41-44`); `/admin/users*` (`adminUsers.ts:50`
  `requirePermissionForPaths(AdminUsersManage)` + точечные `hasPermission(EmployeesCreate)` `:374, 394,
  410, 429`); `/employees/access` — `EmployeesView` (`employees.ts:15`); `/employees/:id/delete` —
  `EmployeesCreate` (`:33`); свой профиль — `routes/auth.ts:609`.
- Коды прав: `shared/src/domain/permissions.ts:4-26` — `EmployeesView`, `EmployeesCreate`,
  `EmployeesPositionEdit`, `EmployeesSizesEdit`, `EmployeesDedupe` (каталог `:213-217`).

## Риски и неясности

1. `employeeAuthService.upsertAttrValue` (`:1030-1079`) и скрипты с `recordSyncChanges`/прямым SQL
   (`importEmployeesCsv.ts:540-560`, `checkEmployeeSelfRegisterMerge.ts:179`) обходят гейт заморозки —
   их надо перевести, иначе HR-поля продолжат писаться в EAV и разойдутся со строгой таблицей.
2. `mergeEmployees` после заморозки начнёт получать отказ на HR-кодах и `merged_into`.
3. Репойнт при слиянии не покрывает строгие таблицы, ссылающиеся на сотрудника (`ppe_*`), и
   `employees.merged_into` других строк.
4. Если триггеры оставить после флипа — любая EAV-запись (в т.ч. auth/custom) пересоберёт `employees`
   из EAV и откатит строгие значения. Снятие триггеров — в одной миграции с переключением писателей.
5. `attachments`/`transfers`: колонки `attachments_json`/`transfers_json` уже есть, но по прецеденту
   вложения остаются EAV — решить явно.
6. Клиентские писатели после заморозки начнут получать `forbidden:frozen_eav_attr:employee.*` на push —
   их перевод в дверь является зависимостью шага.
7. Отдельного строгого писателя `employees` нет — дверь пишется с нуля.

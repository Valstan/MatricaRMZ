# 20 — Разведка: клиентские писатели EAV `employee` (read-only, main @ b32893f7)

**Задание:** карта клиентских писателей HR-карточки сотрудника и пути записи EAV на клиенте.
**Метод:** чтение кода, без правок. Все ссылки — `файл:строка` на `main` `b32893f7`.

## 1. Двери записи карточки

- `electron-app/src/main/ipc/register/employees.ts`
  - `employees:setAttr` — `:91-121`: секционный гейт (`:92`), право по коду — `role` →
    `employees.create | employees.position.edit` (`:100-101`), размеры (`EMPLOYEE_SIZE_ATTR_CODES`) →
    `employees.create | employees.sizes.edit` (`:102-103`), иначе `employees.create` (`:104`);
    вызывает `saveEmployeeCardGated` с картой `{ [code]: value }` (`:111-120`).
  - `employees:card:save` — `:133-148`: право только `employees.create` (`:135`), полный `fields`.
  - `employees:create` — `:82-89`: deferred, только UUID, ничего не пишет.
  - `employees:delete` — `:150-176`: удалённый dedupe/delete + локальный `softDeleteEntity` (`:159`, `:170`).
  - `employees:merge` — `:178-186` → `mergeEmployeesToServer` (серверный EAV-путь).
- `employeeCardWrite.ts:135-219` — гейт дублей по `EMPLOYEE_CARD_KEY_CODES` (`:89`, `:144-150`),
  «до» читается из локальной реплики (`readKeyFields` `:97-114`), проверка — на сервере (`:159`),
  отказ `name | exact | personnel` (`:161-201`), запись — по одному полю через `setEntityAttribute`
  (`:206-217`), `force` пропускает гейт (`:156`).
- `entityService.ts`
  - `setEntityAttribute` — `:431-571`: EAV-запись в `attribute_values` (`:539-561`,
    `syncStatus:'pending'`), `entities.updatedAt` (`:563`), локальное зеркало при `isEmployeeTypeId`
    (`:564-566`); валидации: резерв двигателя (`:442-444`), frozen-EAV (`:467-479`), неизвестный атрибут
    (`:483`), `validateLinkValue` (`:500-502`), уникальность `internal_number` (`:508-518`).
    `employee` в `FROZEN_EAV_ATTRS` **нет** — HR-коды пишутся свободно.
  - `createEntity` — `:209-224` (+ зеркало `:220-222`); `softDeleteEntity` — `:573-585` (+ зеркало `:578-580`).

## 2. Синк и статус `employees`

- Локальная запись EAV = `attribute_values.sync_status='pending'`; push собирает
  `entities/entity_types/attribute_defs/attribute_values/...` (`syncService.ts:1478-1580`,
  `takePending` `:1453-1476`, бюджет `MAX_ROWS_PER_TABLE` `:183`).
- `employees` — **pull-only**: `shared/src/sync/tables.ts:111-113`,
  `shared/src/domain/ledgerAuthz.ts:82-84` (`owner:'server'`), в `collectPending`/`MAX_ROWS_PER_TABLE`/
  `pushBudget` таблицы нет; pull-apply — `syncService.ts:3662-3697`, `:5254-5256`.
- `localPending.ts:25-31` считает таблицы с колонкой `sync_status`; зеркало пишет
  `syncStatus:'synced'`, `lastServerSeq: null` (`employeeReplica.ts:124, 128, 157`) ⇒ локальная правка
  `employees` в очередь push не попадёт.

## 3. Локальное зеркало EAV→`employees`

- `employeeReplica.ts`: `mirrorEmployeeReplicaFromEav` `:67-160` (колонки `:96-125`),
  `employeeAttributesFromRow` `:162-188`, `EMPLOYEE_HR_CODES` `:191`, `overlayEmployeeAttributes`
  `:208-215`, `getEmployeeDetailsReplica` `:256-273` (только HR-колонки).
- Вызовы зеркала: `entityService.ts:220-222`, `:564-566`, `:578-580`.
- Что менять: писатели пишут `employees` напрямую; `EMPLOYEE_HR_CODES`/`employeeAttributesFromRow`
  переиспользовать как реестр «код → колонка»; auth/custom — оставить EAV.

## 4. Прочие клиентские писатели

| Путь | Что делает | Что менять |
|---|---|---|
| `ipc/register/admin.ts:307-318` (`admin:entities:setAttr` для `employee`) | та же дверь, но право `masterdata.edit` (`:269`) | строгая запись; права развести явно |
| `ipc/register/admin.ts:229-246` (`admin:entities:create`) | создаёт EAV-сущность (в т.ч. сотрудника) | строгая строка или deferred-create |
| `ipc/register/admin.ts:416-420` (`admin:entities:delete`) | EAV `entities.deleted_at` | строгий soft-delete |
| `services/adminService.ts:16-39`, `:195-224` | гасит EAV `attribute_values` (может задеть сотрудника) | HR-колонки не трогать |
| `ipc/sectionGate.ts:70, 287, 459-466` | гейт `employees:setAttr` разделом `people`; `employees:card:save` **не** покрыт | решить в совете |
| `renderer/.../EmployeeDetailsPage.tsx:787, 863, 871-896, 924` | `setAttr`, custom через `saveAttr`, `cardSave` со смешанными HR+custom кодами | маршрутизация HR → strict, остальное → EAV |
| `EmployeesPage.tsx:502` (массовый `workshop_id`), `PpeCardDetailsPage.tsx:454` (размеры), `SupplyToolMovementsPage.tsx:179-188` | по одному атрибуту через `employees:setAttr` | строгая дверь / батч |
| `EmployeeDedupeDialog.tsx:47, 110` | remote `dedupeAnalyze` / `dedupeMerge` | сервер решает |
| `erpService.ts:719-…, 812` | только чтение опций | — |

## 5. Что обязано остаться в EAV

`login`, `password_hash`, `system_role`, `access_enabled` — server-only
(`shared/src/domain/employeeAttrVisibility.test.ts:61-67`; `password_hash` вычищается из клиентской БД —
`electron-app/src/main/database/migrate.ts:21-35`); `section_access` — EAV только как фолбэк чтения
(`employeeService.ts:523-527, 582-586`); `chat_display_name` — EAV
(`employeeAuthService.ts:33, 775, 1580`); custom-атрибуты карточки
(`EmployeeDetailsPage.tsx:980-1010`) — EAV. Граница строгого — `EMPLOYEE_HR_CODES`.

## Риски и неясности

1. `employees:get` при наличии строки реплики отдаёт только HR-атрибуты (`employees.ts:72-80`,
   `employeeReplica.ts:256-273`) — auth/custom нужно добирать оверлеем.
2. `employees:card:save` вне `sectionGate` — секционного гейта нет, только право.
3. Разные права на одну дверь: `employees.create` против `masterdata.edit`.
4. Смешанные коды в одном `fields` — нужна явная маршрутизация.
5. Заморозка: `employee` не в `FROZEN_EAV_ATTRS` — иначе `setEntityAttribute` продолжит писать HR в EAV.
6. Очередь push для `employees` потребует `pending`-статуса, лимитов и снятия `owner:'server'`.
7. Не разбирались детально серверные `applyPushBatch`/`ledgerAuthzGuard` и все вызовы `createEntity`
   для типа `employee` (в т.ч. `admin:entities:create`).

# Бриф: B6.1c — писатели HR-карточки сотрудника на строгой `employees` и заморозка EAV `employee`

**Дата:** 2026-12-31 · **Режим:** полный совет · **Ведёт:** MiniMax Code (PC79), роль координатора
**Зона задачи:** синхронизация, схема БД, права, карточки, клиент · **Советники:** `sync`, `access`,
`schema`, `cards`, `client` + скептик `necessity`
**Разведка:** два `scout` (клиент, сервер), отчёты — [`20-scout-client.md`](20-scout-client.md),
[`21-scout-server.md`](21-scout-server.md)
**План нитки:** [`docs/plans/b6-eav-sync-cutover-2026-12.md`](../../plans/b6-eav-sync-cutover-2026-12.md) §5 п.2

**Первая линза — глобальные обработчики:** готовой **двери записи** `employees` нет (писателя строгой
таблицы не существует: `INSERT/UPDATE employees` встречается только в миграции `0177`). Готовые
механизмы, которые надо переиспользовать, есть: клиентская единая дверь карточки
`saveEmployeeCardGated` (`electron-app/src/main/services/employeeCardWrite.ts:135-219`), серверный образец
строгой двери `directoryDepartmentStrictService.ts:71-177` + `routes/departments.ts:15-24`, образец
флипа с push'ем по праву (`erp_tool_instances`, `0172_tools_eav_freeze.sql:1-21`), гейт заморозки
`shared/src/domain/eavFreeze.ts:76-148`, публикатор `toEmployeeInput`
(`dictionarySyncPublisherService.ts:193-226`), read-сервис `employeeStrictReadService.ts`.
Подробно — [`05-global-lens.md`](05-global-lens.md).

**Решение, которое принимается:** как именно перевести всех писателей HR-полей сотрудника на строгую
`employees` и заморозить EAV `employee` — **какой тип двери** (серверная REST-дверь с pull-only, как у
`department`/`service`, либо ledger-push по праву с сохранением офлайна, как у `erp_tool_instances`),
**что входит в заморозку** (23 HR-кода + `attachments`/`transfers`?), **как делится шаг на PR** и что
происходит со слиянием дублей, репойнтом ссылок и старым парком.

## Что уже известно (факты, не мнения)

| Факт | Источник |
|---|---|
| Строгая `employees` (id = `entities.id`) создана с бэкфиллом и **триггерами зеркала** EAV→employees; зеркалится 23 кода; любая запись ЛЮБОГО атрибута сотрудника (включая `login`, `system_role`, custom) пересобирает строку из EAV | `backend-api/drizzle/0177_employees_strict.sql:47-200` |
| `employees` в контракте синка — **pull-only**, владение `server`: клиентский push отбит backstop'ом | `shared/src/domain/ledgerAuthz.ts:82-84`; `shared/src/sync/tables.ts:111-113`; `ledgerAuthzGuard.ts:386-392` |
| Клиентская дверь карточки — `saveEmployeeCardGated`: гейт дублей по полному ключу (сервер), запись по одному полю через `setEntityAttribute` (EAV) | `employeeCardWrite.ts:135-219`; `ipc/register/employees.ts:91-148` |
| Права сейчас: `employee: { kind:'own_employee', code: EmployeesCreate }`; `role` — `create \| position.edit`; размеры СИЗ — `create \| sizes.edit`; `system_role`/`section_access` — суперадмин; `login`/пароль — server-only | `shared/src/domain/ledgerAuthz.ts:282, 486-507, 231-241`; `ledgerAuthzGuard.ts:521-539` |
| `employees:card:save` **не покрыт** секционным гейтом (нет в `sectionGate.ts`), только правом `employees.create`; `admin:entities:setAttr` для сотрудника требует `masterdata.edit` | `ipc/sectionGate.ts`; `ipc/register/admin.ts:269, 307-318` |
| Серверные писатели HR-полей в EAV: `employeeAuthService` (`upsertAttrValue` — **прямой** insert в `attribute_values` мимо гейта заморозки, `setEmployeeProfile`, `setEmployeeFullName`, `setEmployeeNamePartsFromFullName`, `createEmployeeEntity`), `employeeDedupeService.mergeEmployees`, `employeeMergeService.mergeEmployeesByFullName`, `employeeReferenceRepoint`, `scripts/importEmployeesCsv` (apply), `scripts/addWorkshopEmployees`, `routes/adminUsers.ts`, `routes/auth.ts`, сид-скрипты | `21-scout-server.md` §2 |
| `mergeEmployees` после заморозки начнёт получать отказ на HR-кодах и `merged_into`; репойнт ссылок при слиянии **не** покрывает строгие таблицы, ссылающиеся на сотрудника | `employeeDedupeService.ts:424-485`; `employeeReferenceRepoint.ts:313-359, 598-685` |
| `softDeleteEntity` каскадит в строгие таблицы только для `customer`/`contract`; для `employee` строка гасится сегодня триггером | `adminMasterdataService.ts:1669-1731` |
| `employee` **не** в `FROZEN_EAV_ATTRS`; тест явно фиксирует, что `employee.name`/`employee.role` не заморожены | `shared/src/domain/eavFreeze.ts:76-127`; `shared/src/domain/eavFreeze.test.ts:18, 92` |
| В строгой таблице есть `attachments_json`/`transfers_json`; в EAV у сотрудника `attachments` — общий модуль вложений карточки | `0177_employees_strict.sql:21-22`; `eavFreeze.ts:8-10` (вложения у других типов остаются EAV) |
| Прод: `employee` — 447 сущностей / 9521 атрибут; миграции `0166`–`0177` на прод **не** накатывались | `docs/plans/b6-eav-sync-cutover-2026-12.md` §3; `docs/SESSION_HANDOFF.md` |

## Ограничения

- Прод не трогаем: ни миграций на проде, ни деплоя, ни правок живых данных.
- Мерж и выкатка — по слову владельца; работа в ветке с PR; один PR — одна задача.
- Миграции только аддитивные; данные священны (Конституция, ст. 1). EAV-таблицы остаются архивом.
- `sectionGate`/membership — **не** в этом шаге (после 426).
- Репозиторий публичный: без ПДн сотрудников и без прод-деталей.
- Функциональность не убывает: офлайн-работа оператора и гейт дублей не должны тихо исчезнуть.

## Бюджет совета

5 доменных советников + скептик, ответ каждого ≤1 страницы по контракту протокола §6, один раунд;
при двух и более конфликтах — адресный раунд 2 по 5 строк.

## Критерий успеха совета

Вердикт называет: **тип двери записи** `employees` и почему; **точный список замороженных кодов** и
судьбу `attachments`/`transfers`; **разбиение шага на PR** так, чтобы каждый PR был мержим с зелёными
гейтами и без «полузамороженного» состояния; **что будет со старым клиентом** и с офлайном; и проверку,
отличающую правду от догадки («после шага ни один писатель HR-полей не пишет EAV, и это видно тестом»).

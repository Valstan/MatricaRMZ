# 05 — Глобальная линза: есть ли готовый обработчик, который уже делает это

**Вопрос.** Есть ли готовый модуль, который пишет строгую `employees` и держит заморозку EAV `employee`?
**Ответ.** Двери записи `employees` нет — её надо написать. Всё остальное (заморозка, публикатор,
синк-контур, клиентская дверь карточки, образцы строгих дверей) уже есть и переиспользуется.

## Где искали

1. Реестр глобальных модулей — `docs/GLOBAL_MODULES.md` (строки 23–67): модулей записи HR-карточки нет;
   релевантны `shared/src/domain/ledgerAuthz.ts` (владение таблицами, 33 файла) и
   `shared/src/domain/permissions.ts` (коды прав).
2. Карта монорепо — `docs/CODEBASE_MAP.md`, `docs/WRITE_DOORS.md` (строка 58 — `employees`: server,
   pull-only, «флип писателей — B6.1c»).
3. Кит/общий слой — `shared/src/domain/eavFreeze.ts` (гейт заморозки), `shared/src/domain/ledgerAuthz.ts`.
4. Сервисы общей роли — `backend-api/src/services/*`: `employeeStrictReadService.ts` (чтение),
   `directoryDepartmentStrictService.ts`, `directoryPositionStrictService.ts`, `engineStrictService.ts`,
   `contractStrictService.ts`, `serviceStrictService.ts`, `sync/dictionarySyncPublisherService.ts`.
5. Клиент — `electron-app/src/main/services/employeeCardWrite.ts`, `employeeReplica.ts`, `entityService.ts`,
   `ipc/register/employees.ts`, `ipc/register/admin.ts`.

## Что найдено и что из этого следует

| Найдено | Файл:строка | Вывод для плана |
|---|---|---|
| Гейт заморозки EAV по паре (тип, код), три слоя проверки (сервер, push старых клиентов, клиент) | `shared/src/domain/eavFreeze.ts:76-148`; `adminMasterdataService.ts:1502`; `sync/ledgerAuthzGuard.ts:513-520`; `entityService.ts:467-479` | **внести в существующий**: добавить `employee: [...]` + тест |
| Образец строгой серверной двери (create/patch/delete, `entities` + строгая строка, `sync_status:'pending'`, монотонный `updated_at`) | `backend-api/src/services/directoryDepartmentStrictService.ts:71-177`; `routes/departments.ts:15-24` | **внести в существующий образец**: новый `employeeStrictService` по этому шаблону, роут — в `routes/employees.ts` |
| Образец флипа с сохранением офлайн-push'а по праву (владелец строки — permission) | `erp_tool_instances` / `directory_tool_properties`: `ledgerAuthz.ts` (permission), `0172_tools_eav_freeze.sql:1-21` | альтернатива двери: push-вариант снимает `owner:'server'` |
| Образец миграции-флипа со снятием триггеров зеркала по имени | `0161_contract_eav_freeze.sql:10-13`; `0162_engine_cards_eav_freeze.sql:7-9`; `0168_service_eav_freeze.sql:3-13`; `0172_tools_eav_freeze.sql:7-21` | новая миграция `0178` — `DROP TRIGGER/FUNCTION` для `employees` |
| Публикатор строки `employees` в журнал | `sync/dictionarySyncPublisherService.ts:193-226, 438-439`; `syncUnpublishedRowsGuard.ts:166` | готово с B6.1a — не трогать |
| Read-сервис строгой таблицы | `backend-api/src/services/employeeStrictReadService.ts` | **внести в существующий**: рядом появится write-сервис, читатели не трогаются |
| Клиентская единая дверь карточки с гейтом дублей | `electron-app/src/main/services/employeeCardWrite.ts:135-219` | **внести в существующий**: заменить запись через `setEntityAttribute` на строгую, гейт дублей сохранить |
| Реестр «HR-код → колонка» на клиенте | `electron-app/src/main/services/employeeReplica.ts:162-215` | переиспользовать как список заморозки и маршрутизации |

## Ритуал линзы

```
Глобальная линза: дверь записи employees · дубль: нет (писателя строгой таблицы не существует,
INSERT/UPDATE employees только в 0177_employees_strict.sql) · действие: новый модуль нужен
(employeeStrictService + роут), но по образцу directoryDepartmentStrictService; заморозка, публикатор,
клиентская дверь и реестр кодов — доработать существующие.
```

## Покрытие линзы

- `dimensions_done`: реестр глобальных модулей; карта; `WRITE_DOORS.md`; кит домена (`eavFreeze`,
  `ledgerAuthz`); серверные строгие сервисы; клиентские двери и реплика.
- `dimensions_failed`: **права по разделам на `employees:card:save`** — гейт отсутствует в
  `sectionGate.ts`, линза это фиксирует, но не решает (зона `access`); **планшетный контур**
  (`android-app/`) на предмет писателей сотрудника не смотрели — вне объёма B6.1c, отметить в вердикте.

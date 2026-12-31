# 10 — Синхронизатор (`sync`): дверь записи `employees`

**Вердикт:** серверная REST-дверь с pull-only (модель `directory_departments`; `owner:'server'` **остаётся**),
не ledger-push по праву. Уверенность: **средняя**.

**Почему.** Push-вариант требует снять `owner:'server'` (`ledgerAuthz.ts:84`) и заменить
`TABLE_REQUIREMENT` (сейчас `superadmin`, `ledgerAuthz.ts:340`) на одно табличное право — а матрица
EAV-прав сотрудника **не табличная**: «своя карточка всегда» + узкие права по полям (`own_employee`
`ledgerAuthz.ts:282`; `role` → `position.edit`, размеры → `sizes.edit` `ledgerAuthz.ts:491-506`;
`system_role`/`section_access` — только суперадмин). В push-движке нет построчной/колонковой
авторизации: строка `employees` одна (23 колонки), upsert с устаревшей реплики носителя `sizes.edit`
перезапишет `birth_date`/`personnel_number`. REST-дверь решает это в одном месте, на сервере.

**Офлайн.** Не «тихо»: сегодня гейт дублей уже ходит на сервер (`checkEmployeeCardKeyRemote`,
`ipc/register/employees.ts:115, 142`) — ключевые поля карточки офлайн не пишутся. Теряются только
не-ключевые записи (размеры, `workshop_id`), и это — цена варианта A, её надо назвать владельцу.

## Варианты и цена

- **A (рекомендую): REST-дверь pull-only.** `employeeStrictService` + роут (образец
  `directoryDepartmentStrictService.ts:71-177`, `routes/departments.ts:15-24`) в одной транзакции:
  строка `employees` + `recordSyncChanges`; все серверные писатели — через неё; клиент
  `saveEmployeeCardGated` (`employeeCardWrite.ts:135-219`) меняет `setEntityAttribute` на REST, гейт
  дублей сохраняется. Цена: новый сервис + роут, поток клиента; офлайн не-ключевых HR-полей теряется.
  Риск: старая очередь pending на EAV при заморозке.
- **B: ledger-push по праву (модель `erp_tool_instances`, `0172_tools_eav_freeze.sql:1-21`).** Офлайн
  сохраняется. Цена: снять `server`-владение (ослабляет backstop `ledgerAuthzGuard.ts:386-392`),
  написать колонковую авторизацию в pre-sign партиции push, перенести гейт дублей на сервер, закрыть
  clobber-риск. Риск: класс «крафт строки с клиента» — тот, что лечили 4 раза (`ledgerAuthz.ts:40-42`).
- **C: не делать** (EAV жив, заморозка позже). Цена 0; риск: два источника правды — триггер
  `mirror_employees_attr` (`0177:171-200`) пересобирает строку из EAV на любой записи, включая
  `login`/custom.

## Чем проверяется за день

1. Заморозка: `eavFreeze.ts` + переписать тест (`eavFreeze.test.ts:18, 92` сейчас явно фиксирует, что
   `employee.*` не заморожены) → после шага ни один писатель не пишет HR в `attribute_values`.
2. Дверь: строка `employees` имеет номер журнала (сторож `syncUnpublishedRowsGuard.ts:166`,
   kind `mirror` — зелёный).
3. **Приватность pull (находка):** `makePullReadFilter` возвращает `true` для любой таблицы, кроме
   `attribute_values` (`pullReadFilter.ts:134`) → строгая `employees` едет на клиент **без фильтра**,
   включая `birth_date`/`hire_date` (`employeeAttrVisibility.ts:45`), тогда как EAV их чужим операторам
   скрывал. Тест: operator-фильтр на чужой строке `employees` отбивает HR-sensitive — сейчас красный.
   Фиксить до/вместе с заморозкой, иначе утечка станет единственным каналом.
4. Старый клиент: push EAV `employee.role` → `forbidden:frozen_eav_attr` (`ledgerAuthzGuard.ts:513-520`);
   клиент, не знающий таблицы `employees`, её не пушит.

## Что заставит передумать (фальсификатор)

- Владелец/ППО называют офлайн-ввод размеров СИЗ или массовый `workshop_id` из цеха обязательным →
  вердикт переходит на B (с колонковым guard).
- `applyPushBatch` уже умеет колонковую авторизацию strict-строк (не проверено глубоко) → цена B ниже.
- На момент выкатки в EAV-очереди парка есть pending-HR-строки → заморозка преждевременна.

## Доменная добавка: через какую дверь и что её сломает

- Дверь: `employeeStrictService` → `employees` + `recordSyncChanges`; публикатор `toEmployeeInput`
  (`dictionarySyncPublisherService.ts:193-225, 438-439`) — страховка, не замена.
- Сломает: (1) прямая `db.insert` в `employees` мимо журнала — строка невидима инкрементальному pull;
  (2) оставленные триггеры `trg_mirror_employees_attr` — пересборка строки из EAV откатит строгую
  (снятие — в одной миграции, образец `0172:7-21`); (3) `softDeleteEntity` без ветки `employee`
  (каскад только customer/contract, `adminMasterdataService.ts:1710-1720`) после снятия триггеров не
  погасит строку; (4) `mergeEmployees`/репойнт на HR-кодах после заморозки начнут получать отказ
  (`employeeDedupeService.ts:424-485`, `employeeReferenceRepoint.ts:313-359`).

## Покрытие

- `dimensions_done`: владение/backstop `employees`; прецеденты дверей (department, tool_instances);
  клиентская дверь и серверный гейт дублей; pull-фильтр приватности; журнал/публикатор/сторож;
  поведение старого клиента; список серверных писателей (по разведке 21). Память советника:
  `docs/advisors/sync/INDEX.md` и `memory/` отсутствуют — прошлого урока нет.
- `dimensions_failed`: `android-app/` (не смотрел, вне объёма); реальная потребность в офлайне
  размеров/участка (нет прод-данных); полный разбор `applyPushBatch` (pre-sign/колонковые гейты
  strict-таблиц — выборочно); состояние pending-EAV-HR очереди парка на момент выкатки.

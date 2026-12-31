# 15 — Оболочщик (`client`): клиентская сторона B6.1c

**Вердикт (уверенность: средняя; зависит от выбора `sync`/`access`).** У клиента остаётся ОДНА дверь
записи — `saveEmployeeCardGated` (IPC `employees:setAttr`, `employees:card:save`,
`admin:entities:setAttr`); её нижний этаж переводится на строгую дверь **write-through** (POST → upsert
локальной реплики `employees`, образец `directoryDepartmentsReplica.ts:171-266`), без локального
`pending` и push'а `employees`. До флипа обязательны: маршрутизация HR по единому shared-списку
заморозки, `employees:card:save` в `sectionGate`, один read `employees:get` (EAV + overlay), карточка —
одним запросом, deferred-create поддерживается дверью.

## Варианты и цена

- **A (рекомендую при pull-only).** `saveEmployeeCardGated` делит `fields`: HR → один REST-запрос двери
  (сервер проверяет все поля до записи — иначе полузапись, которую дверь и лечила,
  `employeeCardWrite.ts:127-129`), на `ok` — upsert реплики из ответа; auth/custom → `setEntityAttribute`.
  Цена: клиентский слой записи по образцу `department`; переписать 4 точки deferred-создания
  (`EmployeeDetailsPage.tsx:1493-1511, 1864-1881`; `SupplyToolMovementsPage.tsx:179-188`;
  `ToolDetailsPage.tsx:332-341`); зеркало `mirrorEmployeeReplicaFromEav` умирает.
  **Офлайн:** ключевые поля и сегодня падают (см. ниже), но не-ключевые (размеры из карточки СИЗ
  `PpeCardDetailsPage.tsx:454`, массовый `workshop_id` `EmployeesPage.tsx:502`, `department_id`) сегодня
  пишутся офлайн и уезжают push'ем — при pull-only дают «нужна сеть» (`netFetch.ts:109`). Это потеря
  функциональности, её надо назвать владельцу.
- **B (если владелец требует офлайн размеров/цеха).** Локальная строгая запись `employees` (`pending`)
  + push по праву: цена — снять `owner:'server'` (`ledgerAuthz.ts:84`), колонковая авторизация в push,
  гейт дублей на сервере, очередь/лимиты (против — `sync`/`access`).
- **C. Не менять клиент.** После заморозки `setEntityAttribute` откажет на HR-коде
  (`entityService.ts:467-479`) → `card:save` упадёт на первом поле (`employeeCardWrite.ts:206-217`),
  карточка не сохранится. Отклонить.

## (б) `employees:card:save` и права

Канал вне `sectionGate` (нет в `PREFIX_RULES`/`WRITE_CHANNELS`, `sectionGate.ts:68-76, 287-291`) —
держит только `employees.create` в IPC (`employees.ts:135`): viewer «Персонала» с этим правом сохраняет
карточку мимо раздела. Добавить в `people`/editor, как `employees:setAttr` (`:287`).
`admin:entities:setAttr` для `employee` разделом уже гейтится (`sectionGate.ts:121, 327`), но право
другое — `masterdata.edit` (`admin.ts:269`) против `employees.create` (`employees.ts:104`): одно
действие, два гейта. Право — одно, в серверной двери по полю; клиентские IPC второго гейта не заводят.

## (в) Маршрутизация и чтение

«Код → колонка» уже в двух копиях: `employeeReplica.ts:162-215` (`EMPLOYEE_HR_CODES`) и будущий
`FROZEN_EAV_ATTRS.employee` (`eavFreeze.ts:76-127`; третья — триггер `0177:77-99`). Маршрутизацию в двери
(`employeeCardWrite.ts:205-217`) вести по `isFrozenEavAttr('employee', code)`, третий список не
заводить; `attachments` — по решению `schema` (если остаётся EAV — исключить из
`EMPLOYEE_HR_CODES`/overlay, иначе overlay `employeeReplica.ts:208-215` спрячет свежие вложения).
`employees:get` при наличии реплики отдаёт только HR-коды (`employees.ts:75-76`;
`employeeReplica.ts:265-273`): `login`, `system_role`, custom пропадают; форма сеет custom из
`employee.attributes` (`EmployeeDetailsPage.tsx:1429`) и пишет их обратно (`:887-888`) ⇒ сохранение
затрёт custom в null. Читать одним путём: `getEntityDetails` уже делает EAV + overlay
(`entityService.ts:318-322`).

## (г) Старый клиент и планшет

Планшет — тот же main: `android-app/src/core/ipcWiring.ts:21, 35, 147` регистрирует
`registerEmployeesIpc`/`installSectionIpcGate`, `employees` уже в DDL
(`android-app/src/db/migrate.ts:409`) ⇒ правка двери/гейтов приезжает тем же кодом, отдельной работы нет.
Старый клиент: push `employee.role` → `forbidden:frozen_eav_attr:employee.role` → permanent
(`syncSkipReasons.ts:183, 262`), строка в `error` + карантин (`syncService.ts:7304, 7319`), баннер
`App.tsx:7599-7627`. Но подпись — «нет прав на запись» (`syncRejected.ts:30`) вместо «поле переехало»;
кнопки «Отбросить» для `attribute_values` нет (`App.tsx:7613` — только `operations`); `lastResult` в
памяти (`syncManager.ts:82, 504`) ⇒ баннер исчезает со следующим синком/рестартом, строка навсегда в
`error`; локально старое значение видно до pull строгой строки. Видно, но непонятно и неисправимо.

## Чем проверяется за день (CDP-смоук `verifier-electron`)

(1) Кадровик меняет ФИО/должность/табельный/дату в чужой карточке → «Сохранено», значение сразу в
списке и карточке СИЗ, `attribute_values` не изменился, после pull на втором ПК — то же.
(2) Кладовщик (`sizes.edit`, без editor «Персонал»): размеры из карточки СИЗ — ок, ФИО — отказ с именем
поля, `role` (`position.edit`) — ок. (3) Дубль в карточке и в AdminPage → гейт до записи, полузаписи
нет, карточка не материализована. (4) Карточка с custom и логином: сохранить без правок → custom/login
на месте. (5) Пикер создания (инструмент/выдача СИЗ): deferred UUID → первая запись создаёт карточку;
дубль блокирует; пустой черновик не в списке. (6) Офлайн: ключевое поле → «нужна сеть», не
«Сохранено»; размер/цех — по выбранному варианту. (7) Смешанное сохранение HR + attachments + custom:
HR в строгой, остальное в EAV, после перезагрузки карточка полна. (8) Viewer «Персонала» +
`employees.create` через `card:save` → отказ раздела, editor → 200. (9) Старый клиент: push
`employee.role` → баннер с настоящей причиной, строка в карантине, значение не выдаётся за сохранённое;
на планшете — 1–3.

## Что заставит передумать (фальсификатор)

Владелец/ППО называют офлайн размеров СИЗ или массовый `workshop_id` обязательным → A неверен, нужен B.
`saveEmployeeCardGated` с ключевыми полями офлайн не падает, а тихо пишет локально (вопреки
`netFetch.ts:109`) → расчёт офлайна другой. У сотрудников есть custom-поля, а `employees:get` их уже
сегодня не отдаёт → живой баг чтения, чинить до флипа. Дверь примет создание только с серверным id →
deferred-create переделывать (4 места) отдельным PR.

## Доменная добавка — где правило живёт и не дублируется ли

«HR → колонка»: `employeeReplica.ts:162-215` + `0177:77-99` + `eavFreeze.ts:76-127` — три места, свести
к shared. Чтение карточки: `employees.ts:72-80` (replica-only) и `entityService.ts:318-322` (EAV +
overlay) — две реализации, оставить одну. Право: `employees.ts:104, 135` и `admin.ts:269` — два гейта,
право в серверную дверь. Секционный гейт: `employees:setAttr` есть (`sectionGate.ts:70, 287`),
`card:save` нет — дыра в общем правиле. Офлайн-дверь: `checkEmployeeCardKeyRemote` бросает
(`httpClient.ts:62`, `netFetch.ts:109`), тест ждёт `{ok:false}` (`employeeCardWrite.test.ts:221-224`) —
«офлайн не блокируется» (`employeeCardWrite.ts:25-28`) держится на исключении, а не на коде.

## Источники

`electron-app/src/main/ipc/register/employees.ts:72-80, 82-89, 91-121, 133-148`;
`.../ipc/sectionGate.ts:68-76, 121, 287-291, 327, 459-466`; `.../ipc/register/admin.ts:229-246, 258-269,
303-318, 403-421`; `.../services/employeeCardWrite.ts:25-28, 127-129, 135-219`;
`.../services/employeeReplica.ts:67-160, 162-215, 256-273`;
`.../services/entityService.ts:209-224, 318-322, 431-479, 539-567, 573-585`;
`.../services/directoryDepartmentsReplica.ts:171-266`; `.../services/syncService.ts:7204-7248, 7299-7340`;
`.../services/httpClient.ts:42-62`; `.../services/netFetch.ts:79, 109`;
`.../services/syncManager.ts:82, 504`; `.../services/employeeCardWrite.test.ts:221-224`;
`shared/src/domain/syncSkipReasons.ts:180-194, 252-263`; `shared/src/domain/eavFreeze.ts:76-127`;
`.../pages/EmployeeDetailsPage.tsx:871-896, 922-933, 1429, 1493-1511, 1864-1881`;
`.../pages/EmployeesPage.tsx:496-509`; `.../pages/PpeCardDetailsPage.tsx:408-471`;
`.../pages/SupplyToolMovementsPage.tsx:179-188`; `.../ui/App.tsx:7599-7627`;
`.../ui/utils/syncRejected.ts:13-55`; `android-app/src/core/ipcWiring.ts:21, 35, 147`;
`android-app/src/db/migrate.ts:409`; `docs/CODEBASE_MAP.md:44`.

## Покрытие

- `dimensions_done`: IPC-двери и `saveEmployeeCardGated`; `sectionGate` (prefix/write/narrow); права двух
  IPC; чтение `employees:get` против `getEntityDetails`; маршрутизация кодов и реестры; офлайн
  `checkEmployeeCardKeyRemote`/`netFetch`; зеркало и overlay; баннер/карантин/`lastResult`; `android-app`
  (тот же main, DDL `employees`); точки создания в рендере.
- `dimensions_failed`: кто именно из общего модуля вложений кладёт `attachments` сотрудника в EAV
  (граница `schema`/`cards`); фактическое состояние парка (версии, error-строки) не измерялось;
  серверная дверь не написана — её форма (create по client-id, batch, коды отказа) проверена только по
  образцу `departments`; `sectionGate`/membership — вне шага; `applyPushBatch`/`ledgerAuthzGuard` для
  варианта B глубоко не разбирались (зона `sync`/`access`).

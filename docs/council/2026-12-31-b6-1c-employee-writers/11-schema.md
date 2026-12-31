# 11 — Схематор (`schema`): B6.1c — заморозка EAV `employee`

**Вердикт:** миграция `0178` — только contract-снос зеркала поимённо
(`trg_mirror_employees_entity`/`trg_mirror_employees_attr`, функции `mirror_employees_entity`,
`mirror_employees_attr`, `rebuild_employees`), без новых колонок/индексов; в одном релизе с переводом
всех писателей на строгую дверь и включением `employee` в `FROZEN_EAV_ATTRS`.
**Уверенность: высокая** (по составу DDL), **средняя** (по границе `attachments` и старому create/delete).

## Варианты (цена/риск)

1. **Один релиз: писатели + freeze-гейт + `0178` (contract).** Цена — перевести всех серверных
   EAV-писателей HR-полей (включая прямой `upsertAttrValue`, `mergeEmployees`, CSV-скрипты) и клиентскую
   дверь. Риск — окно между применением миграции и стартом нового backend; старый create/delete
   сотрудника перестаёт зеркалиться (нужна ветка `employee` в `softDeleteEntity`).
2. **`0178` отдельно, до писателей.** Цена низкая, риск высокий: EAV-писатели продолжают писать в
   `attribute_values`, зеркало снято ⇒ `employees` молча устаревает. **Отклонить.**
3. **Expand-подготовка (`gender`, unique табельного) отдельной миграцией до/после.** Цена — +1 шаг,
   клиентская цепочка/parity, риск мёртвого шага (`docs/advisors/schema/INDEX.md:8, 10`). Не входит во
   флип: `gender` остаётся EAV (`ppeOrderNormsService.ts:259-270`), уникальность табельного уже есть
   только у `erp_employee_cards` (`schema.ts:1145-1150`), в `employees` — обычный индекс (`0177:36`).
4. **Не делать / оставить триггеры (pull-only).** Цена 0 сейчас; но любая запись EAV (login, chat,
   custom) пересоберёт строку из EAV и откатит строгие значения (`0177:171-200`) ⇒ блокирует B6.1c/B6.4.

## (а) Состав `0178`

`DROP TRIGGER ... ON entities/attribute_values` + `DROP FUNCTION ...` поимённо, без `CASCADE`
(образцы `0168:3-13`, `0172:7-21`, `0161:10-13`, `0162:7-9`, `0170:55-78`). Колонок/индексов не
добавлять: `gender` — EAV-атрибут без колонки, его добавление = четыре вопроса (карта синка, колонка
реплики, версия миграции клиента, pull-заполнение); unique `personnel_number` в contract-фазе может
упасть на легаси-дублях (447 сущностей, дедуп есть) и сделать реплику строже сервера — уникальность
держит дверь/гейт дублей. Клиентский DDL не меняется (`migrate.ts:518-552` уже создаёт `employees`).

**Внимание по `attachments`:** колонка `attachments_json` и `EMPLOYEE_HR_CODES` включают `attachments`
(`employeeReplica.ts:162-215`), а файлы пишутся EAV-кодом (`fileAccessService.ts:66`) и карточным save
(`EmployeeDetailsPage.tsx:885, 993`). После снятия триггера либо морозим `attachments` и дверь пишет
`attachments_json`, либо исключаем `attachments` из строгого overlay — иначе overlay отдаст устаревший
снимок и «спрячет» свежие вложения. `transfers` — HR-поле, читается из `transfers_json`
(`ppeOrderNormsService.ts:316`), морозить вместе с HR-кодами.

## (б) Откат

DDL обратим (пересоздать функции/триггеры из `0177:47-200`), но данные — нет: после флипа правки лежат
только в `employees`, EAV-архив для них устарел; повторный бэкфилл `0177` перезапишет строгие значения
старым EAV. Откат = вернуть писателей на EAV → восстановить триггеры (в этом порядке), без прогона
бэкфилла; в данных останутся строки `employees` и пост-флиповые правки только в них; карантин старых
клиентов на сервере не появится.

## (в) Старый клиент

Запись HR-кода в EAV через push получает `forbidden:frozen_eav_attr:employee.<код>` — причина permanent
(`syncSkipReasons.ts:180-194`), клиент кладёт строку в `error` + карантин с баннером и логом
(`syncService.ts:7220-7228`), т.е. отказ громкий. Но локально старый клиент продолжает показывать своё
значение (пишет EAV + локальное зеркало), пока оператор не разберёт карантин; на сервере и у других его
нет. Отдельно: `entities` INSERT/DELETE не закрыты freeze-гейтом — старое создание/удаление сотрудника
без ветки `employee` в коде даст молчаливое расхождение (сегодня его держит триггер, каскад только
customer/contract — `adminMasterdataService.ts:1710-1720`).

## (г) Порядок

Только «писатели + freeze + снятие триггеров» в одном релизе (contract поверх expand `0177`): триггеры
раньше писателей = потеря строгих записей при любой EAV-записи; писатели раньше снятия триггеров =
откат строгих значений пересборкой из EAV. Не оставлять «полузамороженного» состояния между PR.

## Чем проверяется за день

На фикстурной БД прогнать `0178`: (1) `pg_trigger`/`pg_proc` — триггеров и трёх функций нет;
(2) запись HR-кода старым EAV-путём → `forbidden:frozen_eav_attr:employee.<code>` и строка не меняется;
(3) запись через строгую дверь меняет `employees` и даёт запись в pull-журнале; (4) запись auth/custom
(`chat_display_name`) не трогает `employees`; (5) фикстура push старого клиента → permanent skip;
(6) клиентский parity-тест (`migrate.test.ts`) зелёный без изменений DDL.

## Что заставит передумать (фальсификатор)

Любой путь, пишущий HR-код/`entities` сотрудника в обход гейта заморозки (прямой SQL `upsertAttrValue`,
`recordSyncChanges` CSV, `mergeEmployees`, soft-delete), после `0178` оставляет `employees` без
изменения — тогда вердикт неверен; также падение `0178`/бэкфилла на дублях или расхождение счётчика
`employees` и `employee`-сущностей.

## Источники

`backend-api/drizzle/0177_employees_strict.sql:4-45, 47-200, 204-278`; `0168_service_eav_freeze.sql:3-13`;
`0172_tools_eav_freeze.sql:7-21`; `0161_contract_eav_freeze.sql:10-13`;
`0162_engine_cards_eav_freeze.sql:7-9`; `0170_warehouse_dictionaries_flip.sql:55-78`;
`backend-api/src/database/schema.ts:1145-1150, 1160-1200`;
`electron-app/src/main/database/migrate.ts:51-152, 518-552`;
`electron-app/src/main/database/schema.ts:1103-1143`; `shared/src/domain/eavFreeze.ts:8-10, 76-127`;
`shared/src/domain/syncSkipReasons.ts:180-194`;
`electron-app/src/main/services/syncService.ts:7204-7238`;
`electron-app/src/main/services/employeeReplica.ts:162-215`;
`backend-api/src/services/ppeOrderNormsService.ts:259-270, 316`;
`backend-api/src/services/fileAccessService.ts:66`;
`electron-app/src/renderer/src/ui/pages/EmployeeDetailsPage.tsx:882-886, 990-994`;
`docs/advisors/schema/INDEX.md:8, 10`.

## Покрытие

- `dimensions_done`: DDL `0177`, образцы флипов 0161/0162/0168/0170/0172, схема и parity `employees`
  (сервер/клиент), гейт заморозки и push-отказ, `gender`/`attachments`/`transfers` в коде, индексы
  табельного, память роли (`INDEX.md`).
- `dimensions_failed`: прод-данные (дубли табельных, объём `attachments`/`gender`, реальные версии
  парка) не запрашивались; `android-app` parity-порт не проверялся (`migrate.ts:5-7`); код будущей строгой
  двери/писателей ещё не написан — проверялась только текущая база.

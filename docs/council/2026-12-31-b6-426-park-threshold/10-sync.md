# 10 — Синхронизатор (`sync`): порог парка перед B6.1c-1

## Вердикт
Порог — не `sync_protocol_version < 2` (его проходит **весь** парк: 426 на проде с `SYNC_V2_ENFORCE=1` даёт 0 попаданий за 14 дн), а **новая метка сборки в каждом запросе синка (протокол 3)**, которую сервер проверяет на двух дверях — pull (`/state/changes` и `/state/snapshot`) и **записи** (`POST /tx/submit`), а не только на `/state/changes`; порог взят, когда в активном окне нет машин ниже метки, и отставшая машина получает 426 **на весь запрос** раньше, чем её EAV HR-строки уедут в permanent-карантин `forbidden:frozen_eav_attr:*`. Уверенность: высокая.

## Варианты

**1. Поднять ту же проверку 426 до протокола 3 и поставить её на `/tx/submit` и `/state/snapshot` (рекомендую).**
Готовящая сборка (B6.1a–B6.1c-0) шлёт `sync_protocol_version=3` в changes/snapshot/tx-submit; сервер при `SYNC_V2_ENFORCE=1` требует `>= 3` (одна константа/env в `ledger.ts:463-480`, гейт до авторизации и до `applyLedgerTxs` — та же схема).
Цена: 1 env/константа + шлюз в 2 маршрута + цифра 3 в новой сборке + экран «требуется обновление» (клиентская зона; у старой сборки его нет — `App.tsx:2162-2166`).
Почему не только pull: push сегодня не гейтится (`ledger.ts:88-159`), `forbidden:*` — permanent (`ledgerTxService.ts:29-52`), а выхода «Отбросить» для `attribute_values` в UI нет (`App.tsx:7613`, `authAndSync.ts:125-143`). 426 на запрос даёт **retryable** отказ: батч не применён, строки остаются `pending` локально, в `sync.blockedRows` не попадают.
Риск: старая машина перестаёт писать **всё** (не только HR), а UI старой сборки покажет ошибку синка на 5 с — оператор может не заметить; офлайн-работа при этом цела. Ускорение — не 426, а автообновление + `forcedUpdateService`/`reinstall` (watchdog-порог `2026.622.1241`, `adminClients.ts:130-138`): **426 — забор, не доставка**.

**2. Версионный гейт по `client_settings.last_version`** (`lastVersion >= X`).
Плюс: ноль изменений протокола, поле уже пишется heartbeat (`clientSettingsService.ts:221-247`).
Риск: сервер узнаёт версию из heartbeat, а не из запроса — проснувшаяся после флипа машина проскочит (снова permanent-карантин); в парке есть не-семвер версии `2026.719.2040`; `forcedUpdate` — «≥2 релизов», без «минимума» (разведка `20-scout-forcing.md:53-56`); `reinstall` без watchdog → 409. Годится как **список отставших**, не как забор на запись.

**3. Не делать / «само обновится».**
Активные подтянутся автообновлением после релиза (7 дн — 13 машин, 11 из них на 3.176.0; 30 дн — 26; 90 дн — 64 из 110).
Риск: 46 строк не-активных (>90 дн, версии 1.14.19/3.1.0/3.7.0/`2026.719.*`) проснутся **после** флипа: их pull получит строгую `employees`, которой сборка не знает → M179 (строки выброшены, курсор сдвинут, дырка в `sync.pullGaps` оператору не видна, добор только после обновления); их push EAV HR → permanent-карантин. Это тот же класс, что уже разбирали: **отказ клиента обязан быть видимым** (`docs/advisors/sync/memory/2026-12-03-web-admin-stage2-replica.md`) — здесь `pullGaps` не видит вовсе, а 426 на push старая сборка видит 5 с.

## Чем проверяется за день
На стенде (ветка, не прод): backend с `SYNC_V2_ENFORCE=1` и порогом 3; старый клиент (шлёт 2):
1) `GET /ledger/state/changes` → 426; `POST /tx/submit` с одной EAV-строкой `employee.role` → **426 на весь запрос**, в `skipped` нет `forbidden:frozen_eav_attr`, строка локально осталась `pending`, `sync.blockedRows` пуст;
2) сборка-3: тот же push проходит до флипа; после флипа HR через strict-дверь проходит, EAV HR → `forbidden:frozen_eav_attr:employee.role` permanent;
3) read-only по прод-`client_settings`: `last_seen_at` за 30 дн и `last_version < X` → должно быть 0 (это и есть «порог взят»).

## Что заставит передумать
- Старая сборка на 426 от `tx/submit` **снимает** строку с `pending`/кладёт в карантин, а не повторяет (проверить ветку `!r.ok`, `syncService.ts:6958`… и общий catch `:7632-7657`) — тогда 426 на push не лучше построчного отказа, порог надо переносить на heartbeat/версию.
- Гейт на `tx/submit` ломает веб-админку/Android, не шлющие протокол 3 (не проверял) — тогда сузить до HR/upload-таблиц или отдельного флага.
- Сборка с B6.1c-0 не отличима одной версией протокола (разные каналы) — порог по паре (протокол 3 + `last_version ≥ X`).

## Источники
- `backend-api/src/routes/ledger.ts:462-480` — 426: env, версия по умолчанию 1, `<2`, до авторизации (`:481-482`).
- `backend-api/src/routes/ledger.ts:88-159` — `/tx/submit` без версии/протокола; 409 `schema_fingerprint` (`:115-125`), 429 бюджет (`:154-156`).
- `electron-app/src/main/services/syncService.ts:306,6786-6788`; разведка `20-scout-forcing.md:59-67` — весь парк из git-истории шлёт протокол 2.
- `syncService.ts:6796-6803` — 426 → `throw`, спецобработки нет; `:7538-7545` — push до pull; `:6958` — `!r.ok` на push.
- `syncService.ts:312,330-332,6691-6766` — полный снапшот по `SyncTableRegistry.tableNames()`; `shared/src/sync/registry.ts:1545-1551` — `employees` в реестре уже есть.
- `syncService.ts:764-795` — `clearLocalSyncTablesForFullPull` чистит 11 таблиц, **strict `employees` в списке нет**.
- `backend-api/src/routes/ledger.ts:516-526` — M283: редакция HR-колонок strict `employees` на pull.
- `shared/src/domain/eavFreeze.ts:76-146`; `backend-api/src/services/sync/ledgerAuthzGuard.ts:507-520`; `ledgerTxService.ts:29-52` — заморозка EAV по паре и permanent-классификация.
- `docs/evidence/2026-12-31-b6-1c-prod-probe/report.md:9-24,30-31,35-49,53` — состав парка, HR-частота, отсутствие strict `employees` на проде.
- `electron-app/src/main/services/clientAdminService.ts:240-309` — команды `force_full_pull`/`deep_repair`, `reinstall` уходит watchdog-у.
- Разведка (повторно не открывал): `20-scout-forcing.md:8-24,44-56`, `21-scout-rebuild.md:33-59,90-110`.
- Мнение (без источника): окно 30 дней как «активное» — управленческий выбор, из кода не выводится.

## Доменная добавка
Запись идёт через **единственную дверь** `writeSyncChanges` (`syncWriteService.ts:1-6`); push — `POST /tx/submit` → `applyLedgerTxs` → `ledgerAuthzGuard` → `writeSyncChanges`. Гейт версии должен стоять в начале `tx/submit` (до разбора строк), иначе построчный `forbidden:frozen_eav_attr:*` уводит строку в карантин навсегда (`blockedRows` cap 500, выхода для `attribute_values` нет).
Что сломает:
- новая ручка/прямая запись мимо `writeSyncChanges` без гейта версии — старая машина проскочит;
- cold rebuild без `employees` в `clearLocalSyncTablesForFullPull` — удалённые на сервере сотрудники переживут полный pull (тот же класс, что отозванные `users`, `syncService.ts:778-784`);
- pending EAV HR старой машины после обновления: `replayPendingExports` (`syncService.ts:6132-6145`) отправит их и получит permanent `forbidden:frozen_eav_attr:*`; их надо на клиенте перевести в strict-дверь или явно показать (владелец: не-ключевые HR после флипа pull-only — потеря допустима), иначе баннер скажет «обновите программу» уже обновлённой машине (`syncRejected.ts:33-35`, по разведке);
- приватность: гейт обязателен и на `/state/snapshot`, иначе старый клиент в холодном старте выбросит strict `employees` молча (M179) и получит пустую карточку.

## Покрытие
- `dimensions_done`: механика 426 и его граница (`ledger.ts:462-480,88-159`); клиент — версия/426/push-ошибка (`syncService.ts:306,6786-6803,6958,7538-7545`); полный снапшот и чистка (`:312,330-332,764-795,6691-6766`); реестр `employees` (`shared/src/sync/registry.ts:1545-1551`); заморозка EAV и классификация (`eavFreeze.ts`, `ledgerAuthzGuard.ts:507-520`, `ledgerTxService.ts:29-52`); прод-агрегаты 31.12; команды пересборки (`clientAdminService.ts:240-309`).
- `dimensions_failed`: `android-app/src` и `web-admin` построчно (шлют ли протокол, что с их push при гейте); `forcedUpdateService.ts`/`forcedUpdate.ts`/`syncRejected.ts`/`blockedRows.ts` взяты по разведке, не по коду; реакция старой сборки на 426 от `tx/submit` (остаётся ли `pending`) до конца по коду не прослежена — закрывает проверка дня; живой стенд/прод не запускал; состав `FULL_STATE_DEFERRED_TABLES` не смотрел.

Советник: sync · дата: 2026-12-31

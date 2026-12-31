# 05 — Глобальная линза: есть ли готовый обработчик принуждения парка и cold rebuild

**Вопрос:** есть ли уже готовый глобальный модуль, который принуждает машины парка к нужной сборке и
пересобирает реплику отставшим? Не «можно ли сделать», а «уже сделано ли» и где.

## 1. Реестр глобальных модулей — `docs/GLOBAL_MODULES.md`

Искал по терминам `обновлен`, `дырок`, `pull`, `реплик`, `протокол`, `426`, `принуд`, `sync`.
**Модуля «принуждение парка / обязательное обновление / 426 / cold rebuild» в реестре нет.**
Ближайшее, что есть в реестре по теме: `client-core/src/db/asyncSqlite.ts` (шов БД клиента; в строке
реестра упомянут «тихий rebuild реплики» как следствие копии) — это не принуждение.

## 2. Кит / общий слой

- `shared/src/domain/forcedUpdate.ts` — **правила принудительного обновления**: отставание ≥2 релизов
  (`forcedUpdate.ts:21,130-194`), без понятия «минимальная версия». Читает его
  `backend-api/src/services/forcedUpdateService.ts:76-117` — проход по парку по
  `lastVersion`/`lastSeenAt` и команда `reinstall` в слот `sync_request_type`.
- `shared/src/domain/updateFlow.ts:26-51` — правило «отложенное обновление не глушит новое».
- `shared/src/domain/watchdog.ts:10-18` — порог версии, ниже которого клиент считается без watchdog
  (`adminClients.ts:130-138` отвечает 409 на `reinstall`).

## 3. Сервисы с общей ролью

- **Серверный 426:** `backend-api/src/routes/ledger.ts:462-480` — единственное место с 426 во всём
  `backend-api/src`. Env `SYNC_V2_ENFORCE` читается на каждый запрос; `sync_protocol_version`
  опционален, отсутствие = 1; при `< 2` — 426 с `required_sync_protocol_version: 2`. Проверка стоит
  **до** авторизации. Гейтятся только инкрементальные изменения: `/state/snapshot` (`ledger.ts:325`),
  `/state/query` (`:161`), `/state/wait` (`:568`), `POST /tx/submit` (`:88`) 426 **не** отдают.
- **Клиент:** `electron-app/src/main/services/syncService.ts:306`
  (`SYNC_V2_ENABLED = MATRICA_SYNC_V2 !== '0'`, по умолчанию включён), `:6786-6788` (шлёт
  `sync_protocol_version=2`), `:6796-6803` (на 426 — `throw`, спецобработки нет).
- **Холодная пересборка:** `syncService.ts:6691-6783` — `pullFullState` = `markRebuildStarted` →
  `pullFullStateImpl` (листает `/ledger/state/snapshot` по
  `FULL_STATE_SYNC_TABLES_PRIORITIZED`) → `markRebuildFinished`; метка с TTL 6 ч
  (`sync/rebuildState.ts:36,51-71`). Запуск: холодный старт `since === 0`, серверные команды
  `force_full_pull` / `force_full_pull_v2` / `deep_repair` (`clientAdminService.ts:265-309`), IPC
  `sync:fullPull` и `sync:resetLocalDb` (`authAndSync.ts:291-353`), `repairReplica` при курсоре выше
  головы журнала (`syncService.ts:6849-6868`).
- **Журнал дырок pull:** `sync/pullGaps.ts` (M179) — запись незнакомой таблицы
  (`syncService.ts:4172-4189`) и добор в начале синка (`:7482-7535`).
- **Обновление клиента:** `electron-app/src/main/services/updateService.ts` — стартовый
  авто-цикл `runAutoUpdateFlow` (`index.ts:941`, сам ставит и перезапускает) и фоновый
  `startBackgroundUpdatePolling` (первый тик 90 с, далее ≥5 мин; кладёт `pending-update.json`,
  кнопка «Перезапуск» в шапке). Источник версии — `GET /updates/latest-meta?current=…`
  (`updateService.ts:497,527`).
- **Серверный план обновления:** `backend-api/src/routes/dispatcher.ts:28-66` +
  `services/updateDispatcherService.ts:53-56,164-171,240-282` — исходы только
  `up-to-date | update | none`, `advice` всегда `null`, каскад `UPGRADE_CASCADE` пуст. Десктопный
  `dispatcherClient.ts:10-27` шлёт `checkin` и **ответ не читает**; план читают заглушка
  (`stub-updater/main.go:96`) и Android (`android-app/src/core/selfUpdate.ts:32-52`).
- **Понятия «минимальная поддерживаемая версия» нет:** `routes/updates.ts:30-101` отдаёт только
  последнюю версию/файл. Grep `min_version|min_client|minimum_version|force_update` по коду — пусто
  (кроме `MIN_CLIENT_VERSION` в скрипте `scripts/blankSyntheticCodes.ts:100,111-119`).

## Вывод линзы

**Готового обработчика «порог 426 + cold rebuild» нет, но есть три готовые опоры, которые надо
внести в существующее:**

1. `SYNC_V2_ENFORCE` + 426 (`ledger.ts:462-480`) — принуждение по протоколу, уже включено на проде.
2. `forcedUpdateService` + `shared/src/domain/forcedUpdate.ts` — принуждение по **версии** через
   `client_settings.last_version` (правило «отставание ≥2 релизов», команда `reinstall`).
3. `pullFullState` + серверные команды `force_full_pull` / `deep_repair` — холодная пересборка с
   сохранением локальных правок (экспорт pending → чистка → снапшот → реплей с LWW).

Чего нет и что придётся дописать (предмет совета): версионный гейт на pull-поверхностях (сегодня 426
только на `/state/changes`), экран/состояние «требуется обновление» у оператора, решение по
неактивным машинам.

## Покрытие линзы

- `dimensions_done`: реестр `docs/GLOBAL_MODULES.md`; кит `shared/src/domain/*`; серверные маршруты
  `ledger.ts`, `updates.ts`, `dispatcher.ts`, `adminClients.ts`, `clientSettings.ts`; клиентские
  `syncService.ts`, `updateService.ts`, `clientAdminService.ts`, `authAndSync.ts`.
- `dimensions_failed`: `android-app/src` и `web-admin` построчно не проверялись (шлют ли они
  `sync_protocol_version` и как у них устроено обновление); сборки старше 2026-06-30 вне git-истории
  — по репозиторию не проверить, шлют ли они протокол 2.

# 21 — Разведка: обновление парка, холодная пересборка реплики, карантин отказов

Факты разведчика (read-only, только код и документы).

## 1. Как машина узнаёт о версии и обновляется

- Клиент узнаёт сам: `GET /updates/latest-meta?current=<app.getVersion()>`
  (`electron-app/src/main/services/updateService.ts:497`), сравнение
  `compareSemver(server.version, current) <= 0` → обновления нет (`:527`). Плюс `/updates/latest` для
  торрент-меты (`:1460,1464`), пиры `/updates/peers`, `/updates/lan/peers` (`:2000,2032`).
  `/updates/status` — статус торрент-раздачи на сервере (`backend-api/src/routes/updates.ts:54-56`),
  клиент его не опрашивает.
- Два цикла: стартовый `runAutoUpdateFlow` (`electron-app/src/main/index.ts:941`) — **сам** ставит и
  перезапускает (`installNow` → helper → `quitMainAppSoon`, `updateService.ts:734-802, 2242-2244,
  2304`); фоновый `startBackgroundUpdatePolling` — первый тик через 90 с, далее раз в ≥5 мин
  (`:1763-1766`), который **не перезапускает сам**, а кладёт `pending-update.json`
  (`queuePendingUpdate` `:711-732`) и ставит состояние `downloaded` (`offerInstall` `:995-1004`) →
  кнопка «Перезапуск» в шапке мигает (`V3TabShell.tsx:670-685`, `App.tsx:7663`).
- `pending-update.json` (`updateService.ts:1369-1414`): на следующем старте
  `applyPendingUpdateIfAny` снова проверяет версию/целостность и ставит (`:1681-1761`, вызов
  `index.ts:920`); правило «отложенное не глушит новое» — `shared/src/domain/updateFlow.ts:26-51`,
  применяется в `tick` (`updateService.ts:1909-1920`). После запуска helper файл стирается
  (`:790-794, 1756-1757`).
- Приоритет источников: дельта → торрент-пиры → LAN → Yandex → GitHub → торрент+webseed → сервер →
  ручное окно (`updateService.ts:1940-2189`).
- Серверный план: `updateDispatcherService.ts:53-56` (`UpdatePlan`: `update | up-to-date | none`),
  `decideUpdatePlan` `:164-171`, `getUpdatePlan` `:240-282`, каскад `UPGRADE_CASCADE` (сейчас пуст,
  `:87`). Отдаётся `GET /dispatcher/update-plan` (`routes/dispatcher.ts:28-44`) и
  `POST /dispatcher/checkin` (`:48-66`, `advice: null`). Им пользуются заглушка
  (`stub-updater/main.go:96`) и Android (`android-app/src/core/selfUpdate.ts:32-52`); десктопный
  `dispatcherClient.ts:10-27` шлёт checkin и **ответ не читает**.

## 2. Холодная пересборка реплики

- `pullFullState` = обёртка с меткой пересборки: `markRebuildStarted` → `pullFullStateImpl` →
  `finally markRebuildFinished` (`syncService.ts:6776-6783`). `pullFullStateImpl` (`:6691-6766`) по
  каждой таблице `FULL_STATE_SYNC_TABLES_PRIORITIZED` листает `GET /ledger/state/snapshot`
  (`:6660-6690`) и в конце ставит `LastPulledServerSeq = serverSeq` (`:6751`). Метка живёт в
  `sync.rebuild.startedAt`, TTL 6 ч (`sync/rebuildState.ts:36,51-71`) — нужна, чтобы счётчик
  «застряло» давал отсрочку (`syncService.ts:6382-6383`).
- Когда запускается: (а) холодный старт `since === 0` (`syncService.ts:7432, 7538-7539`);
  (б) явный `fullPull` — команды сервера `force_full_pull` / `force_full_pull_v2` / `deep_repair`
  (`clientAdminService.ts:265-309`, метка `:262-263, 394`), IPC `sync:fullPull`
  (`authAndSync.ts:291-331`), `sync:resetLocalDb` → `resetLocalDatabase` (`:332-353`);
  (в) `repairReplica` при курсоре выше головы журнала (`syncService.ts:6849-6868`);
  (г) push-конфликт/зависимость — `resetSyncState` + `pullAll(0)` **без** снапшота и без чистки таблиц
  (`:7101-7146`).
- Что с локальной очередью: в полном pull сначала push (`:6884-7391`), затем
  `exportPendingRowsToDisk(db,'full_pull')` в `pending-export-*.json` в userData (`:6031-6083,
  6018-6019`); если экспорт не удался — pull прерывается (`:7406-7415`). Затем
  `clearLocalSyncTablesForFullPull` удаляет 11 таблиц (`note_shares, user_section_access, users,
  attribute_values, operations, user_presence, chat_messages, notes, audit_log, entities,
  attribute_defs, entity_types`; `chat_reads` намеренно не чистится; `:764-795`), идёт снапшот, потом
  `replayPendingExports` (`:7566` и в `finally` `:7670-7675`): строки возвращаются
  `INSERT OR REPLACE` со `sync_status='pending'`, LWW-пропуск если локальная `updated_at` ≥
  выгруженной (`:6132-6145`); при частичном провале файл помечается «keep» и не удаляется
  (`:6158-6168`). При пересборке БД (`resetLocalDatabase`, `:6231-6268`) экспорт обязателен до
  удаления файла (`:6238`), админу уходит critical-сообщение `local_db_rebuild` (`:6195-6225, 6631`).
  Оператор видит баннер `data-pending-export-banner` (`App.tsx:7521-7593`).

## 3. Журнал дырок pull (M179)

- `applyPulledChanges` `default` считает неизвестные таблицы (`syncService.ts:4172-4177`) и пишет их
  в `sync.pullGaps` через `recordPullGaps` (`:4181-4189`; `sync/pullGaps.ts:30-36, 119-137`; ключ
  `settingsStore.ts:59-60`). Курсор при этом всё равно сдвигается (`:6829`; `pullGaps.ts:9-14`).
- Добор в начале синка при `since > 0` (`syncService.ts:7482-7535`): для дырки с `lastAttemptAt`
  старше 10 мин (`pullGaps.ts:36,110-112`) берётся 1 строка `pullStatePage(gap.table, null, 1)`
  (`:7485`); если сборка всё ещё не знает таблицу — запись остаётся в журнале до следующей попытки
  (`:7502-7505`); если пусто — дырка удаляется (`:7487-7490`); иначе листается весь снапшот таблицы
  без движения глобального курсора и запись чистится (`:7506-7528`).
- Итог для старого клиента: строки выброшены, в логе `pull gap table=… still unknown to this build`,
  данные недостижимы до обновления (`docs/gotchas/M179.md:6-11`). Оператору журнал дырок **не
  показывается**.

## 4. Что видит оператор при сбое синка

- Ошибка синка: `emitSyncProgress('error', …)`, при офлайне `'offline: waiting for network recovery'`
  (`syncService.ts:7632-7657, 7682`); UI — в шапке на 5 с `summary:'Ошибка синхронизации'`
  (`App.tsx:2162-2166`), больше нигде; постоянного баннера нет. Модалка «Полная синхронизация»
  показывает текст ошибки `fullSyncUi.error` (`App.tsx:5594-5682, 5667-5678`).
- **Экрана/диалога «требуется обновление» нет**: искал «требуется обновление|обновите|upgrade
  required|426» в `electron-app/src` — единственное сообщение про обновление в UI — подпись
  `syncRejected.ts:33-35`.
- Работать офлайн можно: реплика локальная, правки пишутся в SQLite со `sync_status='pending'`
  (напр. `entityService.ts:541-560`), автосинк раз в 60 с (`syncControl.ts:17`,
  `registerIpc.ts:129`); блокирующего гейта по недоступности сервера нет (только `AuthPage.tsx:113`
  «Нет связи с сервером» при входе). «Застряло» — админское, не операторское
  (`App.operatorCriticalMessages.guard.test.ts:30-38`).

## 5. Отвергнутые строки и карантин

- Классификация отказа: `skippedRowAction` (`sync/skipReasonPolicy.ts:33-37`) →
  `reserved` / `superseded` / `permanent` / `dependency`; `forbidden:*` — permanent
  (`backend-api/src/services/sync/ledgerTxService.ts:30`). Permanent: `markPendingError` +
  `quarantineRows` в `sync.blockedRows` (`syncService.ts:7299-7339, 2233-2246`;
  `sync/blockedRows.ts:22-48`, cap 500), critical-сообщение `blocked_rows` (`:7329-7337`). Причина —
  в `BlockedRow.reason` (`blockedRows.ts:28-34`).
- Карантин не воскрешается `recoverErroredRows` (`syncService.ts:1274-1293`, гард `:1280-1283`).
  Выход: `releaseBlockedRowsWithDependency` (`:2256-2292`) — запись снимается, если строка больше не
  `error` (оператор поправил/удалил → `stale`, `:2266-2272`), либо если появилась зависимость (только
  для строк с `dependency`, `blockedRows.ts:158-181`).
- `forbidden:*` на `attribute_values` против `operations`: в баннере (`App.tsx:7599-7628`,
  `rejectedRows` из последнего синка, до 10, `syncService.ts:7236-7238`) кнопка «Отбросить» рисуется
  **только** для `r.table === 'operations'` (`App.tsx:7613`); IPC `sync:dropRejectedRow` пускает
  только `Operations`, делает `softDeleteOperation` и вычищает запись из `sync.blockedRows`
  (`authAndSync.ts:125-143`). Для `attribute_values` канала нет; переотправка возможна только
  перезаписью поля оператором — локальный `update(attributeValues).set({…, syncStatus:'pending'})`
  (`entityService.ts:541-548, 551-560`) сбрасывает `error` → карантинная запись снимается как stale
  (`:2269-2272`) и строка уходит в push снова. Для `forbidden:frozen_eav_attr:*` подпись прямо
  говорит «обновите программу, повтор не поможет» (`syncRejected.ts:33-35`).

## Покрытие разведки

- `dimensions_done`: 1 (источник версии, циклы, `pending-update`, кнопка, план сервера, кто его
  читает) · 2 (обёртка `pullFullState`, триггеры, экспорт/чистка/реплей pending, LWW, сброс БД) ·
  3 (запись дырки, добор, поведение незнающего клиента) · 4 (UI ошибки, отсутствие экрана
  «требуется обновление», 426, офлайн-работа) · 5 (карантин, выходы, drop только для `operations`,
  переотправка `attribute_values`).
- `dimensions_failed`: живое поведение на стенде/проде не проверялось (только код и доки); состав
  `FULL_STATE_SYNC_TABLES_PRIORITIZED` / `FULL_STATE_DEFERRED_TABLES` не смотрелся; веб-админка и
  Android в части пересборки/карантина не проверялись; длительность снапшота не измерялась.

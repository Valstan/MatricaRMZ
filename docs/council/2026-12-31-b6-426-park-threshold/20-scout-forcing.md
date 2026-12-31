# 20 — Разведка: механика 426, версия клиента, что сервер знает о парке

Факты разведчика (read-only). Прод-значение `SYNC_V2_ENFORCE` разведчик не проверял — его проверил
ведущий: на проде `SYNC_V2_ENFORCE=1` (31.12.2026).

## 1. Сервер: где 426

- `backend-api/src/routes/ledger.ts:462-480` — **единственное** место с 426 во всём `backend-api/src`.
  `GET /ledger/state/changes`: env читается на каждый запрос (`:463`), `sync_protocol_version` в query
  опционален (`:469`), при отсутствии считается `1` (`:473`); при `SYNC_V2_ENFORCE==='1'` и версии
  `< 2` — `426 {ok:false, error:'требуется обновление протокола синхронизации',
  required_sync_protocol_version:2}` (`:474-480`). Проверка стоит **до** авторизации (`:481-482`).
- **Не гейтятся 426:** `/ledger/state/snapshot` (`ledger.ts:325`), `/state/query` (`:161`),
  `/state/wait` (`:568`), `POST /tx/submit` (`:88`).
- Другие отказы старому клиенту: push `POST /tx/submit` → `409 {error:'schema_outdated',
  action:'pull_schema'}` при несовпадении `schema_fingerprint` (`ledger.ts:115-125`, поле опционально
  `:98`); `GET /diagnostics/sync-schema` отдаёт урезанную схему клиентам `< 3.5.0`
  (`routes/diagnostics.ts:271-284`) и без unique-колонок `< 3.20.0`
  (`services/diagnosticsSchemaService.ts:142`); `POST /admin/clients/:id/sync-request` → `409` на
  `reinstall`, если у клиента нет watchdog (`routes/adminClients.ts:130-138`, порог
  `2026.622.1241` — `shared/src/domain/watchdog.ts:10-18`).
- ENV задокументирована `docs/OPERATIONS.md:69`; стенд verifier ставит `SYNC_V2_ENFORCE=1`
  (`.claude/skills/verifier-electron/scripts/setup-env.ps1:60`).

## 2. Клиент: что шлёт и что делает на 426

- `electron-app/src/main/services/syncService.ts:306` —
  `SYNC_V2_ENABLED = String(process.env.MATRICA_SYNC_V2 ?? '1') !== '0'` (по умолчанию включён).
- Pull: `syncService.ts:6786-6788` — `GET /ledger/state/changes?since=&limit=&client_id=&sync_protocol_version=2`.
  Заголовков версии нет — только `Authorization: Bearer` (`:928-954`).
- 426: `syncService.ts:6796-6803` — лог и `throw new Error('sync protocol upgrade required: <body>')`,
  спецобработки нет; ловится общим `catch` прогона (`:7632-7657`) → `emitSyncProgress('error')`
  (`:7649`), критичный лог `sync failed: …` (`:7650-7656`).
- `syncManager.ts:518-522` — `state='error'`, `lastError`/`lastFailureReason` (пишется в базу
  `:532-536`), backoff по `consecutiveErrors` (`:557-570`).
- **Push идёт до pull** (`syncService.ts:7536-7545`): очередь не копится, pending уходят, курсор
  `LastPulledServerSeq` не сдвигается (обновляется только после успешного pull, `:6829`). Полный пулл
  идёт через `/ledger/state/snapshot` (`:6667`), long-poll — `/ledger/state/wait` (`:6317`); оба 426 не
  гейтятся ⇒ **426 блокирует только инкрементальный pull**.
- UI: `renderer/src/ui/App.tsx:2162-2166` — `summary:'Ошибка синхронизации'` на 5 с, затем гаснет;
  постоянного красного состояния нет (`shellV3/V3TabShell.tsx:133` — только `idle|syncing|done`).
  Отдельно — алерт «очередь застряла» по возрасту pending
  (`main/ipc/register/authAndSync.ts:160-205`).

## 3. Версия клиента на сервере

- Пишет `GET /client/settings` (heartbeat): `routes/clientSettings.ts:125-147` (query `version`),
  запись — только при `verdict.trusted` (`:240-250`) → `clientSettingsService.ts:221-247`
  (`lastSeenAt=now`, `lastVersion=args.version`); watchdog-опрос строку не трогает
  (`clientSettings.ts:190-202`). Колонки: `database/schema.ts:428-429`.
- Клиент шлёт: `main/services/clientAdminService.ts:206` —
  `/client/settings?clientId=&version=${version}&hostname=&platform=&arch=…`.
- **Гейт по версии уже строится на этом поле:** `services/forcedUpdateService.ts:76-117` (проход по
  парку по `lastVersion`/`lastSeenAt` → команда `reinstall` в слот `sync_request_type`; правило —
  отставание ≥2 релизов, `shared/src/domain/forcedUpdate.ts:21,130-194`, без понятия «минимальная
  версия»); `adminClients.ts:132`; `scripts/blankSyntheticCodes.ts:100,111-119` (`MIN_CLIENT_VERSION`);
  `diagnostics.ts:280-281`. Отдельной константы «минимальная версия синка» нет.

## 4. История: кто шлёт протокол 2

- `git log -S SYNC_V2_ENABLED --oneline --all` → только `a2708eef` (initial snapshot) и `963a0b99`
  (docs); `-S SYNC_V2_ENFORCE` → docs + `a2708eef`. История репо начинается 2026-06-30
  (`a2708eef` = `v2026.630.1141`), и в нём уже есть `SYNC_V2_ENABLED` и `&sync_protocol_version=2`
  (`a2708eef: syncService.ts:2805,2817`).
- Проверены теги `v3.1.0`, `v3.58.0`, `v3.135.0`, `v3.176.0` — во всех `SYNC_V2_ENABLED` по умолчанию
  `'1'`. Все сборки, попавшие в git-историю, шлют протокол 2; сборки до 2026-06-30 вне истории.
- Документы: «весь живой парк уже шлёт v2» (`docs/plans/b3-r3-surface.md:172`).

## 5. «Минимальная поддерживаемая версия» в обновлении

- **Нет.** `routes/updates.ts:30-101` (`/latest`, `/status`, `/latest-meta`, `/latest.torrent`,
  `/file/:name`) отдают только последнюю версию/файл; `/latest-meta` без `current` — заглушка
  (`:58-71`).
- `routes/dispatcher.ts:28-44` (`/update-plan`) и `:48-67` (`/checkin`): исходы только
  `'up-to-date' | 'update' | 'none'` (`services/updateDispatcherService.ts:54-56`), `advice` всегда
  `null` (`dispatcher.ts:62`).

## Покрытие разведки

- `dimensions_done`: `routes/ledger.ts`, `routes/clientSettings.ts`,
  `services/clientSettingsService.ts`, `services/forcedUpdateService.ts`,
  `shared/src/domain/forcedUpdate.ts`, `routes/updates.ts`, `routes/dispatcher.ts`,
  `services/updateDispatcherService.ts`, `routes/adminClients.ts`, `routes/diagnostics.ts`,
  `syncService.ts` (pull/426/ошибки/push), `syncManager.ts`, `renderer/App.tsx`, `authAndSync.ts`;
  grep по `426`, `sync_protocol_version`, `min_version`, `last_version`; git log/tag-проверка.
- `dimensions_failed`: прод-среда не читалась (значение `SYNC_V2_ENFORCE` — проверил ведущий:
  `=1`); парк не перемерялся (взят замер 31.12.2026); `android-app/src` и `web-admin` построчно не
  проверялись; сборки старше 2026-06-30 вне git-истории.

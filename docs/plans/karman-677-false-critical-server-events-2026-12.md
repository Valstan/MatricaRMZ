# Нитка: плановый рестарт и «серверные таблицы вне контракта» — две ложные «критичные ошибки сервера» (промт КАРМАНА #677)

**PR:** [#2284](https://github.com/Valstan/MatricaRMZ/pull/2284) (промт КАРМАНА #677), слит squash `fddbc55a` (CI 11/11 зелёные); закрывающие документы — PR #2285; **промт #677 в архиве КАРМАНА**. Правка ещё не выкачена — выкат и полевая приёмка за владельцем.

**Основание.** Промт КАРМАНА **#677** (02.12.2026): два события из «Критических событий», код `server.general.error`, источник — сервер, категория `backend`, серьёзность `error`.

1. **10:28:33** — `graceful shutdown: drain timed out, exiting`, `metadata: { signal: "SIGTERM" }`.
2. **10:28:46** — `db tables with sync columns are not in SyncTableName: service_price_history, service_price_orders`, `metadata: { tables: [...], mode: "warn" }`.

Оба события — **ложные тревоги**, и оба пришли с одного планового рестарта бэкенда на проде
(выкатка 02.12 в 10:27, откатная копия `.deploy-backup/20261202-102751` — см. нитьку #635 в
[`SESSION_HANDOFF.md`](../SESSION_HANDOFF.md)). Событие 1 повторялось на **каждой** выкатке
(зафиксировано в [`docs/machines/es-vps.md`](../machines/es-vps.md): «graceful shutdown: drain timed out»
в логе primary при остановке прежнего инстанса — при выкатках 3.114.0, 3.115.0, 3.116.0),
событие 2 — с 15.09, и оно же было в открытом пункте PENDING с 22.09.

**Почему это дошло до владельца.** `logError` в обоих местах ⇒ `ingestServerLogForCriticalEvent`
(`level: 'error'`, `critical: true`) ⇒ событие `server.general.error` с серьёзностью `error` ⇒
правило корзины промтов `{ code: 'server.', severity: 'error', prefix: true }`
(`backend-api/src/services/criticalEventsKarmanService.ts:103`) уносит его в корзину КАРМАНА
как заявку разработчику. Плановый рестарт и зафиксированное состояние схемы приходили
в «Критические события» как авария — ровно тот класс, который в нитке #675 уже закрывали
(«ложная тревога обесценивает ленту»).

## Разбор события 1 — «drain timed out» при плановой остановке

Цепочка (все места — по коду):

1. systemd шлёт **SIGTERM** при рестарте сервиса (`backend-api/src/index.ts:213`).
2. Обработчик зовёт `server.close()` и ставит таймер принудительного выхода **15 с**
   (`backend-api/src/index.ts:200-208`). `server.close()` завершается, когда все соединения
   закрыты; `closeIdleConnections()` (`index.ts:211`) закрывает только ** idle**-сокеты.
3. Ждущий запрос синка **`GET /state/wait`** держит соединение открытым до конца окна:
   `timeout_ms ?? 25_000` (`backend-api/src/routes/ledger.ts:566`) ⇒ **25 с > 15 с окна остановки**.
   Клиент это окно и просит: `WAKE_HOLD_MS = 25_000`
   (`electron-app/src/main/services/syncManager.ts:36`), а схема маршрута допускает и 60 с.
   Пока клиент ждёт, его сокет живой ⇒ `server.close()` не завершается ⇒ таймер срабатывает.
4. Принудительный выход пишется `logError('graceful shutdown: drain timed out, exiting')`
   (`backend-api/src/index.ts:201`) ⇒ событие `server.general.error` ⇒ лента владельца + корзина промтов.

То есть причина не «сервер завис», а **несоответствие двух окон**: окно ожидания запроса (25 с)
длиннее окна остановки (15 с). Ошибка при этом ложная: запрос отпускается штатно, данные не теряются,
клиент просто спросит снова.

## Разбор события 2 — «db tables with sync columns are not in SyncTableName»

- Сторож схемы синка при каждом старте бэкенда сверяет таблицы БД с колонками транспорта
  (`sync_status`, `last_server_seq`) с контрактом `SyncTableName`
  (`backend-api/src/services/sync/syncSchemaGuard.ts:57-79`).
- Таблицы `service_price_orders` и `service_price_history` несут sync-колонки **от шаблона**
  (миграция `0095_service_price_orders.sql:20-21,41-42`), но в контракт **не входят и не войдут**:
  это серверные таблицы, клиент ходит к ним по REST (`backend-api/src/routes/servicePricing.ts`),
  реплики на клиенте нет вовсе (ноль вхождений `service_price*` в
  `electron-app/src/main/database/{schema.ts,migrate.ts}`), единственный писатель — серверный
  `servicePricingService.ts`.
- Сторож писал это `logError` ⇒ событие `server.general.error` ⇒ лента владельца + корзина промтов.
  Режим сторожа — `warn` (умолчание `MATRICA_SYNC_GUARD`), то есть **старт не ронялся**, но ложная
  «критичная ошибка сервера» летела в ленту при **каждом** старте.
- Пункт висел в PENDING с 22.09 (`docs/pending/dve-servernye-tablitsy-s-sync-kolonkami-vne-kontrakta.md`)
  с тремя путями; рекомендован был путь 1 (снять колонки) — он требует миграции на проде.

**Глобальная линза:** дубли не заводим. Готовые места уже есть — сторож схемы синка
(`services/sync/syncSchemaGuard.ts`) и его список исключений с причинами
(`services/sync/syncUnpublishedRowsGuard.ts` → `SKIPPED_SYNC_TABLES`, где эти две таблицы уже
записаны как «вне контракта»). Нужен **один** список на двоих, а не второй такой же; новый модуль
(`serverOnlySyncTables.ts`) — единственный новый файл, по образцу уже существующих сторожей.
Лента тревог — `services/criticalEventsService.ts` (фильтр «что вообще является событием»),
корзина промтов — `services/criticalEventsKarmanService.ts`.

**Заводская линза:** участок — серверная схема синхронизации и жизненный цикл сервера, не поток
подбора деталей · кормит ли затор — нет · не ломает ли инвариант — нет: «строка уезжает на сервер»
и «цена услуги приезжает в карточку» остаются в силе; правка трогает только то, как сервер
**записывает** о своей остановке и о состоянии схемы.

## Что сделано

### Событие 1 — остановка сервера перестаёт быть «критичной ошибкой»

- **`backend-api/src/services/sync/ledgerSeqWatch.ts`** — новый `releaseAllLedgerSeqWaiters()`:
  отпускает всех ожидающих разом (`{ changed: false, seq }` — штатный пустой ответ, клиент спросит
  снова). Окно остановки перестаёт зависеть от длины окна ожидания.
- **`backend-api/src/index.ts`** — обработчик остановки зовёт `releaseAllLedgerSeqWaiters()` до
  `server.close()`; принудительный выход пишется уровнем `warn` (в лог видно — в ленту тревог нет),
  с сигналом и длительностью ожидания в метаданных. Idle-сокеты закрываются повторно, пока сервер
  не закрылся: сокет освобождённого ожидания становится idle уже после `close()` (на Node 18 он
  держал бы остановку до конца окна).
- **`backend-api/src/services/criticalEventsService.ts`** — плановые события жизненного цикла
  (`graceful shutdown: …`) исключены из событий: остановка по SIGTERM — плановое действие,
  а не авария. Проверка стоит **до** флага `critical`, чтобы смена формулировки не вернула шум.

### Событие 2 — серверные таблицы вне контракта: законное состояние, а не ошибка

- **новый `backend-api/src/services/sync/serverOnlySyncTables.ts`** — единственный список
  «таблицы с sync-колонками, которые серверные по замыслу», с причиной на каждую.
- **`syncSchemaGuard.ts`** — решение вынесено в чистую функцию `evaluateSyncSchema()` (тестируется
  без БД): таблицы из списка ⇒ `info` с причиной (видно, но не ошибка); любая **другая** таблица с
  sync-колонками ⇒ по-прежнему `error` (сторож не слепнет); таблица из списка, попавшая в контракт,
  ⇒ `error` («список протух»).
- **`syncUnpublishedRowsGuard.ts`** — список исключений сторожа неопубликованных строк берёт
  те же таблицы из общего модуля (один источник правды на двоих).

## Масштаб на проде (read-only, 02.12.2026; прод не трогали)

Журнал `matricarmz-backend-primary` за 30 дней: `drain timed out` — **29** раз,
`are not in SyncTableName` — **37** раз. Первая тревога повторялась на каждом рестарте,
вторая — на каждом старте бэкенда. Node на боксе — **v22.23.2**.

## Живая проверка остановки (Node, реальный код ожиданий)

Стенд: HTTP-сервер с тем же маршрутом `/ledger/state/wait`, настоящий `waitForLedgerSeqAbove`
из собранного бэкенда, тот же порядок остановки, что в `index.ts` после правки.

| Сценарий | Результат |
|---|---|
| ожидания отпускаются (после правки) | клиент получил `200 {"changed":false}`, `server.close()` отработал за **514 мс** — «drain timed out» не было |
| ожидания не отпускаются (до правки) | дренаж не завершился за окно 15 с — сработал принудительный выход (ровно то, что видно на проде) |

## Критерии приёмки

1. `releaseAllLedgerSeqWaiters()` отпускает ожидание: `waitForLedgerSeqAbove` резолвится
   `{ changed: false }`, счётчик ожидающих — 0 (тест `ledgerSeqWatch.test.ts`).
2. Строка `graceful shutdown: drain timed out, exiting` **не заводит** событие в «Критические события»
   ни на уровне `error`, ни на уровне `warn` (тест `criticalEventsService.test.ts`).
3. Событие `server.general.error` на **настоящей** серверной ошибке по-прежнему заводится
   (тот же тест — сторож не слепнет).
4. `evaluateSyncSchema()`: две серверные таблицы ⇒ не ошибка; посторонняя таблица с sync-колонками ⇒
   ошибка; серверная таблица в контракте ⇒ ошибка «список протух» (тест `syncSchemaGuard.test.ts`).
5. Списки сторожей согласованы: каждая таблица из `serverOnlySyncTables` значится в исключениях
   сторожа неопубликованных строк (тест-контракт существующего `syncUnpublishedRowsGuard.contract.test.ts`).
6. Локальные гейты зелёные: `corepack pnpm -r typecheck`, `corepack pnpm -F @matricarmz/electron-app typecheck:test`,
   `corepack pnpm -r lint`, `corepack pnpm -r test`; CI на PR зелёный.

## Границы

- **Тронуто:** `backend-api/src/index.ts`, `backend-api/src/services/criticalEventsService.ts`,
  `backend-api/src/services/sync/{ledgerSeqWatch.ts,syncSchemaGuard.ts,syncUnpublishedRowsGuard.ts}`,
  новый `backend-api/src/services/sync/serverOnlySyncTables.ts`, тесты рядом с ними,
  документы репо (`SESSION_HANDOFF`, `PENDING_FOLLOWUPS`, `COMPLETED`, `CODEBASE_MAP`), этот план.
- **Не тронуто:** схема БД и миграции (путь 1 из PENDING — снять колонки — требует миграции на проде
  и остаётся за владельцем), клиент (`electron-app/`), `shared/`, прод, реальные ключи и аккаунты.
- **Прод не трогали:** ни деплоя, ни миграций, ни команд машинам парка.

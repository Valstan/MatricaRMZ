# 🟡 Снимок диагностики: 504 на маршруте снимков — «снимок не отправлен» (промт КАРМАНА #1441) 🗓 since:2026-12-07

🗓 since:2026-12-07 · нитка «Критическое событие: клиент отправил событие с критичным флагом — diagnostics snapshot not sent (504)»
(промт КАРМАНА **#1441**; разбор по журналам шлюза и по коду, починка горячего пути и честной формулировки)

**Суть в одну строку:** снимок диагностики **дошёл** — сервер сохранил его в 00:00:21, — а **ответ** на него шлюз не дождался и отдал `504` в 00:00:51. Надпись клиента «снимок не отправлен» была неправдой: по ней разбор уходил читать несуществующую потерю данных, а владелец получал тревогу о беде, которой не было.

---

## 1. Что показали журналы (прод, только чтение)

**Журнал ошибок шлюза** (ротированный `matricarmz_error.log.1`):

```
2026/12/07 00:00:51 [error] upstream timed out (110: Connection timed out) while reading response header from upstream,
request: "POST /diagnostics/consistency/report HTTP/1.1", upstream: "http://127.0.0.1:3001/diagnostics/consistency/report"
```

Это не «сервер упал» и не «запрос не дошёл»: шлюз **дождался ответа от бэкенда 30 секунд** и не получил его. Истёк дефолтный `proxy_read_timeout 30s` из catch-all блока `location /` — спец-блока для `/diagnostics/` в конфигурации не было.

**Журнал доступа:** в 00:00:51 — `"POST /diagnostics/consistency/report" 504 569`. Тот же маршрут отдавал 504 и раньше: 24.11 09:28, 25.11 01:56, 27.11 01:50, 29.11 01:39, 03.12 02:06 ⇒ причина **рекуррентная**, а не разовый сбой. Соседние 504 того же класса: `PATCH /auth/ui-profile` (23.11, 02.12).

**Снимок в базе лежит.** В окне 00:00:40–00:01:10 клиентского снимка нет (он и не мог сохраниться после 504), но есть снимок **00:00:21** от той же машины ⇒ сервер **успел сохранить** снимок до истечения таймаута. Не дошёл только ответ.

**Журнал клиента PC79:**

```
00:00:50 diagnostics snapshot not sent {"status":504}
slow sync phases total=52356ms … diagMs=50213
main thread stalled during sync: max=20216.5ms
```

Клиент ждал ~50 с, тогда как шлюз отдал 504 на 30-й секунде (у клиента таймаут запроса 60 000 мс × 3 попытки).

---

## 2. Почему маршрут не укладывался в 30 секунд

Горячий путь ответа `POST /diagnostics/consistency/report` (`backend-api/src/routes/diagnostics.ts`):

1. `storeClientSnapshot` — запись снимка (быстро, это upsert);
2. `evaluateAutohealForClient(clientId)` — **а вот тут был разбор всего парка**: сервис автолечения звал `getConsistencyReport()`, который читает **1000 клиентских снимков** (с их `payloadJson`), **5000 строк** `client_settings`, **5000 строк** `sync_state` и **4000 записей** автолечения — ради решения по **одной** машине;
3. `getLedgerLastSeq` → `readRebuildState` → `stuckPendingReportFromSnapshotTables` → `raiseStuckPendingAlert` — дёшево.

Стоимость флотного отчёта на боксе с 1.5 ГБ RAM (свободно 6 МБ, swap нет) и неубираемой таблицей снимков — десятки секунд. Маршрут снимков шлёт **каждая машина раз в 10 минут**, то есть тяжёлый разбор повторялся десяток раз за цикл.

Дополнительно: `latestSnapshot(scope, clientId)` строил **две** выборки — на 1000 строк и на одну — и первую отбрасывал; на горячем пути это лишняя выборка снимков всего парка.

**Замеры на проде (read-only):** `latestSnapshot` (1000 строк) — 15 мс; `getAutohealStatesForClients` — 3.9 мс; `client_settings` + `sync_state` — 1.7 мс. То есть быстрые отдельные запросы — дорого обходился именно **разбор всего парка** и **лишняя выборка**.

---

## 3. Что сделано кодом (PR #2382)

| Место | Что | Зачем |
|---|---|---|
| `backend-api/src/services/diagnosticsConsistencyService.ts` | новый `getConsistencyReportForClient(clientId)` — отчёт по **одной** машине: её снимок, её настройки, её состояние синка | маршруту снимков нужен только снимок машины, а не весь парк |
| там же | `latestSnapshot` больше не строит отбрасываемую выборку на 1000 строк | минус одна тяжёлая выборка на каждый запрос |
| `backend-api/src/services/diagnosticsAutohealService.ts` | `evaluateAutohealForClient` берёт отчёт по своей машине; **пересчёт** серверного снимка на горячем пути убран (нет снимка — решение откладывается, причина `server_snapshot_missing`) | пересчёт читает журнал целиком — это и есть та работа, что роняла шлюз; серверный снимок и так пишет планировщик раз в 10 минут |
| `electron-app/src/main/services/sync/diagnosticsReporter.ts` | надпись **«diagnostics snapshot not acknowledged»** вместо «not sent»; в метаданные добавлены `clientId` и `gatewayTimeout` | клиент знает, что не пришёл **ответ**, а не что не дошёл снимок; машина названа — запись в корзине больше не «безымянная» |
| `backend-api/src/services/criticalEventsService.ts` | свой код события `client.diagnostics.snapshot_not_acknowledged` («Сервер не ответил вовремя на снимок диагностики») | запись читается как «сервер не успел», а не как безымянное «критичное событие клиента» |
| `backend-api/src/services/criticalEventsKarmanService.ts` | код добавлен в перечень корзины промтов + свой playbook | сигнал владельцу сохранён (тот же канал, что был), но теперь он врёт правду |
| `deploy/nginx/matricarmz-backend.conf` | спец-блок `location ^~ /diagnostics/` с таймаутом 60 s (по образцу `/reports/`) | даже при медленном сервере шлюз не отрежет ответ на 30-й секунде |

Флаг `critical` у клиентской записи **оставлен**: «сервер не ответил вовремя» — настоящий сбой, и он должен быть виден владельцу. Ложной была **формулировка**, а не сам факт.

---

## 4. Что осталось за владельцем

1. **Выкатка бэкенда** (релиз) — без неё серверная часть правки на проде не работает.
2. **Выкатка конфигурации шлюза** — `deploy/nginx/install.sh` (нужен sudo). Источник истины — `deploy/nginx/matricarmz-backend.conf` в репо; на проде пока дефолтные 30 s.
3. **Развилки из [`korzina-promtov-dyry-i-gotovnost-267.md`](korzina-promtov-dyry-i-gotovnost-267.md) §2 и §3 — не решены.** В этой нитке починен **конкретный** случай («снимок не подтверждён»): машина названа и формулировка честная. Общие развилки (ложные `critical: true` у успешных бэкапов; неназванная машина в остальных местах) — как были, так и остались: выбор варианта А/Б/В за владельцем.
4. **Рост `diagnostics_snapshots`**: на 07.12 — 231 597 строк / 228 МБ, а на боксе свободно ~1.9 ГБ. **Уточнение после разбора (отдельный тик нитки, 07.12): уборка по возрасту существует.** Решение владельца 04.09.2026 — 90 дней по scope'ам `server` / `client` / `ai_agent_event`; джоб `backend-api/src/services/diagnosticsRetentionService.ts` подключён и есть в прод-теге `v3.159.0`. То есть 228 МБ — это не «уборки нет», а остаток правила плюс те scope'ы, под которые правила нет. Что именно лежит в таблице, теперь снимается инструментом `diagnostics:snapshots`; решение по scope'ам без правила и сам прогон уборки на проде — за владельцем (см. §5).
5. **Повтор запроса на 504** — клиент 504 не повторяет (`fetchWithRetry` повторяет только сетевые ошибки и статусы из `retryOnStatuses`). Повтор безопасен (снимок — upsert), но и не нужен: снимок и так уходит раз в 10 минут. Сделано намеренно не в этой нитке.

---

## 5. Хранение снимков: что сделано кодом и что осталось за владельцем

План нитки — [`plans/diagnostics-snapshot-retention-1441.md`](../plans/diagnostics-snapshot-retention-1441.md).

**Сделано кодом (отдельный тик нитки, этот PR):**

- `backend-api/src/services/diagnosticsRetentionService.ts` — уборка **порциями** по 2000 строк (было: один `DELETE` на все подходящие строки и массив из сотен тысяч id в Node). Правило владельца — 90 дней, те же три scope'а — **не изменилось**.
- Там же `summarizeDiagnosticsSnapshots()` — сводка по каждому scope'у (строки, байты payload'ов, самая старая и самая новая строка): «что в таблице» стало измеримым, а не «заметили по месту».
- `backend-api/src/scripts/diagnosticsSnapshotCleanup.ts` — инструмент владельца: `pnpm -F @matricarmz/backend-api diagnostics:snapshots` (сухой прогон: сводка по scope'ам и «сколько строк попадёт под правило») и `… diagnostics:snapshots:apply` (снос порциями). `VACUUM FULL` — отдельный явный флаг: место на диске возвращает только он, и он переписывает таблицу под замком.
- `backend-api/src/services/aiAgentChatLearningService.ts` — метка состояния `ai_agent_chat_state` больше не копит историю: её читает только свежайшая строка.

**За владельцем:**

- **Правило для scope'ов, под которые срока нет.** Сейчас без правила: `ai_agent_assist`, `ai_agent_assist_error`, `ai_agent_metrics`, `ai_agent_rag_fact`, `ai_log_analysis_metrics`, `ai_agent_chat_corpus`. Продлить ли на них 90 дней — решение владельца; отдельно: корпус чата `ai_agent_chat_corpus` **читателя в коде не имеет**, и решение по нему уже записано в [`dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md`](dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md) («сносить джоб или довести до потребителя») — я его не переигрываю.
- **Сам прогон уборки на проде:** сначала сухой прогон (цифры), потом `--apply` по решению владельца; при необходимости — `--vacuum-full` в окно без снимков. Прод не трогаю: это шаг владельца.

---

## 6. Куда смотреть

- Маршрут — `backend-api/src/routes/diagnostics.ts` (`/consistency/report`).
- Отчёт — `backend-api/src/services/diagnosticsConsistencyService.ts` (`getConsistencyReportForClient`, `buildClientReport`).
- Автолечение — `backend-api/src/services/diagnosticsAutohealService.ts` (`evaluateAutohealForClient`).
- Клиент — `electron-app/src/main/services/sync/diagnosticsReporter.ts` (`sendDiagnosticsSnapshot`).
- Классификация и корзина — `backend-api/src/services/criticalEventsService.ts`, `backend-api/src/services/criticalEventsKarmanService.ts`.
- Хранение и уборка — `backend-api/src/services/diagnosticsRetentionService.ts`; инструмент замера/чистки — `backend-api/src/scripts/diagnosticsSnapshotCleanup.ts` (`diagnostics:snapshots` / `diagnostics:snapshots:apply`).
- Шлюз — `deploy/nginx/matricarmz-backend.conf` (источник истины), выкат — `deploy/nginx/install.sh`.
- Грабля по симптому — [M274](../gotchas/M274.md).

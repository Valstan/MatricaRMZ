# Классы отказа синхронизации — сводка по боевому журналу

**Источник:** боевой сервер, `~/MatricaRMZ/backend-api/logs/critical-events.ndjson`,
окно 30.11.2026 03:00 — 02.12.2026 21:45 UTC. Всего 3336 событий, из них
синхронизация — 166.

**Логины сотрудников в сводке не приводятся** (ПДн: AGENTS.md §«Персональные данные
сотрудников», brain D-041) — машины названы по имени хоста, клиенты без имени —
по `client_id`.

---

## Сводка по классам

| Класс | Событий | Где в коде | Причина | Что делаем |
|---|---:|---|---|---|
| `sync conflict rows skipped` | **76** | `backend-api/src/services/sync/applyPushBatch.ts:734` | серверная копия строки новее присланной (построчный отказ по LWW) | причина названа `lww_rejected` в `main` (нить #633, PR #2269) → клиент снимает `pending`; на проде `v3.152.0` — безымянный отказ ⇒ нужен релиз |
| `sync stale rows rejected (LWW guard)` | **16** | `applyPushBatch.ts:686` | строка отвергнута как устаревшая (`cur.updatedAt > r.updated_at`) | то же: `lww_rejected` → клиент снимает `pending`, серверная версия приедет pull'ом |
| `client.sync.stuck_pending` | **49** | клиент: `electron-app/src/main/services/syncManager.ts` | очередь отправки не уходит (безымянный отказ `conflict` + счётчик пересборки) | нить #633 (PR #2269) — имя причины; нить #687 (PR #2286) — метка пересборки; **в этой нитке** — отказ виден в `client-*.log` |
| `server.sync.unpublished_rows` | **2** | `backend-api/src/services/sync/syncUnpublishedRowsGuard.ts` | строки без номера журнала ⇒ инкрементальный pull их не привезёт (2739 строк `attribute_values`) | **лечится данными**: `sync:restamp -- --tables=attribute_values --all` (сначала dry-run). Запись в прод — по слову владельца (гейт #025) |
| `engine rmz numbers reconcile failed` | **0 на проде** (59 в журнале машины разработчика) | `backend-api/src/services/engineNumbersService.ts:293` | сверка падала на **vitest-моке** без `leftJoin`; падение писалось в боевой журнал | **исправлено в этой нитке**: мок учится JOIN-ам, тесты не пишут в боевой журнал, падение сверки — отдельное событие `server.sync.engine_numbers_reconcile_failed` |
| `sync reference rows skipped` | **0 на проде** (58 в журнале машины разработчика) | `backend-api/src/services/sync/entityReferenceGuard.ts:429` | записи тестового прогона (`PC54-test`) | **исправлено в этой нитке**: причина читается словами |
| `db tables with sync columns are not in SyncTableName` | 16 | `backend-api/src/services/sync/syncSchemaGuard.ts:135` | ложная тревога: `service_price_history`/`service_price_orders` — серверные таблицы, клиент ходит к ним по REST | закрыта нитью #677 (PR #2284), на проде ещё не выкачена |
| `graceful shutdown: drain timed out` | 10 | `backend-api/src/index.ts:201` | ложная тревога: окно запроса (25 с) длиннее окна остановки (15 с) | закрыта нитью #677 (PR #2284) |
| `llm: воркер MiniMax не ответил` | 197 | — | не про синхронизацию | — |

---

## 1. `sync conflict rows skipped` — 76 событий

По таблицам и машинам:

| Таблица | Событий | Машины |
|---|---:|---|
| `card_drafts` | 33 | PC76, DESKTOP-MIPD4TH, PC79 |
| `entity_types` | 27 | PC76, DESKTOP-MIPD4TH, PC79 |
| `erp_contract_payment_slots` | 13 | PC76, PC79 |
| `erp_engine_inventory_lines` | 2 | PC54 |
| `attribute_values` | 1 | PC76 |

Первое событие: `table=erp_engine_inventory_lines, conflicts=585, client_id=PC54-8dbf7022…`.
Последнее: `table=entity_types, conflicts=1, client_id=PC76-707884c0…`.

**Что значит для данных:** потерянного нет. Сервер оставил свою (новую) копию строки;
клиент по причине `lww_rejected` снимает `pending`, и серверная версия приходит
pull'ом.

**Почему строки всё же висели в очереди:** на проде `v3.152.0` сервер отдавал отказ
**безымянным** (`conflict`), а клиент `v3.152.0` безымянный отказ читал как «ждёт
зависимости» и держал строку в `pending` вечно. Имя причины приходит в `main`
(PR #2269) — нужен релиз.

## 2. `sync stale rows rejected (LWW guard)` — 16 событий

Таблица `entities`, по одной строке в событии. Машины: клиент
`494032a3-3549-4050-a9f2-720be5adfa59` (11 событий),
`b1aac85c-d77f-43c4-915e-faea527530ef` (4),
`b36f200d-c0b9-4a65-a838-3412844696b6` (1) — эти клиенты не передали имя машины.

Тот же класс и то же лечение: `lww_rejected` → снятие `pending`.

## 3. `client.sync.stuck_pending` — 49 событий, 9 машин

| Машина | Событий | Макс. строк | Таблицы (строк за событие) |
|---|---:|---:|---|
| PC76 | 15 | 563 | erp_engine_inventory_lines 830, attribute_defs 341, entity_types 246, operations 51, entities 42, audit_log 27, attribute_values 25 |
| PC78 | 11 | 78 | attribute_values 66, entities 59, erp_engine_inventory_lines 28, operations 3 |
| PC51 | 7 | 133 | erp_engine_inventory_lines 387, audit_log 14, operations 4, entities 4, attribute_values 3 |
| PC34 | 5 | 3 | audit_log 13 |
| PC79 | 3 | 130 | erp_engine_inventory_lines 129, entities 2, attribute_values 2, operations 1 |
| PC54 | 3 | 1677 | erp_engine_inventory_lines 2754, entities 7, operations 6 |
| COMPUTER | 2 | 141 | erp_engine_inventory_lines 255, entities 2, operations 2 |
| DESKTOP-MIPD4TH | 2 | 3 | audit_log 5 |
| PC63 | 1 | 22 | attribute_values 21, entities 1 |

Итого по таблицам: `erp_engine_inventory_lines` 4383, `attribute_defs` 341,
`entity_types` 246, `entities` 117, `attribute_values` 117, `operations` 67,
`audit_log` 59.

Последнее событие — 02.12.2026 07:42 UTC (PC79).

## 4. `server.sync.unpublished_rows` — 2 события (потеря данных)

02.12.2026 07:28 и 20:28 UTC: «Таблица attribute_values: не менее 1000 строки без
номера в журнале синхронизации (из них живых 1000). Такие строки лежат в базе, но
номер в журнале им не выдан, поэтому инкрементальный pull их парку не привезёт —
правки в них молча теряются».

Прямой счёт по прод-БД: **2739** строк `attribute_values` с `last_server_seq IS NULL`.
В других таблицах таких нет (`erp_engine_numbers` 0 из 2626, `entities` 0 из 6110).

Это единственный класс, где **данные действительно потеряны** (не «не уехали», а
«уехали в никуда»). Лечится данными, а не кодом — перештамповкой номеров.

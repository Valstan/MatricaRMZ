# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — трек B (D-281): заморозки C5, E5 и шаг 5 платежей в `main` (PR #2616, #2617, #2619); B5/B6 — проект DRAFT (PR #2621), B5a-1 (зеркало услуг) в `main` (PR #2622); следующий шаг — B5a-2.
**Updated:** 2026-12-28 (DeepSeek Harness / deepseek-flash session, PC79)
**Branch:** `main`
**Last released version:** v3.172.0 на проде (27.12.2026)

## Текущая нитка: трек B (D-281) — заморозки сделаны, идёт B5/B6

Письмо brain `2026-12-24-mandate-resume-track-b-freezes` (MUST, ack: line) — ответ отправлен:
`mailbox/to-brain/2026-12-28-track-b-c5-freeze-started.md` (ack + замер + инвентаризация + C5 PR #2616).
Отчёт о завершении всех трёх заморозок: `mailbox/to-brain/2026-12-28-track-b-freezes-done.md`.
Замер парка 27.12: 109 строк; 7д — 14 машин (`3.171.0`×10, `3.170.0`×2, `3.172.0`×2), 30д — 31,
90д — 67; все 30-дневные ≥ `3.101.0` (двери с `v3.64.0` есть). Инвентаризация —
[`plans/track-b-eav-writers-inventory-2026-12.md`](plans/track-b-eav-writers-inventory-2026-12.md).

Октябрьские планы C1–C4 / E1–E4 / платежи 1–4 фактически выкачены в `v3.64.0`; шапки
`contract-cutover-2026-10.md`, `contract-payments-strict-2026-10.md` и
`engine-cards-strict-2026-10.md` приведены к факту (C5/E5/шаг 5 — в `main`).

## Сделано в треке B (заморозки)

1. **C5** — готово, в `main` (PR #2616): гейт `isFrozenEavAttr`
   (сервер + клиент) по паре (тип, код), push-backstop, миграция `0161` (снос триггеров и
   `rebuild_erp_contract/counterparty`), EAV-след двери убран, клиентские писатели переведены
   на двери, `mergeCounterparties` выведен.
2. **E5** — готово, в `main` (PR #2617, squash `9a2c2ddd`): гейт `isFrozenEavAttr` (engine =
   `ENGINE_CARD_EAV_CODES`) в `setEntityAttribute` сервера/клиента + push-backstop, миграция `0162`
   (снос триггеров и `rebuild_erp_engine_card`), EAV-след убран, аудит статусов — на strict-пути,
   клиентские писатели (`arrival_date`, `contract_id`/`engine_note`, рекламационное зеркало) переведены,
   `engineDedupeService` и скрипты — на strict-дверь.
3. **Шаг 5 платежей** — готово, в `main` (PR #2619, squash `7a645694`): `contract_payments`
   добавлен в `FROZEN_EAV_ATTRS.contract` (гейт сервера/клиента + push-backstop), миграция
   `0163` сносит `trg_mirror_contract_payments_attr`, `mirror_contract_payments_attr()` и
   `sync_contract_payments(uuid,text)`; `canonicalizeContractSectionKeys` читает/пишет слоты
   strict-таблиц (`writeSyncChanges`) и привязки двигателей из `erp_engine_cards`;
   `backfillContractSectionTokens` читает строгие карточки; `EnginePaymentsTab` читает платежи
   из `contractPaymentsStore`, а не из EAV.
4. ✅ Ответ в `mailbox/to-brain` отправлен 28.12: `2026-12-28-track-b-c5-freeze-started.md`
   (ack + замер + инвентаризация + C5).
5. ✅ Директива brain `2026-12-24-canon-write-to-foreign-repo-on-request` (MUST, ack: line) —
   `AGENTS.md:64/72` приведены к норме D-170, ack отправлен (`2026-12-28-canon-write-to-foreign-repo-ack.md`, PR #2618).

## Следующий шаг

- **B5** (инструмент, услуги, складские справочники) и **B6** (вывод четырёх EAV-таблиц из синка) —
  проект заведён: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md)
  (DRAFT, разведка + порядок B5a–B5d/B6 + 5 открытых вопросов владельцу/brain).
  B5a-1 (услуги): зеркало `service` → `directory_services` + pull-only синк (миграция 0164) —
  в `main` (PR #2622, squash `4efc7d8b`); следующий шаг B5a-2 — переключить читателей на
  строгую реплику и заморозить EAV `service` после флипа записи (дверь/push услуг).
  B5a-2 начинать с разведки читателей услуг (`AdminPage`/`SimpleMasterdataDetailsPage` ещё
  читают EAV-сущности; серверный `warehouseService` уже резолвит `directoryServices`);
  заморозка EAV `service` требует флипа записи (дверь или push `directory_services`).
- Хвосты заморозок: `payments_json` — замороженное зеркало эпохи cutover (C5 снял `rebuild_erp_contract`);
  читатели зеркала (`llmTools`, счётчик «горящих» в `ContractsPage`) — на strict-таблицы платежей;
  исторические импортёры двигателей и `seedPortfolioDemo` падают громко.
- Выпустить ли **v3.173.0** с PR #2614 и миграциями 0161–0164 — решение владельца; на прод заморозки и B5a-1 ещё не выкачены.

## Контекст

- Релиз v3.172.0 (PR #2613, теги `v3.172.0` и `android-v3.172.0`) на проде; миграции 0157–0160 применены.
  В `main` накоплены 0161–0164 (заморозки + зеркало услуг) — на прод не выкачены.
- 27.12 после релиза в `main` PR #2614: бюджет воркера MiniMax (`x-matrica-timeout-ms`, проба 90 с,
  лог-анализ 180 с), `deploy-backend.sh` перезапускает воркер (и при `rollback`); на прод ещё не выкачено.
- ИИ-контур: DeepSeek `402 Insufficient Balance`; пул MiniMax — 187 аккаунтов, 186 токенов
  просрочены; воркер ограничен `KARMAN_MINIMAX_EMAILS` на аккаунт 264.
- Стенд `lane3` остановлен, Node-ABI `better-sqlite3` возвращён. Открытых PR нет.
- Локальные ветки прошлых сессий не тронуты (не мои, в `main` их содержимого нет как merge):
  `chore/session-handoff-2026-12-25`, `feat/assembly-reports-cost`,
  `feat/engine-bulk-intake-multi-brand`, `feat/part-instances-lot-link`, `feat/part-lots-scrap-writeoff`.

## Что не сработало

- Агент `mcode` звал свои инструменты → `limit_exceeded`; исправлено промптом воркера (PR #2612).
- DeepSeek 27.12.2026 отвечал `402 Insufficient Balance`; T4 шёл через MiniMax.
- `engineDataImportMemoryDone` считает `asked` выполненным — открытый дефект.
- Electron на PC79 не пишет `settings.ini` (EPERM) — окружение стенда.

## Открытые вопросы для пользователя

- Полевая приёмка v3.172.0: партии, «Валентинки», ИИ-совет умного переноса.
- Боевые книги умного переноса: можно ли гонять на копии реальной книги.
- Выпустить ли v3.173.0 с PR #2614, заморозками и B5a-1 (миграции 0161–0164) — в прод ещё не выкачено.
- Пул MiniMax: пополнить баланс DeepSeek, обновить токены и снять фильтр на 264.

## Не забыть (low-priority)

- Отметки полевой приёмки v3.171.0/v3.172.0, страницы «Партии деталей» и «Валентинок».

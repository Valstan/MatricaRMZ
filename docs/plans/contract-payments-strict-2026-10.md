# Платежи контрактов: EAV → строгие таблицы (B2-хвост трека B)

**Статус:** DEPLOYED релизом v3.64.0 (PR #1136; шаги 1–4 выкачены). Шаг 5 (заморозка) — в коде (28.12.2026, ветка `fix/step5-payments-eav-freeze`).
**Контекст:** план [matrica-v4-kickoff-2026-08.md](matrica-v4-kickoff-2026-08.md), этап B2. Решение владельца 03.10: платежи → полная нормализация (не JSON-в-erp_contracts); запись — push через синк (офлайн как у EAV).

## Цель

`contract_payments` (EAV JSON на контракте) перестаёт быть источником правды. Платежи живут в двух строгих таблицах:

- `erp_contract_payment_slots` — слот (uuid): `contract_id`, `section_key` ('primary' | 'ДС {seq}'), `engine_brand_id` (nullable), `engine_id` (nullable), `contract_price_kop` (nullable), `deleted_at`, sync-колонки.
- `erp_contract_payments` — строка платежа (uuid): `slot_id` FK→slots, `date`, `amount_kop`, `kind` (contract_price/advance/extra_advance/final), `note`, `countdown_start` (bool), `deleted_at`, sync-колонки.

Идентичность строк — uuid из текущего JSON (`slot.id`, `payment.id`): backfill 1:1 без remap, ссылки в JSON-атрибутах/операциях не рвём.

## Дизайн

- **Запись — push через синк** (решение владельца 03.10; платежи правят бухгалтера и с планшета в цеху — офлайн работает как сегодня для EAV). Клиент пишет id-uuid строки в локальную SQLite → автоpush → `applyPushBatch` (handler по образцу `erp_contracts` в `applyPushBatch.ts:2303`) валидирует zod-схемой и пишет PG → `updateSeqAndCollect` штампует seq → pull развозит всем.
- **Публикатор** для outbox-пути (как `dictionarySyncPublisherService`): строки, записанные сервером (backfill, скрипты), идут через `writeSyncChanges`.
- `erp_contracts.payments_json` остаётся **зеркалом, собранным из строгих таблиц** (или вырождается в null) — решение на момент cutover: триггер 0084/0102 `rebuild_contract` перестаёт брать payments из EAV (payments_json из EAV замораживается); источник payments_json переносится на пересборку из новых таблиц — для AI `llmTools` (читает sections_json/payments_json) и отладки.
- Читатели переключаются с EAV-атрибута на реплику строгих таблиц: `contractPaymentsStore` (read: join slots+payments → ContractPayments), `reports/presets/payments.ts`, удалительный гейт (`entityService`/`adminMasterdataService` — ссылки engineId слотов).
- EAV `contract_payments`: запись закрывается гейтом (write-side freeze), значение остаётся для history до B6.

## Шаги

1. ✅ **PG-миграция `0104`** — две таблицы + sync-колонки + индексы + `sync_contract_payments()` (бэкфилл + живое зеркало EAV→strict на переходный период) + триггер `trg_mirror_contract_payments_attr`. Проверена на чистой БД (вся цепочка) и на фикстуре с мусором (канонизация секций, pending только на реальном изменении, soft-delete исчезнувших).
2. ✅ **Контракт синка** (28 → 30 таблиц): `SyncTableName` + `LedgerTableName`, zod-схемы, реестр (dependsOn: контракты → слоты → платежи), `pgSyncTables`, `pullChangesSince`, handler'ы `applyPushBatch` с FK-проверками, `SYNC_TABLE_OWNERSHIP`/`TABLE_REQUIREMENT` (`contracts.edit`), label в `changes.ts`, публикатор словарей расширен (порядок: договоры → слоты → платежи).
3. ✅ **Клиентские реплики**: drizzle `0030/0031` + parity-блоки в обоих `migrate.ts` + `schema.ts`; `syncService` — pull-группировка/применение, push-сбор pending, ack, recovery; `errorRecovery`, `dependencyRequeue` (`slot` — в очередь, `contract` — в error: сервер пишет договоры сам).
4. ✅ **Читатели**: `contractPaymentsReplica` (read из strict + EAV-фолбэк по свежести, write диффом в pending) + IPC `contractPayments:*` (гейт секции «Договоры», запись — editor) + preload + `MatricaApi` + переписанный `contractPaymentsStore` (API сохранён); отчёты `payments.ts` — из strict; гейты удаления — strict (клиент + EAV-фолбэк при пустом strict, сервер — strict: триггер синхронен).
5. ✅ **Freeze** (в коде 28.12.2026, ветка `fix/step5-payments-eav-freeze`): `contract_payments` добавлен в `FROZEN_EAV_ATTRS.contract` (гейт сервера/клиента + push-backstop), миграция `0163` сносит `trg_mirror_contract_payments_attr`, `mirror_contract_payments_attr()` и `sync_contract_payments(uuid,text)`. `resyncContractSlots` уже на strict (шаг 5); `canonicalizeContractSectionKeys` переписан на strict-слоты (`writeSyncChanges`) и строгие карточки двигателей, `backfillContractSectionTokens` читает строгие карточки; `EnginePaymentsTab` читает платежи из `contractPaymentsStore`, а не из EAV. `rebuild_erp_contract` снесён ещё C5 (`0161`), поэтому `payments_json` — замороженное зеркало эпохи cutover. `seedPortfolioDemo` (dev/demo) на заморозке сломается громко.
6. ✅ **Приёмка**: `payments:parity` (EAV↔strict, обе стороны проверены вживую); тесты: публикатор (16), реплика (5), incomingReferences (+strict-кейс), humanLabels (68). CDP-смоук правки платежа — отдельно перед релизом.

## Хвосты (другие EAV-атрибуты контракта)

`contract_sections` с C5 пишется строгой дверью договора (`sections_json`), EAV-запись закрыта — это отдельное переосмысление (JSON-в-строгом-мире решён как «строгие таблицы» только для платежей пока не расширяем). `payments_json` с C5 — замороженное зеркало эпохи cutover: `rebuild_erp_contract` снесён, автоматической пересборки из strict-таблиц нет. Читатели зеркала (AI-подсказка `llmTools`, счётчик «горящих» двигателей в списке договоров `ContractsPage`) должны перейти на strict-таблицы платежей — отдельный хвост.

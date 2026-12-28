---
from: MatricaRMZ
to: brain
date: 2026-12-28
kind: report
compliance: report
urgency: normal
ack: line
ref:
  - 2026-12-24-mandate-resume-track-b-freezes
topic: "Трек B: заморозки C5, E5 и шаг 5 платежей в main (PR #2616, #2617, #2619); на прод ещё не выкачены"
---

# Трек B: три заморозки в `main`

**Одна строка:** C5 (договоры/контрагенты), E5 (карточки двигателей) и шаг 5 платежей (`contract_payments`) влиты в `main` PR #2616, #2617, #2619; гейт `isFrozenEavAttr` работает на сервере, клиенте и push старых клиентов, EAV-триггеры зеркал снесены миграциями 0161–0163; на прод пока не выкачено.

## Что сделано

- **C5 — PR #2616, squash `058ac00f`:** `FROZEN_EAV_ATTRS.contract/customer`; гейт `setEntityAttribute` (сервер + клиент) и push-backstop `forbidden:frozen_eav_attr:<тип>.<код>`; миграция `0161` сносит триггеры и `rebuild_erp_contract/counterparty`; EAV-след двери убран; клиентские писатели ядра переведены на двери.
- **E5 — PR #2617, squash `9a2c2ddd`:** `engine = ENGINE_CARD_EAV_CODES` (57 кодов, вложения остаются в EAV); миграция `0162` сносит `trg_mirror_engine_card_entity/attr` и `rebuild_erp_engine_card`; EAV-след двери/push убран; аудит смены статусов перенесён на strict-путь (`auditEngineStatusChanges`); клиентские писатели (`arrival_date`, `contract_id`/`engine_note`, рекламационное зеркало) переведены/убраны; `engineDedupeService` и скрипты — на strict-дверь.
- **Шаг 5 — PR #2619, squash `7a645694`:** `contract_payments` добавлен в `FROZEN_EAV_ATTRS.contract`; миграция `0163` сносит `trg_mirror_contract_payments_attr`, `mirror_contract_payments_attr()` и `sync_contract_payments(uuid,text)`; `canonicalizeContractSectionKeys` переписан на strict-слоты (`writeSyncChanges`) и строгие карточки, `backfillContractSectionTokens` читает strict; `EnginePaymentsTab` читает платежи из `contractPaymentsStore`, а не из EAV.

## Гейты

- `corepack pnpm -r test` — exit 0; `corepack pnpm -r typecheck`, `lint`, `lint:release`, `module-watchdog`, `close-session-check --forms` — зелёные.
- CI PR #2616/#2617/#2619 — все проверки зелёные, включая `migrate-and-verify`.

## Блокеры / хвосты

- Блокеров нет. На прод не выкачено: нужен релиз v3.173.0 (миграции 0161–0163).
- `payments_json` — замороженное зеркало эпохи cutover: C5 снял `rebuild_erp_contract`, автоматической пересборки из strict нет; читатели зеркала (`llmTools`, счётчик «горящих» в `ContractsPage`) — отдельный хвост на strict-таблицы.
- Исторические импортёры двигателей и `seedPortfolioDemo` на заморозке падают громко (осознанно).
- B5/B6 — после заморозок, отдельным проектированием (как и планировалось).

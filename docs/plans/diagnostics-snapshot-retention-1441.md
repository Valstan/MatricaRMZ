# Хранение снимков диагностики: что реально наполняет `diagnostics_snapshots` и как это убирать безопасно

**Нитка:** промт КАРМАНА **#1441** («diagnostics snapshot not sent», 504) — шаг «уборка старых снимков» из [`pending/diagnostics-snapshot-504-1441.md`](../pending/diagnostics-snapshot-504-1441.md) §4.
**Маршрут:** *исполнение уже принятого решения + инструмент замера* → совет не созывается ([`PROMPT_INTAKE.md`](../PROMPT_INTAKE.md) §2: «совет не созывается ради рутинной правки, исполнения уже принятого решения и механической работы»).
**Глобальная линза:** `backend-api/src/services/diagnosticsRetentionService.ts` (джоб уборки) + `backend-api/src/scripts/*` (одноразовые инструменты с `--apply`) · дубль: нет (готового модуля замера по scope'ам в проекте нет; в веб-админке есть только построчный просмотр таблицы) · действие: **доработать существующий джоб** и **завести один инструмент** по образцу `backend-api/src/scripts/dropLocalFileCache.ts`.

## Что выяснено (факты, а не версии)

**1. Уборка по возрасту существует и работает.** Решение владельца 04.09.2026: `diagnostics_snapshots` — 90 дней ([`pending/disk-prod-boksa-zapolnyayut-foto-s-kamery-shifrovannyy.md`](../pending/disk-prod-boksa-zapolnyayut-foto-s-kamery-shifrovannyy.md) §6). Код: `backend-api/src/services/diagnosticsRetentionService.ts` — `DIAGNOSTICS_RETENTION_SCOPES = ['server','client','ai_agent_event']`, `MATRICA_DIAGNOSTICS_RETENTION_DAYS` (по умолчанию 90). Джоб подключён на первичном инстансе (`backend-api/src/index.ts:177`) и в прод-теге `v3.159.0` — то есть на проде он **есть**. Разовая чистка 04.09 сняла 72 495 строк, `VACUUM FULL` — 202 → 97 МБ.

**2. «Уборки старых снимков нет» (§4 разбора) — неточность прежней записи.** 228 МБ на 07.12 — это не отсутствие уборки, а **ровно то, что правило 90 дней оставляет** плюс те scope'ы, под которые правила нет.

**3. Правило покрывает 3 scope из 8+, а таблица — свалка разного.** Кто пишет `diagnostics_snapshots`:

| scope | кто пишет | кто читает | правило хранения |
|---|---|---|---|
| `server` | планировщик согласованности (раз в 10 мин), автолечение, метрики sync | отчёт по машине, автолечение | **90 дней** |
| `client` | клиент (снимок машины) | восстановление карточек, отчёт по машине | **90 дней** |
| `ai_agent_event` | клиент (события ИИ) | отчёты агента | **90 дней** |
| `ai_agent_assist`, `ai_agent_assist_error`, `ai_agent_metrics` | помощник ИИ | отчёты агента, разбор логов | **нет** |
| `ai_agent_rag_fact` | RAG-помощник | «память» сотрудника (окно 14 дней) | **нет** (13 МБ на 04.09) |
| `ai_agent_chat_state` | джоб chat-learning (раз в 10 мин) | **только свежайшая строка** (`getLastSeenAt`, `limit 1`) | **нет** |
| `ai_agent_chat_corpus` | джоб chat-learning | **читателя в коде нет** (см. [`pending/dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md`](../pending/dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md)) | **нет** |
| `ai_photo_advice`, `ai_log_analysis_metrics` | помощник ИИ, разбор логов | разбор логов | **нет** |

**4. У джоба уборки нет ни наблюдаемости, ни пошаговости.** `sweepDiagnosticsSnapshots` сносит все подходящие строки **одним** `DELETE` и возвращает их же в Node (`returning`) — на проде (1.5 ГБ RAM, swap нет) одна большая транзакция и массив из сотен тысяч id — плохая идея. Итог уборки виден только в логе одной строкой; что именно лежит в таблице — нигде.

## План (что делаю кодом)

1. **`diagnosticsRetentionService.ts`** — уборка **порциями** (по 2000 строк, отдельной транзакцией на порцию) вместо одной гигантской; правило владельца (90 дней, те же три scope) **не меняется**. Плюс `summarizeDiagnosticsSnapshots()` — сводка по scope'ам (строки, байты, самая старая/новая строка): «что в таблице» становится измеримым, а не «заметили по месту».
2. **`backend-api/src/scripts/diagnosticsSnapshotCleanup.ts`** — инструмент владельца: сухой прогон печатает сводку по каждому scope'у и «сколько строк попадёт под правило», `--apply` сносит их порциями, `--vacuum-full` — отдельным явным флагом (место на диске возвращает только он, и он держит замок на таблице).
3. **`aiAgentChatLearningService.ts`** — метка состояния (`ai_agent_chat_state`) не копит историю: читается только свежайшая строка, значит достаточно её одной. Корпус чата (`ai_agent_chat_corpus`) **не трогаю** — там решение владельца уже записано и оно не моё.

## Что остаётся за владельцем (не решаю молча)

- **Правило для scope'ов без ретенции.** Продлить ли 90 дней на `ai_agent_assist*` / `ai_agent_metrics` / `ai_agent_rag_fact` / `ai_log_analysis_metrics`? Нужен снос джоба chat-learning или потребитель корпуса — решение владельца уже есть (см. pending-док), я его не переигрываю.
- **Сам прогон уборки на проде** — замер и `--apply` по команде владельца (у меня нет доступа к боксу, и он по границе нитки не мой).

## Гейты

`node scripts/docs/close-session-check.mjs --forms` → build `shared`+`ledger` → `corepack pnpm -r typecheck` → `corepack pnpm -F @matricarmz/electron-app typecheck:test` → `lint` → `lint:release` → `corepack pnpm -r test` → CI зелёный → `scripts/git_sync_check.ps1 -Gate`.
CDP-смоук **не нужен**: правка не трогает UI (серверный джоб + серверный инструмент + серверная метка состояния).

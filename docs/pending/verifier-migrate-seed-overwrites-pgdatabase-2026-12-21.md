# 🟡 migrate-and-seed.ps1 перезаписывает PGDATABASE 🗓 since:2026-12-21

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг и отложенное»

**Что случилось.** Скрипт стенда
`.claude/skills/verifier-electron/scripts/migrate-and-seed.ps1` делает `Import-DotEnv` по
`backend-api/.env.dev`, а `.env.dev` написан под стенд `main` (`PGDATABASE=matricarmz_dev`).
`Import-DotEnv` **перезаписывает** переменные окружения (в отличие от обычного `dotenv`, который
существующие не трогает) ⇒ явный `PGDATABASE` линии терялся, и миграции + сиды фикстур ушли в
**общую** dev-БД `matricarmz_dev` — ту, которую использует чужой стенд на 3001 (линия
`fix-list-search-field`).

**Что именно добавлено в `matricarmz_dev` (read-only сверка 21.12.2026).**

| Объект | id | Комментарий |
|---|---|---|
| пользователь `verify` | `fcac0f6b-2342-4689-9038-b9e02868dcfe` | добавлен сидом `dev:seed-fixtures` |
| марка `TEST-BRAND` | `eff6bbbf-b814-4aeb-a206-6556bd77beae` | там же |
| деталь `TEST-PART` | `079ffac9-9a38-4f11-ac85-962cd3a6cce5` | там же |
| карточка `TEST-001` | `61b8eaaf-d300-4c12-9828-9a1094746a75` | **новая** карточка; карточка `TEST-001` с id `008f9c98-ff52-4b67-a6e9-d472b41dd182` была **ранее** |
| миграции 0147–0150 | — | `erp_engine_cards.product_type` / `product_name` в общей БД теперь есть |

**Что НЕ сделано (осознанно).** В общей `matricarmz_dev` **ничего не откатывалось**: удаление
фикстур и откат миграций — необратимые операции, а чужой стенд мог уже зависеть от этих данных
(у него свои id карточек). Откат — только после отдельной проверки и с разрешения владельца.

**Починка (в этом же PR).** `migrate-and-seed.ps1` теперь:
- принимает `-Stand <имя>` — БД линии (`matricarmz_dev_<имя>`, как у `start-backend.ps1` и
  `start-electron.ps1`);
- сохраняет **явный** `PGDATABASE` (из `-Stand` или из окружения) поверх импорта `.env.dev`:
  импорт не решает, в какую БД идти.

**Как проверить, что починка работает.** Запустить на линии со СВОИМ `-Stand` и убедиться, что
миграции и сиды легли в `matricarmz_dev_<имя>`, а общая `matricarmz_dev` не тронута.

**Связано:** [`sync-rmz-numbers-unique-seq-2026-12-21.md`](sync-rmz-numbers-unique-seq-2026-12-21.md) — вторая находка того же прогона (клиентский pull и реестр номеров РМЗ).

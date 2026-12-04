# 🟡 deadcode-сканер: конфигурация не знает новые оболочки — 50 ложных «неиспользуемых файлов» (промт КАРМАНА #1178) 🗓 since:2026-12-04

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг»

Прогон 04.12.2026 (промт КАРМАНА #1178, безопасное обслуживание) показал: `pnpm deadcode`
(Knip) выдаёт **50 «неиспользуемых файлов»**, хотя мёртвого кода не прибавилось. Причина —
не код, а **конфигурация сканера**: [`knip.json`](../../knip.json) перечисляет входные точки
только для корня, `backend-api` и `electron-app`. Новые оболочки (планшет `android-app`,
общее ядро `client-core`, веб-оболочка `web-admin`) и стенд `bench/web-driver` в неё не
внесены ⇒ их файлы недостижимы ни из одной входной точки, и сканер считает их
неиспользуемыми.

**Что именно попало в список (все — ложные срабатывания):**

- `android-app/src/shims/*` (17 файлов) — шимы планшетной оболочки; точка входа не объявлена.
- `client-core/src/sqlite/webSqliteWorker.ts` — воркер, поднимаемый отдельным потоком.
- `electron-app/src/main/workers/{dataWorker,folderIndexWorker,syncWorker}.ts` — воркеры.
- `electron-app/src/preload/startup.ts` — preload-точка из `electron.vite.config.ts`; knip
  конфиг Vite не читает.
- `electron-app/build/before-pack.cjs`, `electron-app/scripts/*.mjs`, `electron-app/resources/local-minimax/*.mjs`,
  `scripts/**`, `backend-api/scripts/*.mjs`, `backend-api/src/minimaxWorker/index.ts` — ручные,
  ops- и worker-точки входа, их запускает человек или рантайм.
- `bench/web-driver/*` — стенд замера; по [`CODEBASE_MAP`](../CODEBASE_MAP.md) не часть воркспейса.

**Настоящие кандидаты — те же два, что и в июле:** `ListColumnsToggle.tsx` и
`ListDropIndicator.tsx` (слой интерфейса). Снятие функции решает владелец — агент не убирает.

**Прочие числа прогона (04.12.2026):** неиспользуемых экспортов 486 (в июле — 116),
неиспользуемых экспортируемых типов 138 (в июле — 42), дублей экспортов 6 (в том числе
4 ложных — «default» у страниц, и 2 пары констант с одинаковым значением:
`CHAT_ARCHIVE_AGE_MS`/`CHAT_FEED_WINDOW_MS` и `ENGINE_SCRAP_ROW_BACKGROUND_PRINT`/`ENGINE_SCRAP_BADGE_BACKGROUND`).
Рост чисел — следствие новых оболочек, а не нового мёртвого кода.

**Что делать (следующая сессия):** внести в `knip.json` входные точки новых оболочек
(`android-app/src/main.tsx`, `client-core/src/index.ts`, `web-admin/src/main.tsx`,
`web-admin/src/web/main.tsx`) и исключить `bench/**` из обхода. После этого «unused files»
снова станет 0, и ежемесячная дельта снова будет значимой. Правку конфигурации можно брать
вместе с любым другим обслуживанием — сама по себе она в коде ничего не меняет.

Следующий прогон — по календарю (см. [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md)).

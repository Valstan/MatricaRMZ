# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — T4 закрыт 27.12.2026 (живой прогон PASS); PR #2612 — исправление промпта MiniMax-воркера; PR #2611 (auth-state/пул) в `main`.
**Updated:** 2026-12-27 (DeepSeek Harness / deepseek-flash session, PC79)
**Branch:** `fix/minimax-worker-no-tools-prompt`
**Last released version:** v3.171.0 на проде (23.12.2026; health/updates/APK приняты)

## Текущая нитка: T4 — живой прогон «ИИ советует write» (27.12.2026)

**T4 PASS.** На стенде `lane3` модель ответила `write`, поле `shipment_invoice` записано в
карточку `TEST-001`, в отчёте — `decidedBy: 'ai'`. Протокол, отчёт и скриншот:
[`evidence/2026-12-27-engine-import-ai-write/`](evidence/2026-12-27-engine-import-ai-write/).
План: `node scripts/plan.mjs show T4` → `done`.

Причина прежнего `limit_exceeded` в воркере MiniMax: агент `mcode` тратил шаги на свои
инструменты (`shell`/MCP), хотя бэкенду нужен только JSON-ответ. Исправление в
`backend-api/src/minimaxWorker/agentPrompt.ts`: агенту прямо сказано не вызывать свои
инструменты, а список инструментов — только кандидаты для поля `tool_use` в JSON. Тесты
воркера 29/29, typecheck/lint backend зелёные.

PR — #2612 (промпт воркера + evidence T4).

Аккаунт 264 в пуле — свежий; его токен живёт до **21:03 МСК 27.12.2026**, дальше нужен
новый intake/аккаунт (или продление). Это операционный хвост, не код.

На проде `dist/minimaxWorker/agentPrompt.js` временно пропатчен (бэкап
`agentPrompt.js.bak-20261227-1025`), воркер перезапущен. **После релиза сверить, что
релизный `dist` содержит фикс.**

## Предыдущая нитка: разблокировка MiniMax-воркера (27.12.2026)

Причина простоя: на проде `SECRETS_VAULT_URL` указывал на старый хост, воркер строил адрес
пула как `<vault>/minimax` (новый хост отдаёт `/api/minimax`), а `materializeProfile` не
писал `auth-state.json` и оставлял `auth.json` с `0644` — `mcode` отвечал «Sign in» /
«OAuth credential file permissions are not private».

Сделано на проде:
- `SECRETS_VAULT_URL` и `HOTLINE_RELAY_URL` переведены на актуальный адрес; бэкап env —
  `/etc/matricarmz/matricarmz.env.bak-20261227-084737`;
- добавлены `KARMAN_MINIMAX_API_URL=<актуальный>/api/minimax` и
  `KARMAN_MINIMAX_EMAILS=<свежий аккаунт>` (значения — в env прода, в репо не пишем);
- свежая пара аккаунта 264 залита в пул Кармана (`POST /api/minimax/accounts/intake`),
  повторный intake сбрасывает отметку «выдано сегодня»;
- `backend-api/dist/minimaxWorker/{agentProfile,config,karmanPool,server}.js` обновлены на
  проде с бэкапами `*.bak-20261227-*`;
- проверено: `POST http://127.0.0.1:3010/v1/messages` → реальный ответ `ping`.

Код: PR #2611 (squash, `38cae7a9`) — `agentProfile.ts` пишет `auth-state.json`, сохраняет
`loginEpoch`, поднимает `generation`, ставит `0600`; `karmanPool.ts`/`config.ts`/`server.ts` —
`KARMAN_MINIMAX_EMAILS` → query `emails`. CI зелёный, смержен.

**Важно:** правки `dist` на проде сделаны вручную и живут до ближайшего релиза; после выката
сверить, что релизный `dist` содержит оба фикса (auth-state и промпт).

## Предыдущая нитка: сторож связей модулей (26.12.2026)

Заказ владельца: модули обмениваются информацией; при изменении одного (новые поля/функции)
связанные модули должны об этом знать и обрабатывать изменения. Сделано:
- `scripts/module-watchdog/watchdog.mjs` + README — контракты полей sync-таблиц и экспортов
  shared-домена, автообнаружение потребителей, `check`/`ack`;
- `docs/module-links.json` — 16 контрактов / 133 связи; гейт
  `electron-app/src/main/services/moduleLinks.guard.test.ts` (5/5) + шаг CI «Check module links»;
- **Смержено:** PR #2607 (`9c1d81f1`) и PR #2609 (этап 2: HTTP-маршруты, IPC-каналы, `suggest`).

Как пользоваться: `node scripts/module-watchdog/watchdog.mjs`; после обновления связанных
модулей — `ack --from <поставщик> [--to <потребитель>] --note "что проверено"`.

## Предыдущая нитка: «Валентинки» — календарь, меню, фейерверки (26.12.2026)

Сделано в `main` (уедет ближайшим релизом): производственный календарь по двойному щелчку,
меню модулей по правому, фейерверки с случайными типом/размером, месяц в родительном падеже.
Смоук `cdp-valentinki-calendar-menu.mjs` на lane3 — **31/31 PASS**; отчёт —
`evidence/2026-12-26-valentinki-calendar-menu/report.md`.
Ограничение стенда: Electron на PC79 не пишет `settings.ini` (`EPERM`); проверять запись на
рабочей машине/в тесте `writeValentinkiSettingsFile`.

## Следующий шаг

1. **PR #2612:** CI зелёный, смержить; после мержа выкатить релиз и сверить
   релизный `dist` (auth-state + промпт).
2. **Полевая приёмка «Валентинок»** владельцем на машине парка: двойной щелчок, меню,
   переключение модулей, календарь (праздники/5–6-дневка/печать).
3. **Боевые книги умного переноса** — только на стенде и копиях; T4 закрыт, остался пункт 1
   в [`pending/engine-data-import-live-checks-2026-12-14.md`](pending/engine-data-import-live-checks-2026-12-14.md).
4. **Сторож связей** работает в `main`: при изменении контракта —
   `node scripts/module-watchdog/watchdog.mjs`, затем `ack`; новые модули/контракты — строка в
   `docs/module-links.json`.

## Контекст

- PR нитки: #2612 (промпт воркера + evidence T4); #2611 смержен (`38cae7a9`).
- Стенд: `lane3` (backend 3004, renderer 5176, CDP 9225, БД `matricarmz_dev_lane3`);
  миграции 0157–0160 накатаны. Смоуки: `cdp-part-lots-page.mjs` (58 PASS),
  `cdp-assembly-reports.mjs` (15 PASS), `cdp-valentinki-calendar-menu.mjs` (31 PASS).
- Прод на `v3.171.0`; в `main` уже лежат миграции `0157–0160` и отчёт партий в каталоге.
- Полевая приёмка «Партий деталей» и новых связок — за владельцем.

## Что не сработало

- **Агент `mcode` звал свои инструменты** на запросе советника и упирался в `limit_exceeded`
  (12 шагов, 106 с) — исправлено промптом воркера. Без этого советник не укладывался в
  таймаут backend (60 с).
- **DeepSeek 27.12.2026 отвечал `402 Insufficient Balance`** — платный запасной путь был
  недоступен; прогон шёл через MiniMax.
- **`engineDataImportMemoryDone` считает `asked` выполненным**: после вопроса без ответа
  следующий прогон показывает `alreadyDone` и не спрашивает модель. Для чистого T4-прогона
  удалять `engine-data-import/memory.json` в userData стенда; это отдельный дефект для
  разбора (в T4 не чинили).
- **Electron на PC79 не пишет файлы настроек** (`EPERM` на `settings.ini` и
  `valentinki-overlay-layout.json`); Node/PowerShell пишут. Это окружение стенда, не код.
- CDP-стенд в сессии DSH: `ELECTRON_RUN_AS_NODE=1` ломает запуск Electron; без sandbox
  падает `0xC0000005` → `Remove-Item Env:ELECTRON_RUN_AS_NODE`,
  `$env:ELECTRON_DISABLE_SANDBOX='1'`; `MATRICA_CDP_USER_DATA_DIR` — в рабочем дереве.
- ABI `better-sqlite3`: под Electron — из `abi-electron-20261223`, после стенда вернуть
  `abi-node-20261019`.

## Открытые вопросы для пользователя

- Полевая приёмка «Валентинок» (меню/календарь/фейерверки) на машине парка.
- Боевые книги умного переноса: можно ли гонять на копии реальной книги (пункт pending).
- Полевая приёмка v3.171.0 и новых партий на машинах парка.

## Не забыть (low-priority)

- Отметки полевой приёмки v3.171.0, страницы «Партии деталей» и «Валентинок».

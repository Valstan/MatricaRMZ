# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — T4: прод-воркер MiniMax разблокирован 27.12.2026 и отвечает; идёт живой прогон ветки «ИИ советует write»; сторож связей (PR #2607/#2609) в `main`.
**Updated:** 2026-12-27 (DeepSeek Harness / deepseek-flash session, PC79)
**Branch:** `fix/minimax-worker-auth-state`
**Last released version:** v3.171.0 на проде (23.12.2026; health/updates/APK приняты)

## Текущая нитка: T4 — разблокировка MiniMax-воркера (27.12.2026)

Причина простоя: на проде `SECRETS_VAULT_URL` указывал на старый хост (не резолвится),
воркер строил адрес пула как `<vault>/minimax` (новый хост отдаёт `/api/minimax`), а
`materializeProfile` не писал `auth-state.json` и оставлял `auth.json` с `0644` — `mcode`
отвечал «Sign in» / «OAuth credential file permissions are not private».

Сделано на проде:
- `SECRETS_VAULT_URL` и `HOTLINE_RELAY_URL` переведены на актуальный адрес; бэкап env —
  `/etc/matricarmz/matricarmz.env.bak-20261227-084737`;
- добавлены `KARMAN_MINIMAX_API_URL=<актуальный>/api/minimax` и `KARMAN_MINIMAX_EMAILS=<свежий аккаунт>`
  (значения — в env прода, в репо не пишем);
- свежая пара аккаунта 264 залита в пул Кармана (`POST /api/minimax/accounts/intake`), повторный
  intake сбрасывает отметку «выдано сегодня»;
- `backend-api/dist/minimaxWorker/{agentProfile,config,karmanPool,server}.js` обновлены на проде
  с бэкапами `*.bak-20261227-*`;
- проверено: `POST http://127.0.0.1:3010/v1/messages` → реальный ответ `ping`.

Код (ветка `fix/minimax-worker-auth-state`): `agentProfile.ts` пишет `auth-state.json`, сохраняет
`loginEpoch`, поднимает `generation`, ставит `0600`; `karmanPool.ts`/`config.ts`/`server.ts` —
`KARMAN_MINIMAX_EMAILS` → query `emails`; тесты воркера 37/37, typecheck/lint зелёные.

**Важно:** правки `dist` на проде сделаны вручную и живут до ближайшего релиза; после мержа PR
и выката сверить, что релизный `dist` содержит фикс. Бэкапы старых файлов лежат рядом
(`*.bak-20261227-*`).

## Предыдущая нитка: сторож связей модулей (26.12.2026)

Заказ владельца: модули обмениваются информацией; при изменении одного (новые поля/функции)
связанные модули должны об этом знать и обрабатывать изменения. Нужен сторож/карта связей,
чтобы это всегда проверялось.

Сделано:
- `scripts/module-watchdog/watchdog.mjs` + README — контракты полей sync-таблиц и экспортов
  shared-домена, автообнаружение потребителей, `check`/`ack`;
- `docs/module-links.json` — 14 контрактных модулей, 111 связей; `docs/module-contracts.json` —
  исходная подтверждённая линия;
- гейт: `electron-app/src/main/services/moduleLinks.guard.test.ts` (3/3; фикстура ловит новое
  поле `type:Sample.title` и новую функцию `fn:newFn` и называет связанный модуль) + шаг CI
  «Check module links»;
- правило в `AGENTS.md` §«Сторож связей модулей»; план —
  `docs/plans/module-link-watchdog-2026-12.md`.
- **Смержен:** PR #2607 (squash, `9c1d81f1`), все проверки CI зелёные.

### Этап 2 (смержен, PR #2609): HTTP-маршруты, IPC-каналы, `suggest` (26.12.2026)

- `http-contract`: 443 смонтированных маршрута (`backend-api/src/app.ts` + `routes/`), связи с потребителями по строковым путям (9 модулей);
- `ipc-contract`: 666 каналов (`electron-app/src/main/ipc/register/`), связи по строковым литералам (6 модулей);
- `suggest`: команда `suggest <файл> [--write]` генерирует и дописывает строку карты для нового `shared/src/domain/*.ts`;
- карта — 16 контрактов / 133 связи; тест-сторож 5/5; README/AGENTS/CODEBASE_MAP/план обновлены.

Как пользоваться: `node scripts/module-watchdog/watchdog.mjs`; после обновления связанных
модулей — `ack --from <поставщик> [--to <потребитель>] --note "что проверено"`.

## Предыдущая нитка: «Валентинки» — календарь, меню, фейерверки (26.12.2026)

Заказ владельца: двойной щелчок по «Календарю РМЗ» открывает производственный календарь из
«Валентинок» (месяц, праздники, выходные, 5/6-дневка — весь функционал); правый щелчок по
часам — меню с галочками модулей (часы, неон, фейерверки); фейерверки — один модуль, где тип
и размер каждого взрыва случайны, а настраиваются пауза и длительность; месяц в виджете —
в родительном падеже.

Сделано в `main` (уедет ближайшим релизом):
- `shared/src/domain/valentinkiCalendar.ts` — месяцы по падежам, праздники РФ (1–8 января,
  23 февраля, 8 марта, 1 и 9 мая, 12 июня, 4 ноября), переносы с субботы/воскресенья на
  понедельник, 5/6-дневка, сетка месяца, подписи периодов; тесты 12;
- виджет (`valentinkiOverlay/scene.ts`): дата «26 декабря», двойной щелчок → календарь,
  правый → меню; модель меню — `valentinkiOverlay/menu.ts` (три модуля + «Календарь…»);
- окно календаря: `main/services/valentinkiCalendar.ts` + `renderer/calendar.html` +
  `ui/valentinkiCalendar/calendar.ts` + CSS + `preload/calendar.ts`; месяц/год/полугодие/
  квартал, 5/6-дневка, праздники/переносы, подсказки, стрелки/Esc, печать, Word (RTF),
  Excel (CSV);
- фейерверки: `fireworks.ts` — тип и размер случайны на каждый взрыв (в салюте все четыре
  типа); выбор типа/размера из `settings.ini` больше не влияет; в настройках убрана
  галочка «случайные», добавлена длительность салюта (5/10/15/30 с);
- мост оверлея: `setMenuOpen`, `openCalendar`, `setSetting`; главный процесс пишет
  выбранный ключ существующей `writeValentinkiSettingsFile` и перечитывает настройки;
- план — `plans/valentinki-calendar-menu-fireworks-2026-12.md`; отчёт смоука —
  `evidence/2026-12-26-valentinki-calendar-menu/report.md`.

**Смоук:** `.claude/skills/verifier-electron/scripts/cdp-valentinki-calendar-menu.mjs` на
lane3 — **31/31 PASS**: меню, двойной щелчок, календарь (март 2026: 8 марта праздник,
9 марта перенос; 5/6-дневка; подсказка; год/полгода/квартал), салют с разными типами и
размерами.

**Ограничение стенда:** Electron-процесс на PC79 не может писать файлы настроек
(`EPERM` на `%LOCALAPPDATA%\Валентинки\settings.ini`; та же беда у
`valentinki-overlay-layout.json` и у прежней страницы настроек). В смоуке переключение
галочки проверено по состоянию меню, а сама запись — тестом `writeValentinkiSettingsFile`
на временном файле. На рабочей машине, где файл доступен на запись, меню пишет тот же
ключ, что и страница настроек.

## Следующий шаг

1. **T4:** живой прогон ветки «ИИ советует write» на стенде/копии книги; зафиксировать
   `decidedBy: 'ai'` и запись поля в карточке.
2. После мержа PR `fix/minimax-worker-auth-state` — выкатить релиз (или подтвердить, что
   авто-релиз подхватит фикс).
3. Полевая приёмка «Валентинок» владельцем на машине парка: двойной щелчок, меню,
   переключение модулей, календарь (праздники/5–6-дневка/печать).
4. Сторож связей работает в `main`: при изменении контракта — `node scripts/module-watchdog/watchdog.mjs`,
   затем `ack` после обновления связанных модулей; новые модули/контракты — строка в `docs/module-links.json`.

## Контекст

- PR нитки: `fix/minimax-worker-auth-state` (T4, в работе); сторож связей — #2607/#2609 (смержены).
- Открытых PR: PR T4 (ожидает создания/merge).
- Стенд: `lane3` (backend 3004, renderer 5176, CDP 9225, БД `matricarmz_dev_lane3`);
  миграции 0157–0160 накатаны. Смоуки — `cdp-part-lots-page.mjs` (58 PASS),
  `cdp-assembly-reports.mjs` (15 PASS), `cdp-valentinki-calendar-menu.mjs` (31 PASS).
- Прод на `v3.171.0`; в `main` уже лежат миграции `0157–0160` и отчёт партий в каталоге.
- Полевая приёмка «Партий деталей» и новых связок — за владельцем.
- Локальные ветки после squash-мержей: удалить вручную (`git branch -D`) при необходимости;
  в stash — старые записи, не трогать.

## Что не сработало

- **Electron на PC79 не пишет файлы настроек** (`EPERM` на `settings.ini` и
  `valentinki-overlay-layout.json`); Node/PowerShell пишут. Это окружение стенда, не код:
  проверять запись на рабочей машине/в тесте `writeValentinkiSettingsFile`.
- CDP-стенд в сессии DSH: `ELECTRON_RUN_AS_NODE=1` ломает запуск Electron; без sandbox
  падает `0xC0000005` → `Remove-Item Env:ELECTRON_RUN_AS_NODE`,
  `$env:ELECTRON_DISABLE_SANDBOX='1'`; `MATRICA_CDP_USER_DATA_DIR` — в рабочем дереве;
  Electron — долгоживущим background-job.
- `start-backend.ps1 -Stand` не переключает БД (backend читает `PGDATABASE`) → свой лаунчер
  lane3; `.ps1` запускать с `-ExecutionPolicy Bypass`.
- `stop.ps1 -Stand` гасит cmd-обёртку, но node-процесс backend может остаться — добить по
  pid порта 3004.
- ABI `better-sqlite3`: под Electron — из `abi-electron-20261223`, после стенда вернуть
  `abi-node-20261019`.
- Смоук-скрипт, у которого остаются открытые WebSocket-соединения, не завершается сам:
  после отчёта нужен `process.exit(0|1)`.

## Открытые вопросы для пользователя

- Полевая приёмка «Валентинок» (меню/календарь/фейерверки) на машине парка.
- **T4:** живой прогон «ИИ советует write» с рабочей моделью.
- Полевая приёмка v3.171.0 и новых партий на машинах парка.

## Не забыть (low-priority)

- Отметки полевой приёмки v3.171.0, страницы «Партии деталей» и «Валентинок».

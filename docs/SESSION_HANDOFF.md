# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** Релиз **v3.169.0 готовится**: версия проштампована, текст «что нового» выправлен на факты `main`, индекс открытых пунктов ужат под потолок (PR #2473 — «красный гейт форм памяти» больше не роняет CI на `main`). **Дальше:** PR релиза → теги `v3.169.0` и `android-v3.169.0` → сборка CI → выкатка на прод → приёмка по портам → факты в `docs/reports/`. **За владельцем:** полевые приёмки глазами оператора (сценарии — в `docs/pending/*polevaya-priemka*`) и исключения Defender.
**Updated:** 2026-12-16 (MiniMax Code / MiniMax-M3.1-Flash, PC79 — релиз v3.169.0: в ветку релиза влит свежий `main` (PR #2469), разобран конфликт доков)
**Branch:** релиз — `release/v3.169.0`; **локальную `main` не трогать:** её держит старый worktree `.claude/worktrees/fix-sync-conflicts`.

## Текущая нитка

0. **Релиз v3.169.0 — в работе.** Состав: карта функций в меню (#2451), одиночное добавление двигателя из меню ПП (#2454), прогресс передачи файлов (#2470), кнопка настроек «Валентинок» без установщика (#2464), контракт «Кармана» — аккаунты по кругу (#2471). Миграций БД нет.
0. **Нитка «одиночное добавление в ПП» — проверена на слитом `main`** (PR #2469 слит: смоук 12/12 PASS, доказательства — `docs/evidence/pp-single-add-main-2026-12-16/`). Ждёт выкатки клиента и приёмки глазами оператора.
0. **Веб-админка (роли уходят из интерфейса) — PR #2472 открыт, не слит.** Решение владельца (веб-клиент не пушить без его слова) — см. «Открытые вопросы».
0. **Иконка «ЧАТ» — СЛИТО (PR #2452, #2465).** Ждёт выкатки и приёмки глазами оператора.
0. **Нитка «контракт выдачи КАРМАНА» — СЛИТО (PR #2471).** План-отчёт — [plans/karman-roundrobin-issuance-contract-2026-12.md](plans/karman-roundrobin-issuance-contract-2026-12.md); грабля M279 — [gotchas/M279.md](gotchas/M279.md).
0. **Кнопка «Нейросеть» → «ИИваныч» — СЛИТО (PR #2438).** Выкатка на боевую машину — за владельцем.
1. **⚠️ Локальный рантайм MiniMax Code не попал в инсталлятор** — пункт [pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).

## Следующий шаг

0. **Релиз v3.169.0:** PR → гейты → merge → теги `v3.169.0` + `android-v3.169.0` → сборка CI → выкатка (backend, `.exe`, `latest.yml`, `.blockmap`, APK) → приёмка по портам 3001/3002 отдельно + `/updates/status` + blockmap 200 + план android. Факты — в `docs/reports/`.
0. **Полевая приёмка глазами оператора** (после выкатки): иконка «ЧАТ» — [pending/chat-planes-icon-polevaya-priemka-2026-12-14.md](pending/chat-planes-icon-polevaya-priemka-2026-12-14.md); одиночное добавление — [pending/pp-single-add-polevaya-priemka-2026-12-14.md](pending/pp-single-add-polevaya-priemka-2026-12-14.md); индикация переноса — [pending/engine-import-progress-polevaya-priemka-2026-12-16.md](pending/engine-import-progress-polevaya-priemka-2026-12-16.md); палитра ПП — [pending/pp-palette-polevaya-priemka-2026-12-09.md](pending/pp-palette-polevaya-priemka-2026-12-09.md); «Валентинки» — [pending/valentinki-polevaya-priemka.md](pending/valentinki-polevaya-priemka.md); кнопка «ИИваныч» — [pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md](pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md).
1. **Веб-админка (PR #2472)** — решение владельца: сливать в `main` или нет; нитка закрыта по коду, CI красный по размеру индекса (уже починен в #2473 — после мержа `main` гейт станет зелёным).
2. **#1441 — выкатка:** бэкенд (релиз) + конфигурация шлюза (`deploy/nginx/install.sh`, нужен sudo). Проверка после выкатки: снимок от машины доходит без 504, в корзине промпов нет записей «diagnostics snapshot not sent».
3. **«Валентинки»: оформление не ставится — ждёт исключений Defender** (решение владельца принято; **пути исправлены 15.12**: `%APPDATA%\@matricarmz`, `%LOCALAPPDATA%\Programs\MatricaRMZ`, `%LOCALAPPDATA%\Temp\ValentinkiUpdate`; команда и тихий помощник — в отчёте §6). Проверено 16.12: опубликованная сборка «Компик» 1.22.0 знает режим «Автоматически (смена раз в минуту)» и ключи `fwinterval`/`fwrandom`/`fwsame`.
4. **Пустой пул «Кармана»** — наполнить, решить, кто забирает суточную клетку (с бокса `signin/claim` режется ⇒ прод получает аккаунт без очков). Пункт — [pending/karman-vendor-unavailable-ip-limit-2026-12-15.md](pending/karman-vendor-unavailable-ip-limit-2026-12-15.md).
5. **Пересчёт `skippedRows24h`** на проде после выкатки — за владельцем ([pending/orphan-branch-seq-stamp-1289.md](pending/orphan-branch-seq-stamp-1289.md)).
6. **Авто-выкатка — починена и слита (PR #2443), ждёт установки на боксе.** **За владельцем: переустановить скрипт на боксе** (`bash deploy/systemd/install-auto-release.sh`) — копия от 08.12.
7. **⚠️ Рантайм MiniMax Code — в инсталлятор (за владельцем)** — пункт [pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).
8. **Авто-релиз — заменить секрет `AUTO_RELEASE_TOKEN`** (за владельцем): он заведён, но не отвечает — «Bad credentials».
9. **Вопросы владельца, ждущие ответа**, — в секции «Открытые вопросы» ниже; остальные — в [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md).
10. **Скан настоящим устройством и оттиск на бумаге — за владельцем.** Сканера на стенде нет; `Page.printToPDF` в CDP нет (M156) ⇒ оттиск — только глазами. Пункт — [pending/scan-real-device-priemka-2026-12.md](pending/scan-real-device-priemka-2026-12.md).
11. **Полевая приёмка мастера печати глазами оператора** (код на парке с v3.166.0): убрать колонку, переставить колонки, задать сортировку и группировку — и убедиться, что во всех каналах компоновка та же, что на экране. Сценарий — [pending/print-master-list-layout-polevaya-priemka.md](pending/print-master-list-layout-polevaya-priemka.md).

## Контекст

- **Прод:** 3.168.0 на обоих инстансах, `/health` → `ok`, `lastError: null`; артефакты клиента и APK 3.168.0 на месте. После выкатки v3.169.0 — проверить по портам 3001 и 3002 ОТДЕЛЬНО (M100: общий `/health` зелёный, пока жив хоть один инстанс).
- **Грабли этого хода:** [M276](gotchas/M276.md) — сверка версии только по `/health`; [M278](gotchas/M278.md) — выбор APK «первым в папке»; гонка M40 в приёмке; **M40/M196** — чистка каталога обновлений выбирает `.exe` по времени файла, а не по версии.

- **Гейты перед мержем:** правки `docs/` — **до** гейтов: `node scripts/docs/close-session-check.mjs --forms`; далее build → typecheck → typecheck:test → lint → lint:release → `pnpm -r test` → CI зелёный.
- **Sync-гейт в конце закрытия:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate` (один прогон; `exit 1` → починить → ещё раз).

## Открытые вопросы

- **Версия:** 3.168.0 на проде и на боевой машине; релиз 3.169.0 готовится. Смена поколения (`--major`, 3.x → 4.1.0) — решение владельца, сам не берём.
- **Веб-админка (PR #2472)** — нитка закрыта по коду (роли уходят из интерфейса, админ-экраны возвращены), PR открыт. Слиять в `main` или оставить до решения владельца? Ветка уже запушена, гейты станут зелёными после мержа #2473.
- **Исключение Касперского на парке** — заводит помощник, применяет администратор; антивирус сам не трогаем. **То же нужно для Defender** — он снимает неподписанный установщик «Валентинок» (`Trojan:Win32/Yomal!rfn`); без исключения оформление не ставится. Команда — в отчёте по «Валентинкам» §6.
- **Подписи печати ПП — два решения владельца** (заказ 07.12.2026): (1) эвристика двойной фамилии; (2) возврат «Утверждён» → «Черновик» снова делает программу живой — запрещать или нет. Подробности — [pending/print-signatures-employee-base-owner-decisions.md](pending/print-signatures-employee-base-owner-decisions.md).
- **Развилки умного переноса — владелец РЕШИЛ 11.12.2026** (решения — в отчёте нитки и в плане).

## Не забыть (low-priority)

- **Handoff — стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- **Реестр глобальных модулей** — потолок **36 КБ**; потолок живёт в двух местах: `globalModules.guard.test.ts` и `scripts/docs/close-session-check.mjs` — **менять оба**.

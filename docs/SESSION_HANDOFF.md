# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** Релиз **v3.169.0 выпущен и выкачен 16.12.2026** (теги `v3.169.0`, `android-v3.169.0`, merge `8a6496c9`): оба инстанса бэкенда — 3.169.0, `/updates/status` → 3.169.0 с `lastError: null`, инсталлятор и APK на месте (хеши сошлись). Факты — [reports/release-v3-169-0-rollout-2026-12-16.md](reports/release-v3-169-0-rollout-2026-12-16.md).
**Updated:** 2026-12-18 (MiniMax Code / MiniMax-M3.1-Flash, PC79 — нитка «Карточка продукции»: Э2.1 (каркас карточки) в PR #2491; нитка «Валентинки»: Ф2b — фейерверки)
**Branch:** нитка «Карточка продукции» — `feat/product-items-migration` (worktree `.worktrees/product-items-migration`); нитка «Валентинки» — `feat/valentinki-fireworks-scene-2026-12-17` (основное рабочее дерево).

## Текущая нитка

0. **Карточка продукции вместо карточки двигателя (заказ владельца 17.12.2026) — совет и план записаны; Э1 и Э2.1 в коде.** Карточка продукции = карточка двигателя + ссылка на позицию номенклатуры + вид продукции; коды типов `engine`/`product_item` не переименовываем (отчёты фильтруют по типу); приём — **клиентский push, офлайн** («pull-only» про `erp_product_cards` был НЕВЕРНЫМ — грабля M280). **Решения владельца 17.12:** склад — полный; печать — нужна; «Изделия» — фильтр вида в «Продукции»; номер — авто-выпуск сервером. **Сделано:** Э1 — правило дат приёмки/отгрузки из журнала (`domain/stageDates.ts`, #2486); Э2.1 — колонки `nomenclature_id`/`product_type`/`work_kind` (миграция `0148`), домен `domain/productCard.ts`, контракт синка, реплика трёх клиентов (#2491). **Замер по боевой базе 18.12 + ответ владельца:** изделия заведены **как двигатели** — карточек типа «изделие» нет (0 из 2593 двигателей — кандидатов), на глаз их не отличить ⇒ массовый перенос не нужен; классификация — **в карточке** (новый шаг Э2.4: выбор «двигатель/изделие/деталь»). **Предусловие:** правка зеркала EAV (`rebuild_erp_engine_card` обнуляет колонки без атрибута EAV). План — [`plans/izdelia-repair-tracking-2026-12.md`](plans/izdelia-repair-tracking-2026-12.md), совет — [`council/2026-12-17-product-card-unification/99-verdict.md`](council/2026-12-17-product-card-unification/99-verdict.md). План — [`plans/izdelia-repair-tracking-2026-12.md`](plans/izdelia-repair-tracking-2026-12.md), совет — [`council/2026-12-17-product-card-unification/99-verdict.md`](council/2026-12-17-product-card-unification/99-verdict.md).
0. **Нативный порт «Валентинок» в «Матрицу РМЗ» — совет проведён, план записан, Ф0 и Ф1 сделаны 17.12.2026.** Заказ владельца 17.12.2026: «Валентинки» — часть «Матрицы», без чужого неподписанного `.exe` (его снимает Defender). Решения владельца — в плане. Вердикт — [`council/2026-12-17-valentinki-native-port/99-verdict.md`](council/2026-12-17-valentinki-native-port/99-verdict.md), план — [`plans/valentinki-native-port-2026-12.md`](plans/valentinki-native-port-2026-12.md), пункт — [pending/valentinki-native-port-2026-12-17.md](pending/valentinki-native-port-2026-12-17.md). **Ф0: CPU 1,8–3,3 % всех ядер, RAM 342–383 МБ WS, ввод сквозной — жёлтый. Ф1: хост окна `valentinkiOverlay.ts` + сцена отдельным входом рендера (`overlay.html`); дубли сведены (текст, дефолты, URL, маркер). Ф2: неон — в `main` (#2485), фейерверки (4 типа, 3 палитры, сетка взрывов) — в PR; Ф2 закрывается после мержа. Двойная проверка бинаря — в Ф3; далее Ф3.**
0. **Чистка репозитория — сделана 17.12.2026:** ветки 122 → 6, worktree 43 → 6. Пять грязных worktree **не тронуты**.

0. **Релиз v3.169.0 — ЗАКРЫТ (выпущен и выкачен).** Состав: #2451, #2454, #2470, #2464, #2471. Миграций БД нет.
0. **Полевая приёмка глазами оператора — за владельцем** (сценарии — в `docs/pending/*polevaya-priemka*`).
0. **Веб-админка (PR #2472) — смержен 17.12.2026** (`95b7c0c3`), CI зелёный.
0. **Ветка контракта «Кармана»** (`feat/karman-roundrobin-vendor-unavailable`) — решение владельца не принято ⇒ в релиз не втянута.
0. **Авто-выкатка на боксе — ждёт переустановки скрипта** (копия от 08.12 в `/usr/local`; она остановила выкатку v3.169.0 на шаге 4 — грабля M276).
0. **⚠️ Локальный рантайм MiniMax Code не попал в инсталлятор** — пункт [pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).

0. **Пред-полёт форм памяти учит относительные ссылки — нитка ЗАКРЫТА** (PR #2476): 53 битые ссылки починены, гейт `--forms` ловит битые. План — в архиве: [`plans/_archive/memory-links-preflight-2026-12.md`](plans/_archive/memory-links-preflight-2026-12.md).
0. **Сверка списка «пришли по рекламации» (24 номера) с боевой базой — решения за владельцем.** Разбор 09.12.2026 (read-only по проде): признак рекламации 1:1; 14 с рекламацией и 10 без; 2 открыты, но двигателей нет на заводе; 8 без признака при следах работ; 2 номера с опечаткой. Отчёт — [`reports/reclamation-crosscheck-2026-12-09.md`](reports/reclamation-crosscheck-2026-12-09.md), пункт — [pending/sverka-reklamacij-24-dvigatelya-2026-12-09.md](pending/sverka-reklamacij-24-dvigatelya-2026-12-09.md).
0. **«Валентинки» не ставятся: Defender снимает неподписанный установщик** (17.12.2026: срабатывания 1116/1117 совпали с секундами жалобы ⇒ исключение на `%APPDATA%\@matricarmz` не действует). Помощник — в репозитории ([`defender-exclusions-matricrmz.ps1`](../scripts/client-ops/defender-exclusions-matricrmz.ps1) + `.vbs`), **запуск за владельцем (UAC)**. Пункт — [pending/valentinki-defender-and-install-decisions-2026-12-15.md](pending/valentinki-defender-and-install-decisions-2026-12-15.md).

## Следующий шаг

0. **Переустановить скрипт авто-выкатки на боксе** (`bash deploy/systemd/install-auto-release.sh`) — за владельцем: запись в `/usr/local` требует sudo, а локальный гейт безопасности сессии такой шаг без подтверждения не пропустил. Пункт — [pending/avto-vykatka-propuskaet-artifakty-klienta.md](pending/avto-vykatka-propuskaet-artifakty-klienta.md).
0. **Полевая приёмка глазами оператора** (после обновления на парке): иконка «ЧАТ» — [pending/chat-planes-icon-polevaya-priemka-2026-12-14.md](pending/chat-planes-icon-polevaya-priemka-2026-12-14.md); одиночное добавление — [pending/pp-single-add-polevaya-priemka-2026-12-14.md](pending/pp-single-add-polevaya-priemka-2026-12-14.md); индикация переноса — [pending/engine-import-progress-polevaya-priemka-2026-12-16.md](pending/engine-import-progress-polevaya-priemka-2026-12-16.md); палитра ПП — [pending/pp-palette-polevaya-priemka-2026-12-09.md](pending/pp-palette-polevaya-priemka-2026-12-09.md); «Валентинки» — [pending/valentinki-polevaya-priemka.md](pending/valentinki-polevaya-priemka.md); кнопка «ИИваныч» — [pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md](pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md); мастер печати — [pending/print-master-list-layout-polevaya-priemka.md](pending/print-master-list-layout-polevaya-priemka.md).
1. **Нативный порт «Валентинок» — Ф3** (переключение с `.exe`, вырезка контура) по [`plans/valentinki-native-port-2026-12.md`](plans/valentinki-native-port-2026-12.md): Ф0–Ф2b реализованы, `.exe`-контур ещё живёт.
2. **Ветка контракта «Кармана»** — решение владельца: коммитить/открывать PR и втягивать ли в следующий релиз.
3. **#1441 — выкатка:** бэкенд (релиз) + конфигурация шлюза (`deploy/nginx/install.sh`, нужен sudo). Проверка после выкатки: снимок от машины доходит без 504, в корзине промпов нет записей «diagnostics snapshot not sent».
4. **«Валентинки»: оформление не ставится — ждёт исключений Defender** (решение владельца принято; пути исправлены 15.12, команда и тихий помощник — в отчёте §6 пункта). В релизе v3.169.0 поставка **1.22.0** — свежая, режим «Автоматически» есть.
5. **Пустой пул «Кармана»** — наполнить, решить, кто забирает суточную клетку (с бокса `signin/claim` режется ⇒ прод получает аккаунт без очков). Пункт — [pending/karman-vendor-unavailable-ip-limit-2026-12-15.md](pending/karman-vendor-unavailable-ip-limit-2026-12-15.md).
6. **Пересчёт `skippedRows24h`** на проде после выкатки — за владельцем ([pending/orphan-branch-seq-stamp-1289.md](pending/orphan-branch-seq-stamp-1289.md)).
7. **⚠️ Рантайм MiniMax Code — в инсталлятор (за владельцем)** — пункт [pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).
8. **Авто-релиз — заменить секрет `AUTO_RELEASE_TOKEN`** (за владельцем): он заведён, но не отвечает — «Bad credentials».
9. **Вопросы владельца, ждущие ответа**, — в секции «Открытые вопросы» ниже; остальные — в [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md).
10. **Скан настоящим устройством и оттиск на бумаге — за владельцем.** Сканера на стенде нет, `Page.printToPDF` в CDP нет (M156) ⇒ оттиск глазами. Пункт — [pending/scan-real-device-priemka-2026-12.md](pending/scan-real-device-priemka-2026-12.md).

## Контекст

- **Прод:** **3.169.0** на обоих инстансах (порты 3001 и 3002 ОТДЕЛЬНО — M100), `/health` → `ok`, `lastError: null`; инсталлятор, blockmap и APK на месте (хеши сошлись с цифрами ассетов), старые 3.168.0 вычищены. Факты — [reports/release-v3-169-0-rollout-2026-12-16.md](reports/release-v3-169-0-rollout-2026-12-16.md).
- **Выкатка v3.169.0:** merge `8a6496c9` → таймер → шаг 4 встал (M276: сверка только по `/health`) → докатка копией скрипта из репозитория → приёмка зелёная после пересева манифеста. Миграций нет ⇒ `db:migrate` не требовался. Факты — тот же отчёт.
- **Грабли:** [M276](gotchas/M276.md) — сверка версии только по `/health`; [M278](gotchas/M278.md) — выбор APK «первым в папке»; **M40/M196** — каталог обновлений чистится по времени файла.
- **Гейты перед мержем:** правки `docs/` — **до** гейтов: `node scripts/docs/close-session-check.mjs --forms`; далее build → typecheck → typecheck:test → lint → lint:release → `pnpm -r test` → CI зелёный.
- **Sync-гейт в конце закрытия:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate` (один прогон; `exit 1` → починить → ещё раз).

## Открытые вопросы

- **Версия:** 3.169.0 на проде; на боевой машине клиент ещё 3.168.0 — обновление приедет по кнопке «Перезапуск». Смена поколения (`--major`, 3.x → 4.1.0) — решение владельца, сам не берём.
- **Ветка контракта «Кармана»** — коммитить и открывать PR, и втягивать ли в следующий релиз?
- **Исключение Касперского на парке** — заводит помощник, применяет администратор; антивирус сам не трогаем. **То же для Defender** — он снимает неподписанный установщик «Валентинок»; без исключения оформление не ставится. Команда — в отчёте по «Валентинкам» §6.
- **Подписи печати ПП — два решения владельца** (заказ 07.12.2026): (1) эвристика двойной фамилии; (2) возврат «Утверждён» → «Черновик» снова делает программу живой — запрещать или нет. Подробности — [pending/print-signatures-employee-base-owner-decisions.md](pending/print-signatures-employee-base-owner-decisions.md).
- **Развилки умного переноса — владелец РЕШИЛ 11.12.2026** (решения — в отчёте нитки и в плане).

## Не забыть (low-priority)

- **Handoff — стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- **Реестр глобальных модулей** — потолок **40 КБ**, запас ~50 Б (следующая строка реестра упрётся в гейт); потолок живёт в двух местах: `globalModules.guard.test.ts` и `scripts/docs/close-session-check.mjs` — **менять оба**.

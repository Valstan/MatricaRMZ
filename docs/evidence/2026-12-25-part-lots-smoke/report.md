# Партии деталей — живой CDP-смоук (25.12.2026)

**Стенд:** именованный `lane3` — backend `127.0.0.1:3004`, renderer `127.0.0.1:5176`, CDP `9225`,
БД `matricarmz_dev_lane3`. Миграции и сиды прогнаны `migrate-and-seed.ps1 -Stand lane3`
(таблицы `erp_part_lots`, `erp_part_lot_movements` созданы миграцией 0157).

**Смоук:** [`cdp-part-lots-page.mjs`](../../../.claude/skills/verifier-electron/scripts/cdp-part-lots-page.mjs)
(запуск: `MATRICA_CDP_PORT=9225`, `MATRICA_RENDERER_PORT=5176`,
`MATRICA_CDP_OUT_DIR=.verifier-electron/lane3`).

**Вердикт: PASS** — 22 проверки PASS; отчёт по договору пропущен (на стенде нет договоров).

## Что прошло

1. Шаг свежести: в живом клиенте есть мост `partLots` (`list/get/receipt/move/updatePlan/contractReport`).
2. Вход `verify` / `verify123` (admin).
3. Фикстура через мост: отдельная партия на 24 шт. для `TEST-PART` (`createNew`) — номер `П-000001`;
   баланс «поступило 24, ожидает 24».
4. Меню «Производство → Партии деталей» открывает раздел; список отфильтрован по номеру партии;
   видны колонки «Партия / Деталь / Договор / План / Поступило / На заводе / Отремонтировано / Отгружено / Списано»
   и строка своей партии.
5. Клик по строке открывает карточку: «Поступило 24», «На заводе 24».
6. Перевод 7 шт. `incoming → ready`: готово 7, ожидает 17, на заводе 24.
7. Перевод 7 шт. `ready → shipped`: на заводе 17, отремонтировано 7, отгружено 7.
8. Журнал движений показывает 3 строки: приход и два перевода (есть строки «приход» и «готово»).
9. Возврат к списку работает.
10. Отчёт по договору: селектор и кнопка есть, но на стенде нет ни одного договора — шаг честно пропущен.

## Где отчёт и кадры

- JSON: `.verifier-electron/lane3/cdp-part-lots-report.json` (вне git).
- Скриншоты: `.verifier-electron/lane3/cdp-part-lots-1-list.png`,
  `cdp-part-lots-2-card.png` (вне git).

## Грабли стенда (подтверждены)

- `start-backend.ps1 -Stand` не переключает БД: backend читает `PGDATABASE`, а скрипт ставит
  `PG_VERIFY_DB`; для lane3 нужен свой лаунчер (`.verifier-electron/start-lane3-backend.ps1`).
- Скрипты стенда запускаются с `-ExecutionPolicy Bypass` (на машине политика не даёт запускать
  неподписанные `.ps1`).
- Перед Electron — ABI `better-sqlite3` под Electron (`abi-electron-20261223`), после прогона —
  обратно на Node ABI (`abi-node-20261019`), иначе vitest под Node падает.
- `stop.ps1 -Stand lane3` гасит обёртку cmd, но node-процесс backend может остаться — добить по pid
  процесса, слушающего порт 3004.

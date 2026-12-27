# T4 — живой прогон «ИИ советует write» (27.12.2026)

**Вердикт: PASS.** Модель ответила `write`, поле `shipment_invoice` записано в карточку
`TEST-001`, в отчёте прохода — `decidedBy: 'ai'`.

## Стенд

- `lane3`: PostgreSQL `matricarmz_dev_lane3`, backend `127.0.0.1:3004`, renderer `127.0.0.1:5176`,
  CDP `9225`; userData — `.verifier-electron/lane3/cdp-user-data`.
- Вход: тестовый оператор `verify` (роль `admin`).
- ИИ: `MATRICA_AI_PROVIDER=minimax`, прод-воркер MiniMax через SSH-туннель
  `127.0.0.1:3010`; модель `minimax/MiniMax-M3.1-Flash`.

## Шаги

1. Войти оператором `verify` в окно Electron.
2. Убедиться, что в реплике есть карточка двигателя `TEST-001` (id
   `61b8eaaf-d300-4c12-9828-9a1094746a75`).
3. Создать книгу `t4-ai-write.xlsx`: лист `Отгрузка`, заголовки `Номер двигателя`,
   `Номер накладной`, строка `TEST-001` / `Н-77`.
4. Выдать путь книги штатным диалогом `fileSearch.pick()` и добавить источник в
   `fileSearch.sources` (путь должен быть выдан MAIN — аудит F-D02).
5. Открыть «Производство → Поиск по файлам», запустить `fileSearch.dataImport.run()`.
6. Дождаться отчёта; проверить `appliedList`, `aiConsulted` и поле карточки.

## Результат

- `sourcesScanned: 1`, `rowsParsed: 1`, `enginesMatched: 1`, `gapsFound: 1`;
- `applied: 1`, `aiConsulted: 1`, `alreadyDone: 0`;
- `appliedList[0]`: `engineNumber: TEST-001`, `fieldCode: shipment_invoice`,
  `value: Н-77`, `decidedBy: 'ai'`;
- карточка `TEST-001`: `shipment_invoice = Н-77`;
- файл-источник не изменён (размер 6534 байта).

## Что было причиной и что исправлено

До исправления воркер MiniMax отвечал `limit_exceeded`: агент `mcode` тратил шаги на
собственные инструменты (`shell`/MCP), хотя бэкенду нужен только JSON-ответ. В
`backend-api/src/minimaxWorker/agentPrompt.ts` добавлено прямое указание: агент — языковая
модель для бэкенда, свои инструменты не вызывает; список инструментов — только кандидаты для
поля `tool_use` в JSON. После этого советник отвечает за один-два шага и укладывается в
таймаут backend.

Платный запасной путь DeepSeek в этот день был недоступен (`402 Insufficient Balance`),
поэтому прогон шёл через живой MiniMax-воркер.

## Файлы

- [`report.json`](report.json) — полный отчёт прогона (PASS).
- [`after-ai-write.png`](after-ai-write.png) — экран после записи поля в карточку.

Локальный CDP-сценарий — `.verifier-electron/ai-import-live/run-t4-ai-write.mjs`
(игнорируется git, в репозиторий не входит).

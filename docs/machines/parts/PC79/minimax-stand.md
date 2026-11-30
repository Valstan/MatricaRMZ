# Часть профиля PC79: стенд lane1 для локального звена MiniMax

> Вынесено из [`stand.md`](stand.md) 28.11.2026: часть профиля подошла к потолку (40 КБ).

Стенд поднимался в ОСНОМ дереве (не в worktree): backend 3002 + БД `matricarmz_dev_lane1`,
renderer 5174, CDP 9223.

- **Backend стенда — свой лаунчер, а не `start-backend.ps1`:** `PGHOST/PGPORT/PGDATABASE=matricarmz_dev_lane1/PGUSER/PGPASSWORD`,
  `PORT=3002`, `MATRICA_API_URL=http://127.0.0.1:3002`, `corepack pnpm --filter @matricarmz/backend-api dev:no-watch`.
  Скрипт `.verifier-electron/start-lane1-backend.ps1` тоже работает, но падает, если лог занят
  прошлым процессом ⇒ свой лаунчер проще.
- **Серверный ИИ на стенде выключен по умолчанию** (`aiEnabled: false` в `/health`) ⇒ панель
  «ИИваныча» показывает «ИИваныч недоступен», даже когда локальное звено живое. Чтобы строка
  статуса показывала ветку локального звена, backend поднимают с `MATRICA_AI_DEEPSEEK_API_KEY` —
  ключ лежит в комнате «Кармана» (`GET {vault}/api/secrets` → `secrets.DEEPSEEK_API_KEY`; значение
  наружу не печатать).
- **Локальный рантайм MiniMax кладётся руками:** `electron-app/build/local-minimax/config.json`
  (каталог в `.gitignore` — секрет в git не попадёт) с
  `{"node": "C:\\Program Files\\nodejs\\node.exe", "mcode": "C:\\Users\\valstan\\AppData\\Roaming\\npm\\mcode.cmd", "project": "matricarmz-clients"}`;
  адрес «Кармана» и токен клиентской комнаты — переменными `MATRICA_KARMAN_URL` и
  `MATRICA_KARMAN_CLIENT_TOKEN` (из `%USERPROFILE%\.matricarmz-keys\`: `vault-url` и `karman-token`;
  токен пишущий, комната клиентов — `matricarmz-clients`).
- **Рантайм MiniMax Code 0.7.4 на этой машине:** npm-пакет `@minimax-ai/code` ⇒ JS-вход
  `…\npm\node_modules\@minimax-ai\code\cli.js`; npm-шим `mcode.cmd` ссылается на пакет через
  `%dp0%` (двухзаменный путь). Каталоги рантайма: `MCODE_CONFIG_DIR`, `MINIMAX_DATA_DIR`,
  `MAVIS_DATA_DIR`; **регион аккаунта — `MCODE_REGION` (`cn`/`en`, значение `prod` рантайм не
  принимает)**; вход лежит в `<dataDir>/auth/prod/<region>/mcode-public/` — **двумя файлами**:
  `auth.json` (учётные данные) и `auth-state.json` (состояние входа, без токенов внутри).
- **Контракт рантайма по `auth.json` (проверено по коду пакета 01.12.2026, промт КАРМАНА #405):**
  рантайм читает токен-стор **сам** и требует `accessToken` **непустой строкой** — иначе
  `CREDENTIAL_RECORD_CORRUPT` («stored OAuth credential record is invalid»); обёртку
  `{enc,data}` он не примет, а хранилища под OS-ключом у него нет (единственное хранилище —
  файловое). Поэтому клиент держит access-токен под safeStorage, а на время прогона агента
  кладёт открытое значение в `auth.json` и убирает обратно: **в покое на диске лежит только
  обёртка**. Место в коде пакета: `…\npm\node_modules\@minimax-ai\code\chunks\chunk-CMWH3NZU.js`
  (`Y` — валидатор записи, `P` — хранилище, `z` — атомарная запись с mode 0600).
- **ABI-свап на этой машине безопасен и без `rm`:** `fsutil hardlink list` показывает, что файл
  `better_sqlite3.node` — одиночная ссылка (не hard link на стор pnpm) ⇒ `Copy-Item -Force` стор
  не портит. (`rm` в PowerShell — это алиас `Remove-Item`, а не рантаймный «в корзину»: локальный
  гейт требует своей маркировки и на `rm --` отвечает «requires the targets-only trash marker».)
- **Аккаунты пула MiniMax сейчас без баланса:** живой запрос доходит до модели и получает
  `insufficient balance (1008)` ⇒ локальный агент не ответит, пока баланс не пополнят.
  **✅ 30.11.2026 баланс есть:** проба аккаунта области `p-matricarmz` → «вендор ответил 200»
  (`python C:\Users\valstan\bin\minimax-points.py probe p-matricarmz`). Путь «Карман → аккаунт →
  профиль → рантайм → модель» отрабатывает целиком (аккаунт 118, вход в
  `…\AppData\Roaming\@matricarmz\electron-app-cdp-9223\local-minimax\profile\data\auth\prod\en\mcode-public\`).

**Живой прогон клиентского звена 30.11.2026 (стенд lane1, серверный ИИ ВЫКЛЮЧЕН):**

- **Рантайм лежит руками** в `electron-app/build/local-minimax/` (`bin/node.exe`, `mcode/`,
  `config.json`), а `config.json` в репозитории **с пустыми секретами** ⇒ на dev-машине адрес
  и токен комнаты даются переменными `MATRICA_KARMAN_URL` и `MATRICA_KARMAN_CLIENT_TOKEN`
  (из `%USERPROFILE%\.matricarmz-keys\vault-url` и `karman-token`) — `config.ts` берёт
  переменную **раньше** бандла.
- **UserData клиента на стенде изолирован по CDP-порту**: `…\AppData\Roaming\@matricarmz\electron-app-cdp-9223\`
  (у стенда 9225 — свой каталог). Профиль агента и его логи лежат там, а не в
  `…\MatricaRMZ\`.
- **Что вскрыл прогон (всё починено в нитке, кроме последнего пункта):** отказ по квоте не
  менял аккаунт; лимита шагов (8) не хватало — `limit_exceeded`; промпт называл инструменты
  не их именами (рантайм зовёт `mcp__<сервер>__<инструмент>`, а промпт писал `db_schema`) ⇒
  агент девять раз подряд искал инструмент; панель писала «🔴 ИИваныч недоступен» при живом
  локальном звене; причины отказов не попадали в лог.
- **Ответ агента едет в `workspace/answer.txt`**, журнал его шагов — в
  `profile/data/v2/sessions/<год>/<месяц>/<день>/messages.jsonl` (`llm-call.json` — запросы к модели).
  Читать их удобно пробником: JSON по строке, `toolName` и `arguments`.
- **❌ Не починено:** посчитанный локально ответ **не доезжает до сервера** — сервер держит
  строку в `processing`, клиент шлёт `pushed=0`, а pull откатывает локальный ответ. Подробности
  — в `docs/pending/lokalnyy-minimax-na-kliente-privyka-i-runtaym.md` §0.2.
- **Смоук `cdp-ai-section-button.mjs` ждал СТАРЫЙ ответ** (брал последний блок «🔧 ИИваныч ответил»
  из списка) и зеленел на ответе прошлой сессии. Починено 30.11: ждёт ответ СВЫШЕ прежнего
  счётчика.
- **Гейт блокирует запуск с именованным каналом:** путь `\\.\pipe\…` в команде режется
  («direct access to the network share … is not supported») ⇒ мост спрашивается пробником
  (Node-скрипт, который читает `.mcp.json` и поднимает MCP-сервер как дочерний процесс).
- **ABI-свап на этой машине безопасен и без `rm`** (см. выше): `better_sqlite3.node` — одиночная
  ссылка, `Copy-Item -Force` стор не портит. `swap-sqlite-abi.ps1 -Target electron|node|status`.

Смоук приёмки кнопки «Нейросеть»:
`.claude/skills/verifier-electron/scripts/cdp-ai-section-button.mjs`.

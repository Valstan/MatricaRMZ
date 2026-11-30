# MatricaRMZ Operations

Операционный справочник для разработки и поддержки: где что лежит, как запустить, какие ENV/логи критичны, и какие инварианты нельзя ломать.

## 1) Состав репозитория
- Корень: `~/MatricaRMZ`
- Пакеты: `backend-api/`, `electron-app/`, `shared/`, `web-admin/`, `docs/`, `scripts/`

### Управление прод-сервером (напоминание для ИИ-агентов)
- Прод-VPS обслуживается **только через SSH** в терминале: Host-алиас из `~/.ssh/config` (на Windows — `%USERPROFILE%\.ssh\config`, обычно `matricarmz`). Не рассчитывайте на отдельный MCP-сервер в этом репозитории.
- После push в GitHub типичный контур деплоя: `ssh matricarmz` → `cd ~/MatricaRMZ` → `git pull`, сборка/миграции/рестарт сервисов по задаче (подробнее — AGENTS.md §Release process, `docs/TROUBLESHOOTING.md`). Деплой — отдельный осознанный шаг (`/reliz`), не часть закрытия сессии.

## 2) Ключевые точки входа

### Backend API
- Код: `backend-api/src`
- Точка входа: `backend-api/src/index.ts`
- Сборка: `backend-api/dist/index.js`
- systemd сервисы (prod):
  - `matricarmz-backend-primary.service` (`127.0.0.1:3001`) — API + singleton background jobs
  - `matricarmz-backend-secondary.service` (`127.0.0.1:3002`) — только API (без background jobs)
- nginx upstream: `127.0.0.1:3001` + `127.0.0.1:3002`
- Роуты: `backend-api/src/routes/*`
- Журнал изменений: таблицы `ledger_tx_index` + `release_registry` в PostgreSQL (цепочка блоков снята 2026-09, см. `docs/plans/_archive/ledger-journal-in-pg-2026-09.md`)
- Складской backend-контур: `backend-api/src/routes/warehouse.ts`, `backend-api/src/services/warehouseService.ts`

### Electron клиент
- Main: `electron-app/src/main`
- Preload: `electron-app/src/preload/index.ts`
- Renderer UI: `electron-app/src/renderer/src/ui`
- Sync/Update сервисы: `electron-app/src/main/services/syncService.ts`, `electron-app/src/main/services/updateService.ts`
- NSIS настройка установщика: `electron-app/installer/installer.nsh`
- Складские экраны: `electron-app/src/renderer/src/ui/pages/Stock*.tsx`, `Nomenclature*.tsx`

### Shared
- Доменные модели/типы: `shared/src/domain/*`
- Sync DTO/таблицы: `shared/src/sync/dto.ts`, `shared/src/sync/tables.ts`
- IPC контракт: `shared/src/ipc/types.ts`

## 3) Быстрый старт разработки

Из корня репозитория:

```bash
pnpm install
pnpm --filter @matricarmz/shared build
pnpm --filter @matricarmz/backend-api db:migrate
pnpm --filter @matricarmz/backend-api dev
pnpm --filter @matricarmz/electron-app dev
```

Для Windows 11 можно использовать подготовленные root-команды:

```powershell
corepack pnpm run setup:dev
corepack pnpm run db:migrate
corepack pnpm run dev:backend
corepack pnpm run dev:electron
```

## 4) Ключевые ENV

### Backend
- `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`
- `MATRICA_JWT_SECRET`
- `MATRICA_LOGS_DIR`
- `PORT`, `HOST`
- `MATRICA_INSTANCE_PORT`, `MATRICA_INSTANCE_ROLE`
- `SYNC_V2_ENFORCE`
- `MATRICA_SYNC_AUTOHEAL_ENABLED`
- `MATRICA_SYNC_AUTOHEAL_COOLDOWN_MS`
- `MATRICA_SYNC_DRIFT_THRESHOLD`
- `MATRICA_SYNC_PULL_ADAPTIVE_ENABLED`
- **Канал тревог в МАКС** (мессенджер MAX, второй внешний канал рядом с Telegram):
  `MATRICA_MAX_ALERT_TOKEN` (токен бота), `MATRICA_MAX_ALERT_CHAT_ID` (групповой чат)
  или `MATRICA_MAX_ALERT_USER_ID` (личный диалог), `MATRICA_CRITICAL_MAX_ENABLED`,
  `MATRICA_CRITICAL_MAX_POLL_MS`, `MATRICA_CRITICAL_MAX_ERROR_CATEGORIES`.
  **Без токена и адресата канал — честный no-op** (ни одного запроса наружу). Подробности
  про заведение бота «Матрица РМЗ» — §8б.
- **Корзина промтов КАРМАНА** (критические ошибки → заявки разработчику, промт КАРМАНА #183):
  `PROMPTS_INGEST_SECRET` (секрет канала — в env бокса как `MATRICA_PROMPTS_INGEST_SECRET`
  **или в комнате КАРМАНА** ключом `PROMPTS_INGEST_SECRET`), `MATRICA_KARMAN_PROMPTS_URL`
  (адрес ручек; по умолчанию выводится из `SECRETS_VAULT_URL`), `MATRICA_CRITICAL_KARMAN_ENABLED`,
  `MATRICA_CRITICAL_KARMAN_POLL_MS`, `MATRICA_CRITICAL_BASKET_MAX_PER_CLIENT_PER_HOUR`.
  **Без секрета канала модуль — честный no-op.** Подробности — §8в.
- Мост ИИваныч ↔ Телефон (D-111, план `docs/plans/iivanych-hotline-bridge-2026-10.md`):
  `HOTLINE_RELAY_SECRET`, `HOTLINE_RELAY_URL` (без них мост — честный no-op),
  `AI_CHAT_BRIDGE_ENABLED`, `AI_CHAT_BRIDGE_TICK_MS`, `AI_CHAT_BRIDGE_TIMEOUT_MS`,
  `AI_CHAT_BRIDGE_BATCH`

### Client / Update
- `MATRICA_API_URL`
- `MATRICA_LEDGER_E2E`
- `MATRICA_UPDATE_YANDEX_PUBLIC_KEY`
- `MATRICA_UPDATE_YANDEX_BASE_PATH`
- `MATRICA_UPDATE_GITHUB_REPO`

### Off-site бэкап
- `YANDEX_DISK_TOKEN`, `YANDEX_DISK_BASE_PATH`
- `BACKUP_ENCRYPTION_PUBLIC_KEY_FILE` (или `BACKUP_ENCRYPTION_PUBLIC_KEY`) — дамп, см. §9
- `BACKUP_SNAPSHOT_KEY` — снимок, см. §9

### Release
- `MATRICA_LEDGER_RELEASE_TOKEN`
- `MATRICA_LEDGER_RELEASE_NOTES`
- `MATRICA_RELEASE_ASSET_WAIT_MS`
- `MATRICA_RELEASE_ASSET_WAIT_ATTEMPTS`

## 5) Логи и диагностика
- Клиент локально: `app.getPath('userData')/matricarmz.log`
- Updater helper лог: `app.getPath('userData')/matricarmz-updater.log`
- Серверные логи клиента: `backend-api/logs/client-YYYY-MM-DD.log`
- Базовая директория серверных логов: `MATRICA_LOGS_DIR` (по умолчанию `backend-api/logs`)

## 6) Инварианты, которые нельзя нарушать
- Синхронизация только через `POST /ledger/tx/submit` и `GET /ledger/state/changes` (имена маршрутов исторические: цепочки блоков нет с 2026-09, за ними — журнал в PG).
- Любые серверные изменения sync-таблиц должны идти через `writeSyncChanges()` / `recordSyncChanges()`: строка без номера журнала невидима инкрементальному pull.
- `clientId` должен быть стабильным на клиенте.
- Временные поля в ms должны храниться как `bigint`.
- Релизы для автообновления публикуются в `release_registry` (`POST /ledger/releases/publish`) с валидными `version/fileName/size/sha256`.
- В dual-backend контуре singleton background jobs (`sync pipeline supervisor`, `critical events notifier`, schedulers) запускаются только на `primary` (`MATRICA_INSTANCE_ROLE` не должен быть `secondary/readonly/worker`).

## 7) Что смотреть в первую очередь при новой сессии
1. `docs/README.md` (в т.ч. блок «Напоминание для ИИ-агентов: прод-сервер»)
2. `docs/OPERATIONS.md` (этот файл)
3. Правило Cursor для агента: `.cursor/rules/production-ssh.mdc` (прод только через SSH)
4. В зависимости от задачи: `WAREHOUSE.md`, `RELEASE.md`, `REPORTS.md`, `BLOCKCHAIN.md`, `TROUBLESHOOTING.md`
5. Политика поддержки документации: `docs/DOCUMENTATION_POLICY.md`

## 8) Базовый срез актуальности
Документация синхронизирована по изменениям актуального рабочего контура, в том числе:
- усиленный update-flow (торрент/LAN/Yandex/GitHub + ручной fallback),
- проверка целостности установщика с докачкой/перезакачкой,
- обновленные пресеты и фильтры отчетов для контрактов/бухгалтерии,
- выделенный складской контур с lookup API, типизированными warehouse DTO и сценарными экранами документов/остатков/инвентаризации.

## 8а) Комната КАРМАНа

Комната `matricarmz`: читающий токен — на боксе в `/etc/matricarmz/matricarmz.env` как `SECRETS_TOKEN`, адрес там же как `SECRETS_VAULT_URL`. **Пишущий токен на бокс не кладём** и держим на машине владельца (`%USERPROFILE%\.matricarmz-keys\karman-token`): комната — это то, чем восстанавливают бокс, и право записи туда с самого бокса расширяет радиус поражения без нужды. Что и как — `brain_matrica/docs/KARMAN_ROOM.md`.

В комнате лежат (22.11.2026, перепроверено вживую — **13** ключей): `SSH_PORT__matricarmz`, `BACKUP_PRIVATE_KEY_PEM`, `KEYS_BUNDLE_PASSPHRASE`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `DEEPSEEK_API_KEY`, `HOTLINE_RELAY_SECRET`, `PROMPTS_TOKEN_MATRICARMZ`, `MAX_ALERT_TOKEN`, `MAX_ALERT_CHAT_ID`, `KARMAN_MINIMAX_TOKEN`. **Токен бокса — по-прежнему `canWrite: false`**, то есть read-only, как и задумано. Строка канона продублирована в `AGENTS.md` §Prod server (мандат brain D-102 закрыт 30.09).

**`PROMPTS_TOKEN_MATRICARMZ` — токен раздела промтов** (мандат brain D-190): право читать и архивировать свой раздел. Выпускает сам проект, значение кладётся в эту комнату; в git не попадает. Выдача — **двухручная**: наша комната предлагает грант, а принимает **та комната, из которой сервис читает секреты** (у KARMANa это `karman-hotline` — slug из `GET /api/secrets/self` на боксе сервиса; комната `karman` существует, но пуста, и сервис её не читает). Грант 23 принят 08.11.2026 → `GET /api/prompts/section?project=MatricaRMZ` отвечает 200. Носитель — [`scripts/karman/prompts-section.mjs`](../scripts/karman/prompts-section.mjs), правило — в `AGENTS.md` §«Промты и планы проекта из КАРМАНА».

**`KARMAN_MINIMAX_TOKEN` — токен пула MiniMax для воркера ИИваныча** (промт КАРМАНА #56, план #57). Это **rw-токен служебной комнаты `matricarmz-minimax`** (заведена 22.11.2026 через self-serve provisioning; имя комнаты — «MatricaRMZ», чтобы расход пула шёл в тот же проект учёта). Лежит в комнате `matricarmz`; читает рантайм воркера (`backend-api/src/services/karmanVaultClient.ts`, кэш 5 минут) — **править `/etc/matricarmz/matricarmz.env` не нужно**.

**Почему не токен самой комнаты `matricarmz`:** пишущий токен своей комнаты в своей же комнате означал бы, что бокс (у него read-доступ) добывает себе право **записи в комнату восстановления** — ровно то, чего владелец избегал («пишущий токен на бокс не кладём», `AGENTS.md` §Prod server). Служебная комната сужает радиус поражения: бокс получает право писать только в пустую комнату пула, а `matricarmz` остаётся для бокса read-only.

**Приёмка (проверено вживую 22.11.2026):** с бокса — `GET /api/secrets?key=KARMAN_MINIMAX_TOKEN` токеном `SECRETS_TOKEN` → значение читается (47 симв.); `GET /api/secrets/self` этим токеном → `slug=matricarmz-minimax`, `canWrite=true`; `POST /api/minimax/renew` с `account_id=999999999` → **404 «Аккаунт не найден в пуле»** — значит, пуль токен принял (read-only дал бы 403, недействительный — 401), а аккаунт не израсходован. Комната не «девственная» (токен использован) ⇒ повторный `provision` на этот slug даст 409, а не отзыв токена.

**После каждой ротации секрета — класть новое значение в комнату тем же шагом.** Отставшее зеркало хуже отсутствующего: оно молча восстановит старое.

## 8б) Канал тревог в МАКС: бот «Матрица РМЗ»

Тревоги о застрявшей очереди отправки на сервер уходят владельцу в три места: в **чат программы** (комната «Мониторинг завода»), в **журнал критических событий** (раздел «Критические события») и во внешние каналы — **Telegram** (уже работает) и **МАКС** (этот раздел).

**Читать про МАКС честно: писать в чат МАКС без бота нельзя.** Платформа даёт ровно один способ отправки — `POST /messages` с `access_token` **бота**; «чат» в API — это контейнер, а отправитель у него — бот (плюс отдельный путь «от имени пользователя» через OAuth-приложение, но это ещё больше препонов, чем бот, и он привязан к личному аккаунту). Поэтому «просто чат, куда можно писать» в МАКС не существует: любой канал отправки — это бот. Если завести бота не получается — **работает комната в чате самой программы** (заводится сервером сама, без внешних служб) и Telegram.

**Как завести бота «Матрица РМЗ» в МАКС** (шаги владельца; токен в репозитории быть не должен):

1. **Получить токен** в самом боте: «Получить токен» (или в мини-приложении «MAX для бизнеса» — `https://max.ru/business_bot`, там же бот и создаётся; партнёрская платформа `dev.max.ru` с верификацией юрлица не нужна).
2. **Положить токен в комнату КАРМАНА** (`matricarmz`) ключом **`MAX_ALERT_TOKEN`**. Рантайм бэкенда читает комнату сам (`services/karmanVaultClient.ts` — сначала env, потом комната), так что править `/etc/matricarmz/matricarmz.env` не нужно; достаточно перезапустить бэкенд.
3. **Написать боту одно сообщение** в МАКС (в личку с ботом или в группу, куда бот добавлен). Бот ответит сам и покажет адресат — `chat_id` (или `user_id`) в тексте ответа. Это работает потому, что `GET /chats` у МАКС **с июня 2026 отключён** (список своих чатов бот не узнаёт), и адресат выясняется только из входящего сообщения: сервер читает `GET /updates` и отвечает в тот же чат.
   Адресат можно вытащить и положить в комнату **инструментом** (на машине владельца): `node scripts/karman/max-alert-target.mjs discover` — читает обновления бота и печатает адресат; `node scripts/karman/max-alert-target.mjs enable <chat_id>` — кладёт `MAX_ALERT_CHAT_ID` в комнату «Матрица РМЗ». Скрипт ничего не печатает из секретов.
4. **Положить адресата в комнату КАРМАНА** ключом **`MAX_ALERT_CHAT_ID`** (для личного диалога — `MAX_ALERT_USER_ID`). После этого тревоги идут в МАКС без всякой правки кода.
5. Если тревоги идут в **группу**: бота надо **добавить в чат** и выдать права администратора (`write`) — без этого API вернёт 403, даже с верным токеном. Права выдаются в чате человеком, токен их не даёт.
6. Проверка: `GET /health` → 200, в журнале `logs/critical-events.ndjson` — событие `client.sync.stuck_pending`, в журнале бэкенда — `канал МАКС: адресат определён` (строка помечена `critical: true` — в проде обычный `info` не пишется вовсе) и адресат в подсказке `logs/max-target.json`.

**Значения по умолчанию** (env, если что-то задавать руками): `MATRICA_MAX_ALERT_TOKEN`, `MATRICA_MAX_ALERT_CHAT_ID` / `MATRICA_MAX_ALERT_USER_ID`, `MATRICA_CRITICAL_MAX_ENABLED`, `MATRICA_CRITICAL_MAX_POLL_MS` (15 с), `MATRICA_CRITICAL_MAX_ERROR_CATEGORIES` (`sync,network,database`), `MATRICA_CRITICAL_MAX_PER_CODE_WINDOW` (3 на код за 10 минут).

**Факт 19.11.2026 — канал поднят (проверено вживую).** Токен бота лежит в комнате **«Матрица РМЗ»** (`matricarmz`) ключом `MAX_ALERT_TOKEN`; адресат определён автоматически из сообщения владельца боту (чат `544726096`) и положен ключом `MAX_ALERT_CHAT_ID` в ту же комнату. Сертификат МАКС на боевом боксе: `/etc/matricarmz/max-ca.pem`, `NODE_EXTRA_CA_CERTS=/etc/matricarmz/max-ca.pem`. Канал работает без правки кода и без рестарта — рантайм читает комнату (кэш 5 минут). В журнале при этом видно: `канал МАКС: адресат определён` и `канал МАКС: адресат пока не известен` — обе строки помечены `critical: true` (в проде обычный `info` не пишется вовсе). Определённый адресат сервер также оставляет в подсказке `logs/max-target.json`: сообщение боту сервер вычитывает, а записать адресат он не может — бокс read-only (`canWrite: false`).

**Про Telegram на этом же боксе (19.11.2026):** `api.telegram.org` с боевого бокса **недоступен полностью** — `connect to 149.154.167.220 port 443: Connection timed out` (и IPv4, и IPv6; curl и node). При этом `platform-api2.max.ru` с того же бокса отвечает (200/401), и КАРМАН читается. Значит, дело не в «рваной сети VPS» (см. пункт PENDING про сеть), а в фильтрации именно этого адреса. Пока канал МАКС не был поднят, тревоги завода **не уходили никуда**; теперь МАКС — единственный живой внешний канал, Telegram молчит.

**Сертификат МАКС — обязателен.** Корневой CA Минцифры «Russian Trusted Root CA» не в системном доверенном списке, и Node читает свой набор корней: без `NODE_EXTRA_CA_CERTS` бэкенд не поговорит с МАКС («unable to get local issuer certificate»). Цепочка лежит в репозитории (`deploy/certs/max-ca.pem`, публичный файл) — куда её положить на боксе и что дописать в env, написано в [`deploy/certs/README.md`](../deploy/certs/README.md).

**Как это работает** (`backend-api/src/services/criticalEventsMaxService.ts`):

- адрес API: `https://platform-api2.max.ru/messages?chat_id={chat_id}` (или `?user_id={user_id}`), токен — в заголовке `Authorization` (без `Bearer`);
- ограничения платформы: не больше 2 сообщений в секунду в один диалог и 30 rps на бота — отправки выстроены с интервалом 600 мс;
- отбор событий — тот же, что у Telegram (категории `sync`/`network`/`database` по умолчанию), свои переменные: `MATRICA_CRITICAL_MAX_ERROR_CATEGORIES`;
- **без токена и адресата канал — честный no-op**: ни одного запроса наружу, поведение программы не меняется.

## 8в) Корзина промтов КАРМАНА: критические ошибки → заявки разработчику

Заказ владельца 28.11.2026 (промт КАРМАНА #183): **критические сообщения об ошибках оператору не показывают** — они сами уходят в **корзину промтов КАРМАНА** (раздел «Матрица РМЗ»), чтобы разработчик брал их в работу. Одно и то же сообщение от одного клиента не сыпется в корзину чаще раза в **четыре часа**.

**Как это работает** (`backend-api/src/services/criticalEventsKarmanService.ts`):

- **источник — сервер.** Он и пишет журнал критических событий, и ходит в Карман (за аккаунтами пула). Клиент про корзину не знает ничего: событие уходит, даже если клиент офлайн, — как только оно дошло до сервера;
- **ручка:** `POST {адрес}/api/prompts`, тело `{ project: "MatricaRMZ", title, body }`, заголовок `Authorization: Bearer <секрет канала>`. Это **тот же Карман**, но другая ручка и свой секрет (не токен раздела `PROMPTS_TOKEN_MATRICARMZ`, а `PROMPTS_INGEST_SECRET`); раздел промтов при этом **не читается** — иначе в корзину попала бы внутренняя переписка программы;
- **что уходит:** ошибки и критичности (`error`/`fatal`) по перечню кодов `CRITICAL_EVENTS_TO_BASKET`; предупреждения — нет;
- **запись читается как заявка:** что случилось, где (машина, версия программы, кто работал), когда, код события, человеческое сообщение, **что делать** (короткий playbook по коду) и детали для разбора;
- **защита от повторов:** отпечаток — клиент + суть сообщения (тот же приём, что у аларма «очередь застряла»: отпечаток «машина + счётчик строк»), окно — 4 часа, состояние в файле `logs/critical-events-basket.ndjson` (сервер работает в два инстанса, счёт в памяти увидел бы половину событий). **Та же беда с выросшим счётчиком — новая беда** и уходит отдельной записью;
- **не теряем:** корзина недоступна — событие остаётся в журнале, сервер не падает, повтор попробует через 5 минут.

**Как включить (шаг владельца):**

1. Положить **секрет канала** в комнату КАРМАНА (`matricarmz`) ключом **`PROMPTS_INGEST_SECRET`** — рантайм бэкенда читает комнату сам (`services/karmanVaultClient.ts`, кэш 5 минут), править `/etc/matricarmz/matricarmz.env` не нужно; **рестарт бэкенда не нужен**: конфигурация канала резолвится на каждой попытке отправки, поэтому после появления ключа следующее событие уйдёт в корзину в пределах ~5 минут. Либо задать `MATRICA_PROMPTS_INGEST_SECRET` в env бокса (тогда нужен рестарт инстансов).
2. Убедиться, что адрес доступен: по умолчанию ручки берутся из `SECRETS_VAULT_URL` (адрес хранилища = адрес Кармана). Явный адрес — `MATRICA_KARMAN_PROMPTS_URL`.
3. **Без секрета канала модуль — честный no-op:** ни одного запроса наружу, поведение программы не меняется.

**Состояние на 30.11.2026 (промт КАРМАНА #306, read-only разведка):** сборщик **уже на проде** (бэкенд 3.151.0 на обоих инстансах) и честно пишет в журнал «корзина промтов: канал не настроен — нет адреса или секрета `PROMPTS_INGEST_SECRET`»; отправок не было ни одной (файла `logs/critical-events-basket.ndjson` на проде нет). **Блокер один — шаг 1 выше; выкатка бэкенда его не меняет.** Разбор — [`pending/korzina-promtov-kanal-i-pc76-otchet-306.md`](pending/korzina-promtov-kanal-i-pc76-otchet-306.md).

**Проверка на живом:** вызвать на одном клиенте одну и ту же ошибку дважды → в корзине **одна** запись; вызвать другую ошибку → **вторая** запись; та же беда с выросшим счётчиком (например, число застрявших строк) → **третья**. В журнале бэкенда (`logs/critical-events.ndjson`) события при этом остаются, и администратор по-прежнему видит их в настройках.

**Значения по умолчанию:** `MATRICA_CRITICAL_KARMAN_ENABLED=true`, `MATRICA_CRITICAL_KARMAN_POLL_MS=30000`, `MATRICA_CRITICAL_BASKET_MAX_PER_CLIENT_PER_HOUR=0` (потолка на клиента нет — иначе правило «счётчик вырос — это новая беда» перестало бы работать).

## 9) Off-site бэкап: шифрование и восстановление

Ночной бэкап (`backup:nightly`, systemd-таймер на проде) кладёт на Яндекс.Диск в `<YANDEX_DISK_BASE_PATH>/base_reserv`:

| Файл | Что это | Шифрование |
|---|---|---|
| `YYYY-MM-DD.dump.enc` | `pg_dump --format=custom` всей БД — артефакт восстановления | ✅ RSA-4096 + AES-256-GCM |
| `YYYY-MM-DD.sqlite.enc` | срез EAV для режима «просмотр бэкапа» в клиенте | ✅ AES-256-GCM, кадрами по 4 МБ |

**Схема ключей (директива brain `2026-08-19-three-zero-cost-fixes-before-the-onprem-move`).** На сервере лежит **только публичный** ключ (`BACKUP_ENCRYPTION_PUBLIC_KEY_FILE=/opt/matricarmz/secrets/backup-public.pem`): сервер умеет зашифровать и не умеет расшифровать. Приватная половина — **вне сервера**, на `PC79` в `%USERPROFILE%\.matricarmz-keys\backup-private.pem`.

> **Пара перевыпущена 2026-09-22 — прежняя была утрачена.** Приватный ключ от 19.08 жил на `PC40`; машину владелец вычистил 13.09, каталог ключей исчез вместе с ней, и это заметили только 22.09. То есть месяц ночные дампы исправно шифровались ключом, к которому не было половины: **дампы за 19.08–22.09 не восстановимы** (они уходят сами — хранение 10 дней). Проверять восстановимость надо расшифровкой, а не зелёным логом задания: лог был зелёным всё это время.
>
> **Новая пара проверена на настоящем дампе, а не на тесте:** RSA-4096 (OAEP-SHA256 + AES-256-GCM, как и прежде), публичная половина установлена на бокс 22.09, ночное задание запущено вручную, из полученного `2026-09-22.dump.enc` приватным ключом снята обёртка и первые байты дали `PGDMP`. Файл `/etc/matricarmz/backup.passphrase` (45 байт) — это **пароль** для другого назначения, приватную половину он не заменяет.
>
> ⚠️ **Копия ключа пока одна.** Пока приватная половина лежит только на `PC79`, мы стоим ровно там же, откуда пришли. Вторая и третья копии — на владельце: свёрток `node scripts/seal-key-bundle.mjs seal` (теперь он соберётся: все три участника на месте) на офлайн-носитель в сейф + копия вне здания, пароль отдельно от носителей. Украденный `YANDEX_DISK_TOKEN` без приватного ключа даёт только шифротекст.

**Открытого фолбэка нет:** если публичный ключ не настроен, `backup:nightly` падает до `pg_dump` с явной ошибкой. Молча деградировать в открытый дамп — ровно та беда, от которой это защищает.

**Восстановление** (на машине с приватным ключом, НЕ на проде):

```bash
corepack pnpm -F @matricarmz/backend-api backup:decrypt \
  --in 2026-08-19.dump.enc --out 2026-08-19.dump \
  --key "$USERPROFILE/.matricarmz-keys/backup-private.pem"
pg_restore --clean --if-exists --no-owner --no-privileges -d <база> 2026-08-19.dump
```

Скрипт печатает, начинается ли расшифрованный файл сигнатурой `PGDMP` — это отличает «байты расшифровались» от «дамп действительно восстановим».

### Снимок (`.sqlite.enc`) — симметричный ключ и расшифровывающая отдача

У снимка задача другая: его **читает живая фича клиента** «просмотр бэкапа», то есть расшифровать должен уметь сервер. Поэтому здесь симметричный `BACKUP_SNAPSHOT_KEY` (32 байта в base64) в прод-`.env`. Модель угроз честная: утечка одного `YANDEX_DISK_TOKEN` больше не даёт открытый текст; компрометация самого сервера — даёт, и это не лечится ключом, который серверу нужен для работы.

**Путь клиента не изменился и парк обновлять не потребовалось.** `GET /backups/nightly/:date/url` теперь отдаёт ссылку на свой маршрут `GET /backups/nightly/:date/download?t=<токен>` вместо прямой яндексовой; клиент просто качает выданный URL. Маршрут отдачи зарегистрирован **до** `requireAuth` (клиент качает голым `net.fetch` без заголовков) и защищён подписанным HMAC-токеном на 5 минут, привязанным к дате снимка. Легаси-снимки (открытые `.sqlite`, доживающие ротацию) по-прежнему отдаются прямой ссылкой — развилка по факту наличия `.enc`.

**Формат** — `backend-api/src/services/snapshotCrypto.ts`: AES-256-GCM **кадрами по 4 МБ**, у каждого кадра свой тег, AAD = номер кадра + флаг финального. Один большой GCM-блоб не годится: тег проверился бы только после последнего байта, и прокси пришлось бы либо буферизовать 150 МБ на небольшой VPS, либо отдать клиенту непроверенные байты и вручить молча битую базу. Номер кадра в AAD запрещает перестановку и повтор кадров, флаг финального делает обрезку ошибкой, а не «файлом поменьше».

**Формат конверта дампа** — `backend-api/src/services/backupCrypto.ts`: магия `MRMZBK` + версия, RSA-OAEP(SHA-256) обёртка над случайным AES-ключом, поток AES-256-GCM, 16-байтная метка целостности в хвосте. Подмена файла или чужой ключ ловятся на `final()`, а не молча.

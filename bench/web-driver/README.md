# Стенд замера браузерного драйвера SQLite (этап 2 нитки веб-паритета)

Зачем: совет веб-паритета вынес развилку «каким драйвером веб держит локальную реплику» —
и решил её **замером, а не мнением** (три критерия: реплика переживает перезагрузку вкладки ·
pending-очередь не теряется · миграция 60 таблиц проходит на масштабе реплики).
Стенд — тот самый артефакт: без него измерение неповторимо, а «не измерено» значит «провалено»
(правило `docs/council/PROTOCOL.md` §7).

Стенд **не часть продуктовых пакетов**: свой `package.json`, свой `pnpm-lock.yaml`, свои
`node_modules` (`pnpm install --ignore-workspace`), в монорепо (`pnpm-workspace.yaml`) его нет.
Меряет он **настоящий код**: мигратор клиентской схемы — `android-app/src/db/migrate.ts`
(цепочка drizzle + parity-доводка), интерфейс БД — `android-app/src/db/asyncSqlite.ts`.
Копий движка и мигратора в стенде нет.

## Кандидаты

| Кандидат | Что это | Хранилище |
|---|---|---|
| `sqljs` | `sql.js` 1.14.1 — движок в памяти | файл БД выгружается в IndexedDB вручную (`export()` всего файла) |
| `jeep` | веб-реализация `@capacitor-community/sqlite` 8.1.0 (`jeep-sqlite` 2.8.0) | `saveToStore()` — тоже выгрузка всего файла, в `localforage`/IndexedDB |
| `wasm-opfs` | `@sqlite.org/sqlite-wasm` 3.54.1 + VFS `opfs` | настоящий файл в OPFS, записи постранично, выгрузки целиком нет |

## Как прогнать

```powershell
# 1) зависимости стенда (изолированно от воркспейса)
Set-Location bench/web-driver
corepack pnpm install --ignore-workspace

# 2) ассеты из node_modules: wasm для sqlite-wasm и для jeep-sqlite +
#    пред-бандл jeep-sqlite (в репозитории их нет — только исходники)
node prepare-assets.mjs

# 3) сборка (меряем прод-бандл: dev-оптимизатор Vite ломает линковку wasm
#    внутри пред-бандла jeep-sqlite — артефакт dev-сервера, не прод-бандла)
node node_modules/vite/bin/vite.js build --config vite.config.ts

# 4) отдача (нужны заголовки COOP/COEP — VFS `opfs` требует SharedArrayBuffer)
node node_modules/vite/bin/vite.js preview --config vite.config.ts --host 127.0.0.1 --port 5208 --strictPort
```

Дальше — открыть в браузере `http://127.0.0.1:5208/?scale=471165&pending=5000&run=<id>`.
Прогон идёт фазами `write → перезагрузка страницы → read`: так проверяется именно
«переживает ли реплика перезагрузку вкладки». Итог печатается в `<pre id="out">`.

Параметры URL:

- `scale` — сколько строк наполнить в `erp_engine_inventory_lines` (самая большая клиентская таблица);
- `pending` — сколько строк `operations` завести со `sync_status='pending'` (pending-очередь клиента);
- `only` — один кандидат (`sqljs` / `jeep` / `wasm-opfs`);
- `journal=memory` — режим журнала для кандидата на файле (`PRAGMA journal_mode=MEMORY`):
  без файла-журнала на каждую транзакцию (в OPFS это удваивает IO — измерено: наполнение
  в 31 раз медленнее, на парковой реплике >90 мин вместо 95 с);
- `run` — идентификатор прогона: **смена `run` начинает новый прогон** (состояние прогона
  лежит в `sessionStorage` и намеренно переживает перезагрузку страницы между фазами).

Эталон масштаба — [`src/park-facts.ts`](src/park-facts.ts): 60 таблиц клиентской схемы,
654 349 строк, 460 218 368 байт в PostgreSQL (замер 03.12.2026, read-only прод).

## Грабли, на которые стенд наступил (все три — в `docs/machines/parts/PC79/toolchain.md`)

1. **`jeep-sqlite` нельзя пропускать через бандлер.** Его пред-бандл (`dist/esm/jeep-sqlite.entry.js`)
   несёт **свой** `sql.js`; Vite/Rollup ломает линковку wasm
   (`LinkError: WebAssembly.instantiate(): Import #34 "a" "I": function import requires a callable`).
   Рабочий путь — **нативный ES-модуль** (`<script type="module" src=".../jeep-sqlite.js">`),
   как предписывает сам плагин.
2. **Версия wasm должна совпадать с версией `sql.js` внутри бандла.** `jeep-sqlite` 2.8.0 несёт
   `sql.js` ≤ 1.12 (34 импорта у wasm), а `sql.js` 1.13+ требует 38 (добавлены `I`…`L`) ⇒
   линковка падает. Лечение: класть рядом с бандлом wasm той версии, что внутри (`sql-wasm.wasm` от 1.12).
3. **У `sqlite3.oo1.DB` второй аргумент — флаги, а VFS — третий.** `new DB(path, 'opfs')` открывает
   БД дефолтным VFS в режиме «только чтение» ⇒ `SQLITE_CANTOPEN`. Правильно: `new DB(path, 'c', 'opfs')`.

## Что стенд НЕ меряет

- Шифрование реплики в браузере (его и не будет — `safeStorage` в браузере нет, fail-closed).
- WAL в WASM-сборке (эксклюзивная блокировка) — отдельная проверка, если кандидат выбран.
- Поведение под двумя вкладками одновременно (гонка за файл реплики).

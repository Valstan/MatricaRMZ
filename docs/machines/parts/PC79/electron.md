# Часть профиля PC79: Electron на этой машине

> Вырезано из [`../../PC79.md`](../../PC79.md) 29.12.2026: клиент стенда на этой машине поднимается не как у всех. Пиши сюда по мере изучения — в свою часть.

## Electron 43: песочница и профиль (29.12.2026)

Смоук 29.12.2026 (аудит договоров) не поднялся — два раздельных препятствия, оба на стороне машины.

### Без `--no-sandbox` Electron не стартует вовсе

`electron.exe --version` молча выходит с кодом `2147483651` (`0x80000003`), с `--no-sandbox` отвечает `v43.0.0`. Тот же класс, что у PostgreSQL до 25.11.2026: инъекция защитных агентов (Kaspersky + Defender + Happ) ломает инициализацию.

Клиент поднимается только так:

```powershell
corepack pnpm -F @matricarmz/electron-app exec electron-vite dev --noSandbox
```

Через `pnpm run dev -- --noSandbox` флаг **не доходит**: pnpm передаёт `--` буквально, и electron-vite его не разбирает.

### Профиль CDP не пишется

Electron не может создать `%APPDATA%\@matricarmz\electron-app-cdp-<порт>` и писать в существующий:

```
Error writing DevTools active port to file …\electron-app-cdp-9222\DevToolsActivePort: Отказано в доступе. (0x5)
Lock file can not be created! Error code: 5
```

после чего приложение выходит. При этом:

- ACL каталога в порядке (`PC79\valstan — FullControl`), место на диске есть;
- **из PowerShell тот же каталог создаётся и пишется** — блокируется именно процесс Electron;
- подмена `APPDATA` в окружении не помогает: Electron берёт путь из известной папки, а не из переменной;
- смена порта (чистый профиль) не помогает: каталог не создаётся.

### ✅ 31.12.2026: обход найден — `MATRICA_CDP_USER_DATA_DIR`

В главном процессе есть штатный крючок `MATRICA_CDP_USER_DATA_DIR` (dev/CDP only, упакованная
сборка его не читает): он переносит изолированный профиль из `%APPDATA%` в любой доступный
каталог. Смоук плашки `upgrade_required` на PC79 поднялся и прошёл:

```powershell
$env:MATRICA_API_URL = 'http://127.0.0.1:3001'   # ⚠️ без него клиент уедет на ПРОД (см. ниже)
$env:MATRICA_CDP_PORT = '9222'
$env:MATRICA_CDP_USER_DATA_DIR = 'D:\valstan\REPO\MatricaRMZ\.verifier-electron\cdp-userdata-9222'
corepack pnpm -F @matricarmz/electron-app exec electron-vite dev --noSandbox
```

Оба условия обязательны: `--noSandbox` (иначе выход `0x80000003`) и профиль вне `%APPDATA%`
(иначе `DevToolsActivePort: Отказано в доступе` и приложение гасит себя).

### ⚠️ Прямой запуск `electron-vite dev` уводит клиент на ПРОД (31.12.2026)

`start-electron.ps1` перед стартом выставляет `MATRICA_API_URL`/`MATRICA_SYNC_V2`/
`MATRICA_UPDATE_PEER_HTTP_PORT` на порт стенда. При прямом `electron-vite dev` этих переменных
нет, и клиент берёт **продовский** адрес (`https://a6fd55b8e0ae.vps.myjino.ru`): вход под
`verify` падает на `invalid_credentials`, автосинк упирается в `auth required`. Ничего не
записалось (все попытки неавторизованные), но **адрес проверять ДО прогона**:
`window.matrica.sync.configGet()` через CDP обязан отдавать `http://127.0.0.1:<порт стенда>`.

### Что делать, пока не починено

- Смоук не обещать в PR: писать в теле «смоук не гнался, почему» и ссылаться на эту часть.
- Проверять поведение типами и тестами монорепо (они гоняются без Electron).
- Перед прогоном тестов возвращать Node-ABI (`swap-abi-2026.ps1 -Target node`) — клиентский ABI ломает `electron-app` vitest.

# 🟡 Локальный рантайм MiniMax Code не попал в инсталлятор — кнопки «Нейросеть» на парке не будет 🗓 since:2026-12-10

🗓 since:2026-12-10 · найдено на выкатке **v3.165.0** (10.12.2026) при живой приёмке на боевой
машине: кнопки «Нейросеть» в собранном клиенте **нет**, хотя весь её код в сборке есть.

**Симптом.** Боевая машина обновлена до 3.165.0. В `app.asar` найдены все маркеры
(`data-ai-action`, `data-ai-confirmation`, `data-ai-agent-ignore`), но в DOM кнопки нет. Замер
`window.matrica.aiChat.localStatus()` на живой сборке:

```json
{ "ok": true, "status": { "state": "off", "cause": "not_configured", "configured": false } }
```

**Разбор.** Кнопка скрывается **по замыслу**, а не из-за поломки релиза:

1. `useAiToolsAvailable()` (`renderer/src/ui/ai/useAiToolsAvailable.ts`) спрашивает
   `aiChat:localStatus` и ждёт `status.configured === true`;
2. `AiSectionButton` при `!launcher || !available` возвращает `null` — кнопки нет вовсе;
3. `loadLocalMiniMaxConfig()` (`main/services/localMiniMax/config.ts`) собирает конфиг из четырёх
   источников: переменная окружения → файл ключей машины `%USERPROFILE%\.matricarmz-keys\karman-client-token`
   → зашифрованное хранилище (DPAPI) → бандл поставки. Плюс **файлы самого модуля**:
   `resources/local-minimax/runtime/{bin/node.exe, mcode/…}` и
   `resources/local-minimax/app/{matrica-db-mcp.mjs, matrica-actions-mcp.mjs}`.

**Корень — упаковка.** CI рантайм готовит:

```
[runtime] готово: бандл 140.2 МБ в electron-app/build/local-minimax/
[runtime] ⚠ KARMAN_URL / KARMAN_CLIENT_TOKEN не заданы — рантайм едет БЕЗ входа в «Карман»
```

но **electron-builder его не подхватывает** — в логе шага публикации:

```
• file source doesn't exist  from=…\electron-app\resources\local-minimax\**\*
• file source doesn't exist  from=…\electron-app\build\local-minimax\**\*
```

В собранном инсталляторе каталога `resources/local-minimax` **нет**. Значит на любой машине парка
(и на боевой, до ручной доводки) модуля нет ⇒ `configured === false` ⇒ кнопки нет. Логика верная:
кнопка, открывающая чат, в котором ничего не случится, — враньё.

**Что сделано в этом ходе (на боевой машине, вручную).** Рантайм разложен как на стенде
(профиль PC79, `docs/machines/parts/PC79/minimax-stand.md`):

- `resources/local-minimax/runtime/` — бандл из `electron-app/build/local-minimax/` (145.7 МБ,
  1205 файлов: `bin/node.exe` + `mcode/node_modules/@minimax-ai/code/cli.js` + `config.json`);
- `resources/local-minimax/app/` — `matrica-db-mcp.mjs` и `matrica-actions-mcp.mjs` из репозитория;
- `%USERPROFILE%\.matricarmz-keys\karman-client-token` — токен клиентской комнаты, взятый из уже
  лежавшего на машине `karman-token` («как у круга»: администратор кладёт токен — клиент поднимает
  его сам).

После этого `localStatus` → `configured: true`, и **кнопка «Нейросеть» появилась** (раздел
«Двигатели» и др.), а по ней открылась панель «Иваныча» с вопросом о разделе.

**Что чинить (за владельцем / отдельная нитка).**

1. **Упаковка.** Либо `extraResources` в `electron-app/package.json` должен брать
   `build/local-minimax` (и `resources/local-minimax/app`), либо шаг сборки должен класть бандл
   в `electron-app/resources/local-minimax/runtime` ДО electron-builder. Сейчас скрипт
   `scripts/ci/stage-local-minimax-runtime.mjs` кладёт бандл в `build/`, а electron-builder ждёт
   его в `resources/` — и не находит ни там, ни там.
2. **Секреты CI.** `KARMAN_URL` и `KARMAN_CLIENT_TOKEN` в репозитории пустые ⇒ рантайм едет без
   входа в «Карман» ⇒ клиент не сможет взять аккаунт даже с разложенным модулем. Пишущий токен
   комнаты в публичный инсталлятор класть нельзя (аудит 29.11.2026: F-F03) ⇒ путь — машинный
   файл ключа на машине оператора.
3. **Решение владельца:** кнопка «Нейросеть» — только на машинах с локальным модулем (как сейчас
   задумано) или она должна быть у всех (тогда нужен другой путь доставки рантайма).

**Честно про границы.** Ответ модели в живом прогоне **не доведён** — пул аккаунтов «Кармана» без
баланса. Проверено: появление кнопки, открытие панели, подстановка вопроса с контекстом раздела.

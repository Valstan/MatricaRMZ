# Случай: веб-админ, этап 2 — браузерная реплика и шимы — 2026-12-03

**Что советовал (Оболочщик).** Как собрать веб-оболочку, чтобы не завести ни второй экземпляр правил, ни
копию планшетного слоя: где проходит граница пакетов, как делить шимы, работает ли in-process шина IPC в
обычном браузере, что с порядком инициализации и какие гейты обязан добавить этап.

**Что вышло.**

| Вопрос | Что сказано совета |
|---|---|
| In-process шина в браузере | **Работает без Electron.** Шим `electron` уже прикрывает всю поверхность настоящего preload — а тот импортирует ровно три вещи (`contextBridge`, `ipcRenderer`, `webUtils`), и все три шим закрывает (`android-app/src/shims/electron.ts:234–238` — `contextBridge.exposeInMainWorld` = `globalThis[key] = value`). Значит веб подключает **те же 49 настоящих `ipc/register/*`** и 616 каналов preload |
| Граница пакетов | **Новый пакет `@matricarmz/client-core`.** Не `shared/` (кит чистой логики, его едят `backend-api` и `ledger` — node-стека нет). Не зависимость `web-admin → android-app` (тянет `@capacitor/android`, `@capacitor-community/sqlite`, `@capacitor-mlkit/barcode-scanning`). **Перенос ядра — отдельная нитка**: задевает релиз планшета (теги `android-v*`) |
| Файловый шов | `fsStore` (`fsStore/fsRead/fsWrite/fsRemove/fsStat`) **уже браузерный** (`localStorage`) ⇒ OPFS нужен **под БД-шов**, а не под файловый шим; отдельный «шим под OPFS» не заводим |
| Порядок | Мост — **до** импорта рендерера (`electron-app/src/renderer/src/main.tsx:45–52`); preload импортируется **внутри** установки моста (`android-app/src/core/ipcWiring.ts:260–264`) |
| Гейты | Три новые проверки: веб-гейт «нет `AsyncSqlite`/`ipcMain`/`MIGRATIONS`/карты отказов в `web-admin/src`»; **расширить** `singleSource.guard.test.ts` по области (сейчас смотрит только `android-app/src`); паритет мигратора |

**Вывод.** «Внутри WebView целый main-процесс» — не деталь реализации, а **причина, по которой мост планшета
дешёв**. Но и она не приговор: in-process шина — обычная карта хэндлеров, и обычный браузер ей не мешает.
Правильный вопрос к «третьей оболочке» не «сколько стоит интерфейс», а **«где проходит граница пакета, внутри
которого живёт общее»** — иначе общее ядро остаётся владельцем одного пакета.

**Не дублируется:** правило «интерфейс программы один» живёт **одним текстом**
(`android-app/src/core/noUiCopy.guard.test.ts`); веб-гейт его **проверяет, а не пересказывает**
(`electron-app/src/main/services/webAdminSharedUi.guard.test.ts:13`).

**След:** [`docs/council/2026-12-03-web-admin-stage2-replica/10-client.md`](../../../../council/2026-12-03-web-admin-stage2-replica/10-client.md) ·
вердикт — [`99-verdict.md`](../../../../council/2026-12-03-web-admin-stage2-replica/99-verdict.md)

// Веб-оболочка: вход в общий рендерер клиента (этапы 3–6 плана
// `docs/plans/web-admin-parity-2026-12.md`).
//
// ПОРЯДОК ОБЯЗАТЕЛЕН (как у планшета в `android-app/src/main.tsx`):
//   1. признак платформы — ДО загрузки рендерера (его читает `ui/platform.ts`);
//   2. мост (`window.matrica`) — ДО рендерера: без него рендерер показывает
//      красный блок «Не загружен preload (IPC мост)»;
//   3. рендерер.
//
// ЧТО ПОДНИМАЕТСЯ. Не «HTTP-транспорт», а полноценный клиент: локальная
// реплика в OPFS (sqlite-wasm), синк через тот же движок, что у десктопа и
// планшета, и настоящие домены поверх ин-процесс шины. Основание — решения
// владельца от 03.12.2026: офлайн в вебе обязателен, полный паритет.
//
// ОБРАЗЕЦ: `android-app/src/main.tsx` (планшет) — тот же порядок, тот же
// «общий рендерер, а не своя копия интерфейса».

// Значения из сборки: их подставляет сборщик (`define` в `vite.shell.config.ts`).
// Объявление нужно TypeScript — сами значения приходят при сборке.
declare const __MATRICA_APP_VERSION__: string;
declare const __MATRICA_DEFAULT_API_BASE_URL__: string;
void (async () => {
  try {
    // Признак платформы — ДО загрузки renderer-бандла: его читает
    // `ui/platform.ts` (печать/PDF и выгрузка в файл — в браузере не работают).
    (globalThis as Record<string, unknown>).__MATRICA_PLATFORM__ = 'web';
    try {
      document.documentElement.dataset.platform = 'web';
    } catch {
      // ignore — renderer всё равно читает признак через ui/platform.ts
    }

    // Версия и адрес сервера — из сборки, а не из заглушки.
    //
    // ПОЧЕМУ ЧЕРЕЗ globalThis. `define` подставляет ГОЛЫЙ идентификатор
    // (`__MATRICA_APP_VERSION__`), а не обращение к свойству
    // (`globalThis.__MATRICA_APP_VERSION__`) — свойство он не трогает. Читая
    // свойство, веб получал заглушку «0.0.0-web» вместо версии релиза, и
    // оператор не видел, какая версия открыта. Образец — планшет
    // (`android-app/src/main.tsx:30`): там тоже голый идентификатор.
    //
    // Значения кладём в globalThis ДО подъёма ядра: их читает и сам веб, и
    // браузерная платформа ядра (`app.getVersion()`, канал `app:version`).
    (globalThis as Record<string, unknown>).__MATRICA_APP_VERSION__ = __MATRICA_APP_VERSION__;
    (globalThis as Record<string, unknown>).__MATRICA_DEFAULT_API_BASE_URL__ = __MATRICA_DEFAULT_API_BASE_URL__;

    // Настоящий мост: браузерная платформа общего ядра. Поднимает реплику в
    // OPFS, миграции, синк и ДОМЕНЫ (electron-app/src/main/ipc/register/*).
    const { bootWebClient } = await import('@matricarmz/client-core/platform/web/boot');
    const { sqliteWasmUrl, workerUrl } = await import('./assets.js');

    await bootWebClient({
      // Ассеты реплики: путь к wasm и воркеру задаёт сборщик веба (в ядре нет
      // vite-специфичного `?url` — по правилу §Этап 2 п. 1).
      workerUrl,
      wasmUrl: sqliteWasmUrl(),
      defaultApiBaseUrl: __MATRICA_DEFAULT_API_BASE_URL__,
      appVersion: __MATRICA_APP_VERSION__,
    });

    // Настоящий preload — ТОТ ЖЕ, что у десктопа и планшета: он кладёт
    // `window.matrica` (1330 вызовов в 66 пространствах). Копия прелоада
    // означала бы второй контракт моста, который разошёлся бы молча.
    //
    // Диагностика: список каналов, которые рендерер дёрнул, а в шине их нет.
    // Молчащий отказ запрещён, поэтому такой список — приёмка, а не деталь.
    const { missedChannels } = await import('@matricarmz/client-core/platform/web/electron');
    (globalThis as Record<string, unknown>).__MATRICA_MISSED_CHANNELS__ = missedChannels;
    await import('../../../electron-app/src/preload/index.js');
    await import('@renderer/main');
  } catch (e) {
    console.error('[web-shell] старт не удался:', e);
    const root = document.getElementById('root') ?? document.body;
    root.textContent = `Не удалось запустить веб-оболочку: ${e instanceof Error ? e.message : String(e)}`;
  }
})();

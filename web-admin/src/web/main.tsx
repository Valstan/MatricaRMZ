// Веб-оболочка: вход в общий рендерер клиента (этап 1 плана
// `docs/plans/web-admin-parity-2026-12.md`).
//
// Порядок обязателен и повторяет планшетный (`android-app/src/main.tsx`):
// полифилы → признак платформы → мост → сам renderer. Рендерер на старте требует
// `window.matrica`: без него он показывает красный блок «Не загружен preload
// (IPC мост)» (`electron-app/src/renderer/src/main.tsx:45-52`).
//
// **Что это НЕ:** не новый клиент и не новый интерфейс. Это доказательство, что
// общий рендерер едет в обычном браузере, — оболочка №3 по образцу оболочки №2
// (планшет). Настоящий мост (чтение через `/ledger/state/query`, запись через
// ledger-дверь) — этап 3 плана; пока здесь спайк-мост Ф0, тот же, что у
// планшета: правило одно, копии нет.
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

    // Спайк-мост Ф0 планшета: ставит `window.matrica` и даёт рендереру дойти до
    // экрана входа. Неизвестный метод отвечает внятным отказом, подписки `on*`
    // — `undefined` (fail closed), чтобы оболочка не падала в белый экран.
    await import('@spikeBridge');
    await import('@renderer/main');
  } catch (e) {
    console.error('[web-shell] старт не удался:', e);
    const root = document.getElementById('root') ?? document.body;
    root.textContent = `Не удалось запустить веб-оболочку: ${e instanceof Error ? e.message : String(e)}`;
  }
})();

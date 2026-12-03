// Платформа клиента (Ф2 android-порта, план docs/plans/android-tablet-client-2026-08.md).
// Android-обёртка выставляет window.__MATRICA_PLATFORM__ = 'android' ДО загрузки
// renderer-бандла (рядом с установкой window.matrica); десктоп ничего не выставляет.
// Глобал вместо Vite define: renderer собирают два разных vite-конфига
// (electron-app и android-app), а поведение должно определяться обёрткой, не сборкой.
//
// 'web' — веб-оболочка (третья оболочка над тем же рендерером, план
// docs/plans/web-admin-parity-2026-12.md): она тоже выставляет признак ДО загрузки
// renderer-бандла и ставит window.matrica (спайк-мост), иначе рендерер показывает
// красный блок «Не загружен preload (IPC мост)».

export type MatricaPlatform = 'desktop' | 'android' | 'web';

export function matricaPlatform(): MatricaPlatform {
  const raw = (globalThis as { __MATRICA_PLATFORM__?: unknown }).__MATRICA_PLATFORM__;
  if (raw === 'android') return 'android';
  if (raw === 'web') return 'web';
  return 'desktop';
}

/** Планшетный Android-клиент: печать, вложения, платежи, чат/AI скрыты (v1). */
export function isAndroidPlatform(): boolean {
  return matricaPlatform() === 'android';
}

/** Веб-оболочка: обычный браузер, без локальной реплики и без диска машины. */
export function isWebPlatform(): boolean {
  return matricaPlatform() === 'web';
}

/** Заголовок колонки: на планшете — сокращённая версия, на десктопе — полная. */
export function tabletColumnLabel(label: string, tabletLabel?: string): string {
  return isAndroidPlatform() && tabletLabel ? tabletLabel : label;
}

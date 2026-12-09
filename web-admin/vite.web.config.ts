import { copyFileSync, mkdirSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

import { webShims } from '@matricarmz/client-core/platform/web/shimsPlugin';

/**
 * Скопировать wasm sqlite-wasm в корень сборки.
 *
 * ПОЧЕМУ КОПИЯ, А НЕ ИМПОРТ. Гейт границы веб-оболочки
 * (`android-app/src/core/webBoundary.guard.test.ts`) запрещает прямой импорт
 * `@sqlite.org/sqlite-wasm` в `web-admin/src`: движок выбирает клиентское ядро.
 * Значит, wasm приходит в бандл статикой — так же, как на стенде замера
 * (`bench/web-driver/prepare-assets.mjs`).
 *
 * Файл кладём рядом с index.html: адрес считается от `document.baseURI`, и сборка
 * раздаётся с относительным `base` (подкаталог `/admin-ui/` не должен ломать путь).
 */
function copySqliteWasm(): Plugin {
  return {
    name: 'copy-sqlite-wasm',
    apply: 'build',
    closeBundle() {
      const outDir = resolve(here, 'dist-web');
      // wasm лежит в pnpm-сторе: путь ищем от client-core (как на стенде
      // замера) — прямой `node_modules/@sqlite.org/...` в корне монорепо нет.
      const src = resolve(
        here,
        '../client-core/node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm',
      );
      mkdirSync(outDir, { recursive: true });
      copyFileSync(src, resolve(outDir, 'sqlite3.wasm'));
    },
  };
}

// Веб-оболочка — оболочка №3 над общим рендерером клиента (план
// `docs/plans/web-admin-parity-2026-12.md`).
//
// Образец — планшет (`android-app/vite.config.ts`): vite-root указывает на
// `electron-app/src/renderer`, рендерер импортируется через `@renderer`, а не
// копируется. Здесь то же, но мост другой: у планшета внутри WebView живёт
// main-процесс со своей репликой, в браузере — тоже свой main-процесс (в
// той же вкладке), со своей репликой в OPFS.
//
// ГЛАВНОЕ ОТЛИЧИЕ ОТ СПАЙКА (этап 1). Тогда веб был только спайк-мостом Ф0
// планшета и доходил до экрана входа. Теперь подключается НАСТОЯЩИЙ мост:
// браузерная платформа из `@matricarmz/client-core` (ин-процесс шина IPC,
// шимы `node:*`, шим `electron`). Поэтому подключается плагин `webShims`.
//
// Нынешний веб-админ (админ-консоль) собирается отдельно: `vite.config.ts`
// и `dist/` не трогаются, пока идёт спайк.
const here = fileURLToPath(new URL('.', import.meta.url));
const rendererRoot = resolve(here, '../electron-app/src/renderer');

// Версия и адрес — как в остальных сборках: из файлов репозитория и переменной
// окружения, не из process.env на рантайме.
const appVersion = readFileSync(resolve(here, '../VERSION'), 'utf8').trim();
const defaultApiBaseUrl = process.env.MATRICA_API_URL ?? 'https://a6fd55b8e0ae.vps.myjino.ru';

export default defineConfig({
  root: 'src/web',
  base: './',
  plugins: [webShims(), copySqliteWasm(), react()],
  define: {
    __MATRICA_APP_VERSION__: JSON.stringify(appVersion),
    __MATRICA_DEFAULT_API_BASE_URL__: JSON.stringify(defaultApiBaseUrl),
  },
  resolve: {
    alias: {
      '@matricarmz/shared': resolve(here, '../shared/src/index.ts'),
      // Клиентское ядро — исходники пакета монорепо: `main` указывает на `.ts`,
      // поэтому алиас ведёт прямо в исходники (как на стенде замера). Точка
      // входа — `src/`, потому что экспорты пакета начинаются с `./db/…`,
      // `./core/…`, `./platform/…` (то есть от `src/`).
      '@matricarmz/client-core': resolve(here, '../client-core/src'),
      '@renderer': resolve(rendererRoot, 'src'),    },
    // Одна копия react на два пакета: без dedupe рантайм и типы разъезжаются.
    dedupe: ['react', 'react-dom', 'drizzle-orm'],
  },
  server: {
    host: '127.0.0.1',
    port: 5188,
    // sqlite-wasm с VFS `opfs` требует SharedArrayBuffer ⇒ COOP/COEP
    // (этап 2 плана, п. 2). Тот же приём, что на стенде замера.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    fs: { allow: [resolve(here, '..')] },
  },
  preview: {
    host: '127.0.0.1',
    port: 5188,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  // Воркер реплики — модульный (VFS `opfs` доступен только в Worker).
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: {
    outDir: resolve(here, 'dist-web'),
    emptyOutDir: true,
    target: 'es2022',
  },
});

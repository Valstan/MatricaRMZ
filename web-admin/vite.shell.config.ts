// Правило сборки ВЕБ-ОБОЛОЧКИ — здесь оно одно (этап 6 плана веб-паритета
// `docs/plans/web-admin-parity-2026-12.md`).
//
// ПОЧЕМУ ОТДЕЛЬНЫЙ ФАЙЛ, А НЕ ДВА КОНФИГА. Веб-админ перестал быть своей
// программой: теперь это оболочка №3 над общим рендерером клиента (как
// планшет `android-app`). Собирается оболочка — и для стенда (`dist-web/`), и
// для прода (`dist/`, который раздаётся как `/admin-ui/`). Различаются только
// выходная папка и базовый путь, поэтому правило (плагины, алиасы, заголовки,
// wasm) живёт в одном месте, а конфиги — тонкие обёртки над ним. Вторая копия
// правила сборки разъехалась бы тихо: в проде поехал бы не тот бандл.
//
// ОБРАЗЕЦ: `android-app/vite.config.ts` — планшетная оболочка собирается так
// же: vite-root указывает на `electron-app/src/renderer`, рендерер импортируется
// через `@renderer`, а не копируется. Здесь то же, но мост другой: у планшета
// внутри WebView живёт main-процесс со своей репликой, в браузере — тоже свой
// main-процесс (в той же вкладке), со своей репликой в OPFS.
//
// ГЛАВНОЕ ОТЛИЧИЕ ОТ СПАЙКА (этапы 1–3). Тогда веб был только спайк-мостом Ф0
// планшета и доходил до экрана входа. Теперь подключается НАСТОЯЩИЙ мост:
// браузерная платформа из `@matricarmz/client-core` (ин-процесс шина IPC,
// шимы `node:*`, шим `electron`). Поэтому подключается плагин `webShims`.
import { copyFileSync, mkdirSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

import { webShims } from '@matricarmz/client-core/platform/web/shimsPlugin';

const here = fileURLToPath(new URL('.', import.meta.url));
const rendererRoot = resolve(here, '../electron-app/src/renderer');

/** Куда собирать и под каким базовым путём живут ассеты. */
export type ShellConfigOptions = {
  /** Папка сборки. */
  outDir: string;
  /** Базовый путь ассетов: '/' — корень, '/admin-ui/' — подкаталог на проде. */
  base: string;
  /** Порт стенда (dev/preview). */
  port?: number;
};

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
function copySqliteWasm(outDir: string): Plugin {
  return {
    name: 'copy-sqlite-wasm',
    apply: 'build',
    closeBundle() {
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

// Версия и адрес — как в остальных сборках: из файлов репозитория и переменной
// окружения, не из process.env на рантайме.
const appVersion = readFileSync(resolve(here, '../VERSION'), 'utf8').trim();
const defaultApiBaseUrl = process.env.MATRICA_API_URL ?? 'https://a6fd55b8e0ae.vps.myjino.ru';

/**
 * Собрать конфиг веб-оболочки.
 *
 * COOP/COEP обязательны: sqlite-wasm с VFS `opfs` требует SharedArrayBuffer,
 * а она выдаётся только при этих заголовках (этап 2 плана, п. 2). На стенде их
 * даёт vite (server/preview), на проде — backend-api, который раздаёт
 * `/admin-ui/` (`backend-api/src/app.ts`).
 */
export function createShellConfig(opts: ShellConfigOptions) {
  const outDir = resolve(here, opts.outDir);
  return defineConfig({
    root: resolve(here, 'src/web'),
    base: opts.base,
    plugins: [webShims(), copySqliteWasm(outDir), react()],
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
        '@renderer': resolve(rendererRoot, 'src'),
      },
      // Одна копия react на два пакета: без dedupe рантайм и типы разъезжаются.
      dedupe: ['react', 'react-dom', 'drizzle-orm'],
    },
    server: {
      host: '127.0.0.1',
      port: opts.port ?? 5188,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
      fs: { allow: [resolve(here, '..')] },
    },
    preview: {
      host: '127.0.0.1',
      port: opts.port ?? 5188,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    // Воркер реплики — модульный (VFS `opfs` доступен только в Worker).
    worker: { format: 'es' },
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      // Карт кода в проде нет: dist раздаётся публично через express.static, а URL
      // карты угадывается из имени JS-файла (`main-<hash>.js` → `main-<hash>.js.map`),
      // поэтому и `hidden` не лечит — только не выпускать. Для отладки собрать локально.
      sourcemap: false,
    },
  });
}

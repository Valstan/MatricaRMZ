import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));

// Корень монорепо ищем вверх по `pnpm-workspace.yaml` — тогда стенд не привязан
// к своему месту в дереве (и в нём живёт настоящий мигратор клиентской схемы
// `android-app/src/db/migrate.ts`, а не его копия).
function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('не найден корень монорепо (pnpm-workspace.yaml)');
}
const repo = findRepoRoot(here);

// Стенд замера браузерного драйвера SQLite (этап 2 нитки веб-паритета).
// Работает поверх НАСТОЯЩЕГО кода: мигратор клиентской схемы — из
// `android-app/src/db/migrate.ts`, интерфейс БД — из
// `android-app/src/db/asyncSqlite.ts`. Ничего не копируется.
export default defineConfig({
  root: here,
  // `public/` отдаётся как есть: jeep-sqlite ищет свой wasm по умолчанию
  // в `/assets` (`wasmPath` по умолчанию `/assets`), туда же кладём wasm
  // sqlite-wasm для кандидата с OPFS. Ассеты готовит `prepare-assets.mjs`.
  base: '/',
  resolve: {
    alias: [
      { find: '@repo', replacement: repo },
      // Клиентское ядро живёт в своём пакете монорепо (`client-core/`), а стенд
      // стоит ВНЕ воркспейса ⇒ подпуть пакета ведём прямо в исходники.
      // Без этого резолва стенд падает на импорте общего хэша: планшетный слой
      // теперь реэкспортирует его из ядра (копий правил быть не должно).
      {
        find: /^@matricarmz\/client-core\/(.*)$/,
        replacement: `${repo.replace(/\\/g, '/')}/client-core/src/$1`,
      },
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5207,
    strictPort: true,
    // sqlite-wasm с VFS `opfs` требует SharedArrayBuffer ⇒ COOP/COEP.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    // Мигратор подтягивает SQL клиента из `electron-app/drizzle/*.sql` — путь
    // вне корня стенда, поэтому fs.allow на репозиторий.
    fs: { allow: [repo] },
    watch: { ignored: ['**/public/**'] },
  },
  preview: {
    host: '127.0.0.1',
    port: 5207,
    strictPort: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  // Замер идёт по ПРОД-сборке: её же собирает веб-админ. Dev-оптимизатор
  // esbuild ломает линковку wasm внутри jeep-sqlite (LinkError на импортах),
  // но это артефакт dev-сервера, а не прод-бандла.
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});

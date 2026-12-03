import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Веб-оболочка — оболочка №3 над общим рендерером клиента (этап 1 плана
// `docs/plans/web-admin-parity-2026-12.md`).
//
// Образец — планшет (`android-app/vite.config.ts`): vite-root указывает на
// `electron-app/src/renderer`, рендерер импортируется через `@renderer`, а не
// копируется. Здесь то же, но мост другой: у планшета внутри WebView живёт
// main-процесс со своей репликой, в браузере — только HTTP-транспорт (этап 3).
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
  plugins: [react()],
  define: {
    __MATRICA_APP_VERSION__: JSON.stringify(appVersion),
    __MATRICA_DEFAULT_API_BASE_URL__: JSON.stringify(defaultApiBaseUrl),
  },
  resolve: {
    alias: {
      '@matricarmz/shared': resolve(here, '../shared/src/index.ts'),
      '@renderer': resolve(rendererRoot, 'src'),
      // Спайк-мост Ф0 планшета — тот же самый модуль, а не его копия: правило
      // «мост ставится до рендерера, неизвестный метод отвечает внятным отказом»
      // должно жить в одном месте. Настоящий мост веба — этап 3 плана.
      '@spikeBridge': resolve(here, '../android-app/src/bridge/shim.ts'),
    },
    // Одна копия react на два пакета: без dedupe рантайм и типы разъезжаются.
    dedupe: ['react', 'react-dom', 'drizzle-orm'],
  },
  server: {
    host: '127.0.0.1',
    port: 5188,
    fs: { allow: [resolve(here, '..')] },
  },
  preview: { host: '127.0.0.1', port: 5188 },
  build: { outDir: resolve(here, 'dist-web'), emptyOutDir: true },
});

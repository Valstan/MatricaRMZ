import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

/**
 * Конфиг стенда чата (живой показ без сервера).
 *
 * Тот же рендерер, что и в программе, но со своей страницей входа и без Electron:
 * страница поднимает настоящий `ChatPanel` с подставным мостом. Нужен, чтобы
 * посмотреть глазами новый вид чата (владелец 08.12.2026) и снять снимки.
 *
 * Стенд НЕ входит в релиз: он не подключён к сборке программы.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '@matricarmz/shared': resolve(__dirname, '../shared/src/index.ts'),
    },
  },
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'dist/chat-preview'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        preview: resolve(__dirname, 'src/renderer/chat-preview.html'),
      },
    },
  },
});

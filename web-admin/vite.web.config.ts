// Стендовая сборка веб-оболочки (`dist-web/`) — для проверок в браузере
// (`bench/web-shell-check.mjs`).
//
// Правило сборки — то же, что и на проде (`vite.shell.config.ts`); различаются
// только выходная папка и базовый путь (относительный — чтобы стенд работал
// из любой папки раздачи).
import { createShellConfig } from './vite.shell.config.js';

export default createShellConfig({ outDir: 'dist-web', base: './' });

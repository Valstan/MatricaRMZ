// Ассеты браузерной реплики для веб-оболочки.
//
// ЗДЕСЬ ТОЛЬКО ССЫЛКИ, а не движок: wasm-файл sqlite-wasm копирует сборщик
// (плагин в `vite.web.config.ts`), а воркер реплики — общий модуль клиентского
// ядра (`client-core/src/sqlite/webSqliteWorker.ts`), тот же, что у стенда замера.
//
// ПОЧЕМУ НЕ ИМПОРТ ДВИЖКА SQLITE ЗДЕСЬ. Гейт границы веб-оболочки
// (`android-app/src/core/webBoundary.guard.test.ts`) запрещает прямой импорт
// движка SQLite в `web-admin/src`: «движок и реплику выбирает клиентское ядро;
// веб-оболочка их не объявляет». Поэтому wasm приходит статикой (её копирует
// сборщик), а его адрес вычисляется по `document.baseURI` — файл лежит рядом с
// index.html в сборке, и путь устойчив к подкаталогу `/admin-ui/`.
//
// Воркер импортируется как модульный (`?worker&url`) — так его умеет собирать
// vite; VFS `opfs` доступен ТОЛЬКО в Worker, поэтому иначе никак.

import workerUrl from '@matricarmz/client-core/sqlite/webSqliteWorker?worker&url';

export { workerUrl };

/**
 * Адрес wasm-файла реплики.
 *
 * Файл копируется сборщиком в корень сборки (`sqlite3.wasm`), поэтому адрес
 * считается от адреса страницы: сборка раздаётся с относительным `base`, и
 * путь должен быть устойчив к подкаталогу `/admin-ui/`.
 */
export function sqliteWasmUrl(): string {
  return new URL('./sqlite3.wasm', document.baseURI).href;
}

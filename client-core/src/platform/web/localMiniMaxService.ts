// Шим 'services/localMiniMaxService' для БРАУЗЕРА.
//
// ЗАЧЕМ ФАЙЛ. Основной сервис Electron-клиента
// (`electron-app/src/main/services/localMiniMaxService.ts`) — клей между локальным
// модулем MiniMax (рантайм на машине оператора, мост к локальной БД через
// TCP-сокет) и репликой вопросов ИИ-чата. Локального модуля у вкладки браузера
// нет и поставить его некуда: это desktop-фича.
//
// ЧТО ПОДМЕНЯЕТ. Vite-плагин веб-оболочки (`platform/web/shimsPlugin.ts`) подменяет
// `./localMiniMaxService.js` этим файлом.
//
// ЛОГИКА ПОВЕДЕНИЯ — КАК НА ПЛАНШЕТЕ, ТОЛЬКО ТЕКСТЫ ПРО БРАУЗЕР. Шим не выключает
// ИИ-чат, а переводит его на СЕРВЕР: `localLinkStatus()` отвечает «модуль не
// настроен», поэтому `claimLocal` в `ipc/register/aiChat.ts` = false — вопрос
// НЕ забирается локально, и ответ считает сервер, ровно как на десктопе без
// локального модуля.
//
// ПОЧЕМУ НЕ «ПУСТОЙ МОДУЛЬ». Молчащий отказ выглядит для оператора как «нет прав»
// (промт КАРМАНА #142) — это ровно тот неверный диагноз, который владелец ставил
// раньше. Ответ называет причину: считает сервер.
//
// ОБРАЗЕЦ: `android-app/src/shims/localMiniMaxService.ts` (планшет) — тот же
// приём для WebView: локального модуля нет ⇒ ИИ-чат считает сервер.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

/**
 * Статус локального звена ИИ-чата в браузере.
 *
 * ПОРТ типа `AiChatLocalStatus` (`@matricarmz/shared`). Импорт не взят: пакет
 * `@matricarmz/shared` в `client-core` не объявлен (client-core — переносимое ядро,
 * оно тянет только `drizzle-orm`), поэтому тип назван здесь и СТРУКТУРНО совпадает
 * с общим: `'off' | 'no_accounts' | 'broken'` ⊂ `AiChatLocalLinkState`,
 * `'not_configured'` ⊂ `AiChatLocalCause`. Состояния `'no_accounts'` и `'broken'`
 * названы, хотя в вебе не бывают: вызывающий код их сравнивает
 * (`status.state !== 'no_accounts'`), и без них сравнение стало бы ошибкой типов.
 */
export type WebAiChatLocalStatus = {
  state: 'off' | 'no_accounts' | 'broken';
  cause: 'not_configured' | null;
  configured: boolean;
};

/**
 * Статус локального звена: в браузере модуля нет.
 *
 * `configured: false` ⇒ панель не показывает кнопки действий агента (их в вебе
 * нечем выполнять) и вопрос не забирается локально.
 */
export function localLinkStatus(): WebAiChatLocalStatus {
  return {
    state: 'off',
    cause: 'not_configured',
    configured: false,
  };
}

/**
 * Локального ответа в браузере не бывает.
 *
 * Вопрос при этом НЕ забирается локально (см. `localLinkStatus`), так что
 * освобождать его не нужно — ответ посчитает сервер.
 */
export async function runLocalAnswer(_params: {
  db: BetterSQLite3Database;
  id: string;
  questionText: string;
  runSync: () => void;
  /** Контекст программы: в вебе не нужен (действий агента в браузере нет). */
  ctx?: unknown;
}): Promise<{ ok: boolean; source?: string; reason?: string }> {
  return { ok: false, reason: 'в браузере считает сервер' };
}

// Шим сервиса уборки материалов клиента для БРАУЗЕРА.
//
// ЗАЧЕМ. Сервис Electron-клиента работает с ПАПКОЙ данных программы на диске
// (`%APPDATA%\…`): снимает реплику базы с фото и вложениями карточек, индексы
// папок, журналы. У вкладки такой папки нет: её данные лежат в OPFS и в
// хранилище браузера. Снимать «нечего» — и это надо сказать ПОЧЕМУ, а не «ок».
//
// ЧЕСТНОСТЬ. Отчёт честный: пусто, с объяснением. Оператор увидит «снимать
// нечего», а не «уборка прошла, удалено 0 файлов».
//
// ОБРАЗЕЦ: `android-app/src/shims/clientRemoval.ts` (планшет) — та же логика
// для WebView; тексты здесь — про браузер.

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

/** Папка данных программы — в браузере её нет (см. шапку файла). */
export function clientUserDataDir(_appDataDir: string): string {
  return '';
}

/** Папка следа клиента — в браузере её нет. */
export function clientTraceDir(_appDataDir: string): string {
  return '';
}

/** Честный отчёт: снимать нечего, и сказано почему. */
function browserReport(): ClientLocalCleanupReport {
  return {
    at: Date.now(),
    summary:
      'браузер: папки данных программы нет — локальные материалы лежат в хранилище браузера (OPFS) и снимаются только очисткой данных сайта',
    removed: [],
    kept: [],
    failed: [],
    pending: [],
  };
}

/** Уборка у клиента: снимать нечего (см. шапку файла). */
export async function removeClientMaterials(args?: {
  userDataDir?: string;
  traceDir?: string | null;
  keepLiveDb?: boolean;
  log?: (msg: string) => void;
}): Promise<ClientLocalCleanupReport> {
  const report = browserReport();
  args?.log?.(`client removal (браузер): ${report.summary}`);
  return report;
}

/** Довод остатка при следующем старте — в браузере нечего доводить. */
export async function finishPendingClientRemoval(_args?: {
  userDataDir?: string;
  log?: (msg: string) => void;
}): Promise<{ removed: string[]; failed: string[] } | null> {
  return null;
}

// Шим сервиса уборки материалов клиента (android).
//
// Планшет тянет в бандл настоящие модули main-процесса Electron-клиента, а
// платформенное — через шимы (`android-app/shimsPlugin.ts`). Сервис уборки
// материалов клиента работает с ПАПКОЙ данных программы на диске (`%APPDATA%\
// @matricarmz\electron-app`): снимает реплику базы с фото и вложениями карточек,
// собранные из сетевых папок фотографии, индекс папок, журналы.
//
// У ПЛАНШЕТА ТАКОЙ ПАПКИ НЕТ. Его данные лежат в приватном хранилище приложения
// (AsyncSqlite) и в плоских записях WebView, а не в папке на диске; снять их
// из канала команд нечем. Чистятся они вместе с установкой приложения — Android
// удаляет приватные данные приложения при её снятии.
//
// ПОЧЕМУ ШИМ, А НЕ «ПУСТОЙ ИМПОРТ»: правило шима — «имена node:fs намеренно НЕ
// вынесены, сборка должна упасть громко, а не работать молча». Поэтому порт
// получает честный ответ: снимать нечего, и сказано ПОЧЕМУ, а не «ок».
//
// Промт КАРМАНА #287 (снятие клиента убирает и его материалы).

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

/** Папка данных клиента — на планшете её нет (см. шапку файла). */
export function clientUserDataDir(_appDataDir: string): string {
  return '';
}

/** Папка следа клиента — на планшете её нет. */
export function clientTraceDir(_appDataDir: string): string {
  return '';
}

/** Честный отчёт: снимать нечего, и сказано почему. */
function tabletReport(): ClientLocalCleanupReport {
  return {
    at: Date.now(),
    summary:
      'планшет: папки данных программы нет — локальные материалы лежат в приватном хранилище приложения и снимаются вместе с его установкой',
    removed: [],
    kept: [],
    failed: [],
    pending: [],
  };
}

/** Уборка на планшете: снимать нечего (см. шапку файла). */
export async function removeClientMaterials(_args?: {
  userDataDir?: string;
  traceDir?: string | null;
  keepLiveDb?: boolean;
  log?: (msg: string) => void;
}): Promise<ClientLocalCleanupReport> {
  const report = tabletReport();
  _args?.log?.(`client removal (планшет): ${report.summary}`);
  return report;
}

/** Довод остатка при следующем старте — на планшете нечего доводить. */
export async function finishPendingClientRemoval(_args?: {
  userDataDir?: string;
  log?: (msg: string) => void;
}): Promise<{ removed: string[]; failed: string[] } | null> {
  return null;
}

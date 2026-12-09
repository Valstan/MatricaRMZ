// Шим 'services/fileService' для БРАУЗЕРА: файловый домен поверх REST API.
//
// ЗАЧЕМ ФАЙЛ. Основной сервис Electron-клиента
// (`electron-app/src/main/services/fileService.ts`) — это диск: файловые диалоги,
// кэш скачивания, печать через скрытое окно, zip-архивы, буфер обмена. У вкладки
// браузера ничего этого нет: файлы программы лежат в хранилище браузера.
//
// ЧТО ПОДМЕНЯЕТ. Vite-плагин веб-оболочки (`platform/web/shimsPlugin.ts`) подменяет
// `./fileService.js` этим файлом.
//
// ДВА ВЫЗОВА — ДВА СМЫСЛА.
//
//  * `filesUpload` — загрузка файла С ПУТИ на диске. В браузере пути нет ⇒ честный
//    отказ с причиной (файл лежит в хранилище браузера, а загрузка идёт СОДЕРЖИМЫМ
//    через узкий мост вложений). Молчащий «успех» без байтов был бы ложью.
//
//  * `filesMeta` — карточка файла по id: один GET к серверу
//    (`GET /files/:id/meta`). Этот вызов НЕ требует пути на диске, и он же
//    ПРОВЕРЯЕТ доступ: сервер отвечает 403, если читать файл нельзя. Без него
//    передача файла между Верстаками не работала бы: нечем было бы проверить,
//    что отправитель вправе переслать этот файл.
//
// ПОЧЕМУ СВОЙ HTTP, А НЕ ИМПОРТ. Клиентское ядро — переносимый пакет: оно не тянет
// ни `electron-app`, ни `android-app` (правило границы пакетов, §Этап 2 п. 1
// плана docs/plans/web-admin-parity-2026-12.md). Поэтому запрос собран здесь, на
// переносимом сетевом шиме `client-core/src/shims/netFetch.ts` — так сетевое
// правило клиента остаётся одним.
//
// ТОКЕН. В вебе нет защищённого хранилища ОС (safeStorage недоступен, см.
// `platform/web/shims.ts`) ⇒ сессия живёт в памяти вкладки, и токен взять не из
// хранилища. Его отдаёт браузерная оболочка через порт
// `setWebAccessTokenSource` — тот же приём, что `setWebPlatformHooks` в
// `platform/web/shims.ts`: платформа сообщает ядру, где её состояние. Пока порт
// не поставлен, запрос не уходит: «нет сессии» вместо 401 с сервера.
//
// ОБРАЗЕЦ: `android-app/src/shims/fileService.ts` (планшет) — там `filesUpload`
// отказывается по той же причине (пути на диске нет), а `filesMeta` ходит на
// сервер; тексты здесь — про браузер.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { fetchWithRetry } from '../../shims/netFetch.js';

/**
 * Ссылка на файл — ПОРТ типа `FileRef` (`@matricarmz/shared`).
 *
 * Импорт не взят: пакет `@matricarmz/shared` в `client-core` не объявлен
 * (client-core — переносимое ядро, оно тянет только `drizzle-orm`), поэтому поля
 * названы здесь и совпадают с общими: ответ сервера отдаёт ровно этот набор.
 */
export type WebFileRef = {
  id: string;
  name: string;
  size: number;
  mime: string | null;
  sha256: string;
  createdAt: number;
  isObsolete?: boolean;
};

/**
 * Источник access-токена для запросов браузера.
 *
 * Сессия в вебе живёт в памяти вкладки, поэтому токен отдаёт платформа.
 */
export type WebAccessTokenSource = () => string | null;

let accessTokenSource: WebAccessTokenSource | null = null;

/**
 * Поставить источник access-токена (делает браузерная оболочка).
 *
 * Без него запросы файлов не уходят: «нет сессии» — честная причина, а не 401,
 * за которым оператор всё равно ничего не поймёт.
 */
export function setWebAccessTokenSource(source: WebAccessTokenSource | null): void {
  accessTokenSource = source;
}

/**
 * Загрузить файл С ПУТИ — в браузере пути нет.
 *
 * Отказ с причиной: файл лежит в хранилище браузера, а загрузка идёт содержимым
 * через узкий мост вложений (канал `files:uploadBlob`).
 */
export async function filesUpload(
  _db: BetterSQLite3Database,
  _apiBaseUrl: string,
  _args: { path: string; fileName?: string; scope?: unknown; transferId?: string | undefined },
): Promise<{ ok: true; file: WebFileRef } | { ok: false; error: string }> {
  return {
    ok: false,
    error:
      'в браузере нет файловой системы: вложение к вопросу грузится содержимым из хранилища браузера (канал files:uploadBlob)',
  };
}

/**
 * Карточка файла по id — тот же контракт, что на десктопе.
 *
 * Сервер проверяет доступ тем же запросом (403, если читать нельзя), поэтому
 * вызов годится как гейт отправителя: переслать можно только то, к чему у
 * отправителя есть доступ.
 */
export async function filesMeta(
  _db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { fileId: string },
): Promise<{ ok: true; file: WebFileRef } | { ok: false; error: string }> {
  const fileId = String(args?.fileId || '').trim();
  if (!fileId) return { ok: false, error: 'fileId is empty' };

  const token = accessTokenSource?.() ?? '';
  if (!token) {
    return { ok: false, error: 'нет сессии: браузер не авторизован — карточку файла получить нельзя' };
  }

  const base = String(apiBaseUrl ?? '').trim().replace(/\/+$/, '');
  const url = `${base}/files/${encodeURIComponent(fileId)}/meta`;

  let res: Response;
  try {
    res = await fetchWithRetry(
      url,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      { attempts: 3, timeoutMs: 30_000 },
    );
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e ?? '');
    return { ok: false, error: `meta ${reason || 'сервер не ответил'}` };
  }

  const json = (await res.json().catch(() => null)) as { ok?: boolean; file?: unknown; error?: unknown } | null;
  if (!res.ok) return { ok: false, error: `meta ${failureLine(res.status, json)}` };
  if (!json?.ok || !json.file) return { ok: false, error: 'meta плохой ответ сервера' };
  return { ok: true, file: json.file as WebFileRef };
}

/**
 * Причина неудачи — «HTTP <код>: <причина>».
 *
 * Полное правило текста неудачи клиента живёт в
 * `electron-app/src/main/services/httpFailureText.ts` (там оно разобрано под
 * антивирусы и прокси); клиентское ядро не тянет десктопный пакет, поэтому здесь
 * минимальная форма: код ответа плюс причина, которую назвал сервер.
 */
function failureLine(status: number, json: { error?: unknown; message?: unknown } | null): string {
  const raw = json?.error ?? json?.message;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return `HTTP ${status}`;
  return `HTTP ${status}: ${text.slice(0, 300)}`;
}

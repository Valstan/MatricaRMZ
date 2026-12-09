import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { httpAuthed } from './httpClient.js';
import { httpFailureLine } from './httpFailureText.js';

/**
 * Публикация релиза, последний выпуск и токен для публикации.
 *
 * Раньше эти адреса звал сам веб-админ (REST из браузера). Теперь веб-админ —
 * оболочка над общим рендерером, поэтому запрос идёт из главного процесса:
 * там сессия и токен. Адреса и тела те же, что были у веба.
 */

/** Аргументы публикации — как их принимает сервер (`/ledger/releases/publish`). */
export type AdminReleasePublishArgs = {
  version: string;
  notes?: string;
  sha256?: string;
  fileName?: string;
  size?: number;
  metadata?: Record<string, unknown>;
};

/**
 * Опубликовать релиз в реестре выпусков.
 *
 * Повторять публикацию автоматически нельзя: каждая попытка — новая строка
 * выпуска, и медленный первый ответ дал бы два одинаковых выпуска.
 */
export async function adminPublishRelease(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: AdminReleasePublishArgs,
) {
  const r = await httpAuthed(
    db,
    apiBaseUrl,
    '/ledger/releases/publish',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    },
    { attempts: 1 },
  );
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return r.json ?? { ok: false as const, error: 'bad json' };
}

/** Последний опубликованный релиз — шапка блока публикации. */
export async function adminLatestRelease(db: BetterSQLite3Database, apiBaseUrl: string) {
  const r = await httpAuthed(db, apiBaseUrl, '/ledger/releases/latest', { method: 'GET' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return r.json ?? { ok: false as const, error: 'bad json' };
}

/** Метаданные последнего обновления — источник для «Заполнить из обновления». */
export async function adminLatestUpdateMeta(db: BetterSQLite3Database, apiBaseUrl: string) {
  const r = await httpAuthed(db, apiBaseUrl, '/updates/latest-meta', { method: 'GET' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return r.json ?? { ok: false as const, error: 'bad json' };
}

/**
 * Токен для публикации релиза (`/auth/release-token`).
 *
 * Сервер выдаёт его только админу; TTL — в часах. Без TTL сервер сам берёт
 * неделю (как и раньше, когда экран звал адрес без тела).
 */
export async function adminGenerateReleaseToken(db: BetterSQLite3Database, apiBaseUrl: string, ttlHours?: number) {
  const r = await httpAuthed(db, apiBaseUrl, '/auth/release-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ttlHours ? { ttlHours } : {}),
  });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return r.json ?? { ok: false as const, error: 'bad json' };
}

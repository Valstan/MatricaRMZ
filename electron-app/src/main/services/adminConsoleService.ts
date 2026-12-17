import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { httpAuthed } from './httpClient.js';
import { httpFailureLine } from './httpFailureText.js';

/**
 * Админ-консоль: клиенты парка, диагностика, статистика журнала.
 *
 * ОТКУДА. Эти три экрана жили отдельным веб-админом (`web-admin/src/ui/`:
 * `ClientAdminPage.tsx`, `DiagnosticsPage.tsx`, `StatisticsPage.tsx`), который
 * удалён 09.12.2026 коммитом `4ab66f88` (веб-админ стал оболочкой №3 над общим
 * рендерером). Серверные двери у них живые и не тронуты:
 *   `GET/PATCH/DELETE /admin/clients`, `POST /admin/clients/:id/sync-request`,
 *   `GET/POST /diagnostics/consistency`, `GET /diagnostics/sync-pipeline-health`,
 *   `GET /diagnostics/clients/:id/last-error`, `GET /admin/audit/statistics-status`.
 * Теперь они приехали в общий рендерер — и ездят в веб тем же ходом (оболочка
 * №3 — веб), поэтому ходят к тем же дверям через тот же `httpAuthed`.
 *
 * ГРАНИЦА. Все двери — под `clients.manage`, а он после 15.12.2026 только у
 * супер-админа (`backend-api/src/auth/permissions.ts`). Проверка — на сервере:
 * не-супер-админ получает 403 и в десктопе, и в вебе.
 */

type Json = Record<string, unknown>;

async function adminGet(db: BetterSQLite3Database, apiBaseUrl: string, path: string) {
  const r = await httpAuthed(db, apiBaseUrl, path, { method: 'GET' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false as const, error: 'bad json' }) as { ok: boolean; error?: string } & Json;
}

/** Клиенты парка: список (управление парком — старый экран «Клиенты»). */
export async function adminClientsList(db: BetterSQLite3Database, apiBaseUrl: string) {
  return adminGet(db, apiBaseUrl, '/admin/clients');
}

/** Включить/выключить обновления, торрент или логирование у клиента. */
export async function adminClientsUpdate(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: {
    clientId: string;
    updatesEnabled?: boolean;
    torrentEnabled?: boolean;
    loggingEnabled?: boolean;
    loggingMode?: string;
  },
) {
  const clientId = String(args.clientId ?? '').trim();
  if (!clientId) return { ok: false as const, error: 'clientId обязателен' };
  const body: Json = {};
  if (args.updatesEnabled != null) body.updatesEnabled = args.updatesEnabled;
  if (args.torrentEnabled != null) body.torrentEnabled = args.torrentEnabled;
  if (args.loggingEnabled != null) body.loggingEnabled = args.loggingEnabled;
  if (args.loggingMode != null) body.loggingMode = args.loggingMode;
  const r = await httpAuthed(db, apiBaseUrl, `/admin/clients/${encodeURIComponent(clientId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false as const, error: 'bad json' }) as { ok: boolean; error?: string };
}

/** Команда клиенту: пересобрать реплику, снять клиента и т.п. */
export async function adminClientsSyncRequest(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { clientId: string; type: string; payload?: unknown },
) {
  const clientId = String(args.clientId ?? '').trim();
  if (!clientId) return { ok: false as const, error: 'clientId обязателен' };
  const type = String(args.type ?? '').trim();
  if (!type) return { ok: false as const, error: 'тип команды обязателен' };
  const r = await httpAuthed(db, apiBaseUrl, `/admin/clients/${encodeURIComponent(clientId)}/sync-request`, {
    method: 'POST',
    body: JSON.stringify({ type, payload: args.payload ?? null }),
  });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false as const, error: 'bad json' }) as { ok: boolean; error?: string };
}

/** Снять клиента с парка. */
export async function adminClientsRemove(db: BetterSQLite3Database, apiBaseUrl: string, args: { clientId: string }) {
  const clientId = String(args.clientId ?? '').trim();
  if (!clientId) return { ok: false as const, error: 'clientId обязателен' };
  const r = await httpAuthed(db, apiBaseUrl, `/admin/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false as const, error: 'bad json' }) as { ok: boolean; error?: string };
}

/** Согласованность реплики парка с сервером. */
export async function adminDiagnosticsConsistency(db: BetterSQLite3Database, apiBaseUrl: string) {
  return adminGet(db, apiBaseUrl, '/diagnostics/consistency');
}

/** Запустить проверку согласованности сейчас. */
export async function adminDiagnosticsRunConsistency(db: BetterSQLite3Database, apiBaseUrl: string) {
  const r = await httpAuthed(db, apiBaseUrl, '/diagnostics/consistency/run', { method: 'POST' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false as const, error: 'bad json' }) as { ok: boolean; error?: string } & Json;
}

/** Здоровье пайплайна синка: чем занят сервер, где очередь. */
export async function adminDiagnosticsPipelineHealth(db: BetterSQLite3Database, apiBaseUrl: string) {
  return adminGet(db, apiBaseUrl, '/diagnostics/sync-pipeline-health');
}

/** Последняя ошибка клиента — по клиенту. */
export async function adminDiagnosticsClientLastError(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { clientId: string },
) {
  const clientId = String(args.clientId ?? '').trim();
  if (!clientId) return { ok: false as const, error: 'clientId обязателен' };
  return adminGet(db, apiBaseUrl, `/diagnostics/clients/${encodeURIComponent(clientId)}/last-error`);
}

/** Статистика журнала действий (готовность сводок). */
export async function adminStatisticsStatus(db: BetterSQLite3Database, apiBaseUrl: string) {
  return adminGet(db, apiBaseUrl, '/admin/audit/statistics-status');
}

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { AssemblyLineRecord } from '@matricarmz/shared';

import { httpAuthed } from './httpClient.js';
import { httpFailureLine } from './httpFailureText.js';

type Json = Record<string, unknown>;

async function assemblyGet(db: BetterSQLite3Database, apiBaseUrl: string, path: string) {
  const r = await httpAuthed(db, apiBaseUrl, path, { method: 'GET' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false, error: 'bad json' }) as { ok: boolean; rows?: AssemblyLineRecord[]; error?: string } & Json;
}

async function assemblyPost(db: BetterSQLite3Database, apiBaseUrl: string, path: string, body: Json) {
  const r = await httpAuthed(db, apiBaseUrl, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false, error: 'bad json' }) as { ok: boolean; id?: string; error?: string } & Json;
}

/** Строки сборки заезда/двигателя (серверная дверь, список с сервера). */
export async function assemblyLinesList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { visitId?: string | null; engineId?: string | null; status?: string | null },
) {
  const qp = new URLSearchParams();
  if (args?.visitId) qp.set('visitId', String(args.visitId));
  if (args?.engineId) qp.set('engineId', String(args.engineId));
  if (args?.status) qp.set('status', String(args.status));
  return assemblyGet(db, apiBaseUrl, `/warehouse/assembly-lines${qp.toString() ? `?${qp.toString()}` : ''}`);
}

export async function assemblyLineReserve(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { visitId: string; nomenclatureId?: string | null; partInstanceId?: string | null; qty?: number; note?: string | null },
) {
  const body: Json = { visitId: String(args.visitId) };
  if (args.nomenclatureId) body.nomenclatureId = String(args.nomenclatureId);
  if (args.partInstanceId) body.partInstanceId = String(args.partInstanceId);
  if (args.qty !== undefined) body.qty = Math.trunc(Number(args.qty));
  if (args.note) body.note = String(args.note);
  return assemblyPost(db, apiBaseUrl, '/warehouse/assembly-lines/reserve', body);
}

export async function assemblyLineInstall(db: BetterSQLite3Database, apiBaseUrl: string, lineId: string) {
  return assemblyPost(db, apiBaseUrl, `/warehouse/assembly-lines/${encodeURIComponent(lineId)}/install`, {});
}

export async function assemblyLineCancel(db: BetterSQLite3Database, apiBaseUrl: string, lineId: string) {
  return assemblyPost(db, apiBaseUrl, `/warehouse/assembly-lines/${encodeURIComponent(lineId)}/cancel`, {});
}

export async function assemblyLineUninstall(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { lineId: string; target?: 'in_fund' | 'scrapped' },
) {
  return assemblyPost(db, apiBaseUrl, `/warehouse/assembly-lines/${encodeURIComponent(args.lineId)}/uninstall`, {
    target: args.target ?? 'in_fund',
  });
}

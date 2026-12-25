import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { httpAuthed } from './httpClient.js';
import { httpFailureLine } from './httpFailureText.js';

type Json = Record<string, unknown>;

/** Ручная привязка экземпляра к партии (или отвязка — `lotId: null`) через серверную дверь. */
export async function partInstanceSetLot(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { instanceId: string; lotId: string | null },
): Promise<{ ok: boolean } & Json> {
  const r = await httpAuthed(
    db,
    apiBaseUrl,
    `/warehouse/repair-fund/part-instances/${encodeURIComponent(String(args.instanceId ?? ''))}/lot`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId: args.lotId ?? null }),
    },
  );
  if (!r.ok) return { ok: false, error: httpFailureLine(r) };
  return (r.json ?? { ok: false, error: 'bad json' }) as { ok: boolean } & Json;
}

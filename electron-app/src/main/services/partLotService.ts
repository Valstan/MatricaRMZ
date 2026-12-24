import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type {
  PartLotMovementRecord,
  PartLotRecord,
  PartLotReportRow,
} from '@matricarmz/shared';

import { httpAuthed } from './httpClient.js';
import { httpFailureLine } from './httpFailureText.js';

type Json = Record<string, unknown>;

async function lotGet(db: BetterSQLite3Database, apiBaseUrl: string, path: string) {
  const r = await httpAuthed(db, apiBaseUrl, path, { method: 'GET' });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false, error: 'bad json' }) as { ok: boolean } & Json;
}

async function lotPost(db: BetterSQLite3Database, apiBaseUrl: string, path: string, body: Json) {
  const r = await httpAuthed(db, apiBaseUrl, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) return { ok: false as const, error: httpFailureLine(r) };
  return (r.json ?? { ok: false, error: 'bad json' }) as { ok: boolean } & Json;
}

export type PartLotListResponse = {
  ok: boolean;
  rows?: PartLotRecord[];
  error?: string;
};

export type PartLotCardResponse = {
  ok: boolean;
  lot?: PartLotRecord;
  movements?: PartLotMovementRecord[];
  error?: string;
};

export type PartLotActionResult = {
  ok: boolean;
  lot?: PartLotRecord;
  created?: boolean;
  error?: string;
};

export type PartLotReportResponse = {
  ok: boolean;
  rows?: PartLotReportRow[];
  total?: PartLotReportRow;
  error?: string;
};

/** Список партий (серверная дверь, как строки сборки). */
export async function partLotsList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { contractId?: string | null; search?: string | null },
): Promise<PartLotListResponse> {
  const qp = new URLSearchParams();
  if (args?.contractId) qp.set('contractId', String(args.contractId));
  if (args?.search) qp.set('search', String(args.search));
  return lotGet(db, apiBaseUrl, `/warehouse/part-lots${qp.toString() ? `?${qp.toString()}` : ''}`) as Promise<PartLotListResponse>;
}

export async function partLotGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  lotId: string,
): Promise<PartLotCardResponse> {
  return lotGet(db, apiBaseUrl, `/warehouse/part-lots/${encodeURIComponent(lotId)}`) as Promise<PartLotCardResponse>;
}

export async function partLotReceive(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: {
    lotId?: string | null;
    contractId?: string | null;
    contractSection?: string | null;
    nomenclatureId: string;
    qty: number;
    occurredAt?: number | null;
    documentRef?: string | null;
    note?: string | null;
    plannedQty?: number | null;
    createNew?: boolean;
  },
): Promise<PartLotActionResult> {
  const body: Json = { nomenclatureId: String(args.nomenclatureId), qty: Math.trunc(Number(args.qty)) };
  if (args.lotId) body.lotId = String(args.lotId);
  if (args.contractId) body.contractId = String(args.contractId);
  if (args.contractSection) body.contractSection = String(args.contractSection);
  if (args.occurredAt) body.occurredAt = Number(args.occurredAt);
  if (args.documentRef) body.documentRef = String(args.documentRef);
  if (args.note) body.note = String(args.note);
  if (args.plannedQty != null) body.plannedQty = Math.trunc(Number(args.plannedQty));
  if (args.createNew) body.createNew = true;
  return lotPost(db, apiBaseUrl, '/warehouse/part-lots/receipt', body) as Promise<PartLotActionResult>;
}

export async function partLotMove(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: {
    lotId: string;
    fromState: string;
    toState: string;
    qty: number;
    occurredAt?: number | null;
    documentRef?: string | null;
    note?: string | null;
  },
): Promise<PartLotActionResult> {
  const body: Json = {
    fromState: String(args.fromState),
    toState: String(args.toState),
    qty: Math.trunc(Number(args.qty)),
  };
  if (args.occurredAt) body.occurredAt = Number(args.occurredAt);
  if (args.documentRef) body.documentRef = String(args.documentRef);
  if (args.note) body.note = String(args.note);
  return lotPost(
    db,
    apiBaseUrl,
    `/warehouse/part-lots/${encodeURIComponent(args.lotId)}/move`,
    body,
  ) as Promise<PartLotActionResult>;
}

export async function partLotUpdatePlan(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { lotId: string; plannedQty: number; note?: string | null },
): Promise<PartLotActionResult> {
  const body: Json = { plannedQty: Math.trunc(Number(args.plannedQty)) };
  if (args.note != null) body.note = String(args.note);
  return lotPost(
    db,
    apiBaseUrl,
    `/warehouse/part-lots/${encodeURIComponent(args.lotId)}/plan`,
    body,
  ) as Promise<PartLotActionResult>;
}

export async function partLotsContractReport(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  contractId: string,
): Promise<PartLotReportResponse> {
  const qp = new URLSearchParams({ contractId: String(contractId) });
  return lotGet(db, apiBaseUrl, `/warehouse/part-lots/contract-report?${qp.toString()}`) as Promise<PartLotReportResponse>;
}

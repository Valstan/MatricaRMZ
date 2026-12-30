import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { filterRowsTiered, isWarehouseProductNomenclatureMirrorRow } from '@matricarmz/shared';
import type { GlobalSearchResponse, PartMetadata, PartSpec, WarehouseLookupOption, WarehouseLookups } from '@matricarmz/shared';

import { httpAuthed } from './httpClient.js';
import { SearchCancelledError } from './searchAbort.js';
import { httpFailureLine } from './httpFailureText.js';
import { listEntitiesByTypeWithAttrs } from './entityService.js';
import { decorateNomenclatureReplicaRow, type NomenclatureReplicaRefs } from './nomenclatureReplica.js';
import {
  contractLookupOption,
  counterpartyLookupOption,
  engineBrandLookupOption,
  masterdataLookupOption,
  sortLookupOptions,
} from './warehouseLookupsReplica.js';
import { SettingsKey, settingsGetNumber } from './settingsStore.js';
import {
  enqueueWarehouseCommand,
  listDueWarehouseCommands,
  markWarehouseCommandApplied,
  markWarehouseCommandFailed,
} from './warehouseCommandOutboxService.js';
import {
  entityTypes,
  erpContracts,
  erpCounterparties,
  directoryEngineBrands,
  directoryNomenclatureGroups,
  directoryStockWriteOffReasons,
  directoryUnits,
  erpDocumentHeaders,
  erpDocumentLines,
  erpNomenclature,
  erpRegStockBalance,
  erpRegStockMovements,
  warehouseLocations,
} from '../database/schema.js';


function normalizeApiBaseUrl(raw: string): string {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

function apiBaseCandidates(baseUrl: string): string[] {
  const base = normalizeApiBaseUrl(baseUrl);
  if (!base) return [];
  const candidates = new Set<string>();
  candidates.add(base);
  if (base.endsWith('/api')) {
    candidates.add(base.replace(/\/api$/, ''));
  } else {
    candidates.add(`${base}/api`);
  }
  if (base.endsWith('/api/v1')) {
    candidates.add(base.replace(/\/api\/v1$/, ''));
  } else {
    candidates.add(`${base}/api/v1`);
  }
  return Array.from(candidates);
}

function pathCandidates(path: string): string[] {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const candidates = new Set<string>();
  candidates.add(normalized);
  if (normalized.startsWith('/api/')) {
    candidates.add(normalized.replace(/^\/api/, ''));
  } else {
    candidates.add(`/api${normalized}`);
  }
  return Array.from(candidates);
}

function formatHttpError(
  r: { status: number; json?: any; text?: string },
  path?: string,
): string {
  if (r?.status === 404) {
    if (path?.startsWith('/warehouse/')) {
      return 'HTTP 404: Warehouse API недоступно на сервере (проверьте пути /warehouse, /api/warehouse и настройки nginx/proxy).';
    }
    return 'HTTP 404: API недоступно на сервере (проверьте настройки nginx/proxy).';
  }
  // Общее правило текста неудачи: страницу (антивирус/прокси) не показываем,
  // обычный текст режем до читаемого размера.
  return httpFailureLine(r);
}
// HTTP 2xx, а тела в форме `{ ok: true, … }` нет: JSON не разобрался (обрыв на середине
// тела — таймер транспорта снимается по заголовкам, тело читается без него) либо вместо
// JSON пришла страница прокси/портала. Раньше это выглядело как «unknown» на экране.
function unreadableResponseError(r: { status: number; json?: any; text?: string }): string {
  const jsonErr = r?.json && typeof r.json === 'object' ? (r.json.error ?? r.json.message ?? null) : null;
  if (jsonErr != null) return typeof jsonErr === 'string' ? jsonErr : JSON.stringify(jsonErr);
  const text = typeof r.text === 'string' ? r.text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return `Сервер не ответил (HTTP ${r.status}: ${text ? `вместо данных пришло «${text}»` : 'ответ не разобран'})`;
}

type OfflineReadMeta = {
  dataSource: 'remote' | 'local';
  isStale: boolean;
  lastSyncedAt: number | null;
};

// Тема C (owner-батч 2026-07-10): интерактивные чтения. Дефолт транспорта (30-60с × 3
// ретрая, abort считается transient) на медленной/дырявой заводской сети держал карточку
// номенклатуры пустой 30-60+ секунд. Чтения С локальным фоллбеком — одна короткая попытка
// (фоллбек в локальную SQLite мгновенный, данные синкаются фоном, meta.dataSource виден);
// чтения БЕЗ фоллбека — короче дефолта, но с одним ретраем.
const INTERACTIVE_READ_HTTP_OPTS = { timeoutMs: 7_000, attempts: 1 } as const;
const INTERACTIVE_NO_FALLBACK_HTTP_OPTS = { timeoutMs: 10_000, attempts: 2 } as const;

async function buildOfflineReadMeta(db: BetterSQLite3Database, dataSource: 'remote' | 'local'): Promise<OfflineReadMeta> {
  const lastSyncedAt = await settingsGetNumber(db, SettingsKey.LastAppliedAt, 0);
  return {
    dataSource,
    isStale: dataSource === 'local',
    lastSyncedAt: Number(lastSyncedAt) > 0 ? Number(lastSyncedAt) : null,
  };
}

async function localNomenclatureRefs(
  db: BetterSQLite3Database,
  rows: ReadonlyArray<{ parentNomenclatureId: string | null }>,
): Promise<NomenclatureReplicaRefs> {
  const parentIds = Array.from(new Set(rows.map((r) => r.parentNomenclatureId).filter((v): v is string => !!v)));
  const [groupById, unitById, warehouses, parents] = await Promise.all([
    localNomenclatureGroupLabels(db),
    localUnitLabels(db),
    db
      .select({ code: warehouseLocations.code, name: warehouseLocations.name })
      .from(warehouseLocations)
      .where(isNull(warehouseLocations.deletedAt)),
    parentIds.length
      ? db.select({ id: erpNomenclature.id, name: erpNomenclature.name }).from(erpNomenclature).where(inArray(erpNomenclature.id, parentIds))
      : Promise.resolve([] as Array<{ id: string; name: string | null }>),
  ]);
  return {
    groupById,
    unitById,
    warehouseByCode: new Map(warehouses.map((w) => [String(w.code), String(w.name)])),
    parentNameById: new Map(parents.map((p) => [String(p.id), String(p.name ?? '')])),
  };
}

async function localWarehouseNomenclatureHasRows(db: BetterSQLite3Database): Promise<boolean> {
  const row = await db
    .select({ id: erpNomenclature.id })
    .from(erpNomenclature)
    .where(isNull(erpNomenclature.deletedAt))
    .limit(1);
  return row.length > 0;
}

async function localWarehouseNomenclatureList(
  db: BetterSQLite3Database,
  args?: {
    id?: string;
    search?: string;
    itemType?: string;
    directoryKind?: string;
    directoryRefId?: string;
    groupId?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  },
): Promise<{ ok: true; rows: Array<Record<string, unknown>>; hasMore: boolean; meta: OfflineReadMeta }> {
  const where = [isNull(erpNomenclature.deletedAt)];
  if (args?.id) where.push(eq(erpNomenclature.id, String(args.id)));
  if (args?.itemType) where.push(eq(erpNomenclature.itemType, String(args.itemType)));
  if (args?.directoryKind) where.push(eq(erpNomenclature.directoryKind, String(args.directoryKind)));
  // Зеркала карточек изделий (Э6.1) — НЕ общие позиции номенклатуры: ни в пикерах, ни в
  // общем списке их быть не должно (оператор выбрал бы зеркало чужой карточки, а остатки
  // изделий смешались бы). Явный фильтр `directoryKind='product'` (складской контур изделия,
  // Э6.1b) — показывает. То же исключение — на сервере (`listWarehouseNomenclature`).
  if (!args?.directoryKind) {
    const excludeProductMirrors = or(
      isNull(erpNomenclature.directoryKind),
      ne(erpNomenclature.directoryKind, 'product'),
    );
    if (excludeProductMirrors) where.push(excludeProductMirrors);
  }
  if (args?.directoryRefId) where.push(eq(erpNomenclature.directoryRefId, String(args.directoryRefId)));
  if (args?.groupId) where.push(eq(erpNomenclature.groupId, String(args.groupId)));
  if (args?.isActive !== undefined) where.push(eq(erpNomenclature.isActive, Boolean(args.isActive)));
  const rows = await db
    .select()
    .from(erpNomenclature)
    .where(and(...where))
    .orderBy(asc(erpNomenclature.name), asc(erpNomenclature.code));
  const search = String(args?.search ?? '').trim();
  // fuzzyFallback: false — keep the offline result equivalent to the server's
  // SQL search (layout variants + compact matching, no tier-3 fuzzy).
  const filtered = filterRowsTiered(
    rows,
    search,
    (row) => ({
      label: String(row.name ?? ''),
      searchText: `${String(row.code ?? '')} ${String(row.sku ?? '')} ${String(row.barcode ?? '')}`,
    }),
    { fuzzyFallback: false },
  ).rows;
  const limit = args?.limit == null ? null : Math.max(1, Math.min(10_000, Math.trunc(Number(args.limit))));
  const offset = Math.max(0, Math.trunc(Number(args?.offset ?? 0)));
  const page = limit == null ? filtered : filtered.slice(offset, offset + limit + 1);
  const hasMore = limit == null ? false : page.length > limit;
  const pageRows = hasMore ? page.slice(0, limit!) : page;
  const refs = await localNomenclatureRefs(db, pageRows);
  return {
    ok: true,
    rows: pageRows.map((row) => decorateNomenclatureReplicaRow(row as Record<string, unknown>, refs)),
    hasMore,
    meta: await buildOfflineReadMeta(db, 'local'),
  };
}

async function localWarehouseNomenclatureGroupCounts(
  db: BetterSQLite3Database,
  args?: { search?: string; itemType?: string; directoryKind?: string },
): Promise<{ ok: true; rows: Array<{ groupId: string | null; groupName: string; count: number }> }> {
  const where = [isNull(erpNomenclature.deletedAt)];
  if (args?.itemType) where.push(eq(erpNomenclature.itemType, String(args.itemType)));
  if (args?.directoryKind) where.push(eq(erpNomenclature.directoryKind, String(args.directoryKind)));
  // То же исключение, что и в списке: зеркала карточек изделий (Э6.1) — не общие позиции.
  if (!args?.directoryKind) {
    const excludeProductMirrors = or(
      isNull(erpNomenclature.directoryKind),
      ne(erpNomenclature.directoryKind, 'product'),
    );
    if (excludeProductMirrors) where.push(excludeProductMirrors);
  }
  let allRows = await db
    .select({
      groupId: erpNomenclature.groupId,
      name: erpNomenclature.name,
      code: erpNomenclature.code,
      sku: erpNomenclature.sku,
      barcode: erpNomenclature.barcode,
    })
    .from(erpNomenclature)
    .where(and(...where));
  const search = String(args?.search ?? '').trim();
  if (search) {
    // Тот же отбор, что у локального списка: счётчик группы обязан сходиться с её строками.
    allRows = filterRowsTiered(
      allRows,
      search,
      (row) => ({ label: String(row.name ?? ''), searchText: `${String(row.code ?? '')} ${String(row.sku ?? '')} ${String(row.barcode ?? '')}` }),
      { fuzzyFallback: false },
    ).rows;
  }
  const countMap = new Map<string | null, number>();
  for (const row of allRows) {
    const key = row.groupId ?? null;
    countMap.set(key, (countMap.get(key) ?? 0) + 1);
  }
  const groupById = await localNomenclatureGroupLabels(db);
  return {
    ok: true,
    rows: Array.from(countMap.entries()).map(([groupId, cnt]) => ({
      groupId,
      groupName: (groupId ? groupById.get(groupId) : null) ?? 'Без группы',
      count: cnt,
    })),
  };
}

async function localWarehouseStockList(
  db: BetterSQLite3Database,
  args?: { warehouseId?: string; nomenclatureId?: string; search?: string; similar?: boolean; lowStockOnly?: boolean; productOnly?: boolean; limit?: number; offset?: number },
): Promise<{ ok: true; rows: Array<Record<string, unknown>>; hasMore: boolean; searchSimilar?: boolean; meta: OfflineReadMeta }> {
  const where = [];
  // Phase 2.4 PR 2: warehouseId-аргумент теперь uuid warehouse_location_id (UI после PR 1 шлёт UUID).
  // Legacy callers с code-форматом упадут в empty result — это намеренная стимуляция миграции.
  if (args?.warehouseId) where.push(eq(erpRegStockBalance.warehouseLocationId, String(args.warehouseId)));
  if (args?.nomenclatureId) where.push(eq(erpRegStockBalance.nomenclatureId, String(args.nomenclatureId)));
  const balances = await db
    .select()
    .from(erpRegStockBalance)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(asc(erpRegStockBalance.warehouseLocationId));
  const nomenclatureIds = Array.from(new Set(balances.map((row) => String(row.nomenclatureId ?? '')).filter(Boolean)));
  const nomRows =
    nomenclatureIds.length > 0
      ? await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
      : [];
  const byId = new Map(nomRows.map((row) => [String(row.id), row] as const));
  // Срез «Продукция на заводе» (Э6.1c): только позиции-зеркала карточек изделий.
  // Признак зеркала — ссылка на карточку; потерянная ссылка узнаётся по спеке —
  // сервер режет так же, иначе офлайн-срез разошёлся бы с онлайном.
  const productPositionIds = new Set(
    nomRows.filter((row) => isWarehouseProductNomenclatureMirrorRow(row)).map((row) => String(row.id)),
  );
  const search = String(args?.search ?? '').trim();
  const base = balances
    .map((row) => {
      const nom = byId.get(String(row.nomenclatureId ?? ''));
      const qty = Number(row.qty ?? 0);
      const reservedQty = Number(row.reservedQty ?? 0);
      return {
        ...row,
        nomenclatureCode: nom?.code ?? null,
        nomenclatureName: nom?.name ?? null,
        itemType: nom?.itemType ?? null,
        minStock: nom?.minStock ?? null,
        maxStock: nom?.maxStock ?? null,
        availableQty: qty - reservedQty,
      } as Record<string, unknown>;
    })
    .filter((row) => {
      if (args?.productOnly === true && !productPositionIds.has(String(row.nomenclatureId ?? ''))) return false;
      if (args?.lowStockOnly !== true) return true;
      const minStock = Number(row.minStock ?? NaN);
      const qty = Number(row.qty ?? 0);
      return Number.isFinite(minStock) ? qty <= minStock : false;
    });
  // Похожее (опечатки, часть слова, другая раскладка) подмешивается только по тумблеру на странице.
  // Без тумблера — строго подряд идущее вхождение (владелец 10.10.2026).
  const searched = filterRowsTiered(
    base,
    search,
    (row) => ({
      label: String(row.nomenclatureName ?? ''),
      searchText: `${String(row.nomenclatureCode ?? '')} ${String(row.warehouseId ?? '')}`,
    }),
    { fuzzyFallback: args?.similar === true, mode: args?.similar === true ? 'similar' : 'exact' },
  );
  const mapped = searched.rows;
  const limit = args?.limit == null ? null : Math.max(1, Math.min(10_000, Math.trunc(Number(args.limit))));
  const offset = Math.max(0, Math.trunc(Number(args?.offset ?? 0)));
  const page = limit == null ? mapped : mapped.slice(offset, offset + limit + 1);
  const hasMore = limit == null ? false : page.length > limit;
  return {
    ok: true,
    rows: hasMore ? page.slice(0, limit!) : page,
    hasMore,
    searchSimilar: searched.similarMode,
    meta: await buildOfflineReadMeta(db, 'local'),
  };
}

async function localWarehouseDocumentsList(
  db: BetterSQLite3Database,
  args?: {
    status?: string;
    docType?: string;
    excludeCancelled?: boolean;
    statusIn?: string[];
    fromDate?: number;
    toDate?: number;
    search?: string;
    warehouseId?: string;
    limit?: number;
    offset?: number;
  },
): Promise<{ ok: true; rows: Array<Record<string, unknown>>; hasMore: boolean; meta: OfflineReadMeta }> {
  const where = [isNull(erpDocumentHeaders.deletedAt)];
  if (args?.status) where.push(eq(erpDocumentHeaders.status, String(args.status)));
  if (args?.docType) where.push(eq(erpDocumentHeaders.docType, String(args.docType)));
  if (args?.fromDate !== undefined) where.push(sql`${erpDocumentHeaders.docDate} >= ${Math.trunc(Number(args.fromDate))}`);
  if (args?.toDate !== undefined) where.push(sql`${erpDocumentHeaders.docDate} <= ${Math.trunc(Number(args.toDate))}`);
  const headerRows = await db
    .select()
    .from(erpDocumentHeaders)
    .where(and(...where))
    .orderBy(desc(erpDocumentHeaders.docDate), desc(erpDocumentHeaders.createdAt));
  const statusIn = Array.isArray(args?.statusIn) ? new Set(args!.statusIn.map((x) => String(x).trim()).filter(Boolean)) : null;
  const filtered = headerRows.filter((row) => {
    if (statusIn) return statusIn.size > 0 && statusIn.has(String(row.status));
    if (args?.excludeCancelled === true && String(row.status) === 'cancelled') return false;
    const payload = String(row.payloadJson ?? '');
    if (args?.warehouseId && !payload.includes(String(args.warehouseId))) return false;
    const search = String(args?.search ?? '').trim().toLowerCase();
    if (!search) return true;
    return `${String(row.docNo ?? '')} ${String(row.docType ?? '')} ${payload}`.toLowerCase().includes(search);
  });
  const limit = args?.limit == null ? null : Math.max(1, Math.min(10_000, Math.trunc(Number(args.limit))));
  const offset = Math.max(0, Math.trunc(Number(args?.offset ?? 0)));
  const page = limit == null ? filtered : filtered.slice(offset, offset + limit + 1);
  const hasMore = limit == null ? false : page.length > limit;
  return {
    ok: true,
    rows: (hasMore ? page.slice(0, limit!) : page) as Array<Record<string, unknown>>,
    hasMore,
    meta: await buildOfflineReadMeta(db, 'local'),
  };
}

async function localWarehouseDocumentGet(
  db: BetterSQLite3Database,
  id: string,
): Promise<{ ok: true; document: { header: Record<string, unknown>; lines: Array<Record<string, unknown>> }; meta: OfflineReadMeta } | { ok: false; error: string }> {
  const header = await db
    .select()
    .from(erpDocumentHeaders)
    .where(and(eq(erpDocumentHeaders.id, String(id)), isNull(erpDocumentHeaders.deletedAt)))
    .limit(1);
  const row = header[0];
  if (!row) return { ok: false, error: 'Документ не найден в локальном кэше' };
  const lines = await db
    .select()
    .from(erpDocumentLines)
    .where(and(eq(erpDocumentLines.headerId, String(id)), isNull(erpDocumentLines.deletedAt)))
    .orderBy(asc(erpDocumentLines.lineNo));
  return {
    ok: true,
    document: {
      header: row as Record<string, unknown>,
      lines: lines as Array<Record<string, unknown>>,
    },
    meta: await buildOfflineReadMeta(db, 'local'),
  };
}

async function localWarehouseMovementsList(
  db: BetterSQLite3Database,
  args?: { nomenclatureId?: string; warehouseId?: string; documentHeaderId?: string; fromDate?: number; toDate?: number; limit?: number },
): Promise<{ ok: true; rows: Array<Record<string, unknown>>; meta: OfflineReadMeta }> {
  const where = [];
  if (args?.nomenclatureId) where.push(eq(erpRegStockMovements.nomenclatureId, String(args.nomenclatureId)));
  // Phase 2.4 PR 2: warehouseId-аргумент теперь uuid warehouse_location_id.
  if (args?.warehouseId) where.push(eq(erpRegStockMovements.warehouseLocationId, String(args.warehouseId)));
  if (args?.documentHeaderId) where.push(eq(erpRegStockMovements.documentHeaderId, String(args.documentHeaderId)));
  if (args?.fromDate !== undefined) where.push(sql`${erpRegStockMovements.performedAt} >= ${Math.trunc(Number(args.fromDate))}`);
  if (args?.toDate !== undefined) where.push(sql`${erpRegStockMovements.performedAt} <= ${Math.trunc(Number(args.toDate))}`);
  const limit = Math.max(1, Math.min(10_000, Math.trunc(Number(args?.limit ?? 500))));
  const rows = await db
    .select()
    .from(erpRegStockMovements)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(erpRegStockMovements.performedAt))
    .limit(limit);
  return { ok: true, rows: rows as Array<Record<string, unknown>>, meta: await buildOfflineReadMeta(db, 'local') };
}

// B0: dead erpDictionary*/erpCards*/erpDocuments* wrappers removed — they called the
// /erp/* prototype routes deleted on the backend (handlers were unmounted 2026-07-25).

async function warehouseAuthed(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  path: string,
  init: RequestInit,
  httpOpts?: { timeoutMs?: number; attempts?: number },
) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const first = await httpAuthed(db, apiBaseUrl, normalizedPath, init, httpOpts);
  if (first.status !== 404 || !normalizedPath.startsWith('/warehouse/')) return first;

  const base = normalizeApiBaseUrl(apiBaseUrl);
  for (const baseCandidate of apiBaseCandidates(base)) {
    for (const pathCandidate of pathCandidates(normalizedPath)) {
      if (baseCandidate === base && pathCandidate === normalizedPath) continue;
      const fallback = await httpAuthed(db, baseCandidate, pathCandidate, init, httpOpts);
      if (fallback.ok || fallback.status !== 404) return fallback;
    }
  }
  return first;
}

async function warehouseDocumentCreateRemote(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const path = '/warehouse/documents';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false, error: unreadableResponseError(r) };
    return { ok: true, id: String(r.json.id) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function warehouseDocumentCancelRemote(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
  args?: { clientOperationId?: string; expectedUpdatedAt?: number },
): Promise<{ ok: true; id: string; status: string } | { ok: false; error: string }> {
  const path = `/warehouse/documents/${encodeURIComponent(id)}/cancel`;
  try {
    const body: Record<string, unknown> = {};
    if (args?.clientOperationId) body.clientOperationId = args.clientOperationId;
    if (args?.expectedUpdatedAt != null) body.expectedUpdatedAt = Math.trunc(Number(args.expectedUpdatedAt));
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      ...(Object.keys(body).length > 0
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!r.ok) return { ok: false, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false, error: unreadableResponseError(r) };
    return { ok: true, id: String(r.json.id ?? id), status: String(r.json.status ?? 'cancelled') };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function drainWarehouseCommandOutboxOnce(db: BetterSQLite3Database, apiBaseUrl: string): Promise<void> {
  const due = await listDueWarehouseCommands(db, 15);
  for (const row of due) {
    try {
      if (row.commandType === 'document_upsert') {
        const payload = { ...row.body, clientOperationId: row.clientOperationId };
        const result = await warehouseDocumentCreateRemote(db, apiBaseUrl, payload);
        if (!result.ok) {
          await markWarehouseCommandFailed(db, row.id, result.error);
          continue;
        }
      } else if (row.commandType === 'document_cancel') {
        const documentId = String(row.body.documentId ?? '').trim();
        if (!documentId) {
          await markWarehouseCommandFailed(db, row.id, 'documentId is required');
          continue;
        }
        const cancelExtras: { clientOperationId?: string; expectedUpdatedAt?: number } = {};
        if (row.clientOperationId) cancelExtras.clientOperationId = row.clientOperationId;
        const ev = Number((row.body as { expectedUpdatedAt?: unknown }).expectedUpdatedAt ?? 0);
        if (Number.isFinite(ev) && ev !== 0) cancelExtras.expectedUpdatedAt = Math.trunc(ev);
        const result = await warehouseDocumentCancelRemote(
          db,
          apiBaseUrl,
          documentId,
          Object.keys(cancelExtras).length > 0 ? cancelExtras : undefined,
        );
        if (!result.ok) {
          await markWarehouseCommandFailed(db, row.id, result.error);
          continue;
        }
      }
      await markWarehouseCommandApplied(db, row.id);
    } catch (e) {
      await markWarehouseCommandFailed(db, row.id, String(e));
    }
  }
}

export async function warehouseNomenclatureList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: {
    id?: string;
    search?: string;
    itemType?: string;
    directoryKind?: string;
    directoryRefId?: string;
    groupId?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  },
) {
  try {
    const qp = new URLSearchParams();
    if (args?.id) qp.set('id', args.id);
    if (args?.search) qp.set('search', args.search);
    if (args?.itemType) qp.set('itemType', args.itemType);
    if (args?.directoryKind) qp.set('directoryKind', args.directoryKind);
    if (args?.directoryRefId) qp.set('directoryRefId', args.directoryRefId);
    if (args?.groupId) qp.set('groupId', args.groupId);
    if (args?.isActive !== undefined) qp.set('isActive', args.isActive ? 'true' : 'false');
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    if (args?.offset !== undefined) qp.set('offset', String(Math.trunc(args.offset)));
    const path = `/warehouse/nomenclature${qp.toString() ? `?${qp.toString()}` : ''}`;
    // Списки — из реплики (владелец, 16.09.2026: «не гонять с интернета»): та же таблица, что
    // на сервере, синкается фоном, а после записи из этого клиента IPC дожидается догоняющего
    // синка. REST остаётся для одной карточки по id (свежесть сразу после чужой правки) и для
    // пустой реплики — свежая установка до первого pull.
    if (!args?.id && (await localWarehouseNomenclatureHasRows(db))) {
      return localWarehouseNomenclatureList(db, args);
    }
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_READ_HTTP_OPTS);
    if (!r.ok || !r.json?.ok) {
      const local = await localWarehouseNomenclatureList(db, args);
      return { ...local, warning: r.ok ? unreadableResponseError(r) : formatHttpError(r, path) } as const;
    }
    return {
      ...(r.json as { ok: true; rows: Array<Record<string, unknown>>; hasMore?: boolean }),
      meta: await buildOfflineReadMeta(db, 'remote'),
    };
  } catch (e) {
    const local = await localWarehouseNomenclatureList(db, args);
    return { ...local, warning: String(e) } as const;
  }
}

// L3 server search (Ctrl+K palette). Server-only; on any failure return empty — the renderer
// still has L1/L2. No local SQLite fallback (the heavy datasets aren't fully cached client-side).
export async function globalSearchQuery(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { q: string; limit?: number; signal?: AbortSignal },
): Promise<GlobalSearchResponse> {
  const query = String(args?.q ?? '').trim();
  if (!query) return { query: '', hits: [], truncated: false };
  try {
    const qp = new URLSearchParams();
    qp.set('q', query);
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    const r = await httpAuthed(
      db,
      apiBaseUrl,
      `/search?${qp.toString()}`,
      { method: 'GET', ...(args?.signal ? { signal: args.signal } : {}) },
      { timeoutMs: 15_000 },
    );
    if (!r.ok || !r.json || typeof r.json !== 'object') return { query, hits: [], truncated: false };
    const json = r.json as Partial<GlobalSearchResponse>;
    return {
      query: typeof json.query === 'string' ? json.query : query,
      hits: Array.isArray(json.hits) ? json.hits : [],
      truncated: Boolean(json.truncated),
    };
  } catch {
    // Отмена оператором — не «сервер не ответил»: поиск прекращён по-настоящему.
    if (args?.signal?.aborted) throw new SearchCancelledError();
    return { query, hits: [], truncated: false };
  }
}

export async function warehouseNomenclatureGroupCounts(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { search?: string; itemType?: string; directoryKind?: string },
): Promise<{ ok: true; rows: Array<{ groupId: string | null; groupName: string; count: number }> } | { ok: false; error: string }> {
  try {
    const qp = new URLSearchParams();
    if (args?.search) qp.set('search', args.search);
    if (args?.itemType) qp.set('itemType', args.itemType);
    if (args?.directoryKind) qp.set('directoryKind', args.directoryKind);
    const path = `/warehouse/nomenclature/group-counts${qp.toString() ? `?${qp.toString()}` : ''}`;
    // Счётчики групп — из той же реплики, что и строки под ними (см. warehouseNomenclatureList).
    if (await localWarehouseNomenclatureHasRows(db)) {
      return localWarehouseNomenclatureGroupCounts(db, args);
    }
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, { timeoutMs: 15_000 });
    if (!r.ok || !r.json?.ok) {
      return localWarehouseNomenclatureGroupCounts(db, args);
    }
    return r.json as { ok: true; rows: Array<{ groupId: string | null; groupName: string; count: number }> };
  } catch {
    return localWarehouseNomenclatureGroupCounts(db, args);
  }
}

/**
 * Складские справочники — ИЗ РЕПЛИКИ, без запроса к серверу.
 *
 * Лукапы запрашиваются на КАЖДЫЙ маунт складских карточек (`useWarehouseReferenceData`).
 * Раньше это был REST-запрос с TTL-кэшем на 60 секунд в памяти main-процесса: карточка
 * ждала сеть, а свежесть держалась минутой (владелец 18.09.2026: «странно как-то по 60
 * секунд держать её в памяти — всё, дак всё, пусть будет на клиенте»).
 *
 * Всё, из чего сервер собирает эти списки, давно синкается клиенту: EAV-справочники
 * (`entities` + `attribute_values`) и реплики `warehouse_locations`,
 * `erp_counterparties`, `erp_contracts`, `directory_engine_brands`. Читаем их на месте —
 * ответ мгновенный, offline-устойчивый, а свежесть теперь держит сам синк (правка
 * справочника приезжает за секунду, а не за минуту).
 *
 * Контрагенты, договоры и марки читаются из строгих реплик — тех же таблиц, из которых
 * их собирает сервер (`listCounterpartyLookup` / `listContractLookup` /
 * `listEngineBrandLookup` в warehouseService.ts): подпись и фильтры — 1-в-1.
 */
/** B5b: строгие реплики складских справочников (зеркало EAV 0169). */
async function localNomenclatureGroupLabels(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: directoryNomenclatureGroups.id, name: directoryNomenclatureGroups.name })
    .from(directoryNomenclatureGroups)
    .where(isNull(directoryNomenclatureGroups.deletedAt));
  return new Map(rows.map((row) => [String(row.id), String(row.name)]));
}

async function localUnitLabels(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: directoryUnits.id, name: directoryUnits.name })
    .from(directoryUnits)
    .where(isNull(directoryUnits.deletedAt));
  return new Map(rows.map((row) => [String(row.id), String(row.name)]));
}

async function localNomenclatureGroupOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({ id: directoryNomenclatureGroups.id, name: directoryNomenclatureGroups.name })
    .from(directoryNomenclatureGroups)
    .where(isNull(directoryNomenclatureGroups.deletedAt));
  return sortLookupOptions(rows.map((row) => ({ id: String(row.id), label: String(row.name), code: null })));
}

async function localUnitOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({ id: directoryUnits.id, name: directoryUnits.name })
    .from(directoryUnits)
    .where(isNull(directoryUnits.deletedAt));
  return sortLookupOptions(rows.map((row) => ({ id: String(row.id), label: String(row.name), code: null })));
}

async function localWriteoffReasonOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({ id: directoryStockWriteOffReasons.id, name: directoryStockWriteOffReasons.name, code: directoryStockWriteOffReasons.code })
    .from(directoryStockWriteOffReasons)
    .where(isNull(directoryStockWriteOffReasons.deletedAt));
  return sortLookupOptions(
    rows.map((row) => ({ id: String(row.id), label: String(row.name), code: row.code == null ? null : String(row.code) })),
  );
}

async function localMasterdataOptions(
  db: BetterSQLite3Database,
  typeCode: string,
  toOption: (id: string, attrs: Record<string, unknown>) => WarehouseLookupOption = masterdataLookupOption,
): Promise<WarehouseLookupOption[]> {
  const type = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, typeCode), isNull(entityTypes.deletedAt)))
    .limit(1);
  const typeId = type[0]?.id ? String(type[0].id) : '';
  if (!typeId) return [];
  const rows = await listEntitiesByTypeWithAttrs(db, typeId);
  return sortLookupOptions(rows.map((row) => toOption(row.id, row.attributes)));
}

/**
 * Контрагенты — из строгой реплики (план sync-mirror-dictionaries-2026-10).
 * Фильтр и подпись — как у сервера (`listCounterpartyLookup`): живые, подпись —
 * наименование, код — краткое имя.
 */
async function localCounterpartyOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({ id: erpCounterparties.id, name: erpCounterparties.name, shortName: erpCounterparties.shortName })
    .from(erpCounterparties)
    .where(isNull(erpCounterparties.deletedAt));
  return sortLookupOptions(
    rows.map((row) => counterpartyLookupOption(String(row.id), { name: row.name, short_name: row.shortName })),
  );
}

/**
 * Договоры — из строгой реплики. Подпись — как у сервера (`listContractLookup`):
 * внутренний номер → казённый номер → наименование ГОЗ.
 */
async function localContractOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({
      id: erpContracts.id,
      number: erpContracts.number,
      internalNumber: erpContracts.internalNumber,
      gozName: erpContracts.gozName,
    })
    .from(erpContracts)
    .where(isNull(erpContracts.deletedAt));
  return sortLookupOptions(
    rows.map((row) =>
      contractLookupOption(String(row.id), {
        number: row.number,
        internal_number: row.internalNumber,
        goz_name: row.gozName,
      }),
    ),
  );
}

/**
 * Марки двигателей — из строгой реплики. Фильтр и подпись — как у сервера
 * (`listEngineBrandLookup`): живые и активные.
 */
async function localEngineBrandOptions(db: BetterSQLite3Database): Promise<WarehouseLookupOption[]> {
  const rows = await db
    .select({ id: directoryEngineBrands.id, name: directoryEngineBrands.name })
    .from(directoryEngineBrands)
    .where(and(isNull(directoryEngineBrands.deletedAt), eq(directoryEngineBrands.isActive, true)));
  return sortLookupOptions(rows.map((row) => engineBrandLookupOption(String(row.id), { name: row.name })));
}

async function localWarehouseLookups(db: BetterSQLite3Database): Promise<WarehouseLookups> {
  const [
    warehouseRows,
    nomenclatureGroups,
    units,
    writeoffReasons,
    counterparties,
    employees,
    engineBrands,
    contracts,
    nomenclatureItemTypes,
    nomenclatureProperties,
    nomenclatureTemplates,
  ] = await Promise.all([
    db
      .select({ id: warehouseLocations.id, code: warehouseLocations.code, name: warehouseLocations.name, isActive: warehouseLocations.isActive })
      .from(warehouseLocations)
      .where(isNull(warehouseLocations.deletedAt))
      // Порядок — как у сервера (`listWarehouseLocations`): по sort_order, затем по имени.
      // Складам порядок ЗАДАН вручную, и пересортировка по алфавиту его бы сломала.
      .orderBy(asc(warehouseLocations.sortOrder), asc(warehouseLocations.name)),
    localNomenclatureGroupOptions(db),
    localUnitOptions(db),
    localWriteoffReasonOptions(db),
    localCounterpartyOptions(db),
    localMasterdataOptions(db, 'employee'),
    localEngineBrandOptions(db),
    localContractOptions(db),
    localMasterdataOptions(db, 'nomenclature_item_type'),
    localMasterdataOptions(db, 'nomenclature_property'),
    localMasterdataOptions(db, 'nomenclature_template'),
  ]);

  // Склад в складском контуре адресуется КОДОМ (`warehouse_id` регистров хранит код),
  // поэтому `id` опции — код, как и на сервере. Порядок берём из таблицы, а не по
  // алфавиту: сверка с сервером на стенде поймала расхождение именно здесь.
  const warehouses = warehouseRows
    .filter((row) => Boolean(row.isActive))
    .map((row) => ({ id: String(row.code), label: String(row.name ?? row.code), code: String(row.code) }));

  return {
    warehouses,
    nomenclatureGroups,
    units,
    writeoffReasons,
    counterparties,
    employees,
    engineBrands,
    contracts,
    nomenclatureItemTypes,
    nomenclatureProperties,
    nomenclatureTemplates,
  };
}

export async function warehouseLookupsGet(db: BetterSQLite3Database, apiBaseUrl: string) {
  try {
    const lookups = await localWarehouseLookups(db);
    // Пустая реплика бывает ровно один раз — у свежей установки до первого полного pull'а.
    // Тогда честнее сходить на сервер, чем показать оператору пустые селекты.
    const empty = Object.values(lookups).every((list) => !list || list.length === 0);
    if (!empty) return { ok: true as const, lookups };
  } catch {
    // Реплика не ответила (БД пересобирается, схема отстала) — спрашиваем сервер.
  }
  const path = '/warehouse/lookups';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; lookups: WarehouseLookups };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureItemTypesList(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/nomenclature/item-types';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureItemTypeUpsert(db: BetterSQLite3Database, apiBaseUrl: string, args: Record<string, unknown>) {
  const path = '/warehouse/nomenclature/item-types';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String((r.json as any).id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureItemTypeDelete(db: BetterSQLite3Database, apiBaseUrl: string, id: string) {
  const path = `/warehouse/nomenclature/item-types/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return { ok: true as const, id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePropertiesList(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/nomenclature/properties';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePropertyUpsert(db: BetterSQLite3Database, apiBaseUrl: string, args: Record<string, unknown>) {
  const path = '/warehouse/nomenclature/properties';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String((r.json as any).id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePropertyDelete(db: BetterSQLite3Database, apiBaseUrl: string, id: string) {
  const path = `/warehouse/nomenclature/properties/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return { ok: true as const, id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureTemplatesList(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/nomenclature/templates';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureTemplateUpsert(db: BetterSQLite3Database, apiBaseUrl: string, args: Record<string, unknown>) {
  const path = '/warehouse/nomenclature/templates';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String((r.json as any).id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureTemplateDelete(db: BetterSQLite3Database, apiBaseUrl: string, id: string) {
  const path = `/warehouse/nomenclature/templates/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    return { ok: true as const, id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureUpsert(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
) {
  const path = '/warehouse/nomenclature';
  // id есть → сервер делает идемпотентный upsert по id: безопасно ретраить и таймауты,
  // и гейтвейные 502/503/504. Без id это СОЗДАНИЕ — слепой ретрай по таймауту может
  // задвоить позицию (у пустых артикулов нет unique-стража), поэтому ровно 1 попытка;
  // восстановление после обрыва делает вызывающий (импорт 1С ищет позицию по артикулу).
  const httpOpts = args.id
    ? { attempts: 3, retryOnStatuses: [502, 503, 504] }
    : { attempts: 1 };
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    }, httpOpts);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclatureDelete(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/nomenclature/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePartSpecsList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { templateId?: string; engineBrandId?: string },
) {
  const qs = new URLSearchParams();
  if (args?.templateId) qs.set('templateId', String(args.templateId));
  if (args?.engineBrandId) qs.set('engineBrandId', String(args.engineBrandId));
  const query = qs.toString();
  const path = `/warehouse/part-specs${query ? `?${query}` : ''}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      rows: Array<{ id: string; name: string; isActive: boolean; templateName: string | null; metadata: PartMetadata } & PartSpec>;
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePartSpecGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  nomenclatureId: string,
) {
  const path = `/warehouse/nomenclature/${encodeURIComponent(nomenclatureId)}/part-spec`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      spec: PartSpec | null;
      metadata: PartMetadata | null;
      name: string | null;
      isActive: boolean | null;
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDirectoryPartCreate(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { name: string; code?: string | null },
) {
  const path = '/warehouse/directory-parts';
  // Попытка ровно одна (промт КАРМАНА #494): это СОЗДАНИЕ, а слепой ретрай POST по
  // таймауту — риск дубля детали. Раньше здесь действовало поведение по умолчанию
  // (3 попытки × 30 с), тогда как запись номенклатуры рядом уже шла с одной попыткой.
  // Проверка на повтор остаётся на сервере (гейт дублей детали).
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: String(args?.name ?? ''), ...(args?.code !== undefined ? { code: args.code } : {}) }),
    }, { attempts: 1 });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; part: { id: string } };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function engineDedupeAnalyze(db: BetterSQLite3Database, apiBaseUrl: string, mode?: 'exact' | 'similar') {
  const path = mode === 'similar' ? '/engines/dedupe?mode=similar' : '/engines/dedupe?mode=exact';
  try {
    const r = await httpAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      mode: 'exact' | 'similar';
      totalEngines: number;
      groups: Array<{
        kind: 'exact' | 'similar';
        engines: Array<{
          id: string;
          engineNumber: string;
          engineBrand: string;
          arrivalDate: string;
          createdAt: number;
          opsCount: number;
        }>;
        diffFields: Array<'марка' | 'заказчик' | 'дата прихода' | 'номер'>;
        numberDistance?: number;
      }>;
      totalGroups: number;
      truncated: boolean;
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function engineDedupeMerge(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { survivorId: string; loserIds: string[] },
) {
  const path = '/engines/dedupe/merge';
  try {
    // Non-idempotent destructive merge — generous timeout, NO auto-retry (a retried POST
    // would re-run against partially-merged state).
    const r = await httpAuthed(
      db,
      apiBaseUrl,
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ survivorId: String(args.survivorId), loserIds: (args.loserIds ?? []).map(String) }),
      },
      { timeoutMs: 60_000, attempts: 1 },
    );
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      report: { survivorId: string; merged: Array<{ loserId: string; opsRepointed: number; attrsFilled: number }> };
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehousePartsDedupeAnalyze(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/parts-dedupe';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      totalParts: number;
      groups: Array<{
        kind: 'exact' | 'code-collision' | 'fuzzy';
        parts: Array<{
          id: string;
          name: string;
          code: string | null;
          isActive: boolean;
          createdAt: number;
          usage: {
            stockBalances: number;
            stockMovements: number;
            bomLines: number;
            docLines: number;
            brandLinks: number;
            hasNomenclature: boolean;
          };
        }>;
      }>;
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehousePartsDedupeMerge(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { survivorId: string; mergedIds: string[] },
) {
  const path = '/warehouse/parts-dedupe/merge';
  try {
    // Merge is a non-idempotent server mutation that can take a while (repoints stock,
    // movements, BOM, docs, acts). Give it a generous timeout and DISABLE auto-retry —
    // a retried POST would re-run on partially-merged state and surface a spurious error.
    const r = await warehouseAuthed(
      db,
      apiBaseUrl,
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ survivorId: String(args.survivorId), mergedIds: (args.mergedIds ?? []).map(String) }),
      },
      { timeoutMs: 60_000, attempts: 1 },
    );
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      report: {
        survivorId: string;
        merged: Array<{
          loserId: string;
          repointed: { stockBalances: number; stockMovements: number; bomLines: number; docLines: number; operations: number };
          bomLinesDropped: number;
          brandLinksAdded: number;
        }>;
        fills: string[];
        conflicts: string[];
      };
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function maintenanceEmptyCardsAnalyze(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/maintenance/empty-cards';
  try {
    const r = await httpAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as {
      ok: true;
      total: number;
      groups: Array<{
        kind: 'engine' | 'contract' | 'employee' | 'work_order' | 'supply_request';
        label: string;
        rows: Array<{ id: string; kind: string; label: string; createdAt: number }>;
      }>;
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function maintenanceEmptyCardsDelete(db: BetterSQLite3Database, apiBaseUrl: string, args: { ids: string[] }) {
  const path = '/maintenance/empty-cards/delete';
  try {
    // Destructive soft-delete — generous timeout, NO auto-retry (a retried POST would re-scan
    // and re-delete already-removed rows, surfacing a spurious mismatch).
    const r = await httpAuthed(
      db,
      apiBaseUrl,
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: (args.ids ?? []).map(String) }),
      },
      { timeoutMs: 60_000, attempts: 1 },
    );
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; deleted: number; skipped: Array<{ id: string; reason: string }> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseNomenclaturePartSpecUpdate(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  nomenclatureId: string,
  spec: Record<string, unknown>,
  metadata?: PartMetadata,
) {
  const path = `/warehouse/nomenclature/${encodeURIComponent(nomenclatureId)}/part-spec`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // Phase 3 Stage E: metadata (residual part fields) rides alongside the spec columns;
      // backend route schema expects it as a sibling of code/templateId in the body.
      body: JSON.stringify({ ...spec, ...(metadata !== undefined ? { metadata } : {}) }),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; spec: PartSpec; metadata: PartMetadata | null };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseEngineInstancesList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { nomenclatureId?: string; contractId?: string; warehouseId?: string; status?: string; search?: string; limit?: number; offset?: number },
) {
  try {
    const qp = new URLSearchParams();
    if (args?.nomenclatureId) qp.set('nomenclatureId', args.nomenclatureId);
    if (args?.contractId) qp.set('contractId', args.contractId);
    if (args?.warehouseId) qp.set('warehouseId', args.warehouseId);
    if (args?.status) qp.set('status', args.status);
    if (args?.search) qp.set('search', args.search);
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    if (args?.offset !== undefined) qp.set('offset', String(Math.trunc(args.offset)));
    const path = `/warehouse/engine-instances${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_NO_FALLBACK_HTTP_OPTS);
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>>; hasMore?: boolean };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseEngineInstanceUpsert(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
) {
  const path = '/warehouse/engine-instances';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseEngineInstanceDelete(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/engine-instances/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseContractSectionsGet(
  apiBaseUrl: string,
  contractId: string,
) {
  const path = `/warehouse/contracts/${encodeURIComponent(contractId)}/sections`;
  try {
    const r = await fetch(`${apiBaseUrl}${path}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      return { ok: false as const, error: formatHttpError({ status: r.status, text }, path) };
    }
    const json = (await r.json().catch(() => null)) as { ok?: boolean; error?: string; sections?: string[] } | null;
    if (!json?.ok) return { ok: false as const, error: unreadableResponseError({ status: r.status, json }) };
    return { ok: true as const, sections: Array.isArray(json.sections) ? json.sections : [] };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Приход на склад по контракту — из карточки контракта (промт КАРМАНА #877, п.5–7).
 * Сервер сам заполняет контрагента, дату, склад, режим прихода и основание по контракту.
 */
export async function warehouseContractReceiptCreate(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { contractId: string; nomenclatureId: string; qty: number; docDate?: number; warehouseId?: string },
) {
  const path = `/warehouse/contracts/${encodeURIComponent(args.contractId)}/receipt`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nomenclatureId: args.nomenclatureId,
        qty: args.qty,
        ...(args.docDate !== undefined ? { docDate: args.docDate } : {}),
        ...(args.warehouseId !== undefined ? { warehouseId: args.warehouseId } : {}),
      }),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    const json = r.json as { ok?: boolean; error?: string; id?: string; docNo?: string } | null;
    if (!json?.ok) return { ok: false as const, error: json?.error ?? unreadableResponseError(r) };
    return { ok: true as const, id: String(json.id ?? ''), docNo: String(json.docNo ?? '') };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/** Складские документы по договору — обратный след в карточке контракта (промт КАРМАНА #877, п.10). */
export async function warehouseContractDocumentsList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  contractId: string,
) {
  const path = `/warehouse/contracts/${encodeURIComponent(contractId)}/documents`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    const json = r.json as { ok?: boolean; error?: string; rows?: Array<Record<string, unknown>> } | null;
    if (!json?.ok) return { ok: false as const, error: json?.error ?? unreadableResponseError(r) };
    return { ok: true as const, rows: Array.isArray(json.rows) ? json.rows : [] };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Позиция складской номенклатуры для добавления в контракт (промт КАРМАНА #877, п.6):
 * если детали из справочника деталей в номенклатуре нет, складская карточка заводится на месте.
 */
export async function warehouseContractPositionResolve(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { nomenclatureId?: string; partId?: string },
) {
  const path = '/warehouse/contracts/positions/resolve';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    const json = r.json as
      | { ok?: boolean; error?: string; nomenclatureId?: string; name?: string; code?: string | null; itemType?: string | null }
      | null;
    if (!json?.ok) return { ok: false as const, error: json?.error ?? unreadableResponseError(r) };
    return {
      ok: true as const,
      nomenclatureId: String(json.nomenclatureId ?? ''),
      name: String(json.name ?? ''),
      code: json.code ?? null,
      itemType: json.itemType ?? null,
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseStockList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { warehouseId?: string; nomenclatureId?: string; search?: string; similar?: boolean; lowStockOnly?: boolean; productOnly?: boolean; limit?: number; offset?: number },
) {  try {
    // Дрейн offline-команд перед чтением остаётся (сервер должен увидеть команды до
    // ответа), но с бюджетом: при недоступном сервере полный дрейн (до 15 POST × ретраи)
    // блокировал чтение остатков на минуты. По исчерпании бюджета дрейн продолжается в
    // фоне, а чтение уходит своим путём (remote с коротким таймаутом → локальный фоллбек).
    await Promise.race([
      drainWarehouseCommandOutboxOnce(db, apiBaseUrl).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3_000)),
    ]);
    const qp = new URLSearchParams();
    if (args?.warehouseId) qp.set('warehouseId', args.warehouseId);
    if (args?.nomenclatureId) qp.set('nomenclatureId', args.nomenclatureId);
    if (args?.search) qp.set('search', args.search);
    // Намерение оператора едет в запрос ЯВНО: «строго» — это тоже решение, а не «параметр не прислали».
    // Иначе сервер сам угадывает режим, и его умолчание однажды разойдётся с клиентским.
    qp.set('similar', args?.similar === true ? 'true' : 'false');
    if (args?.lowStockOnly !== undefined) qp.set('lowStockOnly', args.lowStockOnly ? 'true' : 'false');
    // Срез «Продукция на заводе» (Э6.1c) едет в запрос ЯВНО — иначе офлайн-срез разойдётся
    // с серверным (сервер без флага отдаёт все остатки). Шлём только включённый флаг:
    // строка "false" в разборе сервера означала бы «включить».
    if (args?.productOnly === true) qp.set('productOnly', 'true');
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    if (args?.offset !== undefined) qp.set('offset', String(Math.trunc(args.offset)));
    const path = `/warehouse/stock${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_READ_HTTP_OPTS);
    if (!r.ok) {
      const local = await localWarehouseStockList(db, args);
      return { ...local, warning: formatHttpError(r, path) } as const;
    }
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return {
      ...(r.json as { ok: true; rows: Array<Record<string, unknown>>; hasMore?: boolean }),
      meta: await buildOfflineReadMeta(db, 'remote'),
    };
  } catch (e) {
    const local = await localWarehouseStockList(db, args);
    return { ...local, warning: String(e) } as const;
  }
}

export async function warehouseEngineOutputAnalytics(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { metric?: string; bucket?: string; from?: string; to?: string; workshopId?: string },
) {
  const qp = new URLSearchParams();
  if (args?.metric) qp.set('metric', String(args.metric));
  if (args?.bucket) qp.set('bucket', String(args.bucket));
  if (args?.from) qp.set('from', String(args.from));
  if (args?.to) qp.set('to', String(args.to));
  if (args?.workshopId) qp.set('workshopId', String(args.workshopId));
  const path = `/warehouse/analytics/engine-output${qp.toString() ? `?${qp.toString()}` : ''}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, { timeoutMs: 60_000 });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; result: unknown };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDocumentsList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: {
    status?: string;
    docType?: string;
    excludeCancelled?: boolean;
    /** Список статусов для отображения; пустой массив — явно «ничего не показывать». */
    statusIn?: string[];
    fromDate?: number;
    toDate?: number;
    search?: string;
    warehouseId?: string;
    limit?: number;
    offset?: number;
  },
) {
  try {
    await drainWarehouseCommandOutboxOnce(db, apiBaseUrl).catch(() => {});
    const qp = new URLSearchParams();
    if (args?.status) qp.set('status', args.status);
    if (args?.docType) qp.set('docType', args.docType);
    if (args?.excludeCancelled === true) qp.set('excludeCancelled', 'true');
    if (args?.statusIn !== undefined) qp.set('statusIn', args.statusIn.join(','));
    if (args?.fromDate !== undefined) qp.set('fromDate', String(Math.trunc(args.fromDate)));
    if (args?.toDate !== undefined) qp.set('toDate', String(Math.trunc(args.toDate)));
    if (args?.search) qp.set('search', args.search);
    if (args?.warehouseId) qp.set('warehouseId', args.warehouseId);
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    if (args?.offset !== undefined) qp.set('offset', String(Math.trunc(args.offset)));
    const path = `/warehouse/documents${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) {
      const local = await localWarehouseDocumentsList(db, args);
      return { ...local, warning: formatHttpError(r, path) } as const;
    }
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return {
      ...(r.json as { ok: true; rows: Array<Record<string, unknown>>; hasMore?: boolean }),
      meta: await buildOfflineReadMeta(db, 'remote'),
    };
  } catch (e) {
    const local = await localWarehouseDocumentsList(db, args);
    return { ...local, warning: String(e) } as const;
  }
}

export async function warehouseDocumentGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/documents/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) {
      const local = await localWarehouseDocumentGet(db, id);
      if (!local.ok) return { ok: false as const, error: formatHttpError(r, path) };
      return { ...local, warning: formatHttpError(r, path) } as const;
    }
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return {
      ...(r.json as { ok: true; document: { header: Record<string, unknown>; lines: Array<Record<string, unknown>> } }),
      meta: await buildOfflineReadMeta(db, 'remote'),
    };
  } catch (e) {
    const local = await localWarehouseDocumentGet(db, id);
    if (!local.ok) return { ok: false as const, error: String(e) };
    return { ...local, warning: String(e) } as const;
  }
}

export async function warehouseDocumentCreate(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
) {
  const result = await warehouseDocumentCreateRemote(db, apiBaseUrl, args);
  if (result.ok) {
    await drainWarehouseCommandOutboxOnce(db, apiBaseUrl).catch(() => {});
    return { ok: true as const, id: result.id, queued: false };
  }
  const queued = await enqueueWarehouseCommand(db, {
    commandType: 'document_upsert',
    aggregateType: 'warehouse_document',
    aggregateId: args.id == null ? null : String(args.id),
    body: args,
  });
  return {
    ok: true as const,
    id: String(args.id ?? queued.id),
    queued: true,
    clientOperationId: queued.clientOperationId,
    warning: result.error,
  };
}

export async function warehouseDocumentPost(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
  args?: { expectedUpdatedAt?: number },
) {
  const path = `/warehouse/documents/${encodeURIComponent(id)}/post`;
  try {
    const body: Record<string, unknown> = {};
    if (args?.expectedUpdatedAt != null) body.expectedUpdatedAt = Math.trunc(Number(args.expectedUpdatedAt));
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      ...(Object.keys(body).length > 0
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Ремфонд Ф1: занос годных к ремонту деталей двигателя в ремонтный фонд из дефектовки.
 * Требует онлайн-бэкенд (резолв номенклатуры + проводка прихода) — в офлайне просто
 * вернёт ошибку (оператор повторит online); очередь outbox тут не нужна.
 */
// Ф3 forecast-remfond-aware: read-only превью дельты заноса дефектовки в ремфонд.
export async function warehouseRepairFundIntakePreview(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> },
) {
  const path = '/warehouse/repair-fund/intake-preview';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseRepairFundIntake(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> },
) {
  const path = '/warehouse/repair-fund/intake-from-engine';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

// Ф6 (G6): превью дельты списания утиля дефектовки в scrap-локацию.
export async function warehouseScrapIntakePreview(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> },
) {
  const path = '/warehouse/scrap/intake-preview';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

// Ф6 (G6): списание утиля дефектовки в scrap-локацию (только онлайн, как ремфонд-занос).
export async function warehouseScrapIntake(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> },
) {
  const path = '/warehouse/scrap/intake-from-engine';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Промт КАРМАНА #483: обратное складское движение «утиль → ремонтный фонд».
 *
 * Серверная часть движения сделана в нитке #380 (`POST /warehouse/scrap/return-to-repair-fund`,
 * право `ErpDocumentsPost`) — эта дверь открывает её оператору из окна клиента.
 *
 * Клиент на этой двери НЕ тишина: ответ сервера уходит оператору как есть — с причинами
 * отказа словами («В локации «утиль» не хватает деталей: …») и с числами частичного
 * исполнения (`posted`, `movedQty`, `skippedNoNom`). Ошибка HTTP/transport отдаётся
 * словами через `formatHttpError`/`unreadableResponseError`, а не как «неизвестно».
 */
export async function warehouseScrapReturnToRepairFund(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> },
) {
  const path = '/warehouse/scrap/return-to-repair-fund';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Промт КАРМАНА #483: read-only замер расхождений «фонд ↔ утиль» по номенклатуре.
 *
 * Ничего не гасит и не правит — только честный список (контракт 2 в
 * `docs/pending/util-to-repair-fund-klientskaya-dver.md`). Право на сервере —
 * `ErpDocumentsView`: замер ничего не меняет.
 */
export async function warehouseScrapFundDiscrepancies(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
) {
  const path = '/warehouse/scrap/fund-discrepancies';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Ремфонд Ф3: захват номерных экземпляров деталей двигателя (личные набитые номера).
 * Требует онлайн-бэкенд (резолв номенклатуры + идемпотентный upsert) — в офлайне
 * вернёт ошибку. Ответ содержит актуальный список экземпляров двигателя для мгновенного
 * обновления вида (без ожидания синка).
 */
export async function warehouseRepairFundCaptureInstances(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: {
    engineId: string;
    instances: Array<{ partId: string; partLabel: string; stampedNumber: string; classification: string }>;
  },
) {
  const path = '/warehouse/repair-fund/instances/capture-from-engine';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Ремфонд Ф3.1: ручная отметка экземпляра «отремонтирована» (in_fund↔repaired) с карточки
 * двигателя. Требует онлайн-бэкенд. Ответ содержит актуальный список экземпляров двигателя
 * для мгновенного обновления вида (без ожидания синка).
 */
export async function warehouseRepairFundSetInstanceRepaired(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { operationId: string; repaired: boolean },
) {
  const path = `/warehouse/repair-fund/instances/${encodeURIComponent(args.operationId)}/repaired`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repaired: args.repaired }),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDocumentPlan(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/documents/${encodeURIComponent(id)}/plan`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDocumentCancel(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
  args?: { expectedUpdatedAt?: number },
) {
  const result = await warehouseDocumentCancelRemote(db, apiBaseUrl, id, args);
  if (result.ok) {
    await drainWarehouseCommandOutboxOnce(db, apiBaseUrl).catch(() => {});
    return { ok: true as const, id: result.id, status: result.status, queued: false };
  }
  const queued = await enqueueWarehouseCommand(db, {
    commandType: 'document_cancel',
    aggregateType: 'warehouse_document',
    aggregateId: id,
    body: { documentId: id, ...(args?.expectedUpdatedAt != null ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}) },
  });
  return {
    ok: true as const,
    id,
    status: 'cancel_queued',
    queued: true,
    clientOperationId: queued.clientOperationId,
    warning: result.error,
  };
}

// Ф4 (G5): сторно — только онлайн, без offline-очереди: отложенное авто-сторно могло бы
// сработать сильно позже и по уже изменившимся остаткам; операция осознанная и редкая.
export async function warehouseDocumentReverse(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
  args?: { expectedUpdatedAt?: number },
): Promise<{ ok: true; id: string; docNo: string } | { ok: false; error: string }> {
  const path = `/warehouse/documents/${encodeURIComponent(id)}/reverse`;
  try {
    const body: Record<string, unknown> = {};
    if (args?.expectedUpdatedAt != null) body.expectedUpdatedAt = Math.trunc(Number(args.expectedUpdatedAt));
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      ...(Object.keys(body).length > 0
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!r.ok) return { ok: false, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false, error: unreadableResponseError(r) };
    return { ok: true, id: String(r.json.id ?? ''), docNo: String(r.json.docNo ?? '') };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function warehouseForecastIncomingGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { from: number; to: number; warehouseId?: string },
) {
  try {
    const qp = new URLSearchParams();
    qp.set('from', String(Math.trunc(args.from)));
    qp.set('to', String(Math.trunc(args.to)));
    if (args.warehouseId) qp.set('warehouseId', String(args.warehouseId));
    const path = `/warehouse/forecast/incoming?${qp.toString()}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { engineBrandId?: string; engineNomenclatureId?: string; status?: string },
) {
  try {
    const qp = new URLSearchParams();
    if (args?.engineBrandId) qp.set('engineBrandId', args.engineBrandId);
    if (args?.engineNomenclatureId) qp.set('engineNomenclatureId', args.engineNomenclatureId);
    if (args?.status) qp.set('status', args.status);
    const path = `/warehouse/assembly-bom${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDefectConduct(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: import('@matricarmz/shared').DefectConductRequest,
) {
  const path = '/warehouse/defects/conduct';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDefectVersions(db: BetterSQLite3Database, apiBaseUrl: string, engineId: string) {
  const path = `/warehouse/defects/${encodeURIComponent(engineId)}/versions`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDefectHistory(db: BetterSQLite3Database, apiBaseUrl: string, engineId: string) {
  const path = `/warehouse/defects/${encodeURIComponent(engineId)}/history`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDefectAvailableInstances(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  nomenclatureIds: string[],
) {
  const qp = new URLSearchParams({ nomenclatureIds: nomenclatureIds.join(',') });
  const path = `/warehouse/defects/instances/available?${qp.toString()}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseDefectIssuedInstances(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  engineId: string,
) {
  const path = `/warehouse/defects/${encodeURIComponent(engineId)}/issued-instances`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, ...(r.json as Record<string, unknown>) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseRepairNormList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { engineBrandId?: string; status?: string },
) {
  try {
    const qp = new URLSearchParams();
    if (args?.engineBrandId) qp.set('engineBrandId', args.engineBrandId);
    if (args?.status) qp.set('status', args.status);
    const path = `/warehouse/repair-norms${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json;
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseRepairNormGet(db: BetterSQLite3Database, apiBaseUrl: string, id: string) {
  const path = `/warehouse/repair-norms/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json;
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseRepairNormUpsert(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
) {
  const path = '/warehouse/repair-norms';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyPlanResolve(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineId: string; bomId?: string },
) {
  try {
    const qp = new URLSearchParams({ engineId: args.engineId });
    if (args.bomId) qp.set('bomId', args.bomId);
    const path = `/warehouse/assembly-plan?${qp.toString()}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (r.json && typeof r.json === 'object') return r.json;
    return { ok: false as const, code: 'bom_missing' as const, error: formatHttpError(r, path) };
  } catch (e) {
    return { ok: false as const, code: 'bom_missing' as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomSchemaGet(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/assembly-bom/schema';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; schema: Record<string, unknown>; updatedAt: number };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomSchemaSet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { schema: unknown; renames?: Array<{ fromTypeId: string; toTypeId: string }> },
) {
  const path = '/warehouse/assembly-bom/schema';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schema: args.schema,
        ...(args.renames && args.renames.length > 0 ? { renames: args.renames } : {}),
      }),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; schema: Record<string, unknown>; updatedAt: number; renamedLineCount?: number };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomSchemaUsageGet(db: BetterSQLite3Database, apiBaseUrl: string) {
  const path = '/warehouse/assembly-bom/schema/usage';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; bom: Record<string, unknown> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomUpsert(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: Record<string, unknown>,
) {
  const path = '/warehouse/assembly-bom';
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomDelete(db: BetterSQLite3Database, apiBaseUrl: string, id: string) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(id)}`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'DELETE' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomActivateDefault(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(id)}/activate-default`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomArchive(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(id)}/archive`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'POST' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return { ok: true as const, id: String(r.json.id ?? id) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomHistory(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  engineBrandId: string,
) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(engineBrandId)}/history`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseAssemblyBomPrint(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  id: string,
) {
  const path = `/warehouse/assembly-bom/${encodeURIComponent(id)}/print`;
  try {
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; payload: Record<string, unknown> };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseForecastBomGet(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { engineBrandId: string; targetEnginesPerDay?: number; horizonDays?: number; warehouseIds?: string[] },
) {
  try {
    const qp = new URLSearchParams();
    qp.set('engineBrandId', args.engineBrandId);
    if (args.targetEnginesPerDay !== undefined) qp.set('targetEnginesPerDay', String(Math.trunc(args.targetEnginesPerDay)));
    if (args.horizonDays !== undefined) qp.set('horizonDays', String(Math.trunc(args.horizonDays)));
    if (args.warehouseIds && args.warehouseIds.length > 0) qp.set('warehouseIds', args.warehouseIds.join(','));
    const path = `/warehouse/forecast/bom?${qp.toString()}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' });
    if (!r.ok) return { ok: false as const, error: formatHttpError(r, path) };
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return r.json as { ok: true; rows: Array<Record<string, unknown>>; warnings?: string[] };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function warehouseMovementsList(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { nomenclatureId?: string; warehouseId?: string; documentHeaderId?: string; fromDate?: number; toDate?: number; limit?: number },
) {
  try {
    const qp = new URLSearchParams();
    if (args?.nomenclatureId) qp.set('nomenclatureId', args.nomenclatureId);
    if (args?.warehouseId) qp.set('warehouseId', args.warehouseId);
    if (args?.documentHeaderId) qp.set('documentHeaderId', args.documentHeaderId);
    if (args?.fromDate !== undefined) qp.set('fromDate', String(Math.trunc(args.fromDate)));
    if (args?.toDate !== undefined) qp.set('toDate', String(Math.trunc(args.toDate)));
    if (args?.limit !== undefined) qp.set('limit', String(Math.trunc(args.limit)));
    const path = `/warehouse/movements${qp.toString() ? `?${qp.toString()}` : ''}`;
    const r = await warehouseAuthed(db, apiBaseUrl, path, { method: 'GET' }, INTERACTIVE_READ_HTTP_OPTS);
    if (!r.ok) {
      const local = await localWarehouseMovementsList(db, args);
      return { ...local, warning: formatHttpError(r, path) } as const;
    }
    if (!r.json?.ok) return { ok: false as const, error: unreadableResponseError(r) };
    return {
      ...(r.json as { ok: true; rows: Array<Record<string, unknown>> }),
      meta: await buildOfflineReadMeta(db, 'remote'),
    };
  } catch (e) {
    const local = await localWarehouseMovementsList(db, args);
    return { ...local, warning: String(e) } as const;
  }
}

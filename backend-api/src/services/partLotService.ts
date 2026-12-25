/**
 * Партии деталей по позиции договора (решение владельца 25.12.2026).
 *
 * Партия = позиция договора: «люлька 1 — 24 шт» — одна карточка. Приходы копятся в
 * ней, а готовность ведётся количеством по этапам журналом `erp_part_lot_movements`.
 * Карточка на каждую деталь не заводится — единицы взаимозаменяемы и без номера.
 *
 * Таблицы серверные: клиент читает и меняет их через REST/IPC (как строки сборки).
 * Баланс считается из движений чистым правилом `computePartLotBalance`.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  buildPartLotReportFromLots,
  computePartLotBalance,
  isPartLotInPlantState,
  isPartLotState,
  partLotStateLabel,
  planPartLotMove,
  planPartLotReceipt,
  type PartLotBalance,
  type PartLotContractPosition,
  type PartLotMovementRecord,
  type PartLotRecord,
  type PartLotReportRow,
  type PartLotState,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import {
  directoryParts,
  erpContracts,
  erpNomenclature,
  erpPartLotMovements,
  erpPartLots,
} from '../database/schema.js';

type Actor = { id: string; username: string; role?: string };
type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };
type Result<T> = Ok<T> | Err;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function nowMs(): number {
  return Date.now();
}

function errorText(error: unknown): string {
  const msg = String(error instanceof Error ? error.message : error);
  if (msg.includes('erp_part_lots_contract_nomenclature_uq')) return 'Партия по этой позиции договора уже есть';
  if (msg.includes('erp_part_lots_lot_no_uq')) return 'Номер партии уже занят — повторите';
  return msg.replace(/^Error:\s*/, '');
}

function cleanText(value: unknown): string | null {
  const text = String(value ?? '').trim();
  return text || null;
}

function normalizeQty(value: unknown): number {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

/** Номер партии из последовательности: nextval не транзакционен, «сгоревший» номер не страшен. */
async function allocateLotNo(tx: Tx): Promise<string> {
  const result = await tx.execute(sql`select nextval('erp_part_lot_no_seq') as seq`);
  const rows = ((result as unknown as { rows?: Array<{ seq: unknown }> }).rows ?? []);
  const seq = Number(rows[0]?.seq ?? 0);
  if (!Number.isFinite(seq) || seq <= 0) throw new Error('erp_part_lot_no_seq: номер не выдан');
  return 'П-' + String(seq).padStart(6, '0');
}

/**
 * План по позиции договора: сумма строк `parts` с этой номенклатурой (по всем разделам).
 * В договоре `partId` — id детали; номенклатура может быть зеркалом по id-тождеству
 * либо через мост `directory_ref_id` (легаси-конвенция), поэтому сверяем оба.
 */
async function plannedQtyFromContract(
  contractId: string,
  nomenclature: { id: string; directoryRefId?: string | null },
): Promise<number | null> {
  const nomenclatureId = String(nomenclature.id);
  const directoryRefId = nomenclature.directoryRefId ? String(nomenclature.directoryRefId) : null;
  const rows = await db
    .select({ sectionsJson: erpContracts.sectionsJson })
    .from(erpContracts)
    .where(and(eq(erpContracts.id, contractId as any), isNull(erpContracts.deletedAt)))
    .limit(1);
  const raw = rows[0]?.sectionsJson;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(String(raw)) as { primary?: { parts?: Array<{ partId?: string; qty?: number }> }; addons?: Array<{ parts?: Array<{ partId?: string; qty?: number }> }> };
    const sections = [parsed.primary, ...(Array.isArray(parsed.addons) ? parsed.addons : [])];
    let total = 0;
    let matched = false;
    for (const section of sections) {
      for (const part of section?.parts ?? []) {
        const partId = String(part?.partId ?? '');
        if (partId !== nomenclatureId && (!directoryRefId || partId !== directoryRefId)) continue;
        total += Math.max(0, normalizeQty(part?.qty));
        matched = true;
      }
    }
    return matched ? total : null;
  } catch {
    return null;
  }
}

type LotRow = typeof erpPartLots.$inferSelect;
type MovementRow = typeof erpPartLotMovements.$inferSelect;

function mapMovement(row: MovementRow): PartLotMovementRecord {
  return {
    id: String(row.id),
    lotId: String(row.lotId),
    movementType: String(row.movementType),
    qty: Number(row.qty),
    fromState: row.fromState && isPartLotState(row.fromState) ? (row.fromState as PartLotState) : null,
    toState: (isPartLotState(row.toState) ? row.toState : 'incoming') as PartLotState,
    occurredAt: Number(row.occurredAt),
    documentRef: row.documentRef ?? null,
    sourceDocumentId: row.sourceDocumentId ? String(row.sourceDocumentId) : null,
    note: row.note ?? null,
    createdBy: row.createdBy ?? null,
    createdAt: Number(row.createdAt),
  };
}

function mapLot(
  row: LotRow,
  args: {
    balance: PartLotBalance;
    nomenclatureName?: string | null;
    nomenclatureCode?: string | null;
    contractLabel?: string | null;
  },
): PartLotRecord {
  return {
    id: String(row.id),
    lotNo: String(row.lotNo),
    contractId: row.contractId ? String(row.contractId) : null,
    contractSection: row.contractSection ?? null,
    contractLabel: args.contractLabel ?? null,
    nomenclatureId: String(row.nomenclatureId),
    nomenclatureName: args.nomenclatureName ?? null,
    nomenclatureCode: args.nomenclatureCode ?? null,
    plannedQty: Number(row.plannedQty ?? 0),
    note: row.note ?? null,
    createdBy: row.createdBy ?? null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    balance: args.balance,
  };
}

async function enrichLots(rows: LotRow[]): Promise<PartLotRecord[]> {
  if (rows.length === 0) return [];
  const lotIds = rows.map((r) => String(r.id));
  const nomenclatureIds = [...new Set(rows.map((r) => String(r.nomenclatureId)))];
  const contractIds = [...new Set(rows.map((r) => r.contractId).filter((v): v is string => Boolean(v)).map(String))];

  const movements = await db
    .select()
    .from(erpPartLotMovements)
    .where(and(inArray(erpPartLotMovements.lotId, lotIds as any), isNull(erpPartLotMovements.deletedAt)));
  const byLot = new Map<string, MovementRow[]>();
  for (const m of movements) {
    const key = String(m.lotId);
    const list = byLot.get(key) ?? [];
    list.push(m);
    byLot.set(key, list);
  }

  const noms = nomenclatureIds.length
    ? await db
        .select({ id: erpNomenclature.id, name: erpNomenclature.name, code: erpNomenclature.code })
        .from(erpNomenclature)
        .where(inArray(erpNomenclature.id, nomenclatureIds as any))
    : [];
  const nomById = new Map(noms.map((n) => [String(n.id), n]));

  const contracts = contractIds.length
    ? await db
        .select({
          id: erpContracts.id,
          number: erpContracts.number,
          internalNumber: erpContracts.internalNumber,
          gozName: erpContracts.gozName,
        })
        .from(erpContracts)
        .where(inArray(erpContracts.id, contractIds as any))
    : [];
  const contractById = new Map(contracts.map((c) => [String(c.id), c]));

  return rows.map((row) => {
    const nom = nomById.get(String(row.nomenclatureId));
    const contract = row.contractId ? contractById.get(String(row.contractId)) : null;
    const balance = computePartLotBalance((byLot.get(String(row.id)) ?? []).map((m) => ({
      qty: Number(m.qty),
      fromState: m.fromState,
      toState: m.toState,
    })));
    return mapLot(row, {
      balance,
      nomenclatureName: nom?.name ?? null,
      nomenclatureCode: nom?.code ?? null,
      contractLabel: contract
        ? String(contract.internalNumber || contract.number || contract.gozName || contract.id)
        : null,
    });
  });
}

async function loadLotRecord(id: string): Promise<PartLotRecord | null> {
  const rows = await db
    .select()
    .from(erpPartLots)
    .where(and(eq(erpPartLots.id, id as any), isNull(erpPartLots.deletedAt)))
    .limit(1);
  if (!rows[0]) return null;
  const enriched = await enrichLots(rows);
  return enriched[0] ?? null;
}

/** Список партий с балансом по этапам. Поиск — по номеру, детали и договору. */
export async function listPartLots(args?: {
  contractId?: string | null;
  search?: string | null;
}): Promise<Result<{ rows: PartLotRecord[] }>> {
  try {
    const contractId = cleanText(args?.contractId);
    const rows = await db
      .select()
      .from(erpPartLots)
      .where(contractId ? and(isNull(erpPartLots.deletedAt), eq(erpPartLots.contractId, contractId as any)) : isNull(erpPartLots.deletedAt))
      .orderBy(desc(erpPartLots.createdAt), desc(erpPartLots.lotNo));
    let enriched = await enrichLots(rows);
    const needle = String(args?.search ?? '').trim().toLowerCase();
    if (needle) {
      enriched = enriched.filter((lot) =>
        [lot.lotNo, lot.nomenclatureName ?? '', lot.nomenclatureCode ?? '', lot.contractLabel ?? '']
          .join(' ')
          .toLowerCase()
          .includes(needle),
      );
    }
    return { ok: true, rows: enriched };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/** Карточка партии: шапка + журнал движений (старые сверху). */
export async function getPartLot(id: string): Promise<Result<{ lot: PartLotRecord; movements: PartLotMovementRecord[] }>> {
  try {
    const lotId = cleanText(id);
    if (!lotId) return { ok: false, error: 'Не указана партия' };
    const lot = await loadLotRecord(lotId);
    if (!lot) return { ok: false, error: 'Партия не найдена' };
    const movements = await db
      .select()
      .from(erpPartLotMovements)
      .where(and(eq(erpPartLotMovements.lotId, lotId as any), isNull(erpPartLotMovements.deletedAt)))
      .orderBy(asc(erpPartLotMovements.occurredAt), asc(erpPartLotMovements.createdAt));
    return { ok: true, lot, movements: movements.map(mapMovement) };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Приход партии. Если указана партия — добавляем приход в неё. Если указан договор —
 * находим живую партию этой позиции (или заводим). Без договора берём/заводим партию
 * по номенклатуре (`createNew` — завести ещё одну, отдельную).
 */
export async function receivePartLot(args: {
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
  actor: Actor;
}): Promise<Result<{ lot: PartLotRecord; created: boolean }>> {
  const qty = normalizeQty(args.qty);
  const receiptCheck = planPartLotReceipt(qty);
  if (!receiptCheck.ok) return receiptCheck;
  const nomenclatureId = cleanText(args.nomenclatureId);
  if (!nomenclatureId) return { ok: false, error: 'Не выбрана деталь' };

  try {
    const nomRows = await db
      .select({ id: erpNomenclature.id, directoryRefId: erpNomenclature.directoryRefId })
      .from(erpNomenclature)
      .where(and(eq(erpNomenclature.id, nomenclatureId as any), isNull(erpNomenclature.deletedAt)))
      .limit(1);
    if (!nomRows[0]) return { ok: false, error: 'Позиция номенклатуры не найдена' };
    const nomenclature = {
      id: String(nomRows[0].id),
      directoryRefId: nomRows[0].directoryRefId ?? null,
    };

    const contractId = cleanText(args.contractId);
    const section = cleanText(args.contractSection);
    if (contractId) {
      const cRows = await db
        .select({ id: erpContracts.id })
        .from(erpContracts)
        .where(and(eq(erpContracts.id, contractId as any), isNull(erpContracts.deletedAt)))
        .limit(1);
      if (!cRows[0]) return { ok: false, error: 'Договор не найден' };
    }

    const ts = nowMs();
    const occurredAt = Number.isFinite(Number(args.occurredAt)) && Number(args.occurredAt) > 0 ? Number(args.occurredAt) : ts;

    const outcome = await db.transaction(async (tx) => {
      let lot: LotRow | undefined;
      let created = false;

      const lotId = cleanText(args.lotId);
      if (lotId) {
        const found = await tx
          .select()
          .from(erpPartLots)
          .where(and(eq(erpPartLots.id, lotId as any), isNull(erpPartLots.deletedAt)))
          .limit(1)
          .for('update');
        lot = found[0];
        if (!lot) throw new Error('Партия не найдена');
      } else if (contractId) {
        const found = await tx
          .select()
          .from(erpPartLots)
          .where(
            and(
              isNull(erpPartLots.deletedAt),
              eq(erpPartLots.contractId, contractId as any),
              eq(erpPartLots.nomenclatureId, nomenclatureId as any),
            ),
          )
          .limit(1)
          .for('update');
        lot = found[0];
      } else if (!args.createNew) {
        const found = await tx
          .select()
          .from(erpPartLots)
          .where(
            and(
              isNull(erpPartLots.deletedAt),
              isNull(erpPartLots.contractId),
              eq(erpPartLots.nomenclatureId, nomenclatureId as any),
            ),
          )
          .orderBy(asc(erpPartLots.createdAt))
          .limit(1)
          .for('update');
        lot = found[0];
      }

      if (!lot) {
        const planned =
          normalizeQty(args.plannedQty) > 0
            ? normalizeQty(args.plannedQty)
            : contractId
              ? (await plannedQtyFromContract(contractId, nomenclature)) ?? 0
              : 0;
        const lotNo = await allocateLotNo(tx);
        const id = randomUUID();
        const inserted = await tx
          .insert(erpPartLots)
          .values({
            id,
            lotNo,
            contractId: contractId ?? null,
            contractSection: section,
            nomenclatureId,
            plannedQty: planned,
            note: cleanText(args.note),
            createdBy: args.actor.username || 'system',
            createdAt: ts,
            updatedAt: ts,
            deletedAt: null,
          })
          .returning();
        lot = inserted[0];
        created = true;
      }

      if (!lot) throw new Error('Не удалось завести партию');

      await tx.insert(erpPartLotMovements).values({
        id: randomUUID(),
        lotId: String(lot.id),
        movementType: 'receipt',
        qty,
        fromState: null,
        toState: 'incoming',
        occurredAt,
        documentRef: cleanText(args.documentRef),
        note: cleanText(args.note),
        createdBy: args.actor.username || 'system',
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      });
      await tx
        .update(erpPartLots)
        .set({ updatedAt: ts })
        .where(eq(erpPartLots.id, String(lot.id) as any));
      return { lotId: String(lot.id), created };
    });

    const lot = await loadLotRecord(outcome.lotId);
    if (!lot) return { ok: false, error: 'Партия не найдена после прихода' };
    return { ok: true, lot, created: outcome.created };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Приход по складскому документу с договором (этап 2): каждая строка прихода
 * ложится в партию своей позиции договора (или заводит её). Строки одного
 * документа с одной номенклатурой агрегируются; повторный вызов идемпотентен —
 * одна живая строка движения на (документ, партия) держит уникальный индекс.
 */
export async function applyPartLotReceiptsFromDocument(args: {
  sourceDocumentId: string;
  documentRef?: string | null;
  occurredAt?: number | null;
  contractId?: string | null;
  lines: Array<{ nomenclatureId: string; qty: number }>;
  note?: string | null;
  actor: Actor;
}): Promise<
  Result<{
    lots: number;
    movements: number;
    skipped: number;
    lotByNomenclature: Record<string, { id: string; lotNo: string }>;
  }>
> {
  const contractId = cleanText(args.contractId);
  const sourceDocumentId = cleanText(args.sourceDocumentId);
  if (!contractId) return { ok: true, lots: 0, movements: 0, skipped: 0, lotByNomenclature: {} };
  if (!sourceDocumentId) return { ok: false, error: 'Не указан документ-источник' };

  const qtyByNomenclature = new Map<string, number>();
  for (const line of args.lines ?? []) {
    const nomenclatureId = cleanText(line?.nomenclatureId);
    const qty = normalizeQty(line?.qty);
    if (!nomenclatureId || qty <= 0) continue;
    qtyByNomenclature.set(nomenclatureId, (qtyByNomenclature.get(nomenclatureId) ?? 0) + qty);
  }
  if (qtyByNomenclature.size === 0) return { ok: true, lots: 0, movements: 0, skipped: 0, lotByNomenclature: {} };

  try {
    const contractRows = await db
      .select({ id: erpContracts.id })
      .from(erpContracts)
      .where(and(eq(erpContracts.id, contractId as any), isNull(erpContracts.deletedAt)))
      .limit(1);
    if (!contractRows[0]) return { ok: false, error: 'Договор не найден' };

    const ts = nowMs();
    const occurredAt =
      Number.isFinite(Number(args.occurredAt)) && Number(args.occurredAt) > 0 ? Number(args.occurredAt) : ts;
    const documentRef = cleanText(args.documentRef);

    const outcome = await db.transaction(async (tx) => {
      let lots = 0;
      let movements = 0;
      let skipped = 0;
      const lotByNomenclature: Record<string, { id: string; lotNo: string }> = {};

      for (const [nomenclatureId, qty] of qtyByNomenclature) {
        const nomenclatureRows = await tx
          .select({ id: erpNomenclature.id, directoryRefId: erpNomenclature.directoryRefId })
          .from(erpNomenclature)
          .where(and(eq(erpNomenclature.id, nomenclatureId as any), isNull(erpNomenclature.deletedAt)))
          .limit(1);
        const nomenclature = nomenclatureRows[0];
        if (!nomenclature) throw new Error(`Позиция номенклатуры не найдена: ${nomenclatureId}`);

        const found = await tx
          .select()
          .from(erpPartLots)
          .where(
            and(
              isNull(erpPartLots.deletedAt),
              eq(erpPartLots.contractId, contractId as any),
              eq(erpPartLots.nomenclatureId, nomenclatureId as any),
            ),
          )
          .limit(1)
          .for('update');
        let lot = found[0];
        if (!lot) {
          const planned =
            (await plannedQtyFromContract(contractId, {
              id: String(nomenclature.id),
              directoryRefId: nomenclature.directoryRefId ?? null,
            })) ?? 0;
          const lotNo = await allocateLotNo(tx);
          const inserted = await tx
            .insert(erpPartLots)
            .values({
              id: randomUUID(),
              lotNo,
              contractId,
              contractSection: null,
              nomenclatureId,
              plannedQty: planned,
              note: cleanText(args.note),
              createdBy: args.actor.username || 'system',
              createdAt: ts,
              updatedAt: ts,
              deletedAt: null,
            })
            .returning();
          lot = inserted[0];
          lots += 1;
        }
        if (!lot) throw new Error('Не удалось завести партию');
        lotByNomenclature[nomenclatureId] = { id: String(lot.id), lotNo: String(lot.lotNo) };

        const existing = await tx
          .select({ id: erpPartLotMovements.id })
          .from(erpPartLotMovements)
          .where(
            and(
              isNull(erpPartLotMovements.deletedAt),
              eq(erpPartLotMovements.sourceDocumentId, sourceDocumentId as any),
              eq(erpPartLotMovements.lotId, String(lot.id) as any),
            ),
          )
          .limit(1);
        if (existing[0]) {
          skipped += 1;
          continue;
        }

        await tx.insert(erpPartLotMovements).values({
          id: randomUUID(),
          lotId: String(lot.id),
          movementType: 'receipt',
          sourceDocumentId,
          qty,
          fromState: null,
          toState: 'incoming',
          occurredAt,
          documentRef,
          note: cleanText(args.note),
          createdBy: args.actor.username || 'system',
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        });
        await tx
          .update(erpPartLots)
          .set({ updatedAt: ts })
          .where(eq(erpPartLots.id, String(lot.id) as any));
        movements += 1;
      }
      return { lots, movements, skipped, lotByNomenclature };
    });

    return { ok: true, ...outcome };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Проверка перед проведением документа: отгрузка по договору (`stock_writeoff` с
 * договором в шапке) может отгрузить только готовое. Партии, которой ещё нет,
 * не мешаем — это не партийная позиция (или приход ещё не оформлен).
 */
export async function previewPartLotShipments(args: {
  contractId?: string | null;
  lines: Array<{ nomenclatureId: string; qty: number }>;
}): Promise<Result<{ checked: number }>> {
  const contractId = cleanText(args.contractId);
  if (!contractId) return { ok: true, checked: 0 };
  const qtyByNomenclature = new Map<string, number>();
  for (const line of args.lines ?? []) {
    const nomenclatureId = cleanText(line?.nomenclatureId);
    const qty = normalizeQty(line?.qty);
    if (!nomenclatureId || qty <= 0) continue;
    qtyByNomenclature.set(nomenclatureId, (qtyByNomenclature.get(nomenclatureId) ?? 0) + qty);
  }
  let checked = 0;
  try {
    for (const [nomenclatureId, qty] of qtyByNomenclature) {
      const lotRows = await db
        .select()
        .from(erpPartLots)
        .where(
          and(
            isNull(erpPartLots.deletedAt),
            eq(erpPartLots.contractId, contractId as any),
            eq(erpPartLots.nomenclatureId, nomenclatureId as any),
          ),
        )
        .limit(1);
      const lot = lotRows[0];
      if (!lot) continue;
      checked += 1;
      const movements = await db
        .select()
        .from(erpPartLotMovements)
        .where(and(eq(erpPartLotMovements.lotId, String(lot.id) as any), isNull(erpPartLotMovements.deletedAt)));
      const balance = computePartLotBalance(
        movements.map((m) => ({ qty: Number(m.qty), fromState: m.fromState, toState: m.toState })),
      );
      if (balance.byState.ready < qty) {
        return {
          ok: false,
          error:
            `Партия «${String(lot.lotNo)}»: отгружается ${qty} шт., а на этапе «готово» только ` +
            `${balance.byState.ready} шт. Переведите готовое количество в «готово» или уменьшите количество.`,
        };
      }
    }
    return { ok: true, checked };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Отгрузка складским документом с договором (`stock_writeoff`): готовое количество
 * партии переходит в «отгружено». Идемпотентно по (документ, партия); партии без
 * договора и позиции без партии пропускаются.
 */
export async function applyPartLotShipmentsFromDocument(args: {
  sourceDocumentId: string;
  documentRef?: string | null;
  occurredAt?: number | null;
  contractId?: string | null;
  lines: Array<{ nomenclatureId: string; qty: number }>;
  note?: string | null;
  actor: Actor;
}): Promise<Result<{ moved: number; skipped: number }>> {
  const contractId = cleanText(args.contractId);
  const sourceDocumentId = cleanText(args.sourceDocumentId);
  if (!contractId) return { ok: true, moved: 0, skipped: 0 };
  if (!sourceDocumentId) return { ok: false, error: 'Не указан документ-источник' };

  const qtyByNomenclature = new Map<string, number>();
  for (const line of args.lines ?? []) {
    const nomenclatureId = cleanText(line?.nomenclatureId);
    const qty = normalizeQty(line?.qty);
    if (!nomenclatureId || qty <= 0) continue;
    qtyByNomenclature.set(nomenclatureId, (qtyByNomenclature.get(nomenclatureId) ?? 0) + qty);
  }
  if (qtyByNomenclature.size === 0) return { ok: true, moved: 0, skipped: 0 };

  try {
    const ts = nowMs();
    const occurredAt =
      Number.isFinite(Number(args.occurredAt)) && Number(args.occurredAt) > 0 ? Number(args.occurredAt) : ts;
    const documentRef = cleanText(args.documentRef);
    const outcome = await db.transaction(async (tx) => {
      let moved = 0;
      let skipped = 0;
      for (const [nomenclatureId, qty] of qtyByNomenclature) {
        const lotRows = await tx
          .select()
          .from(erpPartLots)
          .where(
            and(
              isNull(erpPartLots.deletedAt),
              eq(erpPartLots.contractId, contractId as any),
              eq(erpPartLots.nomenclatureId, nomenclatureId as any),
            ),
          )
          .limit(1)
          .for('update');
        const lot = lotRows[0];
        if (!lot) {
          skipped += 1;
          continue;
        }
        const existing = await tx
          .select({ id: erpPartLotMovements.id })
          .from(erpPartLotMovements)
          .where(
            and(
              isNull(erpPartLotMovements.deletedAt),
              eq(erpPartLotMovements.sourceDocumentId, sourceDocumentId as any),
              eq(erpPartLotMovements.lotId, String(lot.id) as any),
            ),
          )
          .limit(1);
        if (existing[0]) {
          skipped += 1;
          continue;
        }
        const movements = await tx
          .select()
          .from(erpPartLotMovements)
          .where(and(eq(erpPartLotMovements.lotId, String(lot.id) as any), isNull(erpPartLotMovements.deletedAt)));
        const balance = computePartLotBalance(
          movements.map((m) => ({ qty: Number(m.qty), fromState: m.fromState, toState: m.toState })),
        );
        const plan = planPartLotMove(balance, 'ready', 'shipped', qty);
        if (!plan.ok) throw new Error(`Партия «${String(lot.lotNo)}»: ${plan.error}`);
        await tx.insert(erpPartLotMovements).values({
          id: randomUUID(),
          lotId: String(lot.id),
          movementType: 'move',
          sourceDocumentId,
          qty,
          fromState: 'ready',
          toState: 'shipped',
          occurredAt,
          documentRef,
          note: cleanText(args.note),
          createdBy: args.actor.username || 'system',
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        });
        await tx
          .update(erpPartLots)
          .set({ updatedAt: ts })
          .where(eq(erpPartLots.id, String(lot.id) as any));
        moved += 1;
      }
      return { moved, skipped };
    });
    return { ok: true, ...outcome };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

type PartLotScrapLine = {
  lotId: string;
  fromState: string;
  nomenclatureId?: string | null;
  qty: number;
  note?: string | null;
};

type PartLotScrapGroup = {
  lotId: string;
  fromState: string;
  nomenclatureId: string | null;
  qty: number;
  note: string | null;
};

function aggregatePartLotScrapLines(lines: readonly PartLotScrapLine[]): PartLotScrapGroup[] {
  const byKey = new Map<string, PartLotScrapGroup>();
  for (const line of lines ?? []) {
    const lotId = cleanText(line?.lotId);
    const fromState = cleanText(line?.fromState);
    const qty = normalizeQty(line?.qty);
    if (!lotId || !fromState || qty <= 0) continue;
    const key = `${lotId}::${fromState}`;
    const prev = byKey.get(key);
    if (prev) {
      prev.qty += qty;
      if (!prev.note) prev.note = cleanText(line?.note);
      continue;
    }
    byKey.set(key, {
      lotId,
      fromState,
      nomenclatureId: cleanText(line?.nomenclatureId),
      qty,
      note: cleanText(line?.note),
    });
  }
  return [...byKey.values()];
}

/**
 * Проверка перед проведением недоговорного `stock_writeoff`: списать брак/утиль
 * партии можно только с этапа «на заводе» и не больше, чем на нём есть. Партия
 * обязана подходить к строке по номенклатуре — иначе один документ может списать
 * чужую деталь.
 */
export async function previewPartLotScraps(args: {
  lines: readonly PartLotScrapLine[];
}): Promise<Result<{ checked: number }>> {
  const groups = aggregatePartLotScrapLines(args.lines);
  if (groups.length === 0) return { ok: true, checked: 0 };
  try {
    const lotIds = [...new Set(groups.map((group) => group.lotId))];
    const lots = await db
      .select()
      .from(erpPartLots)
      .where(and(inArray(erpPartLots.id, lotIds as any), isNull(erpPartLots.deletedAt)));
    const lotById = new Map(lots.map((lot) => [String(lot.id), lot]));
    for (const lotId of lotIds) {
      if (!lotById.has(lotId)) return { ok: false, error: `Партия не найдена: ${lotId}` };
    }
    for (const group of groups) {
      const lot = lotById.get(group.lotId)!;
      if (group.nomenclatureId && String(lot.nomenclatureId) !== group.nomenclatureId) {
        return {
          ok: false,
          error: `Партия «${String(lot.lotNo)}» — это другая номенклатура`,
        };
      }
      if (!isPartLotInPlantState(group.fromState)) {
        return {
          ok: false,
          error:
            `Партия «${String(lot.lotNo)}»: списать можно только с этапа на заводе — ` +
            `«${partLotStateLabel(group.fromState)}» для этого не подходит`,
        };
      }
    }
    const movements = await db
      .select()
      .from(erpPartLotMovements)
      .where(and(inArray(erpPartLotMovements.lotId, lotIds as any), isNull(erpPartLotMovements.deletedAt)));
    const movementsByLot = new Map<string, MovementRow[]>();
    for (const movement of movements) {
      const key = String(movement.lotId);
      const list = movementsByLot.get(key) ?? [];
      list.push(movement);
      movementsByLot.set(key, list);
    }
    for (const group of groups) {
      const lot = lotById.get(group.lotId)!;
      const balance = computePartLotBalance(
        (movementsByLot.get(group.lotId) ?? []).map((m) => ({
          qty: Number(m.qty),
          fromState: m.fromState,
          toState: m.toState,
        })),
      );
      const plan = planPartLotMove(balance, group.fromState, 'scrapped', group.qty);
      if (!plan.ok) return { ok: false, error: `Партия «${String(lot.lotNo)}»: ${plan.error}` };
    }
    return { ok: true, checked: groups.length };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Списание брака/утиля партии складским документом (недоговорный `stock_writeoff`).
 * Строки агрегируются по (партия, этап); повторное проведение идемпотентно по
 * (документ, партия, откуда, куда) — один документ может списать партию из
 * нескольких этапов.
 */
export async function applyPartLotScrapsFromDocument(args: {
  sourceDocumentId: string;
  documentRef?: string | null;
  occurredAt?: number | null;
  lines: readonly PartLotScrapLine[];
  note?: string | null;
  actor: Actor;
}): Promise<Result<{ moved: number; skipped: number }>> {
  const sourceDocumentId = cleanText(args.sourceDocumentId);
  if (!sourceDocumentId) return { ok: false, error: 'Не указан документ-источник' };
  const groups = aggregatePartLotScrapLines(args.lines);
  if (groups.length === 0) return { ok: true, moved: 0, skipped: 0 };

  try {
    const ts = nowMs();
    const occurredAt =
      Number.isFinite(Number(args.occurredAt)) && Number(args.occurredAt) > 0 ? Number(args.occurredAt) : ts;
    const documentRef = cleanText(args.documentRef);
    const outcome = await db.transaction(async (tx) => {
      let moved = 0;
      let skipped = 0;
      for (const group of groups) {
        const lotRows = await tx
          .select()
          .from(erpPartLots)
          .where(and(eq(erpPartLots.id, group.lotId as any), isNull(erpPartLots.deletedAt)))
          .limit(1)
          .for('update');
        const lot = lotRows[0];
        if (!lot) throw new Error(`Партия не найдена: ${group.lotId}`);
        if (group.nomenclatureId && String(lot.nomenclatureId) !== group.nomenclatureId) {
          throw new Error(`Партия «${String(lot.lotNo)}» — это другая номенклатура`);
        }
        if (!isPartLotInPlantState(group.fromState)) {
          throw new Error(
            `Партия «${String(lot.lotNo)}»: списать можно только с этапа на заводе — ` +
              `«${partLotStateLabel(group.fromState)}» для этого не подходит`,
          );
        }
        const existing = await tx
          .select({ id: erpPartLotMovements.id })
          .from(erpPartLotMovements)
          .where(
            and(
              isNull(erpPartLotMovements.deletedAt),
              eq(erpPartLotMovements.sourceDocumentId, sourceDocumentId as any),
              eq(erpPartLotMovements.lotId, group.lotId as any),
              eq(erpPartLotMovements.fromState, group.fromState),
              eq(erpPartLotMovements.toState, 'scrapped'),
            ),
          )
          .limit(1);
        if (existing[0]) {
          skipped += 1;
          continue;
        }
        const movements = await tx
          .select()
          .from(erpPartLotMovements)
          .where(and(eq(erpPartLotMovements.lotId, group.lotId as any), isNull(erpPartLotMovements.deletedAt)));
        const balance = computePartLotBalance(
          movements.map((m) => ({ qty: Number(m.qty), fromState: m.fromState, toState: m.toState })),
        );
        const plan = planPartLotMove(balance, group.fromState, 'scrapped', group.qty);
        if (!plan.ok) throw new Error(`Партия «${String(lot.lotNo)}»: ${plan.error}`);
        await tx.insert(erpPartLotMovements).values({
          id: randomUUID(),
          lotId: group.lotId,
          movementType: 'scrap',
          sourceDocumentId,
          qty: group.qty,
          fromState: group.fromState,
          toState: 'scrapped',
          occurredAt,
          documentRef,
          note: group.note ?? cleanText(args.note),
          createdBy: args.actor.username || 'system',
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        });
        await tx
          .update(erpPartLots)
          .set({ updatedAt: ts })
          .where(eq(erpPartLots.id, group.lotId as any));
        moved += 1;
      }
      return { moved, skipped };
    });
    return { ok: true, ...outcome };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/** Перевод количества между этапами. */
export async function movePartLot(args: {
  lotId: string;
  fromState: string;
  toState: string;
  qty: number;
  occurredAt?: number | null;
  documentRef?: string | null;
  note?: string | null;
  actor: Actor;
}): Promise<Result<{ lot: PartLotRecord }>> {
  const lotId = cleanText(args.lotId);
  if (!lotId) return { ok: false, error: 'Не указана партия' };
  const qty = normalizeQty(args.qty);
  if (qty <= 0) return { ok: false, error: 'Количество должно быть больше нуля' };

  try {
    const ts = nowMs();
    const occurredAt = Number.isFinite(Number(args.occurredAt)) && Number(args.occurredAt) > 0 ? Number(args.occurredAt) : ts;
    await db.transaction(async (tx) => {
      const lotRows = await tx
        .select()
        .from(erpPartLots)
        .where(and(eq(erpPartLots.id, lotId as any), isNull(erpPartLots.deletedAt)))
        .limit(1)
        .for('update');
      if (!lotRows[0]) throw new Error('Партия не найдена');

      const movements = await tx
        .select()
        .from(erpPartLotMovements)
        .where(and(eq(erpPartLotMovements.lotId, lotId as any), isNull(erpPartLotMovements.deletedAt)));
      const balance = computePartLotBalance(movements.map((m) => ({
        qty: Number(m.qty),
        fromState: m.fromState,
        toState: m.toState,
      })));
      const plan = planPartLotMove(balance, args.fromState, args.toState, qty);
      if (!plan.ok) throw new Error(plan.error);

      await tx.insert(erpPartLotMovements).values({
        id: randomUUID(),
        lotId,
        movementType: 'move',
        qty,
        fromState: args.fromState,
        toState: args.toState,
        occurredAt,
        documentRef: cleanText(args.documentRef),
        note: cleanText(args.note),
        createdBy: args.actor.username || 'system',
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      });
      await tx.update(erpPartLots).set({ updatedAt: ts }).where(eq(erpPartLots.id, lotId as any));
    });
    const lot = await loadLotRecord(lotId);
    if (!lot) return { ok: false, error: 'Партия не найдена после движения' };
    return { ok: true, lot };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/** План по позиции: оператор может поправить (например, после изменения договора). */
export async function updatePartLotPlan(args: {
  lotId: string;
  plannedQty: number;
  note?: string | null;
  actor: Actor;
}): Promise<Result<{ lot: PartLotRecord }>> {
  const lotId = cleanText(args.lotId);
  if (!lotId) return { ok: false, error: 'Не указана партия' };
  const plannedQty = normalizeQty(args.plannedQty);
  if (plannedQty < 0) return { ok: false, error: 'План не может быть отрицательным' };
  try {
    const ts = nowMs();
    const rows = await db
      .update(erpPartLots)
      .set({
        plannedQty,
        updatedAt: ts,
        ...(args.note !== undefined ? { note: cleanText(args.note) } : {}),
      })
      .where(and(eq(erpPartLots.id, lotId as any), isNull(erpPartLots.deletedAt)))
      .returning();
    if (!rows[0]) return { ok: false, error: 'Партия не найдена' };
    const lot = await loadLotRecord(lotId);
    if (!lot) return { ok: false, error: 'Партия не найдена' };
    return { ok: true, lot };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Запланированные позиции договора: что должно быть по договору, даже если партии
 * ещё нет. `partId` договора сверяется с номенклатурой по id и по directory_ref_id;
 * если складской карточки нет — подпись берём из справочника деталей.
 */
async function contractPositionsOf(contractId: string): Promise<PartLotContractPosition[]> {
  const contractRows = await db
    .select({ sectionsJson: erpContracts.sectionsJson })
    .from(erpContracts)
    .where(and(eq(erpContracts.id, contractId as any), isNull(erpContracts.deletedAt)))
    .limit(1);
  const raw = contractRows[0]?.sectionsJson;
  if (!raw) return [];
  let parsed: { primary?: { parts?: Array<{ partId?: string; qty?: number }> }; addons?: Array<{ parts?: Array<{ partId?: string; qty?: number }> }> };
  try {
    parsed = JSON.parse(String(raw)) as typeof parsed;
  } catch {
    return [];
  }
  const qtyByPart = new Map<string, number>();
  const sections = [parsed.primary, ...(Array.isArray(parsed.addons) ? parsed.addons : [])];
  for (const section of sections) {
    for (const part of section?.parts ?? []) {
      const partId = String(part?.partId ?? '').trim();
      if (!partId) continue;
      qtyByPart.set(partId, (qtyByPart.get(partId) ?? 0) + Math.max(0, normalizeQty(part?.qty)));
    }
  }
  if (qtyByPart.size === 0) return [];

  const partIds = [...qtyByPart.keys()];
  const noms = await db
    .select({
      id: erpNomenclature.id,
      name: erpNomenclature.name,
      code: erpNomenclature.code,
      directoryRefId: erpNomenclature.directoryRefId,
    })
    .from(erpNomenclature)
    .where(
      and(
        or(
          inArray(erpNomenclature.id, partIds as any),
          inArray(erpNomenclature.directoryRefId, partIds as any),
        ),
        isNull(erpNomenclature.deletedAt),
      ),
    );
  const nomById = new Map(noms.map((n) => [String(n.id), n]));
  const nomByRef = new Map(
    noms.filter((n) => n.directoryRefId).map((n) => [String(n.directoryRefId), n]),
  );
  const dirParts = await db
    .select({ id: directoryParts.id, name: directoryParts.name, code: directoryParts.code })
    .from(directoryParts)
    .where(inArray(directoryParts.id, partIds as any));
  const dirPartById = new Map(dirParts.map((p) => [String(p.id), p]));

  const result = new Map<string, PartLotContractPosition>();
  for (const [partId, plannedQty] of qtyByPart) {
    const nom = nomById.get(partId) ?? nomByRef.get(partId) ?? null;
    const dirPart = dirPartById.get(partId) ?? null;
    const key = nom ? String(nom.id) : partId;
    const prev = result.get(key);
    result.set(key, {
      nomenclatureId: key,
      nomenclatureName: nom?.name ?? dirPart?.name ?? prev?.nomenclatureName ?? null,
      nomenclatureCode: nom?.code ?? dirPart?.code ?? prev?.nomenclatureCode ?? null,
      plannedQty: (prev?.plannedQty ?? 0) + plannedQty,
    });
  }
  return [...result.values()];
}

/**
 * Отчёт по договору: по каждой позиции (номенклатуре) — план, поступило, на заводе,
 * отремонтировано, отгружено, списано. Помимо партий в отчёт попадают позиции
 * договора без прихода — с планом и нулевыми фактами, чтобы план был виден целиком.
 */
export async function buildPartLotContractReport(contractId: string): Promise<
  Result<{ rows: PartLotReportRow[]; total: PartLotReportRow }>
> {
  const id = cleanText(contractId);
  if (!id) return { ok: false, error: 'Не выбран договор' };
  const listed = await listPartLots({ contractId: id });
  if (!listed.ok) return listed;
  let positions: PartLotContractPosition[] = [];
  try {
    positions = await contractPositionsOf(id);
  } catch {
    positions = [];
  }
  return { ok: true, ...buildPartLotReportFromLots(listed.rows, positions) };
}

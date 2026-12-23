/**
 * Сборка заезда (этап C плана engine-visits-and-part-instances-2026-12).
 *
 * Строки `erp_assembly_lines` — что зарезервировано/установлено/снято по заезду.
 * Номерная деталь меняет статус экземпляра и пишет событие в журнал
 * `erp_part_instance_events`; количественная — только остаток. Установка списывает
 * из ремфонда в «в сборке», снятие возвращает в ремфонд или в утиль. Каждое
 * движение остатка публикуется в ledger, чтобы реплики клиентов не отставали.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { LedgerTableName } from '@matricarmz/ledger';
import {
  StockMovementType,
  WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS,
  WAREHOUSE_LOCATION_REPAIR_FUND,
  WAREHOUSE_LOCATION_SCRAP,
  assemblyLineStatusLabel,
  canCancelAssemblyLine,
  canInstallAssemblyLine,
  canReserveAssemblyInstance,
  canUninstallAssemblyLine,
  partInstanceStatusLabel,
  planAssemblyConsumeStock,
  planAssemblyInstallStock,
  planAssemblyReserveStock,
  planAssemblyReturnStock,
  planAssemblyUnreserveStock,
  type AssemblyLineRecord,
  type PartInstanceStatus,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import {
  erpAssemblyLines,
  erpEngineVisits,
  erpNomenclature,
  erpPartInstanceEvents,
  erpPartInstances,
  erpRegStockBalance,
  erpRegStockMovements,
} from '../database/schema.js';
import { signAndAppendDetailed } from '../ledger/ledgerService.js';
import { getSystemLocationIdByCode } from './warehouseLocationsService.js';

type Actor = { id: string; username: string; role?: string };
type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };
type Result<T> = Ok<T> | Err;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const REPAIR_FUND_LOCATION_ID = getSystemLocationIdByCode('repair_fund');
const ASSEMBLY_LOCATION_ID = getSystemLocationIdByCode('assembly_in_progress');
const SCRAP_LOCATION_ID = getSystemLocationIdByCode('scrap');

type BalanceRow = typeof erpRegStockBalance.$inferSelect;

type BalanceLedgerRow = {
  id: string;
  nomenclatureId: string;
  locationId: string;
  qty: number;
  reservedQty: number;
  updatedAt: number;
};

type MovementLedgerRow = {
  id: string;
  nomenclatureId: string;
  locationId: string;
  movementType: string;
  qty: number;
  direction: 'in' | 'out';
  engineId: string | null;
  reason: string | null;
  performedAt: number;
  performedBy: string | null;
  createdAt: number;
};

function nowMs(): number {
  return Date.now();
}

function errorText(error: unknown): string {
  const msg = String(error instanceof Error ? error.message : error);
  if (msg.includes('erp_assembly_lines_active_instance_uq')) return 'Экземпляр уже в активной строке сборки';
  return msg.replace(/^Error:\s*/, '');
}

function stockState(row: BalanceRow | null | undefined): { qty: number; reservedQty: number } | null {
  if (!row) return null;
  return { qty: Number(row.qty), reservedQty: Number(row.reservedQty ?? 0) };
}

async function loadBalance(tx: Tx, nomenclatureId: string, locationId: string): Promise<BalanceRow | undefined> {
  const rows = await tx
    .select()
    .from(erpRegStockBalance)
    .where(and(eq(erpRegStockBalance.nomenclatureId, nomenclatureId), eq(erpRegStockBalance.warehouseLocationId, locationId)))
    .limit(1)
    .for('update');
  return rows[0];
}

async function applyBalance(
  tx: Tx,
  current: BalanceRow | undefined,
  args: { nomenclatureId: string; locationId: string; nextQty: number; nextReservedQty: number; ts: number },
): Promise<BalanceLedgerRow> {
  const qty = Math.max(0, Math.trunc(args.nextQty));
  const reservedQty = Math.max(0, Math.trunc(args.nextReservedQty));
  if (current) {
    await tx
      .update(erpRegStockBalance)
      .set({ qty, reservedQty, updatedAt: args.ts })
      .where(eq(erpRegStockBalance.id, current.id));
    return {
      id: String(current.id),
      nomenclatureId: args.nomenclatureId,
      locationId: args.locationId,
      qty,
      reservedQty,
      updatedAt: args.ts,
    };
  }
  const id = randomUUID();
  await tx.insert(erpRegStockBalance).values({
    id,
    nomenclatureId: args.nomenclatureId,
    partCardId: null,
    warehouseLocationId: args.locationId,
    qty,
    reservedQty,
    updatedAt: args.ts,
  });
  return { id, nomenclatureId: args.nomenclatureId, locationId: args.locationId, qty, reservedQty, updatedAt: args.ts };
}

async function insertMovement(
  tx: Tx,
  args: {
    nomenclatureId: string;
    locationId: string;
    movementType: string;
    qty: number;
    direction: 'in' | 'out';
    engineId: string | null;
    reason: string;
    actor: Actor;
    ts: number;
  },
): Promise<MovementLedgerRow> {
  const id = randomUUID();
  const performedBy = args.actor.username || 'system';
  await tx.insert(erpRegStockMovements).values({
    id,
    nomenclatureId: args.nomenclatureId,
    warehouseLocationId: args.locationId,
    documentHeaderId: null,
    movementType: args.movementType,
    qty: args.qty,
    direction: args.direction,
    engineId: args.engineId,
    counterpartyId: null,
    contractId: null,
    reason: args.reason,
    performedAt: args.ts,
    performedBy,
    prevHash: null,
    selfHash: null,
    createdAt: args.ts,
  });
  return {
    id,
    nomenclatureId: args.nomenclatureId,
    locationId: args.locationId,
    movementType: args.movementType,
    qty: args.qty,
    direction: args.direction,
    engineId: args.engineId,
    reason: args.reason,
    performedAt: args.ts,
    performedBy,
    createdAt: args.ts,
  };
}

async function insertInstanceEvent(
  tx: Tx,
  args: {
    instanceId: string;
    eventType: string;
    visitId: string;
    engineEntityId: string;
    note: string;
    payload: Record<string, unknown>;
    actor: Actor;
    ts: number;
  },
): Promise<void> {
  await tx.insert(erpPartInstanceEvents).values({
    id: randomUUID(),
    instanceId: args.instanceId,
    eventType: args.eventType,
    visitId: args.visitId,
    engineEntityId: args.engineEntityId,
    note: args.note,
    payloadJson: JSON.stringify(args.payload),
    createdBy: args.actor.username || 'system',
    createdAt: args.ts,
    updatedAt: args.ts,
    deletedAt: null,
    syncStatus: 'pending',
  });
}

async function publishStockLedger(
  actor: Actor,
  ts: number,
  balances: readonly BalanceLedgerRow[],
  movements: readonly MovementLedgerRow[],
): Promise<void> {
  if (balances.length === 0 && movements.length === 0) return;
  const ledgerActor = { userId: actor.id, username: actor.username || 'system', role: actor.role ?? 'user' };
  const payloads = [
    ...balances.map((b) => ({
      type: 'upsert' as const,
      table: LedgerTableName.ErpRegStockBalance,
      row_id: b.id,
      row: {
        id: b.id,
        nomenclature_id: b.nomenclatureId,
        part_card_id: null,
        warehouse_location_id: b.locationId,
        qty: b.qty,
        reserved_qty: b.reservedQty,
        updated_at: b.updatedAt,
      },
      actor: ledgerActor,
      ts,
    })),
    ...movements.map((m) => ({
      type: 'upsert' as const,
      table: LedgerTableName.ErpRegStockMovements,
      row_id: m.id,
      row: {
        id: m.id,
        nomenclature_id: m.nomenclatureId,
        warehouse_location_id: m.locationId,
        document_header_id: null,
        movement_type: m.movementType,
        qty: m.qty,
        direction: m.direction,
        engine_id: m.engineId,
        counterparty_id: null,
        contract_id: null,
        reason: m.reason,
        performed_at: m.performedAt,
        performed_by: m.performedBy,
        prev_hash: null,
        self_hash: null,
        created_at: m.createdAt,
      },
      actor: ledgerActor,
      ts,
    })),
  ];
  await signAndAppendDetailed(payloads);
}

export async function listAssemblyLines(args: {
  visitId?: string | null;
  engineId?: string | null;
  status?: string | null;
} = {}): Promise<Result<{ rows: AssemblyLineRecord[] }>> {
  try {
    const conds = [isNull(erpAssemblyLines.deletedAt)];
    const visitId = String(args.visitId ?? '').trim();
    const engineId = String(args.engineId ?? '').trim();
    const status = String(args.status ?? '').trim();
    if (visitId) conds.push(eq(erpAssemblyLines.visitId, visitId));
    if (engineId) conds.push(eq(erpAssemblyLines.engineEntityId, engineId));
    if (status) conds.push(eq(erpAssemblyLines.status, status));
    const rows = await db
      .select({
        id: erpAssemblyLines.id,
        visitId: erpAssemblyLines.visitId,
        engineEntityId: erpAssemblyLines.engineEntityId,
        nomenclatureId: erpAssemblyLines.nomenclatureId,
        partInstanceId: erpAssemblyLines.partInstanceId,
        qty: erpAssemblyLines.qty,
        status: erpAssemblyLines.status,
        note: erpAssemblyLines.note,
        createdBy: erpAssemblyLines.createdBy,
        createdAt: erpAssemblyLines.createdAt,
        updatedAt: erpAssemblyLines.updatedAt,
        installedAt: erpAssemblyLines.installedAt,
        removedAt: erpAssemblyLines.removedAt,
        removedReason: erpAssemblyLines.removedReason,
        nomenclatureName: erpNomenclature.name,
        nomenclatureCode: erpNomenclature.code,
        serialNumber: erpPartInstances.serialNumber,
        visitSeq: erpEngineVisits.seq,
        visitKind: erpEngineVisits.kind,
      })
      .from(erpAssemblyLines)
      .leftJoin(erpNomenclature, eq(erpNomenclature.id, erpAssemblyLines.nomenclatureId))
      .leftJoin(erpPartInstances, eq(erpPartInstances.id, erpAssemblyLines.partInstanceId))
      .leftJoin(erpEngineVisits, eq(erpEngineVisits.id, erpAssemblyLines.visitId))
      .where(and(...conds))
      .orderBy(asc(erpAssemblyLines.createdAt), asc(erpAssemblyLines.id));
    return {
      ok: true,
      rows: rows.map((row) => ({
        id: String(row.id),
        visitId: String(row.visitId),
        engineEntityId: String(row.engineEntityId),
        nomenclatureId: String(row.nomenclatureId),
        partInstanceId: row.partInstanceId == null ? null : String(row.partInstanceId),
        qty: Number(row.qty),
        status: String(row.status),
        note: row.note ?? null,
        createdBy: row.createdBy ?? null,
        createdAt: Number(row.createdAt),
        updatedAt: Number(row.updatedAt),
        installedAt: row.installedAt == null ? null : Number(row.installedAt),
        removedAt: row.removedAt == null ? null : Number(row.removedAt),
        removedReason: row.removedReason ?? null,
        nomenclatureName: row.nomenclatureName ?? null,
        nomenclatureCode: row.nomenclatureCode ?? null,
        serialNumber: row.serialNumber ?? null,
        visitSeq: row.visitSeq == null ? null : Number(row.visitSeq),
        visitKind: row.visitKind ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export async function reserveAssemblyLine(args: {
  visitId: string;
  nomenclatureId?: string | null;
  partInstanceId?: string | null;
  qty?: number;
  note?: string | null;
  actor: Actor;
}): Promise<Result<{ id: string }>> {
  try {
    const visitId = String(args.visitId ?? '').trim();
    if (!visitId) return { ok: false, error: 'Не задан заезд' };
    const partInstanceId = String(args.partInstanceId ?? '').trim() || null;
    let nomenclatureId = String(args.nomenclatureId ?? '').trim();
    const qty = Math.trunc(Number(args.qty ?? 1));
    if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: 'Количество должно быть больше нуля' };
    const lineId = randomUUID();
    const ts = nowMs();
    const balances: BalanceLedgerRow[] = [];
    await db.transaction(async (tx) => {
      const visitRows = await tx
        .select({ id: erpEngineVisits.id, engineId: erpEngineVisits.engineId })
        .from(erpEngineVisits)
        .where(and(eq(erpEngineVisits.id, visitId), isNull(erpEngineVisits.deletedAt)))
        .limit(1);
      const visit = visitRows[0];
      if (!visit) throw new Error('Заезд не найден');
      const engineEntityId = String(visit.engineId);

      if (partInstanceId) {
        if (qty !== 1) throw new Error('Номерной экземпляр резервируется количеством 1');
        const instRows = await tx
          .select()
          .from(erpPartInstances)
          .where(and(eq(erpPartInstances.id, partInstanceId), isNull(erpPartInstances.deletedAt)))
          .limit(1)
          .for('update');
        const inst = instRows[0];
        if (!inst) throw new Error('Экземпляр не найден');
        if (nomenclatureId && nomenclatureId !== String(inst.nomenclatureId)) {
          throw new Error('Экземпляр относится к другой номенклатуре');
        }
        nomenclatureId = String(inst.nomenclatureId);
        if (!canReserveAssemblyInstance(String(inst.status))) {
          throw new Error('Нельзя зарезервировать экземпляр в статусе «' + partInstanceStatusLabel(String(inst.status)) + '»');
        }
        const activeLineRows = await tx
          .select({ id: erpAssemblyLines.id })
          .from(erpAssemblyLines)
          .where(
            and(
              eq(erpAssemblyLines.partInstanceId, partInstanceId),
              isNull(erpAssemblyLines.deletedAt),
              inArray(erpAssemblyLines.status, ['reserved', 'installed']),
            ),
          )
          .limit(1);
        if (activeLineRows[0]) throw new Error('Экземпляр уже в активной строке сборки');
      } else {
        if (!nomenclatureId) throw new Error('Не задана номенклатура');
        const nomRows = await tx
          .select({ id: erpNomenclature.id })
          .from(erpNomenclature)
          .where(and(eq(erpNomenclature.id, nomenclatureId), isNull(erpNomenclature.deletedAt)))
          .limit(1);
        if (!nomRows[0]) throw new Error('Номенклатура не найдена');
      }

      const balance = await loadBalance(tx, nomenclatureId, REPAIR_FUND_LOCATION_ID);
      const plan = planAssemblyReserveStock(stockState(balance), qty);
      if (!plan.allowed) throw new Error(plan.reason ?? 'Недостаточно остатка в ремонтном фонде');
      balances.push(
        await applyBalance(tx, balance, {
          nomenclatureId,
          locationId: REPAIR_FUND_LOCATION_ID,
          nextQty: plan.nextQty,
          nextReservedQty: plan.nextReservedQty,
          ts,
        }),
      );

      await tx.insert(erpAssemblyLines).values({
        id: lineId,
        visitId,
        engineEntityId,
        nomenclatureId,
        partInstanceId,
        qty,
        status: 'reserved',
        note: args.note ?? null,
        createdBy: args.actor.username || 'system',
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      });

      if (partInstanceId) {
        await tx
          .update(erpPartInstances)
          .set({ status: 'reserved' satisfies PartInstanceStatus, updatedAt: ts, syncStatus: 'pending' })
          .where(eq(erpPartInstances.id, partInstanceId));
        await insertInstanceEvent(tx, {
          instanceId: partInstanceId,
          eventType: 'reserve',
          visitId,
          engineEntityId,
          note: args.note ?? 'Резерв под сборку заезда',
          payload: { lineId, visitId, qty: 1, nomenclatureId },
          actor: args.actor,
          ts,
        });
      }
    });
    await publishStockLedger(args.actor, ts, balances, []);
    return { ok: true, id: lineId };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

async function loadLineForUpdate(tx: Tx, lineId: string): Promise<typeof erpAssemblyLines.$inferSelect> {
  const rows = await tx
    .select()
    .from(erpAssemblyLines)
    .where(and(eq(erpAssemblyLines.id, lineId), isNull(erpAssemblyLines.deletedAt)))
    .limit(1)
    .for('update');
  const line = rows[0];
  if (!line) throw new Error('Строка сборки не найдена');
  return line;
}

export async function installAssemblyLine(args: { lineId: string; actor: Actor }): Promise<Result<{ id: string }>> {
  try {
    const lineId = String(args.lineId ?? '').trim();
    if (!lineId) return { ok: false, error: 'Не задана строка сборки' };
    const ts = nowMs();
    const balances: BalanceLedgerRow[] = [];
    const movements: MovementLedgerRow[] = [];
    await db.transaction(async (tx) => {
      const line = await loadLineForUpdate(tx, lineId);
      if (!canInstallAssemblyLine(String(line.status))) {
        throw new Error('Нельзя установить строку в статусе «' + assemblyLineStatusLabel(String(line.status)) + '»');
      }
      const nomenclatureId = String(line.nomenclatureId);
      const engineEntityId = String(line.engineEntityId);
      const visitId = String(line.visitId);
      const qty = Math.max(1, Math.trunc(Number(line.qty ?? 1)));

      const srcBalance = await loadBalance(tx, nomenclatureId, REPAIR_FUND_LOCATION_ID);
      const srcPlan = planAssemblyInstallStock(stockState(srcBalance), qty);
      if (!srcPlan.allowed) throw new Error(srcPlan.reason ?? 'Недостаточно остатка ремфонда');
      balances.push(
        await applyBalance(tx, srcBalance, {
          nomenclatureId,
          locationId: REPAIR_FUND_LOCATION_ID,
          nextQty: srcPlan.nextQty,
          nextReservedQty: srcPlan.nextReservedQty,
          ts,
        }),
      );

      const dstBalance = await loadBalance(tx, nomenclatureId, ASSEMBLY_LOCATION_ID);
      const dstPlan = planAssemblyReturnStock(stockState(dstBalance), qty);
      balances.push(
        await applyBalance(tx, dstBalance, {
          nomenclatureId,
          locationId: ASSEMBLY_LOCATION_ID,
          nextQty: dstPlan.nextQty,
          nextReservedQty: dstPlan.nextReservedQty,
          ts,
        }),
      );

      movements.push(
        await insertMovement(tx, {
          nomenclatureId,
          locationId: REPAIR_FUND_LOCATION_ID,
          movementType: StockMovementType.AssemblyConsumptionOut,
          qty,
          direction: 'out',
          engineId: engineEntityId,
          reason: 'Сборка заезда: установка',
          actor: args.actor,
          ts,
        }),
      );
      movements.push(
        await insertMovement(tx, {
          nomenclatureId,
          locationId: ASSEMBLY_LOCATION_ID,
          movementType: StockMovementType.AssemblyConsumptionIn,
          qty,
          direction: 'in',
          engineId: engineEntityId,
          reason: 'Сборка заезда: в сборке',
          actor: args.actor,
          ts,
        }),
      );

      if (line.partInstanceId) {
        const instRows = await tx
          .select()
          .from(erpPartInstances)
          .where(and(eq(erpPartInstances.id, line.partInstanceId), isNull(erpPartInstances.deletedAt)))
          .limit(1)
          .for('update');
        const inst = instRows[0];
        if (!inst) throw new Error('Экземпляр не найден');
        if (String(inst.status) !== 'reserved') {
          throw new Error('Экземпляр не в резерве: ' + partInstanceStatusLabel(String(inst.status)));
        }
        await tx
          .update(erpPartInstances)
          .set({ status: 'installed', location: WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS, updatedAt: ts, syncStatus: 'pending' })
          .where(eq(erpPartInstances.id, line.partInstanceId));
        await insertInstanceEvent(tx, {
          instanceId: String(line.partInstanceId),
          eventType: 'install',
          visitId,
          engineEntityId,
          note: 'Установлена в сборку заезда',
          payload: { lineId, visitId, qty, nomenclatureId },
          actor: args.actor,
          ts,
        });
      }

      await tx
        .update(erpAssemblyLines)
        .set({ status: 'installed', installedAt: ts, updatedAt: ts })
        .where(eq(erpAssemblyLines.id, lineId));
    });
    await publishStockLedger(args.actor, ts, balances, movements);
    return { ok: true, id: lineId };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export async function cancelAssemblyLine(args: { lineId: string; actor: Actor }): Promise<Result<{ id: string }>> {
  try {
    const lineId = String(args.lineId ?? '').trim();
    if (!lineId) return { ok: false, error: 'Не задана строка сборки' };
    const ts = nowMs();
    const balances: BalanceLedgerRow[] = [];
    await db.transaction(async (tx) => {
      const line = await loadLineForUpdate(tx, lineId);
      if (!canCancelAssemblyLine(String(line.status))) {
        throw new Error('Нельзя снять резерв строки в статусе «' + assemblyLineStatusLabel(String(line.status)) + '»');
      }
      const nomenclatureId = String(line.nomenclatureId);
      const engineEntityId = String(line.engineEntityId);
      const visitId = String(line.visitId);
      const qty = Math.max(1, Math.trunc(Number(line.qty ?? 1)));
      const balance = await loadBalance(tx, nomenclatureId, REPAIR_FUND_LOCATION_ID);
      if (balance) {
        const next = planAssemblyUnreserveStock(stockState(balance), qty);
        balances.push(
          await applyBalance(tx, balance, {
            nomenclatureId,
            locationId: REPAIR_FUND_LOCATION_ID,
            nextQty: next.nextQty,
            nextReservedQty: next.nextReservedQty,
            ts,
          }),
        );
      }
      if (line.partInstanceId) {
        const instRows = await tx
          .select()
          .from(erpPartInstances)
          .where(and(eq(erpPartInstances.id, line.partInstanceId), isNull(erpPartInstances.deletedAt)))
          .limit(1)
          .for('update');
        const inst = instRows[0];
        if (!inst) throw new Error('Экземпляр не найден');
        if (String(inst.status) !== 'reserved') {
          throw new Error('Экземпляр не в резерве: ' + partInstanceStatusLabel(String(inst.status)));
        }
        await tx
          .update(erpPartInstances)
          .set({ status: 'in_fund', location: WAREHOUSE_LOCATION_REPAIR_FUND, updatedAt: ts, syncStatus: 'pending' })
          .where(eq(erpPartInstances.id, line.partInstanceId));
        await insertInstanceEvent(tx, {
          instanceId: String(line.partInstanceId),
          eventType: 'unreserve',
          visitId,
          engineEntityId,
          note: 'Резерв снят',
          payload: { lineId, visitId, qty, nomenclatureId },
          actor: args.actor,
          ts,
        });
      }
      await tx
        .update(erpAssemblyLines)
        .set({ status: 'removed', removedAt: ts, removedReason: 'cancelled', updatedAt: ts })
        .where(eq(erpAssemblyLines.id, lineId));
    });
    await publishStockLedger(args.actor, ts, balances, []);
    return { ok: true, id: lineId };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export async function uninstallAssemblyLine(args: {
  lineId: string;
  target?: 'in_fund' | 'scrapped';
  actor: Actor;
}): Promise<Result<{ id: string }>> {
  try {
    const lineId = String(args.lineId ?? '').trim();
    if (!lineId) return { ok: false, error: 'Не задана строка сборки' };
    const target = args.target === 'scrapped' ? 'scrapped' : 'in_fund';
    const ts = nowMs();
    const balances: BalanceLedgerRow[] = [];
    const movements: MovementLedgerRow[] = [];
    await db.transaction(async (tx) => {
      const line = await loadLineForUpdate(tx, lineId);
      if (!canUninstallAssemblyLine(String(line.status))) {
        throw new Error('Нельзя снять установленную деталь из строки в статусе «' + assemblyLineStatusLabel(String(line.status)) + '»');
      }
      const nomenclatureId = String(line.nomenclatureId);
      const engineEntityId = String(line.engineEntityId);
      const visitId = String(line.visitId);
      const qty = Math.max(1, Math.trunc(Number(line.qty ?? 1)));

      const srcBalance = await loadBalance(tx, nomenclatureId, ASSEMBLY_LOCATION_ID);
      const srcPlan = planAssemblyConsumeStock(stockState(srcBalance), qty);
      if (!srcPlan.allowed) throw new Error(srcPlan.reason ?? 'Нет остатка в сборке');
      balances.push(
        await applyBalance(tx, srcBalance, {
          nomenclatureId,
          locationId: ASSEMBLY_LOCATION_ID,
          nextQty: srcPlan.nextQty,
          nextReservedQty: srcPlan.nextReservedQty,
          ts,
        }),
      );

      const destLocationId = target === 'scrapped' ? SCRAP_LOCATION_ID : REPAIR_FUND_LOCATION_ID;
      const destBalance = await loadBalance(tx, nomenclatureId, destLocationId);
      const destPlan = planAssemblyReturnStock(stockState(destBalance), qty);
      balances.push(
        await applyBalance(tx, destBalance, {
          nomenclatureId,
          locationId: destLocationId,
          nextQty: destPlan.nextQty,
          nextReservedQty: destPlan.nextReservedQty,
          ts,
        }),
      );

      movements.push(
        await insertMovement(tx, {
          nomenclatureId,
          locationId: ASSEMBLY_LOCATION_ID,
          movementType: StockMovementType.AssemblyReturnOut,
          qty,
          direction: 'out',
          engineId: engineEntityId,
          reason: target === 'scrapped' ? 'Сборка заезда: снятие в утиль' : 'Сборка заезда: снятие',
          actor: args.actor,
          ts,
        }),
      );
      movements.push(
        await insertMovement(tx, {
          nomenclatureId,
          locationId: destLocationId,
          movementType: target === 'scrapped' ? StockMovementType.AssemblyReturnInScrap : StockMovementType.AssemblyReturnInRework,
          qty,
          direction: 'in',
          engineId: engineEntityId,
          reason: target === 'scrapped' ? 'Сборка заезда: в утиль' : 'Сборка заезда: возврат в ремфонд',
          actor: args.actor,
          ts,
        }),
      );

      if (line.partInstanceId) {
        const instRows = await tx
          .select()
          .from(erpPartInstances)
          .where(and(eq(erpPartInstances.id, line.partInstanceId), isNull(erpPartInstances.deletedAt)))
          .limit(1)
          .for('update');
        const inst = instRows[0];
        if (!inst) throw new Error('Экземпляр не найден');
        if (String(inst.status) !== 'installed') {
          throw new Error('Экземпляр не установлен: ' + partInstanceStatusLabel(String(inst.status)));
        }
        await tx
          .update(erpPartInstances)
          .set({
            status: target === 'scrapped' ? 'scrapped' : 'in_fund',
            location: target === 'scrapped' ? WAREHOUSE_LOCATION_SCRAP : WAREHOUSE_LOCATION_REPAIR_FUND,
            updatedAt: ts,
            syncStatus: 'pending',
          })
          .where(eq(erpPartInstances.id, line.partInstanceId));
        await insertInstanceEvent(tx, {
          instanceId: String(line.partInstanceId),
          eventType: target === 'scrapped' ? 'scrap' : 'uninstall',
          visitId,
          engineEntityId,
          note: target === 'scrapped' ? 'Снята в утиль' : 'Снята в ремонтный фонд',
          payload: { lineId, visitId, qty, nomenclatureId, target },
          actor: args.actor,
          ts,
        });
      }

      await tx
        .update(erpAssemblyLines)
        .set({ status: 'removed', removedAt: ts, removedReason: target === 'scrapped' ? 'scrapped' : 'uninstalled', updatedAt: ts })
        .where(eq(erpAssemblyLines.id, lineId));
    });
    await publishStockLedger(args.actor, ts, balances, movements);
    return { ok: true, id: lineId };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

/**
 * Ремфонд Ф1 (план docs/plans/repair-fund-2026-06.md): приход годных к ремонту
 * деталей двигателя в ремонтный фонд из дефектовки, по кнопке на карточке.
 *
 * Идемпотентность по двигателю (защита от призраков — именно авто-наполнение
 * ремфонда замораживали из-за двойных приходов): храним «high-water-mark» уже
 * занесённого этим двигателем в фонд (операция `repair_fund_intake`), и проводим
 * только ПОЛОЖИТЕЛЬНЫЙ прирост сверх него. Повтор без изменений → ноль приходов;
 * снижение (деталь стала утилем) НЕ списывается автоматически — корректируется
 * «Ревизией ремфонда» (Ф0). Так фонд никогда не переприходуется.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

import { WAREHOUSE_LOCATION_REPAIR_FUND, WAREHOUSE_LOCATION_SCRAP } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { erpRegStockBalance, operations, warehouseLocations } from '../database/schema.js';
import { createWarehouseDocument, postWarehouseDocument } from './warehouseService.js';
import { resolvePartIdToNomenclatureMap } from './workOrderClosingService.js';

const REPAIR_FUND_INTAKE_TYPE = 'repair_fund_intake';
// Ф6 (G6): списание утиля дефектовки в scrap-локацию — тот же idempotent-контур
// (high-water-mark по двигателю), другая локация и тип операции.
const SCRAP_INTAKE_TYPE = 'scrap_intake';
/**
 * Промт КАРМАНА #380: обратное складское движение «утиль → ремонтный фонд».
 * Отдельный тип операции: приход в фонд перестал быть единственным путём, а след
 * в истории виден отдельно от прямого заноса дефектовки — по нему видно, что
 * деталь вышла из локации «утиль».
 */
const SCRAP_TO_REPAIR_FUND_TYPE = 'scrap_to_repair_fund';

type IntakeTarget = {
  opType: string;
  warehouseId: string;
  docPrefix: string;
  reason: string;
  opNote: (positions: number) => string;
  /** Тип складского документа: приход в локацию или перемещение между локациями. */
  docType: 'inventory_opening' | 'stock_transfer';
  /** Откуда забираем деталь (только для перемещения). */
  fromWarehouseId?: string;
  /** Куда кладём деталь (только для перемещения). */
  toWarehouseId?: string;
};

const REPAIR_FUND_TARGET: IntakeTarget = {
  opType: REPAIR_FUND_INTAKE_TYPE,
  warehouseId: WAREHOUSE_LOCATION_REPAIR_FUND,
  docType: 'inventory_opening',
  docPrefix: 'RFI',
  reason: 'Занос дефектовки в ремонтный фонд',
  opNote: (positions) => `Ремфонд: занос дефектовки (${positions} поз.)`,
};

const SCRAP_TARGET: IntakeTarget = {
  opType: SCRAP_INTAKE_TYPE,
  warehouseId: WAREHOUSE_LOCATION_SCRAP,
  docType: 'inventory_opening',
  docPrefix: 'SCI',
  reason: 'Списание утиля дефектовки в утиль-локацию',
  opNote: (positions) => `Утиль: списание дефектовки в утиль-локацию (${positions} поз.)`,
};

/**
 * Промт КАРМАНА #380: деталь выходит из локации «утиль» и ложится в ремонтный фонд.
 * Движение — перемещение (`stock_transfer`): остаток в утиле уменьшается, фонд растёт.
 * Две правды в одном месте (деталь и в утиле, и в фонде) больше не возникают.
 */
const SCRAP_TO_REPAIR_FUND_TARGET: IntakeTarget = {
  opType: SCRAP_TO_REPAIR_FUND_TYPE,
  warehouseId: WAREHOUSE_LOCATION_REPAIR_FUND,
  docType: 'stock_transfer',
  fromWarehouseId: WAREHOUSE_LOCATION_SCRAP,
  toWarehouseId: WAREHOUSE_LOCATION_REPAIR_FUND,
  docPrefix: 'URF',
  reason: 'Возврат детали из локации «утиль» в ремонтный фонд',
  opNote: (positions) => `Утиль → ремонтный фонд: возврат деталей (${positions} поз.)`,
};

type Actor = { id: string; username: string };

type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };
type Result<T> = Ok<T> | Err;

type IntakeItem = { partId: string; partLabel: string; qty: number };

type IntakeRecordItem = { nomenclatureId: string; partLabel: string; qty: number };

/** Строка движения по ремонтному фонду: номенклатура + количество + подпись для следа. */
type FundLine = { nomenclatureId: string; qty: number; label: string };

function nowMs(): number {
  return Date.now();
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** Читает high-water-mark уже занесённого этим двигателем (nomenclatureId → qty) для типа операции. */
async function loadEngineIntake(engineId: string, opType: string): Promise<{ opId: string | null; items: Map<string, IntakeRecordItem> }> {
  const rows = await db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.operationType, opType),
        eq(operations.engineEntityId, engineId),
        isNull(operations.deletedAt),
      ),
    )
    .orderBy(desc(operations.updatedAt))
    .limit(1);
  const op = rows[0];
  const items = new Map<string, IntakeRecordItem>();
  if (!op) return { opId: null, items };
  const parsed = safeJsonParse(String(op.metaJson ?? ''));
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
    for (const raw of (parsed as { items: unknown[] }).items) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const nomenclatureId = String(rec.nomenclatureId ?? '').trim();
      const qty = Math.max(0, Math.trunc(Number(rec.qty) || 0));
      if (!nomenclatureId || qty <= 0) continue;
      items.set(nomenclatureId, { nomenclatureId, partLabel: String(rec.partLabel ?? ''), qty });
    }
  }
  return { opId: String(op.id), items };
}

/**
 * Промт КАРМАНА #380: high-water-mark по ремонтному фонду считается по ОБОИМ путям
 * (прямой приход `repair_fund_intake` и возврат из утиля `scrap_to_repair_fund`).
 * Иначе одна и та же деталь, вернувшаяся из утиля, была бы засчитана дважды:
 * сначала обратным движением, потом прямым приходом.
 */
async function loadEngineFundMarks(engineId: string): Promise<Map<string, IntakeRecordItem>> {
  const [intake, reverse] = await Promise.all([
    loadEngineIntake(engineId, REPAIR_FUND_INTAKE_TYPE),
    loadEngineIntake(engineId, SCRAP_TO_REPAIR_FUND_TYPE),
  ]);
  const merged = new Map<string, IntakeRecordItem>();
  for (const source of [intake.items, reverse.items]) {
    for (const [nomenclatureId, rec] of source) {
      const prev = merged.get(nomenclatureId);
      merged.set(nomenclatureId, {
        nomenclatureId,
        partLabel: rec.partLabel || prev?.partLabel || '',
        qty: (prev?.qty ?? 0) + rec.qty,
      });
    }
  }
  return merged;
}

/** Остатки по номенклатуре в локации склада (по коду локации: `scrap`, `repair_fund`, ...). */
async function loadLocationBalances(locationCode: string, nomenclatureIds: string[]): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  if (nomenclatureIds.length === 0) return balances;
  const locRows = await db
    .select({ id: warehouseLocations.id })
    .from(warehouseLocations)
    .where(eq(warehouseLocations.code, locationCode))
    .limit(1);
  const locId = locRows[0]?.id ? String(locRows[0].id) : null;
  if (!locId) return balances;
  const rows = await db
    .select({ nomenclatureId: erpRegStockBalance.nomenclatureId, qty: erpRegStockBalance.qty })
    .from(erpRegStockBalance)
    .where(and(eq(erpRegStockBalance.warehouseLocationId, locId), inArray(erpRegStockBalance.nomenclatureId, nomenclatureIds)));
  for (const row of rows) balances.set(String(row.nomenclatureId), Math.max(0, Number(row.qty) || 0));
  return balances;
}

/** Целевой набор деталей {nomenclatureId → {qty, label}} из позиций двигателя. */
function resolveTargetItems(
  items: IntakeItem[],
  nomMap: Map<string, string>,
): { target: Map<string, { qty: number; label: string }>; skippedNoNom: number } {
  const target = new Map<string, { qty: number; label: string }>();
  let skippedNoNom = 0;
  for (const item of items) {
    const partId = String(item.partId ?? '').trim();
    const qty = Math.max(0, Math.trunc(Number(item.qty) || 0));
    if (!partId || qty <= 0) continue;
    const nomenclatureId = nomMap.get(partId);
    if (!nomenclatureId) {
      skippedNoNom += 1;
      continue;
    }
    const cur = target.get(nomenclatureId);
    if (cur) cur.qty += qty;
    else target.set(nomenclatureId, { qty, label: String(item.partLabel ?? '') });
  }
  return { target, skippedNoNom };
}

/**
 * Положительная дельта сверх high-water-mark + новые абсолютные значения отметки.
 * `marks` — уже учтённое по этому пути (номенклатура → qty).
 */
function computeDelta(
  target: Map<string, { qty: number; label: string }>,
  marks: Map<string, IntakeRecordItem>,
): { deltaLines: FundLine[]; nextMarks: Map<string, IntakeRecordItem> } {
  const deltaLines: FundLine[] = [];
  const nextMarks = new Map<string, IntakeRecordItem>(marks);
  for (const [nomenclatureId, t] of target) {
    const already = marks.get(nomenclatureId)?.qty ?? 0;
    const add = t.qty - already;
    if (add > 0) {
      deltaLines.push({ nomenclatureId, qty: add, label: t.label });
      nextMarks.set(nomenclatureId, { nomenclatureId, partLabel: t.label, qty: already + add });
    }
  }
  return { deltaLines, nextMarks };
}

/** Абсолютные значения отметки по пути: прежние + проведённые строки. */
function mergeMarks(base: Map<string, IntakeRecordItem>, lines: FundLine[]): Map<string, IntakeRecordItem> {
  const next = new Map<string, IntakeRecordItem>(base);
  for (const line of lines) {
    const prev = next.get(line.nomenclatureId);
    next.set(line.nomenclatureId, {
      nomenclatureId: line.nomenclatureId,
      partLabel: line.label || prev?.partLabel || '',
      qty: (prev?.qty ?? 0) + line.qty,
    });
  }
  return next;
}

/**
 * Ядро движения по ремонтному фонду: складской документ + его проводка + след в истории.
 * Своя причина (словами для оператора), свой тип операции в `operations` и — для
 * перемещения из утиля — свои склады «из» и «куда».
 */
async function postFundMovement(args: {
  engineId: string;
  target: IntakeTarget;
  lines: FundLine[];
  /** Абсолютные значения отметки по этому пути (номенклатура → qty). */
  markItems: IntakeRecordItem[];
  /** Прежняя запись следа по этому пути — заменяется (soft-delete), как в приходе. */
  replaceOperationId?: string | null;
  actor: Actor;
}): Promise<Result<{ documentId: string; posted: number; addedQty: number }>> {
  const ts = nowMs();
  const docNo = `${args.target.docPrefix}-${args.engineId.slice(0, 8)}-${String(ts).slice(-8)}`;
  const isTransfer = args.target.docType === 'stock_transfer';
  const payload: Record<string, unknown> = isTransfer
    ? {
        fromWarehouseId: args.target.fromWarehouseId ?? WAREHOUSE_LOCATION_SCRAP,
        toWarehouseId: args.target.toWarehouseId ?? WAREHOUSE_LOCATION_REPAIR_FUND,
        reason: args.target.reason,
        engineId: args.engineId,
      }
    : {
        warehouseId: args.target.warehouseId,
        expectedDate: ts,
        sourceType: 'inventory_opening',
        reason: args.target.reason,
        engineId: args.engineId,
      };
  const created = await createWarehouseDocument({
    docType: args.target.docType,
    status: isTransfer ? 'draft' : 'planned',
    docNo,
    docDate: ts,
    payloadJson: JSON.stringify(payload),
    lines: args.lines.map((l) =>
      isTransfer
        ? {
            qty: l.qty,
            nomenclatureId: l.nomenclatureId,
            fromWarehouseId: args.target.fromWarehouseId ?? WAREHOUSE_LOCATION_SCRAP,
            toWarehouseId: args.target.toWarehouseId ?? WAREHOUSE_LOCATION_REPAIR_FUND,
            reason: args.target.reason,
          }
        : { qty: l.qty, nomenclatureId: l.nomenclatureId },
    ),
    actor: args.actor,
  });
  if (!created.ok) return { ok: false, error: `Не удалось создать документ движения: ${created.error}` };
  const posted = await postWarehouseDocument({ documentId: created.id, actor: args.actor });
  if (!posted.ok) return { ok: false, error: `Не удалось провести движение: ${posted.error}` };

  // След в истории: отдельная операция со своей причиной (словами для оператора).
  const intakePayload = {
    kind: args.target.opType,
    engineEntityId: args.engineId,
    documentId: created.id,
    items: args.markItems,
  };
  if (args.replaceOperationId) {
    await db.update(operations).set({ deletedAt: ts, updatedAt: ts }).where(eq(operations.id, args.replaceOperationId));
  }
  await db.insert(operations).values({
    id: randomUUID(),
    engineEntityId: args.engineId,
    operationType: args.target.opType,
    status: 'event',
    note: args.target.opNote(args.lines.length),
    performedAt: ts,
    performedBy: args.actor.username || 'system',
    metaJson: JSON.stringify(intakePayload),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'pending',
  });

  return {
    ok: true,
    documentId: created.id,
    posted: args.lines.length,
    addedQty: args.lines.reduce((s, l) => s + l.qty, 0),
  };
}

/**
 * Ф3 плана forecast-remfond-aware-2026-07: read-only превью дельты заноса — те же шаги
 * резолва и сравнения с high-water-mark, что у intakeRepairFundFromEngine, но без проводки.
 * UI показывает бейдж «дефектовка не занесена в ремфонд», если pendingQty > 0.
 */
export async function previewRepairFundIntakeFromEngine(args: {
  engineId: string;
  items: IntakeItem[];
}): Promise<Result<{ pendingQty: number; pendingPositions: number; skippedNoNom: number }>> {
  return previewIntakeFromEngine(args, REPAIR_FUND_TARGET);
}

/** Ф6 (G6): превью дельты списания утиля дефектовки в scrap-локацию. */
export async function previewScrapIntakeFromEngine(args: {
  engineId: string;
  items: IntakeItem[];
}): Promise<Result<{ pendingQty: number; pendingPositions: number; skippedNoNom: number }>> {
  return previewIntakeFromEngine(args, SCRAP_TARGET);
}

async function previewIntakeFromEngine(
  args: { engineId: string; items: IntakeItem[] },
  cfg: IntakeTarget,
): Promise<Result<{ pendingQty: number; pendingPositions: number; skippedNoNom: number }>> {
  try {
    const engineId = String(args.engineId ?? '').trim();
    if (!engineId) return { ok: false, error: 'Не задан двигатель' };
    const partIds = [...new Set(args.items.map((i) => String(i.partId ?? '').trim()).filter(Boolean))];
    const nomMap = partIds.length ? await resolvePartIdToNomenclatureMap(partIds) : new Map<string, string>();
    const { target, skippedNoNom } = resolveTargetItems(args.items, nomMap);
    // Промт КАРМАНА #380: по ремонтному фонду отметка общая (прямой приход + возврат из
    // утиля) — превью должно показывать ровно то, что дозанесёт приход.
    const prior = cfg.opType === REPAIR_FUND_INTAKE_TYPE
      ? await loadEngineFundMarks(engineId)
      : (await loadEngineIntake(engineId, cfg.opType)).items;
    let pendingQty = 0;
    let pendingPositions = 0;
    for (const [nomenclatureId, t] of target) {
      const add = t.qty - (prior.get(nomenclatureId)?.qty ?? 0);
      if (add > 0) {
        pendingQty += add;
        pendingPositions += 1;
      }
    }
    return { ok: true, pendingQty, pendingPositions, skippedNoNom };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Заносит годные к ремонту детали двигателя в ремонтный фонд (только прирост).
 * `items` — уже посчитанный на клиенте список (partId, partLabel, repairable qty),
 * см. `buildRepairFundIntakeFromInventory`.
 */
export async function intakeRepairFundFromEngine(args: {
  engineId: string;
  items: IntakeItem[];
  actor: Actor;
}): Promise<
  Result<{
    posted: number;
    addedQty: number;
    nomenclatureCount: number;
    unchanged: boolean;
    documentId: string | null;
    skippedNoNom?: number;
    /** Сколько деталей вышло из локации «утиль» обратным движением. */
    fromScrapQty?: number;
  }>
> {
  try {
    const engineId = String(args.engineId ?? '').trim();
    if (!engineId) return { ok: false, error: 'Не задан двигатель' };

    // 1) Резолвим partId → nomenclatureId (как при закрытии ремонтного наряда).
    const partIds = [...new Set(args.items.map((i) => String(i.partId ?? '').trim()).filter(Boolean))];
    const nomMap = partIds.length ? await resolvePartIdToNomenclatureMap(partIds) : new Map<string, string>();

    // 2) Целевой набор {nomenclatureId → {qty, label}} (агрегируем по номенклатуре).
    const { target, skippedNoNom } = resolveTargetItems(args.items, nomMap);

    // 3) Отметка по обоим путям в фонд: прямой приход + возврат из утиля.
    const [priorIntake, priorReverse] = await Promise.all([
      loadEngineIntake(engineId, REPAIR_FUND_INTAKE_TYPE),
      loadEngineIntake(engineId, SCRAP_TO_REPAIR_FUND_TYPE),
    ]);
    const marks = new Map<string, IntakeRecordItem>();
    for (const source of [priorIntake.items, priorReverse.items]) {
      for (const [nomenclatureId, rec] of source) {
        const prev = marks.get(nomenclatureId);
        marks.set(nomenclatureId, {
          nomenclatureId,
          partLabel: rec.partLabel || prev?.partLabel || '',
          qty: (prev?.qty ?? 0) + rec.qty,
        });
      }
    }

    // 4) Положительная дельта сверх отметки (повтор без изменений → ноль).
    const { deltaLines } = computeDelta(target, marks);
    if (deltaLines.length === 0) {
      return { ok: true, posted: 0, addedQty: 0, nomenclatureCount: target.size, unchanged: true, documentId: null };
    }

    // 5) Что из дельты фактически лежит в локации «утиль» — сначала выходит из неё.
    const scrapBalances = await loadLocationBalances(
      WAREHOUSE_LOCATION_SCRAP,
      deltaLines.map((l) => l.nomenclatureId),
    );
    const reverseLines: FundLine[] = [];
    const intakeLines: FundLine[] = [];
    for (const line of deltaLines) {
      const inScrap = Math.min(line.qty, scrapBalances.get(line.nomenclatureId) ?? 0);
      if (inScrap > 0) reverseLines.push({ ...line, qty: inScrap });
      if (line.qty - inScrap > 0) intakeLines.push({ ...line, qty: line.qty - inScrap });
    }

    // 6) Сначала выводим детали из локации «утиль» (обратное движение)…
    let posted = 0;
    let addedQty = 0;
    let documentId: string | null = null;
    let fromScrapQty = 0;
    if (reverseLines.length > 0) {
      const reverse = await postFundMovement({
        engineId,
        target: SCRAP_TO_REPAIR_FUND_TARGET,
        lines: reverseLines,
        markItems: [...mergeMarks(priorReverse.items, reverseLines).values()],
        replaceOperationId: priorReverse.opId,
        actor: args.actor,
      });
      if (!reverse.ok) return { ok: false, error: reverse.error };
      posted += reverse.posted;
      addedQty += reverse.addedQty;
      fromScrapQty += reverse.addedQty;
      documentId = reverse.documentId;
    }

    // 7) …и только потом кладём в фонд то, чего в утиле не было.
    if (intakeLines.length > 0) {
      const intake = await postFundMovement({
        engineId,
        target: REPAIR_FUND_TARGET,
        lines: intakeLines,
        markItems: [...mergeMarks(priorIntake.items, intakeLines).values()],
        replaceOperationId: priorIntake.opId,
        actor: args.actor,
      });
      if (!intake.ok) return { ok: false, error: intake.error };
      posted += intake.posted;
      addedQty += intake.addedQty;
      documentId = documentId ?? intake.documentId;
    }

    return {
      ok: true,
      posted,
      addedQty,
      nomenclatureCount: target.size,
      unchanged: false,
      documentId,
      ...(fromScrapQty > 0 ? { fromScrapQty } : {}),
      ...(skippedNoNom > 0 ? { skippedNoNom } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Промт КАРМАНА #380: обратное складское движение «утиль → ремонтный фонд».
 *
 * По образу прихода в фонд: своя причина словами, своя запись в истории склада
 * (документ перемещения `stock_transfer` + след операции `scrap_to_repair_fund`),
 * своя проверка баланса (в утиле должно хватать деталей) и своя идемпотентность
 * (high-water-mark по номенклатуре: повтор без изменений → ноль движения).
 *
 * Механика: деталь сначала выходит из локации «утиль» и только потом ложится в
 * ремонтный фонд — две правды в одном месте не возникают.
 */
export async function returnScrapToRepairFund(args: {
  engineId: string;
  items: IntakeItem[];
  actor: Actor;
}): Promise<
  Result<{
    posted: number;
    movedQty: number;
    nomenclatureCount: number;
    unchanged: boolean;
    documentId: string | null;
    skippedNoNom?: number;
  }>
> {
  try {
    const engineId = String(args.engineId ?? '').trim();
    if (!engineId) return { ok: false, error: 'Не задан двигатель' };

    const partIds = [...new Set(args.items.map((i) => String(i.partId ?? '').trim()).filter(Boolean))];
    const nomMap = partIds.length ? await resolvePartIdToNomenclatureMap(partIds) : new Map<string, string>();
    const { target, skippedNoNom } = resolveTargetItems(args.items, nomMap);

    // Отметка по этому пути (повтор без изменений → ноль движения).
    const prior = await loadEngineIntake(engineId, SCRAP_TO_REPAIR_FUND_TYPE);
    const { deltaLines } = computeDelta(target, prior.items);
    if (deltaLines.length === 0) {
      return { ok: true, posted: 0, movedQty: 0, nomenclatureCount: target.size, unchanged: true, documentId: null };
    }

    // Своя проверка баланса: в локации «утиль» должно хватать деталей.
    const scrapBalances = await loadLocationBalances(
      WAREHOUSE_LOCATION_SCRAP,
      deltaLines.map((l) => l.nomenclatureId),
    );
    const missing: string[] = [];
    for (const line of deltaLines) {
      const available = scrapBalances.get(line.nomenclatureId) ?? 0;
      if (available < line.qty) {
        missing.push(`${line.label || line.nomenclatureId} (в утиле ${available}, просят ${line.qty})`);
      }
    }
    if (missing.length > 0) {
      return { ok: false, error: `В локации «утиль» не хватает деталей: ${missing.join('; ')}` };
    }

    const posted = await postFundMovement({
      engineId,
      target: SCRAP_TO_REPAIR_FUND_TARGET,
      lines: deltaLines,
      markItems: [...mergeMarks(prior.items, deltaLines).values()],
      replaceOperationId: prior.opId,
      actor: args.actor,
    });
    if (!posted.ok) return { ok: false, error: posted.error };

    return {
      ok: true,
      posted: posted.posted,
      movedQty: posted.addedQty,
      nomenclatureCount: target.size,
      unchanged: false,
      documentId: posted.documentId,
      ...(skippedNoNom > 0 ? { skippedNoNom } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Ф6 (G6): списывает утиль дефектовки двигателя в scrap-локацию (только прирост,
 * идемпотентно по high-water-mark — та же защита от двойных приходов, что у ремфонда).
 */
export async function intakeScrapFromEngine(args: {
  engineId: string;
  items: IntakeItem[];
  actor: Actor;
}): Promise<
  Result<{
    posted: number;
    addedQty: number;
    nomenclatureCount: number;
    unchanged: boolean;
    documentId: string | null;
    skippedNoNom?: number;
  }>
> {
  return intakeFromEngine(args, SCRAP_TARGET);
}

async function intakeFromEngine(
  args: { engineId: string; items: IntakeItem[]; actor: Actor },
  cfg: IntakeTarget,
): Promise<
  Result<{
    posted: number;
    addedQty: number;
    nomenclatureCount: number;
    unchanged: boolean;
    documentId: string | null;
    skippedNoNom?: number;
  }>
> {
  try {
    const engineId = String(args.engineId ?? '').trim();
    if (!engineId) return { ok: false, error: 'Не задан двигатель' };

    // 1) Резолвим partId → nomenclatureId (как при закрытии ремонтного наряда).
    const partIds = [...new Set(args.items.map((i) => String(i.partId ?? '').trim()).filter(Boolean))];
    const nomMap = partIds.length ? await resolvePartIdToNomenclatureMap(partIds) : new Map<string, string>();

    // 2) Целевой набор {nomenclatureId → {qty, label}} (агрегируем по номенклатуре).
    const { target, skippedNoNom } = resolveTargetItems(args.items, nomMap);

    // 3) High-water-mark прошлого заноса и положительная дельта.
    const prior = await loadEngineIntake(engineId, cfg.opType);
    const { deltaLines, nextMarks } = computeDelta(target, prior.items);

    if (deltaLines.length === 0) {
      return { ok: true, posted: 0, addedQty: 0, nomenclatureCount: target.size, unchanged: true, documentId: null };
    }

    // 4) Проводим прирост складским документом и оставляем след в истории.
    const posted = await postFundMovement({
      engineId,
      target: cfg,
      lines: deltaLines,
      markItems: [...nextMarks.values()],
      replaceOperationId: prior.opId,
      actor: args.actor,
    });
    if (!posted.ok) return { ok: false, error: posted.error };

    const addedQty = deltaLines.reduce((s, l) => s + l.qty, 0);
    return {
      ok: true,
      posted: deltaLines.length,
      addedQty,
      nomenclatureCount: target.size,
      unchanged: false,
      documentId: posted.documentId,
      ...(skippedNoNom > 0 ? { skippedNoNom } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Все остатки локации по номенклатуре (по коду локации). */
async function loadAllLocationBalances(locationCode: string): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  const locRows = await db
    .select({ id: warehouseLocations.id })
    .from(warehouseLocations)
    .where(eq(warehouseLocations.code, locationCode))
    .limit(1);
  const locId = locRows[0]?.id ? String(locRows[0].id) : null;
  if (!locId) return balances;
  const rows = await db
    .select({ nomenclatureId: erpRegStockBalance.nomenclatureId, qty: erpRegStockBalance.qty })
    .from(erpRegStockBalance)
    .where(eq(erpRegStockBalance.warehouseLocationId, locId));
  for (const row of rows) balances.set(String(row.nomenclatureId), Math.max(0, Number(row.qty) || 0));
  return balances;
}

/** Расхождение по детали: учтена в ремонтном фонде, а в локации «утиль» остаток лежит. */
export type ScrapFundDiscrepancy = {
  nomenclatureId: string;
  partLabel: string;
  /** Двигатели, по которым деталь заносилась в ремонтный фонд. */
  engineIds: string[];
  /** Учтено в ремонтном фонде прямым приходом. */
  fundQty: number;
  /** Остаток в локации «утиль». */
  scrapQty: number;
  /** Выведено из утиля обратным движением (расхождение по ним снято). */
  movedQty: number;
  /** Оценка: сколько единиц может числиться в двух местах одновременно. */
  qty: number;
};

/**
 * Промт КАРМАНА #380: read-only замер расхождений по деталям (по образу
 * `engines:scrap:consistency` для двигателей).
 *
 * Ничего не гасит и не правит: только честный список. Старые остатки в утиле,
 * которые уже числятся в фонде, показываются здесь — решение по ним у владельца.
 */
export async function measureScrapFundDiscrepancies(): Promise<
  Result<{
    checkedAt: number;
    discrepancies: ScrapFundDiscrepancy[];
    totalQty: number;
    totalPositions: number;
  }>
> {
  try {
    const rows = await db
      .select({
        operationType: operations.operationType,
        engineEntityId: operations.engineEntityId,
        metaJson: operations.metaJson,
      })
      .from(operations)
      .where(
        and(
          inArray(operations.operationType, [REPAIR_FUND_INTAKE_TYPE, SCRAP_TO_REPAIR_FUND_TYPE]),
          isNull(operations.deletedAt),
        ),
      );

    const fundByNom = new Map<string, { qty: number; label: string; engineIds: Set<string> }>();
    const movedByNom = new Map<string, number>();
    for (const row of rows) {
      const parsed = safeJsonParse(String(row.metaJson ?? ''));
      const items = parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? ((parsed as { items: unknown[] }).items)
        : [];
      const engineId = String(row.engineEntityId ?? '').trim();
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = raw as Record<string, unknown>;
        const nomenclatureId = String(rec.nomenclatureId ?? '').trim();
        const qty = Math.max(0, Math.trunc(Number(rec.qty) || 0));
        if (!nomenclatureId || qty <= 0) continue;
        if (String(row.operationType) === SCRAP_TO_REPAIR_FUND_TYPE) {
          movedByNom.set(nomenclatureId, (movedByNom.get(nomenclatureId) ?? 0) + qty);
          continue;
        }
        const cur = fundByNom.get(nomenclatureId);
        if (cur) {
          cur.qty += qty;
          if (engineId) cur.engineIds.add(engineId);
        } else {
          fundByNom.set(nomenclatureId, {
            qty,
            label: String(rec.partLabel ?? ''),
            engineIds: new Set(engineId ? [engineId] : []),
          });
        }
      }
    }

    const scrapBalances = await loadAllLocationBalances(WAREHOUSE_LOCATION_SCRAP);
    const discrepancies: ScrapFundDiscrepancy[] = [];
    for (const [nomenclatureId, fund] of fundByNom) {
      const scrapQty = scrapBalances.get(nomenclatureId) ?? 0;
      if (scrapQty <= 0) continue;
      discrepancies.push({
        nomenclatureId,
        partLabel: fund.label,
        engineIds: [...fund.engineIds],
        fundQty: fund.qty,
        scrapQty,
        movedQty: movedByNom.get(nomenclatureId) ?? 0,
        qty: Math.min(fund.qty, scrapQty),
      });
    }
    discrepancies.sort((a, b) => b.qty - a.qty || a.nomenclatureId.localeCompare(b.nomenclatureId));

    return {
      ok: true,
      checkedAt: nowMs(),
      discrepancies,
      totalQty: discrepancies.reduce((s, d) => s + d.qty, 0),
      totalPositions: discrepancies.length,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Ремфонд Ф2: списание отремонтированных деталей из ремонтного фонда при закрытии
 * ремонтного наряда (деталь признана годной к сборке → покидает фонд). qty — из
 * строк наряда (сколько отремонтировано). Списываем `min(qty, остаток фонда)` —
 * проводка склада блокирует уход в минус, поэтому clamp обязателен; деталей, которых
 * в фонде нет (не заносили дефектовкой), списание просто не трогает. Best-effort:
 * вызывается в try/catch на закрытии наряда — сбой расхода не валит закрытие.
 */
export async function releaseRepairFundForWorkOrder(args: {
  workLines: Array<{ partId?: string | null; qty?: number | null }>;
  actor: Actor;
}): Promise<Result<{ released: number; releasedQty: number }>> {
  try {
    const byPart = new Map<string, number>();
    for (const wl of args.workLines) {
      const partId = String(wl?.partId ?? '').trim();
      const qty = Math.max(0, Math.trunc(Number(wl?.qty) || 0));
      if (!partId || qty <= 0) continue;
      byPart.set(partId, (byPart.get(partId) ?? 0) + qty);
    }
    if (byPart.size === 0) return { ok: true, released: 0, releasedQty: 0 };

    const nomMap = await resolvePartIdToNomenclatureMap([...byPart.keys()]);
    const wantByNom = new Map<string, number>();
    for (const [partId, qty] of byPart) {
      const nomId = nomMap.get(partId);
      if (!nomId) continue;
      wantByNom.set(nomId, (wantByNom.get(nomId) ?? 0) + qty);
    }
    if (wantByNom.size === 0) return { ok: true, released: 0, releasedQty: 0 };

    const locRows = await db
      .select({ id: warehouseLocations.id })
      .from(warehouseLocations)
      .where(eq(warehouseLocations.code, WAREHOUSE_LOCATION_REPAIR_FUND))
      .limit(1);
    const locId = locRows[0]?.id ? String(locRows[0].id) : null;
    if (!locId) return { ok: true, released: 0, releasedQty: 0 };

    const nomIds = [...wantByNom.keys()];
    const balRows = await db
      .select({ nomenclatureId: erpRegStockBalance.nomenclatureId, qty: erpRegStockBalance.qty })
      .from(erpRegStockBalance)
      .where(and(eq(erpRegStockBalance.warehouseLocationId, locId), inArray(erpRegStockBalance.nomenclatureId, nomIds)));
    const balByNom = new Map<string, number>();
    for (const r of balRows) balByNom.set(String(r.nomenclatureId), Math.max(0, Number(r.qty) || 0));

    const lines: Array<{ nomenclatureId: string; qty: number }> = [];
    for (const [nomId, want] of wantByNom) {
      const release = Math.min(want, balByNom.get(nomId) ?? 0);
      if (release > 0) lines.push({ nomenclatureId: nomId, qty: release });
    }
    if (lines.length === 0) return { ok: true, released: 0, releasedQty: 0 };

    const ts = nowMs();
    const docNo = `RFR-${String(ts).slice(-10)}`;
    const created = await createWarehouseDocument({
      docType: 'stock_writeoff',
      status: 'draft',
      docNo,
      docDate: ts,
      payloadJson: JSON.stringify({
        warehouseId: WAREHOUSE_LOCATION_REPAIR_FUND,
        reason: 'Списание из ремфонда: деталь отремонтирована',
      }),
      lines: lines.map((l) => ({ qty: l.qty, nomenclatureId: l.nomenclatureId, warehouseId: WAREHOUSE_LOCATION_REPAIR_FUND })),
      actor: args.actor,
    });
    if (!created.ok) return { ok: false, error: created.error };
    const posted = await postWarehouseDocument({ documentId: created.id, actor: args.actor });
    if (!posted.ok) return { ok: false, error: posted.error };

    return { ok: true, released: lines.length, releasedQty: lines.reduce((s, l) => s + l.qty, 0) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

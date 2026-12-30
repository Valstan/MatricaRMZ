import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { resolveEffectiveServicePrice, type ServicePriceHistoryDto, type ServicePriceOrderDto } from '@matricarmz/shared';

import { db } from '../database/db.js';
import {
  attributeDefs,
  attributeValues,
  directoryServices,
  erpNomenclature,
  servicePriceHistory,
  servicePriceOrders,
} from '../database/schema.js';
import { setEntityAttribute } from './adminMasterdataService.js';
import { getInstanceRole, shouldRunBackgroundJobs } from './instanceRole.js';
import { describeError, logInfo, logWarn } from '../utils/logger.js';

const SYSTEM_ACTOR = { id: 'system', username: 'system', role: 'system' } as const;
const PRICE_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PRICE_SWEEP_FIRST_DELAY_MS = 10 * 60 * 1000;

let sweepTimer: NodeJS.Timeout | null = null;

export type ServicePriceOrder = ServicePriceOrderDto;
export type ServicePriceHistoryRow = ServicePriceHistoryDto & {
  serviceName: string | null;
  nomenclatureName: string | null;
  nomenclatureCode: string | null;
};

type Actor = { id: string; username: string; role?: string };
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

function nowMs() {
  return Date.now();
}

function toOrderDto(r: typeof servicePriceOrders.$inferSelect): ServicePriceOrder {
  return {
    id: String(r.id),
    orderNumber: String(r.orderNumber ?? ''),
    orderDate: Number(r.orderDate ?? 0),
    title: String(r.title ?? ''),
    notes: r.notes ?? null,
    documentLink: r.documentLink ?? null,
    issuedByEmployeeId: r.issuedByEmployeeId ? String(r.issuedByEmployeeId) : null,
    effectiveFrom: Number(r.effectiveFrom ?? 0),
    status: String(r.status ?? 'active'),
    createdAt: Number(r.createdAt ?? 0),
    updatedAt: Number(r.updatedAt ?? 0),
  };
}

function toHistoryDto(r: typeof servicePriceHistory.$inferSelect): ServicePriceHistoryDto {
  return {
    id: String(r.id),
    serviceId: r.serviceId ? String(r.serviceId) : null,
    nomenclatureId: r.nomenclatureId ? String(r.nomenclatureId) : null,
    orderId: String(r.orderId),
    price: Number(r.price ?? 0),
    priceCurrency: String(r.priceCurrency ?? 'RUB'),
    effectiveFrom: Number(r.effectiveFrom ?? 0),
    notes: r.notes ?? null,
    createdAt: Number(r.createdAt ?? 0),
    updatedAt: Number(r.updatedAt ?? 0),
  };
}

export async function listServicePriceOrders(args?: {
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: Array<ServicePriceOrder & { linesCount: number }> }>> {
  try {
    const conds = [isNull(servicePriceOrders.deletedAt)];
    if (args?.status) conds.push(eq(servicePriceOrders.status, args.status));
    const limit = Math.min(Math.max(Number(args?.limit ?? 200), 1), 2000);
    const offset = Math.max(Number(args?.offset ?? 0), 0);
    const rows = await db
      .select()
      .from(servicePriceOrders)
      .where(and(...conds))
      .orderBy(desc(servicePriceOrders.effectiveFrom), desc(servicePriceOrders.orderDate))
      .limit(limit)
      .offset(offset);
    const ids = rows.map((r) => String(r.id));
    const counts = new Map<string, number>();
    if (ids.length) {
      const lines = await db
        .select({ orderId: servicePriceHistory.orderId })
        .from(servicePriceHistory)
        .where(and(inArray(servicePriceHistory.orderId, ids), isNull(servicePriceHistory.deletedAt)));
      for (const l of lines) counts.set(String(l.orderId), (counts.get(String(l.orderId)) ?? 0) + 1);
    }
    return { ok: true, rows: rows.map((r) => ({ ...toOrderDto(r), linesCount: counts.get(String(r.id)) ?? 0 })) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertServicePriceOrder(args: {
  id?: string;
  orderNumber: string;
  orderDate: number;
  title: string;
  notes?: string | null;
  documentLink?: string | null;
  issuedByEmployeeId?: string | null;
  effectiveFrom: number;
  status?: string;
}): Promise<Result<{ id: string }>> {
  try {
    const ts = nowMs();
    const id = args.id ?? randomUUID();
    const payload = {
      id,
      orderNumber: String(args.orderNumber ?? '').trim(),
      orderDate: Number(args.orderDate),
      title: String(args.title ?? '').trim(),
      notes: args.notes ?? null,
      documentLink: args.documentLink ?? null,
      issuedByEmployeeId: args.issuedByEmployeeId ?? null,
      effectiveFrom: Number(args.effectiveFrom),
      status: String(args.status ?? 'active'),
      updatedAt: ts,
    } as const;
    if (!payload.orderNumber || !payload.title) {
      return { ok: false, error: 'Номер и название приказа обязательны' };
    }
    const dup = await db
      .select({ id: servicePriceOrders.id })
      .from(servicePriceOrders)
      .where(and(eq(servicePriceOrders.orderNumber, payload.orderNumber), isNull(servicePriceOrders.deletedAt)))
      .limit(1);
    if (dup[0] && String(dup[0].id) !== id) {
      return { ok: false, error: `Приказ № ${payload.orderNumber} уже есть` };
    }
    if (args.id) {
      await db
        .update(servicePriceOrders)
        .set(payload)
        .where(and(eq(servicePriceOrders.id, args.id), isNull(servicePriceOrders.deletedAt)));
    } else {
      await db.insert(servicePriceOrders).values({ ...payload, createdAt: ts, deletedAt: null, syncStatus: 'synced' });
    }
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function deleteServicePriceOrder(id: string): Promise<Result<{ id: string }>> {
  try {
    const ts = nowMs();
    await db
      .update(servicePriceHistory)
      .set({ deletedAt: ts, updatedAt: ts })
      .where(and(eq(servicePriceHistory.orderId, id), isNull(servicePriceHistory.deletedAt)));
    await db
      .update(servicePriceOrders)
      .set({ deletedAt: ts, updatedAt: ts })
      .where(and(eq(servicePriceOrders.id, id), isNull(servicePriceOrders.deletedAt)));
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listServicePriceHistory(args: {
  serviceId?: string;
  nomenclatureId?: string;
  orderId?: string;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: ServicePriceHistoryRow[] }>> {
  try {
    const conds = [isNull(servicePriceHistory.deletedAt)];
    if (args.serviceId) conds.push(eq(servicePriceHistory.serviceId, args.serviceId as any));
    if (args.nomenclatureId) conds.push(eq(servicePriceHistory.nomenclatureId, args.nomenclatureId as any));
    if (args.orderId) conds.push(eq(servicePriceHistory.orderId, args.orderId));
    const limit = Math.min(Math.max(Number(args?.limit ?? 500), 1), 5000);
    const offset = Math.max(Number(args?.offset ?? 0), 0);
    const rows = await db
      .select({
        row: servicePriceHistory,
        serviceName: directoryServices.name,
        name: erpNomenclature.name,
        code: erpNomenclature.code,
      })
      .from(servicePriceHistory)
      .leftJoin(directoryServices, eq(directoryServices.id, servicePriceHistory.serviceId))
      .leftJoin(erpNomenclature, eq(erpNomenclature.id, servicePriceHistory.nomenclatureId))
      .where(and(...conds))
      .orderBy(desc(servicePriceHistory.effectiveFrom))
      .limit(limit)
      .offset(offset);
    return {
      ok: true,
      rows: rows.map((r) => ({
        ...toHistoryDto(r.row),
        serviceName: r.serviceName ?? null,
        nomenclatureName: r.name ?? null,
        nomenclatureCode: r.code ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function readCardPrice(serviceId: string): Promise<{ exists: boolean; price: number | null }> {
  const rows = await db
    .select({ price: directoryServices.price })
    .from(directoryServices)
    .where(and(eq(directoryServices.id, serviceId as any), isNull(directoryServices.deletedAt)))
    .limit(1);
  const row = rows[0];
  if (!row) return { exists: false, price: null };
  return { exists: true, price: row.price == null ? null : Number(row.price) };
}

/**
 * Цена, по которой наряды считают услугу, живёт в карточке услуги. Приказ — источник,
 * карточка — рабочее место оператора, поэтому вступившая в силу строка приказа переносится
 * в карточку сразу, а не по расписанию: иначе наряд, выписанный после подписания приказа,
 * считался бы по старой цене. Будущие строки карточку не трогают — их применит следующая
 * правка приказа или ручной пересчёт (кнопка «Применить действующие цены»).
 *
 * Пишем в строгую `directory_services` напрямую, а не через дверь `patchServiceStrict`:
 * дверь отказывает на дубле карточки по всем полям, а приказ обязан применить цену, даже
 * если после этого две карточки совпадут. `sync_status='pending'` развозит публикатор словарей.
 */
export async function applyEffectiveServicePriceToCard(
  serviceId: string,
  now = nowMs(),
): Promise<Result<{ applied: boolean; price: number | null; reason?: string }>> {
  try {
    const rows = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.serviceId, serviceId as any), isNull(servicePriceHistory.deletedAt)));
    const effective = resolveEffectiveServicePrice(rows.map(toHistoryDto), now);
    if (!effective) return { ok: true, applied: false, price: null, reason: 'нет вступившей в силу строки' };
    const card = await readCardPrice(serviceId);
    if (!card.exists) return { ok: true, applied: false, price: effective.price, reason: 'карточка услуги не найдена' };
    if (card.price === effective.price) return { ok: true, applied: false, price: effective.price, reason: 'цена уже совпадает' };
    const ts = nowMs();
    await db
      .update(directoryServices)
      .set({ price: effective.price, updatedAt: ts, syncStatus: 'pending' })
      .where(and(eq(directoryServices.id, serviceId as any), isNull(directoryServices.deletedAt)));
    return { ok: true, applied: true, price: effective.price };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Легаси-путь (строки приказа, созданные до B5a-2 2b-2): цена пишется EAV-атрибутом `price`
 * сущности, на которую указывал `nomenclature_id`.
 */
export async function applyEffectiveServicePriceToNomenclature(
  actor: Actor,
  nomenclatureId: string,
  now = nowMs(),
): Promise<Result<{ applied: boolean; price: number | null; reason?: string }>> {
  try {
    const rows = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.nomenclatureId, nomenclatureId as any), isNull(servicePriceHistory.deletedAt)));
    const effective = resolveEffectiveServicePrice(rows.map(toHistoryDto), now);
    if (!effective) return { ok: true, applied: false, price: null, reason: 'нет вступившей в силу строки' };
    const set = await setEntityAttribute(actor, nomenclatureId, 'price', effective.price);
    if (!set.ok) return { ok: true, applied: false, price: effective.price, reason: set.error };
    return { ok: true, applied: true, price: effective.price };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function setServicePriceByOrder(
  actor: Actor,
  args: {
    nomenclatureId: string;
    orderId: string;
    price: number;
    priceCurrency?: string;
    effectiveFrom?: number;
    notes?: string | null;
  },
): Promise<Result<{ id: string; applied: boolean; appliedPrice: number | null; applyReason?: string }>> {
  try {
    const order = await db
      .select({ id: servicePriceOrders.id, effectiveFrom: servicePriceOrders.effectiveFrom })
      .from(servicePriceOrders)
      .where(and(eq(servicePriceOrders.id, args.orderId), isNull(servicePriceOrders.deletedAt)))
      .limit(1);
    if (!order[0]) return { ok: false, error: 'Приказ не найден' };
    const service = await db
      .select({ id: erpNomenclature.id })
      .from(erpNomenclature)
      .where(eq(erpNomenclature.id, args.nomenclatureId))
      .limit(1);
    if (!service[0]) return { ok: false, error: 'Услуга не найдена в номенклатуре' };
    const price = Math.trunc(Number(args.price));
    if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'Цена должна быть неотрицательным числом' };
    const effectiveFrom = Number(args.effectiveFrom ?? order[0].effectiveFrom ?? Date.now());
    const ts = Date.now();
    const existing = await db
      .select({ id: servicePriceHistory.id })
      .from(servicePriceHistory)
      .where(
        and(
          eq(servicePriceHistory.nomenclatureId, args.nomenclatureId),
          eq(servicePriceHistory.orderId, args.orderId),
          isNull(servicePriceHistory.deletedAt),
        ),
      )
      .limit(1);
    let id: string;
    if (existing[0]?.id) {
      id = String(existing[0].id);
      await db
        .update(servicePriceHistory)
        .set({ price, priceCurrency: String(args.priceCurrency ?? 'RUB'), effectiveFrom, notes: args.notes ?? null, updatedAt: ts })
        .where(eq(servicePriceHistory.id, id));
    } else {
      id = randomUUID();
      await db.insert(servicePriceHistory).values({
        id,
        nomenclatureId: args.nomenclatureId,
        orderId: args.orderId,
        price,
        priceCurrency: String(args.priceCurrency ?? 'RUB'),
        effectiveFrom,
        notes: args.notes ?? null,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
      });
    }
    const applied = await applyEffectiveServicePriceToNomenclature(actor, args.nomenclatureId, ts);
    if (!applied.ok) return { ok: true, id, applied: false, appliedPrice: null, applyReason: applied.error };
    return {
      ok: true,
      id,
      applied: applied.applied,
      appliedPrice: applied.price,
      ...(applied.reason ? { applyReason: applied.reason } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Строка приказа по карточке услуги (B5a-2 2b-2): ключ — `directory_services.id`. */
export async function setServicePriceByServiceCard(
  args: {
    serviceId: string;
    orderId: string;
    price: number;
    priceCurrency?: string;
    effectiveFrom?: number;
    notes?: string | null;
  },
): Promise<Result<{ id: string; applied: boolean; appliedPrice: number | null; applyReason?: string }>> {
  try {
    const order = await db
      .select({ id: servicePriceOrders.id, effectiveFrom: servicePriceOrders.effectiveFrom })
      .from(servicePriceOrders)
      .where(and(eq(servicePriceOrders.id, args.orderId), isNull(servicePriceOrders.deletedAt)))
      .limit(1);
    if (!order[0]) return { ok: false, error: 'Приказ не найден' };
    const card = await readCardPrice(args.serviceId);
    if (!card.exists) return { ok: false, error: 'Карточка услуги не найдена' };
    const price = Math.trunc(Number(args.price));
    if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'Цена должна быть неотрицательным числом' };
    const effectiveFrom = Number(args.effectiveFrom ?? order[0].effectiveFrom ?? Date.now());
    const ts = Date.now();
    const existing = await db
      .select({ id: servicePriceHistory.id })
      .from(servicePriceHistory)
      .where(
        and(
          eq(servicePriceHistory.serviceId, args.serviceId as any),
          eq(servicePriceHistory.orderId, args.orderId),
          isNull(servicePriceHistory.deletedAt),
        ),
      )
      .limit(1);
    let id: string;
    if (existing[0]?.id) {
      id = String(existing[0].id);
      await db
        .update(servicePriceHistory)
        .set({ price, priceCurrency: String(args.priceCurrency ?? 'RUB'), effectiveFrom, notes: args.notes ?? null, updatedAt: ts })
        .where(eq(servicePriceHistory.id, id));
    } else {
      id = randomUUID();
      await db.insert(servicePriceHistory).values({
        id,
        serviceId: args.serviceId,
        orderId: args.orderId,
        price,
        priceCurrency: String(args.priceCurrency ?? 'RUB'),
        effectiveFrom,
        notes: args.notes ?? null,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
      });
    }
    const applied = await applyEffectiveServicePriceToCard(args.serviceId, ts);
    if (!applied.ok) return { ok: true, id, applied: false, appliedPrice: null, applyReason: applied.error };
    return {
      ok: true,
      id,
      applied: applied.applied,
      appliedPrice: applied.price,
      ...(applied.reason ? { applyReason: applied.reason } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function deleteServicePriceHistoryRow(
  actor: Actor,
  id: string,
): Promise<Result<{ id: string; applied: boolean; appliedPrice: number | null }>> {
  try {
    const ts = nowMs();
    const row = await db
      .select({
        id: servicePriceHistory.id,
        nomenclatureId: servicePriceHistory.nomenclatureId,
        serviceId: servicePriceHistory.serviceId,
      })
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.id, id), isNull(servicePriceHistory.deletedAt)))
      .limit(1);
    if (!row[0]) return { ok: false, error: 'Строка приказа не найдена' };
    await db.update(servicePriceHistory).set({ deletedAt: ts, updatedAt: ts }).where(eq(servicePriceHistory.id, id));
    // После удаления строки карточка возвращается к предыдущей действующей цене, если она есть.
    const applied = row[0].serviceId
      ? await applyEffectiveServicePriceToCard(String(row[0].serviceId), ts)
      : await applyEffectiveServicePriceToNomenclature(actor, String(row[0].nomenclatureId ?? ''), ts);
    return { ok: true, id, applied: applied.ok ? applied.applied : false, appliedPrice: applied.ok ? applied.price : null };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Действующая строка приказа: сначала по карточке услуги, затем (для старых строк) по номенклатуре. */
export async function getCurrentServicePrice(id: string): Promise<Result<{ row: ServicePriceHistoryDto | null }>> {
  try {
    const byCard = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.serviceId, id as any), isNull(servicePriceHistory.deletedAt)));
    if (byCard.length > 0) return { ok: true, row: resolveEffectiveServicePrice(byCard.map(toHistoryDto), nowMs()) };
    const byNomenclature = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.nomenclatureId, id as any), isNull(servicePriceHistory.deletedAt)));
    return { ok: true, row: resolveEffectiveServicePrice(byNomenclature.map(toHistoryDto), nowMs()) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export type ServicePriceSweepResult = { checked: number; applied: number; skipped: number; failed: number };

/**
 * Ночной проход: цена «с 1-го числа» попадает в карточку без напоминаний.
 * Событийный путь (правка приказа, удаление строки) применяет цену только в момент
 * правки, поэтому будущая строка, чья дата наступила между правками, висела бы в карточке
 * старой ценой. Проход трогает только карточки, чья цена разошлась с действующей.
 * Строки по карточке услуги пишут в строгую `directory_services`; строки старого образца
 * (ключ — номенклатура) по-прежнему пишут EAV-атрибут `price`.
 */
export async function sweepDueServicePrices(now = Date.now()): Promise<ServicePriceSweepResult> {
  const result: ServicePriceSweepResult = { checked: 0, applied: 0, skipped: 0, failed: 0 };
  const dueRows = await db
    .select({ nomenclatureId: servicePriceHistory.nomenclatureId, serviceId: servicePriceHistory.serviceId })
    .from(servicePriceHistory)
    .where(and(isNull(servicePriceHistory.deletedAt), lte(servicePriceHistory.effectiveFrom, now)));
  const cardIds = new Set<string>();
  const legacyIds = new Set<string>();
  for (const r of dueRows) {
    const cardId = String(r.serviceId ?? '').trim();
    const nomenclatureId = String(r.nomenclatureId ?? '').trim();
    if (cardId) cardIds.add(cardId);
    else if (nomenclatureId) legacyIds.add(nomenclatureId);
  }

  for (const id of cardIds) {
    result.checked += 1;
    const rows = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.serviceId, id as any), isNull(servicePriceHistory.deletedAt)));
    const effective = resolveEffectiveServicePrice(rows.map(toHistoryDto), now);
    if (!effective) {
      result.skipped += 1;
      continue;
    }
    const card = await readCardPrice(id);
    if (card.exists && card.price === effective.price) {
      result.skipped += 1;
      continue;
    }
    const applied = await applyEffectiveServicePriceToCard(id, now);
    if (applied.ok && applied.applied) {
      result.applied += 1;
    } else {
      result.failed += 1;
      logWarn('service price nightly sweep: card not updated', {
        serviceId: id,
        price: effective.price,
        error: applied.ok ? (applied.reason ?? 'not applied') : applied.error,
      });
    }
  }

  for (const id of legacyIds) {
    result.checked += 1;
    const rows = await db
      .select()
      .from(servicePriceHistory)
      .where(and(eq(servicePriceHistory.nomenclatureId, id as any), isNull(servicePriceHistory.deletedAt)));
    const effective = resolveEffectiveServicePrice(rows.map(toHistoryDto), now);
    if (!effective) {
      result.skipped += 1;
      continue;
    }
    const current = await db
      .select({ valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .innerJoin(attributeDefs, eq(attributeValues.attributeDefId, attributeDefs.id))
      .where(and(eq(attributeValues.entityId, id as any), eq(attributeDefs.code, 'price'), isNull(attributeValues.deletedAt)))
      .limit(1);
    let currentPrice: number | null = null;
    try {
      const parsed = JSON.parse(String(current[0]?.valueJson ?? ''));
      currentPrice = Number.isFinite(Number(parsed)) ? Number(parsed) : null;
    } catch {
      currentPrice = null;
    }
    if (currentPrice === effective.price) {
      result.skipped += 1;
      continue;
    }
    const applied = await applyEffectiveServicePriceToNomenclature(SYSTEM_ACTOR, id, now);
    if (applied.ok && applied.applied) {
      result.applied += 1;
    } else {
      result.failed += 1;
      logWarn('service price nightly sweep: card not updated', {
        nomenclatureId: id,
        price: effective.price,
        error: applied.ok ? (applied.reason ?? 'not applied') : applied.error,
      });
    }
  }
  logInfo('service prices nightly sweep', { ...result });
  return result;
}

export function startServicePriceSweepJob() {
  if (sweepTimer) return;
  if (!shouldRunBackgroundJobs(getInstanceRole())) {
    logInfo('service price sweep skipped on non-primary instance');
    return;
  }
  const tick = () => {
    sweepDueServicePrices().catch((e) => logWarn('service prices sweep failed', describeError(e)));
  };
  sweepTimer = setInterval(tick, PRICE_SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
  setTimeout(tick, PRICE_SWEEP_FIRST_DELAY_MS).unref?.();
}

export function stopServicePriceSweepJob() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

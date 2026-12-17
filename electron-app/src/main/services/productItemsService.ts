import { randomUUID } from 'node:crypto';

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  PRODUCT_ITEM_KIND_LABELS,
  buildProductStagePayload,
  currentProductStage,
  findProductStageDateConflict,
  parseProductItemKind,
  parseProductStageCode,
  parseProductStagePayload,
  productItemHolding,
  productItemHoldingLabel,
  productItemLabel,
  productStageLabel,
  PRODUCT_STAGE_DATE_CODES,
  stageDatesFromStages,
  type DatedProductStage,
  type ProductItemCard,
  type ProductItemListRow,
  type ProductItemStageMark,
} from '@matricarmz/shared';

import { erpProductCards, operations } from '../database/schema.js';

/**
 * Изделия (продукция) на клиенте — чтение из ЛОКАЛЬНОЙ РЕПЛИКИ.
 *
 * Заказ владельца 09.12.2026: «Сейчас мы этот же редуктор, например, заводим
 * как двигатель. Это нехорошо нам, потому что это не двигатель».
 *
 * ПОЧЕМУ ИЗДЕЛИЯ — ОТДЕЛЬНАЯ ТАБЛИЦА, А НЕ ФИЛЬТР В СПИСКЕ ДВИГАТЕЛЕЙ:
 * карточка изделия лежит в строгой таблице `erp_product_cards` (реплика
 * серверной `erp_product_cards`), а двигатели — в `erp_engine_cards` и в EAV.
 * Списки не пересекаются по построению: в списке изделий читается ТОЛЬКО
 * `erp_product_cards`, в списке двигателей — только `entities` типа `engine`.
 * Поэтому «изделие не двигатель» держится структурой, а не дисциплиной.
 *
 * ЭТАПЫ — из общего журнала `operations` по коду операции `product_stage`
 * (свой код: в `operations` нет колонки «тип карточки», а отчёты по двигателям
 * читают журнал по коду операции — общий код впустил бы изделия в отчёт).
 * Текущий этап считает домен (`currentProductStage`), а не денормализованная
 * колонка карточки.
 *
 * ПРИНАДЛЕЖНОСТЬ («На ремфонде» / «По заказу») НЕ хранится: она выводится из
 * договора (`contractId`) доменом `productItemHolding`. Хранимый флаг разошёлся
 * бы с договором при первом же переносе изделия из фонда в заказ.
 *
 * ЗАПИСЬ ЭТАПА — локально и офлайн: строка в журнал со статусом `pending`
 * (уходит в push тем же путём, что и этапы двигателя), текущий этап
 * пересчитывается из журнала.
 *
 * ⚠️ ПРЕЖНИЙ КОММЕНТАРИЙ ЗДЕСЬ БЫЛ НЕВЕРНЫМ («таблица `erp_product_cards`
 * pull-only, клиент её не пишет»). По факту таблица — обычный участник
 * контракта синка: `shared/src/sync/registry.ts:1136` (запись
 * `ErpProductCards`, рядом с `ErpEngineCards`), в реплике клиента у неё есть
 * sync-колонки (`electron-app/src/main/database/schema.ts:499-522`), а
 * владелец записи — `permission` (`shared/src/domain/ledgerAuthz.ts:145-152`):
 * карточку изделия можно завести ЛОКАЛЬНО и отправить push'ем, ровно как
 * карточку двигателя. Комментарий вводил в заблуждение и стоил неверной
 * архитектуры приёма (серверная дверь вместо офлайн-записи).
 */

type CardRow = typeof erpProductCards.$inferSelect;

/** Потолок списка — как у серверной двери `listProductCards`. */
const MAX_LIST_ROWS = 2000;
/** Потолок выборки журнала по изделию. */
const MAX_STAGE_ROWS = 5000;

type StageBundle = {
  /** Этапы с датами — вход доменного «где сейчас». */
  dated: DatedProductStage[];
  /** Отметки этапов для показа в карточке. */
  marks: ProductItemStageMark[];
};

function emptyBundle(): StageBundle {
  return { dated: [], marks: [] };
}

function nowMs(): number {
  return Date.now();
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * Принадлежность изделия — из договора (доменное правило, не флаг строки).
 */
function holdingOf(row: { contractId?: string | null }): {
  holding: ProductItemListRow['holding'];
  holdingLabel: string;
} {
  const holding = productItemHolding({ contractId: row.contractId ?? null }) ?? 'repair_fund';
  return { holding, holdingLabel: productItemHoldingLabel(holding) };
}

/** Вид изделия: `repair` / `manufacturing` / null (не задан). */
function kindOf(row: { productKind?: string | null }): {
  productKind: ProductItemListRow['productKind'];
  productKindLabel: string;
} {
  const kind = parseProductItemKind(row.productKind);
  return { productKind: kind, productKindLabel: kind ? PRODUCT_ITEM_KIND_LABELS[kind] : '' };
}

/**
 * Отметки этапов изделий из журнала — по карточкам.
 *
 * Одна выборка на МНОГО изделий: список карточек не должен превращаться в N
 * запросов (у журнала десятки тысяч строк по всем карточкам завода).
 *
 * ВЫБОРКА ИДЁТ ЧУНКАМИ ПО КАРТОЧКАМ: список карточек — до 2000, а отметок
 * этапов на каждую — несколько, и одна выборка на всех упёрлась бы в потолок
 * и МОЛЧА обрезала бы хвост (даты приёмки/отгрузки у части изделий тихо
 * оказались бы пустыми).
 */
const STAGE_QUERY_CHUNK = 200;

async function readStagesByEntity(
  db: BetterSQLite3Database,
  entityIds: readonly string[],
): Promise<Map<string, StageBundle>> {
  const out = new Map<string, StageBundle>();
  const ids = entityIds.map((id) => text(id)).filter(Boolean);
  if (ids.length === 0) return out;
  for (let i = 0; i < ids.length; i += STAGE_QUERY_CHUNK) {
    const chunk = ids.slice(i, i + STAGE_QUERY_CHUNK);
    const rows = (await db
      .select({
        engineEntityId: operations.engineEntityId,
        metaJson: operations.metaJson,
        performedAt: operations.performedAt,
        performedBy: operations.performedBy,
      })
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, chunk),
          eq(operations.operationType, 'product_stage'),
          isNull(operations.deletedAt),
        ),
      )
      .limit(MAX_STAGE_ROWS)) as Array<{
      engineEntityId: string;
      metaJson: string | null;
      performedAt: number | null;
      performedBy: string | null;
    }>;

    for (const row of rows) {
      const entityId = text(row.engineEntityId);
      if (!entityId) continue;
      const payload = parseProductStagePayload(row.metaJson ?? null);
      if (!payload) continue;
      const bundle = out.get(entityId) ?? emptyBundle();
      bundle.dated.push({ code: payload.code, at: payload.at });
      bundle.marks.push({
        code: payload.code,
        name: payload.name || productStageLabel(payload.code),
        at: payload.at,
        by: payload.by ?? text(row.performedBy) ?? null,
      });
      out.set(entityId, bundle);
    }
  }
  return out;
}

/**
 * Текущий этап изделия.
 *
 * Считает ДОМЕН (`currentProductStage`): последний по дате, при равенстве дней —
 * старший по рангу; боковая ветка (утиль/брак) текущим этапом не считается.
 * Денормализованная колонка карточки — только запасной вариант, когда журнала
 * нет вовсе (карточка заведена с этапом, но отметки в журнале ещё не было).
 */
function currentStageOf(
  bundle: StageBundle,
  row: { currentStageCode?: string | null; currentStageAt?: number | null },
): { code: string | null; name: string; at: number | null } {
  const current = currentProductStage(bundle.dated);
  if (current) {
    return { code: current.code, name: productStageLabel(current.code), at: current.at };
  }
  const code = text(row.currentStageCode);
  if (!code) return { code: null, name: '', at: null };
  const at = Number(row.currentStageAt ?? 0);
  return { code, name: productStageLabel(code), at: Number.isFinite(at) && at > 0 ? at : null };
}

/** Строка списка из карточки + её этапов. */
function toListRow(row: CardRow, bundle: StageBundle): ProductItemListRow {
  const holding = holdingOf(row);
  const kind = kindOf(row);
  const stage = currentStageOf(bundle, row);
  // Даты приёмки и отгрузки — ИЗ ЖУРНАЛА (источник правды), колонка карточки
  // лишь запасной вариант (карточка заведена с датой, но отметки этапа ещё не
  // было). Считает домен — тот же подсчёт на сервере, чтобы клиент и сервер
  // не разошлись в датах.
  const dates = stageDatesFromStages(bundle.dated, PRODUCT_STAGE_DATE_CODES);
  return {
    id: text(row.id),
    productNumber: text(row.productNumber),
    productName: text(row.productName),
    productKind: kind.productKind,
    productKindLabel: kind.productKindLabel,
    contractId: row.contractId ? text(row.contractId) : null,
    contractSectionNumber: row.contractSectionNumber ? text(row.contractSectionNumber) : null,
    customerId: row.customerId ? text(row.customerId) : null,
    workshopId: row.workshopId ? text(row.workshopId) : null,
    arrivalDate: dates.arrivalDate ?? row.arrivalDate ?? null,
    shippingDate: dates.shippingDate ?? row.shippingDate ?? null,
    currentStageCode: stage.code,
    currentStageName: stage.name,
    currentStageAt: stage.at,
    holding: holding.holding,
    holdingLabel: holding.holdingLabel,
    label: productItemLabel({ productName: row.productName, productNumber: row.productNumber }),
  };
}

/**
 * Список изделий — из локальной реплики `erp_product_cards`.
 *
 * Порядок — по «изменено» (как у серверной двери): свежее изделие сверху.
 */
export async function listProductItems(db: BetterSQLite3Database): Promise<ProductItemListRow[]> {
  const rows = (await db
    .select()
    .from(erpProductCards)
    .where(isNull(erpProductCards.deletedAt))
    .orderBy(desc(erpProductCards.updatedAt))
    .limit(MAX_LIST_ROWS)) as CardRow[];
  if (rows.length === 0) return [];
  const stages = await readStagesByEntity(
    db,
    rows.map((r) => text(r.id)),
  );
  return rows.map((row) => toListRow(row, stages.get(text(row.id)) ?? emptyBundle()));
}

/**
 * Карточка изделия с отметками этапов (новые сверху).
 */
export async function getProductItem(
  db: BetterSQLite3Database,
  id: string,
): Promise<ProductItemCard | null> {
  const productId = text(id);
  if (!productId) return null;
  const rows = (await db
    .select()
    .from(erpProductCards)
    .where(eq(erpProductCards.id, productId))
    .limit(1)) as CardRow[];
  const row = rows[0];
  if (!row || row.deletedAt != null) return null;
  const bundle = (await readStagesByEntity(db, [productId])).get(productId) ?? emptyBundle();
  const listRow = toListRow(row, bundle);
  const marks = [...bundle.marks].sort((a, b) => b.at - a.at);
  return {
    ...listRow,
    productNote: row.productNote ? text(row.productNote) : null,
    stages: marks,
  };
}

/**
 * Отметка этапа изделия.
 *
 * Пишем строку в общий журнал `operations` (код операции `product_stage`) со
 * статусом `pending` — её заберёт push, как и этапы двигателя. Дата этапа
 * субординируется по линейке изделия доменом (`findProductStageDateConflict`):
 * дата нижележащего этапа не может быть позже.
 */
export async function markProductItemStage(
  db: BetterSQLite3Database,
  args: { id: string; code: string; at: number; actor?: string | null },
): Promise<{ ok: true; card: ProductItemCard } | { ok: false; error: string }> {
  const productId = text(args?.id);
  if (!productId) return { ok: false, error: 'не указан id изделия' };
  const code = parseProductStageCode(args?.code);
  if (!code) return { ok: false, error: 'неизвестный этап изделия' };
  const at = Number(args?.at ?? 0);
  if (!Number.isFinite(at) || at <= 0) return { ok: false, error: 'дата этапа обязательна' };

  const cardRows = (await db
    .select()
    .from(erpProductCards)
    .where(eq(erpProductCards.id, productId))
    .limit(1)) as CardRow[];
  const card = cardRows[0];
  if (!card || card.deletedAt != null) return { ok: false, error: 'изделие не найдено' };

  const bundle = (await readStagesByEntity(db, [productId])).get(productId) ?? emptyBundle();
  const conflict = findProductStageDateConflict(bundle.dated, code, at);
  if (conflict) {
    return { ok: false, error: `дата этапа раньше этапа «${productStageLabel(conflict)}»` };
  }

  const ts = nowMs();
  const actor = text(args?.actor) || 'local';
  const payload = buildProductStagePayload({ code, at, by: actor });
  await db.insert(operations).values({
    id: randomUUID(),
    engineEntityId: productId,
    operationType: 'product_stage',
    status: 'done',
    note: null,
    performedAt: at,
    performedBy: actor,
    metaJson: JSON.stringify(payload),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'pending',
  });

  const updated = await getProductItem(db, productId);
  if (!updated) return { ok: false, error: 'изделие не найдено' };
  return { ok: true, card: updated };
}

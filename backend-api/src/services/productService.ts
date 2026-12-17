import { randomUUID } from 'node:crypto';

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import {
  PRODUCT_ITEM_ENTITY_TYPE,
  buildProductStagePayload,
  currentProductStage,
  findProductStageDateConflict,
  parseProductItemKind,
  parseProductStageCode,
  parseProductStagePayload,
  productItemHolding,
  productStageLabel,
  PRODUCT_STAGE_DATE_CODES,
  stageDatesFromStages,
  SyncTableName,
  type DatedProductStage,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import {
  entityTypes,
  entities,
  erpProductCards,
  erpProductCardNumbers,
  operations,
} from '../database/schema.js';
import { writeSyncChanges } from './sync/syncWriteService.js';
import { describeError, logWarn } from '../utils/logger.js';

/**
 * Серверные двери карточки изделия (заказ владельца 09.12.2026).
 *
 * Образец — `engineStrictService.ts` (карточка двигателя): полевой патч + get,
 * whitelist, запись строго через `writeSyncChanges` (журнал в PG + seq + применение
 * в таблицы) — `AGENTS.md`: «Все серверные записи в sync-таблицы идут через
 * `writeSyncChanges` … не обходить его прямыми `db.insert`».
 *
 * ЧТО ЗДЕСЬ ОСОБЕННОГО (и почему это не «ещё одна копия карточки двигателя»):
 *
 *  1. **Принадлежность не хранится.** «На ремфонде или по заказу» — это ВЫВОД из
 *     `contract_id` (договора нет ⇒ ремфонд). Отдельный хранимый флаг разошёлся бы
 *     с договором при первом же переносе изделия из фонда в заказ. Правило владельца
 *     живёт в домене (`productItemHolding`), а не в колонке.
 *
 *  2. **Этапы — в общем журнале `operations`, но СВОИМ кодом операции.**
 *     `operations` НЕ имеет колонки `entity_type` (это установленный факт кода):
 *     вид определяется `operation_type`. Поэтому код операции изделия — отдельный
 *     (`product_stage`), иначе изделие попало бы в отчёты по двигателям, которые
 *     читают журнал по коду операции без проверки типа карточки.
 *
 *  3. **EAV-следа нет.** EAV под заморожкой (`AGENTS.md` §EAV): данные изделия
 *     живут в строгой таблице, новых EAV-атрибутов не заводим. Значит и двойной
 *     записи (strict + EAV), как у карточки двигателя, здесь не будет.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
type DoorActor = { id: string; username: string };

const uuid = z.string().uuid();
const textOrNull = z.string().nullable().optional();
const msOrNull = z.number().int().nonnegative().nullable().optional();
const uuidOrNull = z.string().uuid().nullable().optional();

/** Вид изделия: `repair` | `manufacturing` — те же слова, что у видов нарядов. */
const productKindSchema = z.enum(['repair', 'manufacturing']);

const productCardPatchSchema = z.object({
  product_number: textOrNull,
  product_name: textOrNull,
  product_kind: productKindSchema.nullable().optional(),
  nomenclature_id: uuidOrNull,
  contract_id: uuidOrNull,
  contract_section_number: textOrNull,
  customer_id: uuidOrNull,
  workshop_id: uuidOrNull,
  arrival_date: msOrNull,
  shipping_date: msOrNull,
  current_stage_code: textOrNull,
  current_stage_at: msOrNull,
  product_note: textOrNull,
});

type ProductCardPatch = z.infer<typeof productCardPatchSchema>;

const PRODUCT_CARD_PATCH_KEYS = new Set(Object.keys(productCardPatchSchema.shape));

/** Потолок выборки журнала по изделиям (как в клиентской реплике). */
const MAX_STAGE_ROWS = 5000;

function rejectUnknown(input: Record<string, unknown>): string | null {
  const bad = Object.keys(input).filter((k) => !PRODUCT_CARD_PATCH_KEYS.has(k));
  return bad.length > 0 ? `неизвестные поля карточки изделия: ${bad.join(', ')}` : null;
}

function nowMs(): number {
  return Date.now();
}

/** Пустая строка — NULL. Трима нет: зеркало не тримит. */
function textOrNullDb(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return v;
}

function toProductCardRow(r: typeof erpProductCards.$inferSelect): Record<string, unknown> {
  return {
    id: String(r.id),
    product_number: r.productNumber ?? null,
    product_name: r.productName ?? null,
    product_kind: r.productKind ?? null,
    nomenclature_id: r.nomenclatureId ? String(r.nomenclatureId) : null,
    contract_id: r.contractId ? String(r.contractId) : null,
    contract_section_number: r.contractSectionNumber ?? null,
    customer_id: r.customerId ? String(r.customerId) : null,
    workshop_id: r.workshopId ? String(r.workshopId) : null,
    arrival_date: r.arrivalDate ?? null,
    shipping_date: r.shippingDate ?? null,
    current_stage_code: r.currentStageCode ?? null,
    current_stage_at: r.currentStageAt ?? null,
    product_note: r.productNote ?? null,
    created_at: Number(r.createdAt),
    updated_at: Number(r.updatedAt),
    deleted_at: r.deletedAt ?? null,
  };
}

/**
 * Тип карточки изделия — по коду в справочнике типов.
 *
 * Тип нужен карточке, чтобы она была карточкой ИЗДЕЛИЯ, а не двигателя: отчёты
 * отбирают карточки по типу, и изделие не должно попадать в отчёт по двигателям.
 */
async function resolveProductItemTypeId(): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, PRODUCT_ITEM_ENTITY_TYPE), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

/**
 * Числится ли изделие на ремфонде или по заказу — для показа в UI и отчётах.
 *
 * Возвращает ОТВЕТ, а не флаг: «ремфонд» значит «договора нет». Поле `contract_id`
 * — единственный источник правды.
 */
export function describeProductHolding(card: { contractId?: string | null } | null | undefined): {
  holding: 'repair_fund' | 'contract';
  label: string;
} {
  const holding = productItemHolding({ contractId: card?.contractId ?? null });
  const resolved = holding ?? 'repair_fund';
  return {
    holding: resolved,
    label: resolved === 'contract' ? 'По заказу' : 'На ремфонде',
  };
}

/** Полевой патч карточки изделия: меняются только присланные поля. */
export async function patchProductCardStrict(
  id: string,
  raw: unknown,
  actor: DoorActor,
): Promise<Result<{ row: Record<string, unknown>; changed: boolean }>> {
  const productId = String(id ?? '').trim();
  if (!uuid.safeParse(productId).success) return { ok: false, error: 'неверный id изделия' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей карточки' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input);
  if (rejected) return { ok: false, error: rejected };
  const parsed = productCardPatchSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: `неверные поля карточки: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  }
  const patch: ProductCardPatch = parsed.data;

  const existing = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'изделие не найдено' };

  // Гейт дубля номера: номер изделия — человеческий ключ, и два изделия с одним
  // номером означают путаницу в цехе и в отчётах. Пересохранение того же номера
  // (смена регистра/пробелов) разрешено — как у карточки двигателя.
  if (patch.product_number !== undefined) {
    const next = (patch.product_number ?? '').trim();
    const prev = (cur.productNumber ?? '').trim();
    if (next && next.toLowerCase() !== prev.toLowerCase()) {
      const dup = await db
        .select({ id: erpProductCards.id })
        .from(erpProductCards)
        .where(
          and(
            eq(erpProductCards.productNumber, next),
            isNull(erpProductCards.deletedAt),
          ),
        )
        .limit(2);
      const other = dup.find((r) => String(r.id) !== productId);
      if (other) return { ok: false, error: `изделие с номером «${next}» уже есть` };
    }
  }

  const set: Record<string, unknown> = {};
  if (patch.product_number !== undefined) set.productNumber = textOrNullDb(patch.product_number);
  if (patch.product_name !== undefined) set.productName = textOrNullDb(patch.product_name);
  if (patch.product_kind !== undefined) set.productKind = patch.product_kind ?? null;
  if (patch.nomenclature_id !== undefined) set.nomenclatureId = patch.nomenclature_id ?? null;
  if (patch.contract_id !== undefined) set.contractId = patch.contract_id ?? null;
  if (patch.contract_section_number !== undefined) set.contractSectionNumber = textOrNullDb(patch.contract_section_number);
  if (patch.customer_id !== undefined) set.customerId = patch.customer_id ?? null;
  if (patch.workshop_id !== undefined) set.workshopId = patch.workshop_id ?? null;
  if (patch.arrival_date !== undefined) set.arrivalDate = patch.arrival_date ?? null;
  if (patch.shipping_date !== undefined) set.shippingDate = patch.shipping_date ?? null;
  if (patch.current_stage_code !== undefined) set.currentStageCode = textOrNullDb(patch.current_stage_code);
  if (patch.current_stage_at !== undefined) set.currentStageAt = patch.current_stage_at ?? null;
  if (patch.product_note !== undefined) set.productNote = textOrNullDb(patch.product_note);

  if (Object.keys(set).length === 0) {
    return { ok: true, row: toProductCardRow(cur), changed: false };
  }

  const ts = nowMs();
  const updated = await db
    .update(erpProductCards)
    .set({ ...set, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(erpProductCards.id, productId as any))
    .returning();
  const row = updated[0];
  if (!row) return { ok: false, error: 'не удалось сохранить карточку изделия' };

  // Запись идёт через журнал синка — иначе строка не получит номера журнала и
  // будет невидима для инкрементального pull (`AGENTS.md`).
  try {
    await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.ErpProductCards,
          row: toProductCardRow(row),
          row_id: productId,
        },
      ],
      { id: actor.id, username: actor.username },
    );
  } catch (e) {
    logWarn('productService: не удалось опубликовать карточку изделия в журнал', describeError(e));
  }

  const reread = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  return { ok: true, row: toProductCardRow(reread[0] ?? row), changed: true };
}

/**
 * Этапы изделий из журнала — по карточкам.
 *
 * Журнал — источник правды и для текущего этапа, и для дат приёмки/отгрузки.
 * Колонки карточки (`current_stage_code`, `arrival_date`, `shipping_date`) —
 * денормализация: они обновляются при отметке этапа, но могут разойтись с
 * журналом (например, этап отмечен на клиенте офлайн и приехал в push — сервер
 * карточку не пересчитывал). Поэтому чтение считает по журналу, а колонки —
 * запасной вариант, когда отметок ещё нет.
 *
 * ВЫБОРКА ИДЁТ ЧУНКАМИ ПО КАРТОЧКАМ: список карточек — до 2000, а отметок
 * этапов на каждую — несколько, и одна выборка на всех упёрлась бы в потолок
 * и МОЛЧА обрезала бы хвост (этап и даты у части карточек тихо устарели бы).
 * Потолок на чанк + предупреждение в журнал, если чанк уперся.
 */
const STAGE_QUERY_CHUNK = 200;

async function readStagesByEntity(entityIds: readonly string[]): Promise<Map<string, DatedProductStage[]>> {
  const out = new Map<string, DatedProductStage[]>();
  const ids = entityIds.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (ids.length === 0) return out;
  for (let i = 0; i < ids.length; i += STAGE_QUERY_CHUNK) {
    const chunk = ids.slice(i, i + STAGE_QUERY_CHUNK);
    const rows = await db
      .select({ engineEntityId: operations.engineEntityId, metaJson: operations.metaJson })
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, chunk),
          eq(operations.operationType, 'product_stage'),
          isNull(operations.deletedAt),
        ),
      )
      .limit(MAX_STAGE_ROWS);
    if (rows.length >= MAX_STAGE_ROWS) {
      logWarn(
        `productService: выборка этапов изделий уперлась в потолок ${MAX_STAGE_ROWS} — часть этапов не прочитана`,
      );
    }
    for (const row of rows) {
      const entityId = String(row.engineEntityId ?? '').trim();
      if (!entityId) continue;
      const payload = parseProductStagePayload(row.metaJson ?? null);
      if (!payload) continue;
      const list = out.get(entityId) ?? [];
      list.push({ code: payload.code, at: payload.at });
      out.set(entityId, list);
    }
  }
  return out;
}

/**
 * Текущий этап и даты карточки — по журналу (с запасным вариантом из колонок).
 *
 * Считает ДОМЕН (`currentProductStage`, `productItemDatesFromStages`) — тот же
 * подсчёт, что на клиенте, поэтому сервер и машины не разойдутся в том, где
 * изделие находится.
 */
export function resolveProductStageFacts(
  row: {
    id: string;
    currentStageCode?: string | null;
    currentStageAt?: number | null;
    arrivalDate?: number | null;
    shippingDate?: number | null;
  },
  stages: readonly DatedProductStage[],
): {
  currentStageCode: string;
  currentStageName: string;
  currentStageAt: number | null;
  arrivalDate: number | null;
  shippingDate: number | null;
} {
  const current = currentProductStage(stages);
  const dates = stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES);
  const code = current ? current.code : String(row.currentStageCode ?? '');
  const at = current ? current.at : row.currentStageAt ?? null;
  return {
    currentStageCode: code,
    currentStageName: productStageLabel(code),
    currentStageAt: at,
    arrivalDate: dates.arrivalDate ?? row.arrivalDate ?? null,
    shippingDate: dates.shippingDate ?? row.shippingDate ?? null,
  };
}

/**
 * Даты карточки ПОСЛЕ отметки этапа.
 *
 * Журнал побеждает (этап приёмки ⇒ дата приёмки, этап отгрузки ⇒ дата
 * отгрузки), но если события в журнале НЕТ — дата из колонки карточки
 * сохраняется: её могли завести вручную или принести из легаси/миграции, и
 * отметка ДРУГОГО этапа не должна её стирать.
 *
 * Отдельная чистая функция — чтобы правило проверялось тестом без БД.
 */
export function resolveCardDatesAfterStage(
  card: { arrivalDate?: number | null; shippingDate?: number | null },
  stages: readonly DatedProductStage[],
): {
  arrivalDate: number | null;
  shippingDate: number | null;
} {
  const dates = stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES);
  return {
    arrivalDate: dates.arrivalDate ?? card.arrivalDate ?? null,
    shippingDate: dates.shippingDate ?? card.shippingDate ?? null,
  };
}

export async function getProductCardStrict(id: string): Promise<Result<{ row: Record<string, unknown> }>> {
  const productId = String(id ?? '').trim();
  if (!uuid.safeParse(productId).success) return { ok: false, error: 'неверный id изделия' };
  const rows = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt != null) return { ok: false, error: 'изделие не найдено' };
  const stages = (await readStagesByEntity([productId])).get(productId) ?? [];
  const facts = resolveProductStageFacts(row, stages);
  // ОДИН формат ответа (snake_case, как у строки карточки) и СВЕЖИЕ значения:
  // колонки карточки могли устареть (этап отмечен на клиенте офлайн и приехал
  // в push), поэтому этап и даты перезаписываются по журналу. Два набора полей
  // в одном объекте (старые snake_case + новые camelCase) были бы тихим
  // источником расхождений.
  const base = toProductCardRow(row);
  return {
    ok: true,
    row: {
      ...base,
      arrival_date: facts.arrivalDate,
      shipping_date: facts.shippingDate,
      current_stage_code: facts.currentStageCode,
      current_stage_at: facts.currentStageAt,
    },
  };
}

/**
 * Список изделий — для экрана «Изделия».
 *
 * Читает ТОЛЬКО строгую таблицу карточек: изделия — не EAV-сущности с атрибутами
 * (EAV под заморожкой), и в списке двигателей их быть не должно.
 */
export async function listProductCards(): Promise<
  Result<{
    rows: Array<{
      id: string;
      productNumber: string;
      productName: string;
      productKind: string;
      contractId: string | null;
      customerId: string | null;
      workshopId: string | null;
      arrivalDate: number | null;
      shippingDate: number | null;
      currentStageCode: string;
      currentStageName: string;
      currentStageAt: number | null;
      holding: 'repair_fund' | 'contract';
      holdingLabel: string;
    }>;
  }>
> {
  const rows = await db
    .select()
    .from(erpProductCards)
    .where(isNull(erpProductCards.deletedAt))
    .orderBy(desc(erpProductCards.updatedAt))
    .limit(2000);
  // Этапы и даты — из журнала (источник правды), одна выборка на весь список.
  const stagesByEntity = await readStagesByEntity(rows.map((r) => String(r.id)));
  return {
    ok: true,
    rows: rows.map((r) => {
      const holding = describeProductHolding({ contractId: r.contractId ?? null });
      const facts = resolveProductStageFacts(r, stagesByEntity.get(String(r.id)) ?? []);
      return {
        id: String(r.id),
        productNumber: String(r.productNumber ?? ''),
        productName: String(r.productName ?? ''),
        productKind: String(r.productKind ?? ''),
        contractId: r.contractId ? String(r.contractId) : null,
        customerId: r.customerId ? String(r.customerId) : null,
        workshopId: r.workshopId ? String(r.workshopId) : null,
        arrivalDate: facts.arrivalDate,
        shippingDate: facts.shippingDate,
        currentStageCode: facts.currentStageCode,
        currentStageName: facts.currentStageName,
        currentStageAt: facts.currentStageAt,
        holding: holding.holding,
        holdingLabel: holding.label,
      };
    }),
  };
}

/**
 * Отметка этапа изделия.
 *
 * Этап пишется строкой в общий журнал `operations` — код операции СВОЙ
 * (`product_stage`), чтобы изделие не попало в отчёты по двигателям (в `operations`
 * нет колонки `entity_type`, различение только по коду операции).
 *
 * Дата этапа субординируется по линейке изделия: дата нижележащего этапа не может
 * быть позже (правило двигателей переиспользуется — см. домен `productItems.ts`).
 */
export async function markProductStage(
  id: string,
  raw: unknown,
  actor: DoorActor,
): Promise<Result<{ row: Record<string, unknown> }>> {
  const productId = String(id ?? '').trim();
  if (!uuid.safeParse(productId).success) return { ok: false, error: 'неверный id изделия' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект отметки этапа' };
  const input = raw as Record<string, unknown>;

  const code = parseProductStageCode(input.code);
  if (!code) return { ok: false, error: 'неизвестный этап изделия' };
  const at = Number(input.at ?? nowMs());
  if (!Number.isFinite(at) || at <= 0) return { ok: false, error: 'дата этапа обязательна' };

  const cardRows = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  const card = cardRows[0];
  if (!card || card.deletedAt != null) return { ok: false, error: 'изделие не найдено' };

  // Текущие этапы изделия — из журнала: субординация считается по ним, а не по
  // денормализованному `current_stage_code` (тот — для быстрых списков).
  const existingOps = await db
    .select({ metaJson: operations.metaJson, performedAt: operations.performedAt })
    .from(operations)
    .where(
      and(
        eq(operations.engineEntityId, productId as any),
        eq(operations.operationType, 'product_stage'),
        isNull(operations.deletedAt),
      ),
    )
    .limit(5000);
  const stages: DatedProductStage[] = [];
  for (const op of existingOps) {
    const payload = parseProductStagePayload(op.metaJson ?? null);
    if (!payload) continue;
    stages.push({ code: payload.code, at: payload.at });
  }

  const conflict = findProductStageDateConflict(stages, code, at);
  if (conflict) {
    const conflictLabel = productStageLabel(conflict);
    return { ok: false, error: `дата этапа раньше этапа «${conflictLabel}»` };
  }

  const ts = nowMs();
  const payload = buildProductStagePayload({ code, at, by: actor.username });
  const operationId = randomUUID();
  await db.insert(operations).values({
    id: operationId,
    engineEntityId: productId,
    operationType: 'product_stage',
    status: 'done',
    performedAt: at,
    performedBy: actor.username,
    metaJson: JSON.stringify(payload),
    createdAt: ts,
    updatedAt: ts,
    syncStatus: 'pending',
  });

  // Текущий этап — пересчитывается по всем отметкам (а не «последняя запись»):
  // возврат назад не должен выдавать изделие за более поздний этап.
  const allStages = [...stages, { code, at }];
  const current = currentProductStage(allStages);
  // Даты приёмки и отгрузки — тоже из журнала: этап «Приёмка изделия на завод»
  // и есть дата приёмки, «Отгрузка изделия заказчику» — дата отгрузки.
  //
  // ⚠️ Fallback на колонку карточки: если дату завели вручную (или она пришла
  // из легаси/миграции), а в журнале нет этапа приёмки — отметка ДРУГОГО этапа
  // не должна стирать её. Журнал побеждает, но отсутствие события дату не
  // обнуляет (иначе любая отметка обнулила бы дату в колонке).
  const dates = resolveCardDatesAfterStage(card, allStages);
  await db
    .update(erpProductCards)
    .set({
      currentStageCode: current?.code ?? null,
      currentStageAt: current?.at ?? null,
      arrivalDate: dates.arrivalDate,
      shippingDate: dates.shippingDate,
      updatedAt: ts,
      syncStatus: 'pending',
    })
    .where(eq(erpProductCards.id, productId as any));

  try {
    await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.Operations,
          row: {
            id: operationId,
            engine_entity_id: productId,
            operation_type: 'product_stage',
            status: 'done',
            performed_at: at,
            performed_by: actor.username,
            meta_json: JSON.stringify(payload),
            created_at: ts,
            updated_at: ts,
          },
          row_id: operationId,
        },
      ],
      { id: actor.id, username: actor.username },
    );
  } catch (e) {
    logWarn('productService: не удалось опубликовать этап изделия в журнал', describeError(e));
  }

  const reread = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  return { ok: true, row: toProductCardRow(reread[0] ?? card) };
}

/**
 * Новая карточка изделия: сущность типа `product_item` + строка карточки.
 *
 * Порядок важен: сначала сущность (по ней идут этапы в журнале), потом строка
 * карточки. Обе через `writeSyncChanges` — иначе строки не получат номера журнала.
 */
export async function createProductCard(
  raw: unknown,
  actor: DoorActor,
): Promise<Result<{ row: Record<string, unknown> }>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект карточки' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input);
  if (rejected) return { ok: false, error: rejected };

  const productName = String(input.product_name ?? '').trim();
  if (!productName) return { ok: false, error: 'нужно наименование изделия' };
  const kind = parseProductItemKind(input.product_kind);
  if (!kind) return { ok: false, error: 'нужен вид изделия: ремонт или изготовление' };

  const typeId = await resolveProductItemTypeId();
  if (!typeId) return { ok: false, error: 'тип карточки «Изделие» не зарегистрирован' };

  const productId = randomUUID();
  const ts = nowMs();
  await db.insert(entities).values({
    id: productId,
    typeId: typeId as any,
    createdAt: ts,
    updatedAt: ts,
    syncStatus: 'pending',
  });

  const row: Record<string, unknown> = {
    id: productId,
    product_number: textOrNullDb(String(input.product_number ?? '').trim()) ?? null,
    product_name: productName,
    product_kind: kind,
    nomenclature_id: input.nomenclature_id ?? null,
    contract_id: input.contract_id ?? null,
    contract_section_number: textOrNullDb(input.contract_section_number as string | undefined) ?? null,
    customer_id: input.customer_id ?? null,
    workshop_id: input.workshop_id ?? null,
    arrival_date: input.arrival_date ?? null,
    shipping_date: input.shipping_date ?? null,
    current_stage_code: null,
    current_stage_at: null,
    product_note: textOrNullDb(input.product_note as string | undefined) ?? null,
    created_at: ts,
    updated_at: ts,
    deleted_at: null,
  };
  await db.insert(erpProductCards).values({
    id: productId,
    productNumber: row.product_number as string | null,
    productName: productName,
    productKind: kind,
    nomenclatureId: row.nomenclature_id as string | null,
    contractId: row.contract_id as string | null,
    contractSectionNumber: row.contract_section_number as string | null,
    customerId: row.customer_id as string | null,
    workshopId: row.workshop_id as string | null,
    arrivalDate: row.arrival_date as number | null,
    shippingDate: row.shipping_date as number | null,
    currentStageCode: null,
    currentStageAt: null,
    productNote: row.product_note as string | null,
    createdAt: ts,
    updatedAt: ts,
    syncStatus: 'pending',
  });

  try {
    await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.Entities,
          row: { id: productId, type_id: typeId, created_at: ts, updated_at: ts, deleted_at: null },
          row_id: productId,
        },
        {
          type: 'upsert',
          table: SyncTableName.ErpProductCards,
          row,
          row_id: productId,
        },
      ],
      { id: actor.id, username: actor.username },
    );
  } catch (e) {
    logWarn('productService: не удалось опубликовать карточку изделия в журнал', describeError(e));
  }

  const reread = await db.select().from(erpProductCards).where(eq(erpProductCards.id, productId as any)).limit(1);
  return { ok: true, row: toProductCardRow(reread[0]!) };
}

/**
 * Реестр номеров изделий — выданные номера (не удаляются никогда).
 *
 * По образцу реестра номеров РМЗ: строка = один выданный номер, это и история,
 * и гарантия, что номер не выдадут второй раз.
 */
export async function listProductCardNumbers(): Promise<
  Result<{ rows: Array<{ id: string; productNumber: string; productId: string | null; issuedAt: number }> }>
> {
  const rows = await db
    .select()
    .from(erpProductCardNumbers)
    .where(isNull(erpProductCardNumbers.deletedAt))
    .orderBy(desc(erpProductCardNumbers.issuedAt))
    .limit(2000);
  return {
    ok: true,
    rows: rows.map((r) => ({
      id: String(r.id),
      productNumber: String(r.productNumber ?? ''),
      productId: r.productId ? String(r.productId) : null,
      issuedAt: Number(r.issuedAt ?? 0),
    })),
  };
}

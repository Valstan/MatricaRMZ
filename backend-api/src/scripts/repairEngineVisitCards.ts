/**
 * Починка карточек двигателей, где отгрузка раньше прихода (T1, 24.12.2026).
 *
 * Правило — `shared/src/domain/engineVisitRepair.ts`. Скрипт только читает факты
 * (карточку, её этапы, соседние заезды) и исполняет план:
 *   - карточка-повторный заезд: старые отгрузочные поля очищаются (а недостающие
 *     поля прошлого заезда дописываются в него);
 *   - карточка прошлого заезда (на неё уже ссылаются): приход восстанавливается
 *     по старому этапу «Приемка на завод», а без него — по дню отгрузки;
 *   - одиночная испорченная карточка: заводится карточка прошлого заезда, старые
 *     этапы переносятся в неё, текущая остаётся без старых отгрузочных полей и
 *     становится повторным заездом со ссылкой на новую.
 *
 * Dry-run по умолчанию. Запись — только `--apply` и только после согласия
 * владельца (гейт #025). Пишем через `writeSyncChanges` / `patchEngineCardStrict`,
 * чтобы изменение уехало в журнал и доехало до парка обычным pull.
 *
 * Usage:
 *   corepack pnpm -F @matricarmz/backend-api engines:repair-visits
 *   corepack pnpm -F @matricarmz/backend-api engines:repair-visits -- --apply
 *   … -- --engine <uuid>   # одна карточка
 */

import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';

import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  buildRepairHistoryMeta,
  DEFAULT_REPAIR_STAGE_TEMPLATES,
  moscowDayKey,
  resolveEngineVisitRepair,
  SyncTableName,
  SyncTableRegistry,
  type EngineVisitCardPatch,
  type EngineVisitRepairCard,
  type EngineVisitRepairStage,
} from '@matricarmz/shared';

import { db, pool } from '../database/db.js';
import {
  attributeDefs,
  attributeValues,
  entities,
  entityTypes,
  erpEngineCards,
  operations,
} from '../database/schema.js';
import { patchEngineCardStrict } from '../services/engineStrictService.js';
import { writeSyncChanges, type SyncWriteActor, type SyncWriteInput } from '../services/sync/syncWriteService.js';

type EngineCardRow = typeof erpEngineCards.$inferSelect;
type OperationRow = typeof operations.$inferSelect;

const ACTOR: SyncWriteActor = { id: 'server', username: 'engines:repair-visits', role: 'system' };
const DOOR_ACTOR = { id: ACTOR.id, username: ACTOR.username };

function parseArgs(argv: string[]): { apply: boolean; engine: string | null } {
  const out = { apply: false, engine: null as string | null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--apply') out.apply = true;
    else if (arg === '--engine') out.engine = String(argv[++i] ?? '').trim() || null;
    else if (arg === '--') continue;
    else throw new Error(`неизвестный аргумент: ${arg}`);
  }
  return out;
}

function deterministicId(...parts: string[]): string {
  const hash = createHash('sha1').update(parts.join('\u0000')).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function fmt(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
}

function toRepairCard(row: EngineCardRow): EngineVisitRepairCard {
  return {
    id: String(row.id),
    arrivalDate: row.arrivalDate ?? null,
    shipmentDate: row.statusCustomerSentDate ?? null,
    shipmentInvoice: row.shipmentInvoice ?? null,
    shipmentFlag: Boolean(row.statusCustomerSent),
    acceptedDate: row.statusCustomerAcceptedDate ?? null,
    acceptedFlag: Boolean(row.statusCustomerAccepted),
    repeatArrivalFlag: Boolean(row.repeatArrivalFlag),
    previousArrivalId: row.previousArrivalId ? String(row.previousArrivalId) : null,
  };
}

function parseStage(row: OperationRow): EngineVisitRepairStage {
  let meta: Record<string, unknown> | null = null;
  if (row.metaJson) {
    try {
      const parsed = JSON.parse(row.metaJson);
      if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>;
    } catch {
      meta = null;
    }
  }
  const stage = meta?.['stage'] as Record<string, unknown> | undefined;
  const code = stage && typeof stage['code'] === 'string' ? stage['code'] : null;
  const at =
    typeof meta?.['at'] === 'number' && Number.isFinite(meta['at'])
      ? (meta['at'] as number)
      : row.performedAt ?? null;
  return {
    id: String(row.id),
    code,
    at,
    deleted: row.deletedAt != null,
  };
}

function stageTemplateName(code: string): string {
  return DEFAULT_REPAIR_STAGE_TEMPLATES.find((t) => t.code === code)?.name ?? code;
}

function previousPatchRaw(patch: EngineVisitCardPatch): Record<string, unknown> {
  return { ...patch };
}

function stageRowInput(args: {
  engineId: string;
  code: 'arrival' | 'shipped' | 'accepted';
  at: number;
  sourceAttr: string;
  ts: number;
}): SyncWriteInput {
  const name = stageTemplateName(args.code);
  const id = deterministicId('engine-visit-repair-stage', args.engineId, args.code, moscowDayKey(args.at));
  const meta = buildRepairHistoryMeta({
    action: name,
    auto: true,
    at: args.at,
    entryType: 'stage',
    stage: { code: args.code, name },
    source: { kind: 'card_date', attr: args.sourceAttr },
  });
  return {
    type: 'upsert',
    table: SyncTableName.Operations,
    row: {
      id,
      engine_entity_id: args.engineId,
      visit_id: args.engineId,
      operation_type: 'repair_history_entry',
      status: 'done',
      note: `Этап: ${name}`,
      performed_at: args.ts,
      performed_by: ACTOR.username,
      meta_json: JSON.stringify(meta),
      created_at: args.ts,
      updated_at: args.ts,
      deleted_at: null,
      sync_status: 'synced',
    },
    row_id: id,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const [engineType] = await db
    .select()
    .from(entityTypes)
    .where(eq(entityTypes.code, 'engine'))
    .limit(1);
  if (!engineType) throw new Error('тип сущности engine не найден');

  const defs = await db.select().from(attributeDefs).where(eq(attributeDefs.entityTypeId, engineType.id));
  const defByCode = new Map(defs.map((d) => [String(d.code), d]));

  const allCards = await db.select().from(erpEngineCards).where(isNull(erpEngineCards.deletedAt));
  const cardById = new Map(allCards.map((c) => [String(c.id), c]));
  const cardsByNumber = new Map<string, EngineCardRow[]>();
  for (const c of allCards) {
    const key = String(c.engineNumber ?? '');
    const bucket = cardsByNumber.get(key);
    if (bucket) bucket.push(c);
    else cardsByNumber.set(key, [c]);
  }

  let poisoned = allCards.filter(
    (c) =>
      c.arrivalDate != null &&
      c.statusCustomerSentDate != null &&
      c.statusCustomerSentDate < c.arrivalDate,
  );
  if (args.engine) poisoned = poisoned.filter((c) => String(c.id) === args.engine);

  if (poisoned.length === 0) {
    console.log('Испорченных карточек (отгрузка раньше прихода) не найдено.');
    return;
  }

  const ids = poisoned.map((c) => c.id);
  const ops = await db
    .select()
    .from(operations)
    .where(
      and(
        inArray(operations.engineEntityId, ids),
        eq(operations.operationType, 'repair_history_entry'),
      ),
    );
  const opsById = new Map(ops.map((o) => [String(o.id), o]));
  const stagesByEngine = new Map<string, EngineVisitRepairStage[]>();
  for (const op of ops) {
    const key = String(op.engineEntityId);
    const bucket = stagesByEngine.get(key);
    const stage = parseStage(op);
    if (bucket) bucket.push(stage);
    else stagesByEngine.set(key, [stage]);
  }

  console.log(`engines:repair-visits — ${args.apply ? 'ЗАПИСЬ' : 'dry-run, ничего не меняет'}`);
  console.log(`Испорченных карточек: ${poisoned.length}`);

  let changed = 0;
  for (const card of poisoned) {
    const repairCard = toRepairCard(card);
    const stage = stagesByEngine.get(String(card.id)) ?? [];
    const laterCards = allCards
      .filter((c) => c.previousArrivalId && String(c.previousArrivalId) === String(card.id))
      .map(toRepairCard);
    const previousCard = card.previousArrivalId ? cardById.get(String(card.previousArrivalId)) : undefined;
    const plan = resolveEngineVisitRepair({
      card: repairCard,
      previousCard: previousCard ? toRepairCard(previousCard) : null,
      laterCards,
      stages: stage,
    });

    console.log(
      `\n${String(card.engineNumber ?? '—')} (${String(card.id)}): приход ${fmt(card.arrivalDate)}, отгрузка ${fmt(card.statusCustomerSentDate)}`,
    );
    if (plan.kind === 'coherent') {
      console.log('  — правило считает карточку согласованной, не трогаю');
      continue;
    }
    changed++;
    if (plan.kind === 'fix_past_arrival') {
      console.log(`  — прошлый заезд: приход ${fmt(card.arrivalDate)} → ${fmt(plan.arrivalDate)}`);
    } else if (plan.kind === 'clear_current_shipment') {
      console.log(`  — текущий заезд: очистить отгрузочные поля, они уже в прошлом заезде ${plan.previousEngineId}`);
      if (Object.keys(plan.patchPrevious).length > 0) {
        console.log(`  — прошлому заезду дописать недостающее: ${JSON.stringify(plan.patchPrevious)}`);
      }
    } else {
      console.log(
        `  — создать прошлый заезд: приход ${fmt(plan.createPastVisit.arrivalDate)}, отгрузка ${fmt(plan.createPastVisit.shipmentDate)}` +
          (plan.createPastVisit.shipmentInvoice ? `, накладная «${plan.createPastVisit.shipmentInvoice}»` : ''),
      );
      console.log(`  — текущий заезд: очистить старые отгрузочные поля, пометить повторным, привязать к новому прошлому заезду`);
      if (plan.moveStageIds.length > 0) {
        const moved = plan.moveStageIds
          .map((id) => {
            const op = opsById.get(id);
            const s = op ? parseStage(op) : null;
            return s ? `${s.code ?? '?'} ${fmt(s.at)}` : id;
          })
          .join('; ');
        console.log(`  — перенести этапы: ${moved}`);
      }
    }

    if (!args.apply) continue;

    const ts = Date.now();
    if (plan.kind === 'fix_past_arrival') {
      const res = await patchEngineCardStrict(String(card.id), { arrival_date: plan.arrivalDate }, DOOR_ACTOR);
      if (!res.ok) throw new Error(`${String(card.engineNumber)}: ${res.error}`);
    } else if (plan.kind === 'clear_current_shipment') {
      if (Object.keys(plan.patchPrevious).length > 0) {
        const res = await patchEngineCardStrict(
          plan.previousEngineId,
          previousPatchRaw(plan.patchPrevious),
          DOOR_ACTOR,
        );
        if (!res.ok) throw new Error(`${String(card.engineNumber)} (прошлый заезд): ${res.error}`);
      }
      const res = await patchEngineCardStrict(String(card.id), previousPatchRaw(plan.patchCurrent), DOOR_ACTOR);
      if (!res.ok) throw new Error(`${String(card.engineNumber)}: ${res.error}`);
    } else {
      const newId = deterministicId('engine-visit-repair-card', String(card.id), String(plan.createPastVisit.shipmentDate));
      const existingEntity = await db
        .select({ id: entities.id })
        .from(entities)
        .where(eq(entities.id, newId))
        .limit(1);
      const existingAttrs = await db
        .select()
        .from(attributeValues)
        .where(eq(attributeValues.entityId, newId));
      const attrByDef = new Map(existingAttrs.map((a) => [String(a.attributeDefId), a]));
      const inputs: SyncWriteInput[] = [];
      if (existingEntity.length === 0) {
        inputs.push({
          type: 'upsert',
          table: SyncTableName.Entities,
          row: {
            id: newId,
            type_id: engineType.id,
            created_at: ts,
            updated_at: ts,
            deleted_at: null,
            sync_status: 'synced',
          },
          row_id: newId,
        });
      }
      const values: Array<[string, unknown]> = [
        ['engine_number', card.engineNumber],
        ['engine_internal_number', card.engineInternalNumber],
        ['engine_internal_number_year', card.engineInternalNumberYear],
        ['engine_brand_id', card.engineBrandId],
        ['engine_brand', card.engineBrand],
        ['arrival_date', plan.createPastVisit.arrivalDate],
        ['status_customer_sent_date', plan.createPastVisit.shipmentDate],
        ['status_customer_sent', plan.createPastVisit.statusCustomerSent],
        ['status_customer_accepted', plan.createPastVisit.statusCustomerAccepted],
        ['status_customer_accepted_date', plan.createPastVisit.acceptedDate],
        ['shipment_invoice', plan.createPastVisit.shipmentInvoice],
        ['repeat_arrival_flag', plan.createPastVisit.repeatArrivalFlag],
      ];
      for (const [code, value] of values) {
        if (value === undefined || value === null) continue;
        const def = defByCode.get(code);
        if (!def) {
          console.warn(`  ! нет attribute_def для ${code} — пропускаю`);
          continue;
        }
        const next = JSON.stringify(value);
        const prev = attrByDef.get(String(def.id));
        if (prev && prev.deletedAt == null && prev.valueJson === next) continue;
        const rowId = prev ? String(prev.id) : randomUUID();
        inputs.push({
          type: 'upsert',
          table: SyncTableName.AttributeValues,
          row: {
            id: rowId,
            entity_id: newId,
            attribute_def_id: def.id,
            value_json: next,
            created_at: prev?.createdAt ?? ts,
            updated_at: ts,
            deleted_at: null,
            sync_status: 'synced',
          },
          row_id: rowId,
        });
      }
      if (inputs.length > 0) {
        await writeSyncChanges(inputs, ACTOR, { allowSyncConflicts: true });
      }

      const strictPatch: Record<string, unknown> = {};
      if (card.engineKind) strictPatch['engine_kind'] = card.engineKind;
      if (card.productType) strictPatch['product_type'] = card.productType;
      if (card.workKind) strictPatch['work_kind'] = card.workKind;
      if (card.nomenclatureId) strictPatch['nomenclature_id'] = card.nomenclatureId;
      if (card.productName) strictPatch['product_name'] = card.productName;
      if (Object.keys(strictPatch).length > 0) {
        const res = await patchEngineCardStrict(newId, strictPatch, DOOR_ACTOR);
        if (!res.ok) throw new Error(`${String(card.engineNumber)} (прошлый заезд): ${res.error}`);
      }

      const movedCodes = new Set<string>();
      for (const stageId of plan.moveStageIds) {
        const op = opsById.get(stageId);
        if (!op) continue;
        const stageRow = parseStage(op);
        if (stageRow.code) movedCodes.add(stageRow.code);
        const dto = SyncTableRegistry.toSyncRow(SyncTableName.Operations, op) as Record<string, unknown>;
        await writeSyncChanges(
          [
            {
              type: 'upsert',
              table: SyncTableName.Operations,
              row: {
                ...dto,
                engine_entity_id: newId,
                visit_id: newId,
                updated_at: ts,
                sync_status: 'synced',
              },
              row_id: String(op.id),
            },
          ],
          ACTOR,
          { allowSyncConflicts: true },
        );
      }

      const stageInputs: SyncWriteInput[] = [];
      if (!movedCodes.has('arrival')) {
        stageInputs.push(
          stageRowInput({
            engineId: newId,
            code: 'arrival',
            at: plan.createPastVisit.arrivalDate,
            sourceAttr: 'arrival_date',
            ts,
          }),
        );
      }
      if (!movedCodes.has('shipped')) {
        stageInputs.push(
          stageRowInput({
            engineId: newId,
            code: 'shipped',
            at: plan.createPastVisit.shipmentDate,
            sourceAttr: 'status_customer_sent_date',
            ts,
          }),
        );
      }
      if (plan.createPastVisit.acceptedDate != null && !movedCodes.has('accepted')) {
        stageInputs.push(
          stageRowInput({
            engineId: newId,
            code: 'accepted',
            at: plan.createPastVisit.acceptedDate,
            sourceAttr: 'status_customer_accepted_date',
            ts,
          }),
        );
      }
      if (stageInputs.length > 0) {
        await writeSyncChanges(stageInputs, ACTOR, { allowSyncConflicts: true });
      }

      const res = await patchEngineCardStrict(
        String(card.id),
        { ...previousPatchRaw(plan.patchCurrent), previous_arrival_id: newId },
        DOOR_ACTOR,
      );
      if (!res.ok) throw new Error(`${String(card.engineNumber)}: ${res.error}`);
    }
  }

  console.log(`\nИтого к изменению: ${changed} из ${poisoned.length}`);
  if (!args.apply) console.log('Dry-run: для записи запустите с --apply.');
}

main()
  .catch((e) => {
    console.error(String((e as Error)?.message ?? e));
    process.exitCode = 2;
  })
  .finally(() => void pool.end().catch(() => {}));

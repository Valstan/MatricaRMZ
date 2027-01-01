import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { randomUUID } from 'node:crypto';

import {
  buildRepairHistoryMeta,
  compareStageRecency,
  DEFAULT_REPAIR_STAGE_TEMPLATES,
  findStageDateConflict,
  isStageBackwardMove,
  isSameWorkSheetDay,
  isTransferableStageCode,
  moscowDayKey,
  nextWorkSheetPass,
  parseRepairHistoryMeta,
  repairHistoryEntryType,
  repairStageRank,
  actStageBest,
  actStageEntries,
  REPAIR_HISTORY_OPERATION_TYPE,
  type DatedStage,
  type RepairHistoryRepeat,
  type RepairStageRow,
  type RepairStageTemplate,
  type SaveRepairStageInput,
  type SaveRepairStageResult,
  type ScrapStageGate,
  type WorkSheetDuplicateRef,
} from '@matricarmz/shared';

import { attributeDefs, attributeValues, entities, operations } from '../database/schema.js';
import { httpAuthed } from './httpClient.js';
import { getOperation, getEngineActDatesMap, softDeleteOperation, upsertOperation } from './operationService.js';
import { renumberRepeatPasses } from './repeatPassService.js';
import { resolveScrapStageGate } from './engineScrapStageGateService.js';
import { saveEngineCardStrict } from './engineCardsReplica.js';
import { collectChunked } from '../utils/sqlChunks.js';

// Строки единого списка этапов (план unified-repair-stages, шаг 2: хранилище).
// Писатель чистый: статусы карточки не трогает (их смерть — шаг 8 плана после
// приёмки). Субординация дат и пометка возврата — здесь, в точке записи.

function text(value: unknown): string {
  return String(value ?? '').trim();
}

/** Автор строки для экранов: пусто и служебный `local` — null («неизвестно»). */
export function normalizeStageAuthor(value: unknown): string | null {
  const s = String(value ?? '').trim();
  return !s || s === 'local' ? null : s;
}

function templateByCode(
  templates: ReadonlyArray<RepairStageTemplate>,
  code: string,
): RepairStageTemplate | null {
  const c = text(code).toLowerCase();
  return templates.find((t) => t.code === c) ?? null;
}

/**
 * Порог снятия метки «утиль»: этап «Укладка вала» и выше.
 *
 * Раньше здесь стояло число 40 — привязка к абсолютному приоритету. Этап «Фаза»
 * (слово владельца 24.11.2026) стоит между укладкой и сборкой, и такая привязка
 * разъезжалась бы при любой перенумерации линейки в «Карте этапов» (drag&drop
 * переписывает приоритеты 10, 20, 30, …). Поэтому порог берётся от кода `ukladka`
 * в ТОМ ЖЕ справочнике, по которому сравнивается отмечаемый этап: при перенумерации
 * линейки обе стороны едут вместе.
 *
 * Фаза (45) порог проходит ⇒ метка «утиль» на ней снимается — это правильно:
 * фаза стоит ниже обкатки, но уже выше укладки.
 *
 * Промт КАРМАНА #170 добавил ГЕЙТ выше: утильный двигатель (тот, что красный в
 * списке) ремонтный этап НЕ ЗАВОДИТ — до снятия утиля. Поэтому у утильного двигателя
 * до этого порога дело не доходит, и метки снимает явное действие «Деталь
 * отремонтирована» — с причиной и автором, следом в истории ремонта. Порог остался
 * для двигателей, которых гейт утильными не признал (например, только legacy-метка
 * `is_scrap`), и для уехавших с завода.
 */
function scrapFlagClearThreshold(templates: ReadonlyArray<RepairStageTemplate>): number {
  const ukladka = templateByCode(templates, 'ukladka');
  return ukladka?.sortOrder ?? repairStageRank('ukladka');
}

/** Строки-этапы двигателя для гейтов (без удалённых). */
export async function listRepairStageRows(
  db: BetterSQLite3Database,
  engineId: string,
): Promise<RepairStageRow[]> {
  const id = text(engineId);
  if (!id) return [];
  const rows = (await db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.engineEntityId, id),
        eq(operations.operationType, REPAIR_HISTORY_OPERATION_TYPE),
        isNull(operations.deletedAt),
      ),
    )
    .orderBy(desc(operations.updatedAt))
    .limit(2000)) as Array<Record<string, unknown>>;
  const out: RepairStageRow[] = [];
  for (const row of rows) {
    const meta = parseRepairHistoryMeta(typeof row.metaJson === 'string' ? row.metaJson : null);
    if (!meta || repairHistoryEntryType(meta, String(row.operationType ?? '')) !== 'stage' || !meta.stage) continue;
    const at =
      typeof meta.at === 'number' && Number.isFinite(meta.at) && meta.at > 0
        ? meta.at
        : typeof row.performedAt === 'number' && Number.isFinite(row.performedAt)
          ? (row.performedAt as number)
          : null;
    out.push({
      id: text(row.id),
      code: meta.stage.code,
      name: meta.stage.name,
      at,
      pass: meta.repeat?.pass ?? 1,
      note: meta.note ?? '',
      // H1: кто внёс этап. Служебный `local` и пусто — «неизвестно», не показываем.
      by: normalizeStageAuthor(row.performedBy),
      ...(meta.workshopId ? { workshopId: meta.workshopId } : {}),
      // Приёмка по рекламации: номер рекламации в очереди заездов (null — обычная строка).
      ...(meta.reclamation ? { reclamationQueueNo: meta.reclamation.queueNo } : {}),
      // След происхождения: этап вырос из даты карточки (или правили руками — связи нет).
      ...(meta.source ? { source: meta.source } : {}),
      ...(meta.extinguished ? { extinguished: meta.extinguished } : {}),
    });
  }
  return out;
}

/**
 * Погашенные строки этапа двигателя — то, что исчезло из истории, но осталось в базе.
 *
 * Отдельная выборка (а не «все строки с флагом»): погашенную строку видно оператору с
 * пометкой «почему исчезла», и её можно вернуть. Без этого снятие даты в карточке было бы
 * необратимой потерей данных (M146: править строку в БД напрямую нельзя).
 */
export async function listDeletedRepairStageRows(
  db: BetterSQLite3Database,
  engineId: string,
): Promise<RepairStageRow[]> {
  const id = text(engineId);
  if (!id) return [];
  const rows = (await db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.engineEntityId, id),
        eq(operations.operationType, REPAIR_HISTORY_OPERATION_TYPE),
      ),
    )
    .orderBy(desc(operations.deletedAt))
    .limit(2000)) as Array<Record<string, unknown>>;
  const out: RepairStageRow[] = [];
  for (const row of rows) {
    const deletedAt = typeof row.deletedAt === 'number' ? row.deletedAt : null;
    if (deletedAt === null) continue;
    const meta = parseRepairHistoryMeta(typeof row.metaJson === 'string' ? row.metaJson : null);
    if (!meta || repairHistoryEntryType(meta, String(row.operationType ?? '')) !== 'stage' || !meta.stage) continue;
    const at =
      typeof meta.at === 'number' && Number.isFinite(meta.at) && meta.at > 0
        ? meta.at
        : typeof row.performedAt === 'number' && Number.isFinite(row.performedAt)
          ? (row.performedAt as number)
          : null;
    out.push({
      id: text(row.id),
      code: meta.stage.code,
      name: meta.stage.name,
      at,
      pass: meta.repeat?.pass ?? 1,
      note: meta.note ?? '',
      by: normalizeStageAuthor(row.performedBy),
      ...(meta.reclamation ? { reclamationQueueNo: meta.reclamation.queueNo } : {}),
      ...(meta.source ? { source: meta.source } : {}),
      ...(meta.extinguished ? { extinguished: meta.extinguished } : {}),
    });
  }
  return out;
}

function toDated(rows: RepairStageRow[], excludeId?: string): DatedStage[] {
  return rows
    .filter((r) => r.id !== excludeId)
    .map((r) => ({ code: r.code as DatedStage['code'], at: r.at, ...(r.id ? { id: r.id } : {}) }));
}

export async function saveRepairStageRow(
  db: BetterSQLite3Database,
  input: SaveRepairStageInput,
  actor: string,
  templates: ReadonlyArray<RepairStageTemplate>,
): Promise<SaveRepairStageResult> {
  const id = text(input.id);
  const engineId = text(input.engineId);
  if (!id) return { ok: false, error: 'Нет id строки' };
  if (!engineId) return { ok: false, error: 'Укажите двигатель' };
  const template = templateByCode(templates, input.code);
  if (!template) return { ok: false, error: `Неизвестный этап: ${text(input.code) || '—'}` };
  const atMs = Number(input.atMs);
  if (!Number.isFinite(atMs) || atMs <= 0) return { ok: false, error: 'Укажите дату этапа' };

  const existing = await getOperation(db, id);
  const existingMeta = existing ? parseRepairHistoryMeta(existing.metaJson ?? null) : null;
  if (existing) {
    if (!existingMeta || repairHistoryEntryType(existingMeta, existing.operationType) !== 'stage') {
      return { ok: false, error: 'Эта запись истории — не строка этапа, править её здесь нельзя' };
    }
    if (text(existing.engineEntityId) !== engineId) {
      return { ok: false, error: 'Строку нельзя перевесить на другой двигатель — удалите и заведите заново' };
    }
    // Dual-entry дефектовки (PR4): этап ставится и кнопкой «Провести дефектовку»,
    // и вручную с датой. Прежде это был жёсткий отказ — ручной ввод оказывался
    // невозможен, стоило авто-метке создать строку первой. Теперь это вопрос:
    // несохранённая дата листа не должна молча перетираться, но и запрещать
    // оператору поставить дату нельзя. Без `confirmDefectDate` — отказ с данными
    // для вопроса; с ним запись идёт. Автоматы флаг не передают: `ensure`
    // mark-if-absent и в этот гейт не попадает.
    if (
      template.code === 'disassembly_defect' &&
      existingMeta.at &&
      existingMeta.at !== atMs &&
      input.confirmDefectDate !== true
    ) {
      return {
        ok: false,
        error: `Дата разборки/дефектовки уже стоит: ${moscowDayKey(existingMeta.at)}`,
        defectDateChange: { currentAtMs: existingMeta.at, nextAtMs: atMs, typeName: template.name },
      };
    }
  }

  const siblings = await listRepairStageRows(db, engineId);

  // ГЕЙТ УТИЛЯ (промт КАРМАНА #170): ремонт утильного двигателя не начинаем.
  //
  // Гейт стоит ЗДЕСЬ — в общей воронке записи этапа, а не на экране: карточка,
  // производственная программа и автоматы мастеров идут через этот же путь, и блокировка
  // на одном экране обходилась бы другим. Новый этап у утильного двигателя не создаётся,
  // а окно показывает оператору, какая деталь утильная и что можно сделать.
  //
  // Правка уже существующей строки (дата, примечание) гейтом НЕ ловится: этап уже есть,
  // и запретить его поправить — значит запереть оператора в старом состоянии.
  let scrapHint: string | null = null;
  {
    let gate: Awaited<ReturnType<typeof resolveScrapStageGate>> | null = null;
    try {
      gate = await resolveScrapStageGate(db, engineId, siblings, template.code, template.name);
    } catch {
      // Непредвиденный сбой чтения состояния — блокировку НЕ включаем: лучше пропустить
      // этап, чем заморозить завод из-за сбоя чтения. Сбой виден в логе main.
      console.error('[scrap-gate] не удалось прочитать состояние двигателя', engineId, template.code);
    }
    if (gate?.blocked && !existing) {
      return {
        ok: false,
        error: gate.error,
        scrapGate: {
          partLabel: gate.partLabel,
          partId: gate.partId,
          engineNumber: gate.engineNumber,
          stageName: gate.stageName,
          error: gate.error,
        },
      };
    }
    scrapHint = gate && !gate.blocked ? gate.hint : null;
  }

  const dated = toDated(siblings, id);

  // Субординация дат — до любой записи.
  const conflict = findStageDateConflict(dated, template.code, atMs);
  if (conflict) {
    const other = templateByCode(templates, conflict as string);
    return {
      ok: false,
      error: `«${template.name}» не может быть раньше «${other?.name ?? conflict}» — сначала идёт нижележащий этап`,
    };
  }

  // Гейт дублей — тот же этап в тот же день: спрашиваем, как у строк работ.
  const explicitPass = Number(input.repeatPass);
  const confirmedRepeat = Number.isFinite(explicitPass) && explicitPass >= 2 ? Math.floor(explicitPass) : null;
  const explicitRepeat = typeof input.repeat === 'boolean' ? input.repeat : null;
  const carriedRepeat = existingMeta?.repeat ?? null;
  if (confirmedRepeat === null && explicitRepeat !== true && !carriedRepeat) {
    const refs: WorkSheetDuplicateRef[] = siblings
      .filter((r) => r.id !== id && r.code === template.code && r.at !== null && isSameWorkSheetDay(r.at, atMs))
      .map((r) => ({ id: r.id, typeName: r.name, at: r.at as number, pass: r.pass, performedBy: null }))
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    if (refs.length > 0) {
      return {
        ok: false,
        error: `На этот двигатель за ${moscowDayKey(atMs)} этап «${template.name}» уже внесён`,
        duplicate: { refs, nextPass: nextWorkSheetPass(refs), typeName: template.name, atMs },
      };
    }
  }

  // Возврат назад помечается новым проходом сам (решение принято фактом записи),
  // отдельный вопрос не задаём — пометка и есть сигнал. Дату новой строки передаём:
  // этапы позже неё — довнесение пропущенного, а не возврат (баг 09.10.2026).
  const backward =
    confirmedRepeat === null && !carriedRepeat && isStageBackwardMove(dated, template.code, atMs);
  const repeatReason =
    input.repeatReason !== undefined ? text(input.repeatReason) : text(carriedRepeat?.reason);
  let repeat: RepairHistoryRepeat | null = carriedRepeat;
  if (explicitRepeat === false) {
    repeat = null;
  } else if (confirmedRepeat !== null || explicitRepeat === true) {
    repeat = {
      pass: Math.min(confirmedRepeat ?? carriedRepeat?.pass ?? 2, 99),
      ...(repeatReason ? { reason: repeatReason.slice(0, 500) } : {}),
    };
  } else if (carriedRepeat) {
    repeat = {
      pass: carriedRepeat.pass,
      ...(repeatReason ? { reason: repeatReason.slice(0, 500) } : {}),
    };
  } else if (backward) {
    const maxPass = siblings.reduce((m, r) => (r.code === template.code && r.pass > m ? r.pass : m), 1);
    repeat = { pass: Math.min(maxPass + 1, 99) };
  }

  // Снимок имени цеха переживает правку, когда цех не менялся: писатель пересобирает
  // meta из входа, а вход несёт имя только из справочника — у неактивного цеха его нет,
  // и правка даты молча роняла бы имя в «без названия» (13.10.2026).
  const prevWsId = text(existingMeta?.workshopId);
  const nextWsId = text(input.workshopId);
  const prevWsName = text(existingMeta?.workshopName);
  // След происхождения (этап вырос из даты карточки):
  //  - авто-простановка из карточки передаёт `source` явно — связь держится и при смене даты;
  //  - ручная правка даты связь СНИМАЕТ: строка перестаёт быть копией даты карточки, и
  //    авто-связь её больше не трогает (решение владельца 25.11.2026 — «ручную правку не
  //    затирать»);
  //  - ручная правка без смены даты (примечание, цех) связь оставляет.
  const prevSource = existingMeta?.source ?? null;
  const dateChanged = existingMeta?.at !== undefined && existingMeta.at !== atMs;
  const nextSource = input.source !== undefined ? input.source : dateChanged ? null : prevSource;
  const meta = buildRepairHistoryMeta({
    action: template.name,
    at: atMs,
    ...(text(input.note) ? { note: text(input.note) } : {}),
    ...(nextWsId ? { workshopId: nextWsId } : {}),
    ...(text(input.workshopName)
      ? { workshopName: text(input.workshopName) }
      : nextWsId && nextWsId === prevWsId && prevWsName
        ? { workshopName: prevWsName }
        : {}),
    entryType: 'stage',
    stage: { code: template.code, name: template.name },
    ...(repeat ? { repeat } : {}),
    ...(nextSource ? { source: nextSource } : {}),
    // След приёмки по рекламации: строка порождена очередью заездов, и по метке её
    // можно снять, когда рекламацию убрали из очереди.
    ...(typeof input.reclamationQueueNo === 'number' && Number.isFinite(input.reclamationQueueNo)
      ? { reclamation: { queueNo: Math.floor(input.reclamationQueueNo) } }
      : existingMeta?.reclamation
        ? { reclamation: existingMeta.reclamation }
        : {}),
  });
  const noteLine = [`Этап: ${template.name}`, text(input.note)].filter(Boolean).join(' · ');
  const { created } = await upsertOperation(db, {
    id,
    engineId,
    operationType: REPAIR_HISTORY_OPERATION_TYPE,
    status: 'done',
    note: noteLine,
    performedBy: actor,
    metaJson: JSON.stringify(meta),
  });

  // Снятие статуса «утиль» при укладке/сборке и выше. У утильного двигателя до этого
  // места не доходит — ремонтный этап там не заводится (гейт, промт КАРМАНА #170),
  // утиль снимает явное действие «Деталь отремонтирована» с причиной и автором.
  if (template.sortOrder >= scrapFlagClearThreshold(templates)) {
    await clearEngineScrapFlag(db, engineId);
  }

  // Номер прохода — производная от порядка записей с флагом (см. repeatPassService):
  // снятая галочка у ранней записи сдвигает следующие, поставленная — встаёт по дате.
  const assigned = await renumberRepeatPasses(db, { engineId, kind: 'stage', key: template.code });

  return {
    ok: true,
    id,
    created,
    backward,
    pass: assigned.get(String(id)) ?? repeat?.pass ?? 1,
    // Подсказка оператору: в дефектовке есть утильная деталь (сама по себе она этапу не
    // мешает — неглавные детали ремонту не препятствуют).
    ...(scrapHint ? { scrapHint } : {}),
  };
}

/**
 * Снять метки «утиль» с двигателя при старте сборки (укладка и выше).
 * Дефектовка и строка боковой ветки остаются в истории — чистятся только
 * флаги карточки, из-за которых список красит строку розовым:
 * живой `status_rejected`, обе метки `isScrapEngine` (`status_scrap_confirmed`,
 * `status_rework_sent`) и legacy `is_scrap`. Пишем тем же путём, что карточка
 * (`syncStatus pending` + свежий `updatedAt`), иначе снятие не уедет на сервер
 * и розовый вернётся следующим пулом. Отсутствующая строка = флаг уже снят.
 */
const SCRAP_FLAG_CODES = ['is_scrap', 'status_rejected', 'status_scrap_confirmed', 'status_rework_sent'] as const;

export async function clearEngineScrapFlag(
  db: BetterSQLite3Database,
  engineId: string,
): Promise<void> {
  const id = text(engineId);
  if (!id) return;
  const ts = Date.now();
  // B6.2-0: три замороженных статус-флага пишутся дверью карточки (строгая реплика,
  // pending) — push таких EAV-строк отбивает сервер (`ledgerAuthzGuard`), и снятие
  // утиля не доезжало до других машин. EAV-запись ниже остаётся: список двигателей
  // читает статус-флаги из EAV, и без неё строка осталась бы «розовой» локально до
  // синк-круга; снятие EAV-ветки — B6.2-1 (после релиза и 426-порога).
  try {
    await saveEngineCardStrict(
      db,
      id,
      { status_rejected: false, status_scrap_confirmed: false, status_rework_sent: false },
      ts,
    );
  } catch {
    // нет реплики (старая база) — снятие уходит прежним EAV-путём ниже
  }
  const defs = (await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(inArray(attributeDefs.code, [...SCRAP_FLAG_CODES]), isNull(attributeDefs.deletedAt)))) as Array<{
    id: unknown;
    code: unknown;
  }>;
  if (defs.length === 0) return;
  const rows = (await db
    .select({ id: attributeValues.id, attributeDefId: attributeValues.attributeDefId })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, id),
        inArray(
          attributeValues.attributeDefId,
          defs.map((d) => String(d.id)),
        ),
        isNull(attributeValues.deletedAt),
      ),
    )) as Array<{ id: unknown; attributeDefId: unknown }>;
  for (const row of rows) {
    const code = defs.find((d) => String(d.id) === String(row.attributeDefId))?.code;
    // is_scrap хранит снятие строкой "0" (так исторически, сервер читает false);
    // статусы карточка пишет булевым — снятие тоже булево.
    const cleared = String(code) === 'is_scrap' ? JSON.stringify('0') : JSON.stringify(false);
    await db
      .update(attributeValues)
      .set({ valueJson: cleared, updatedAt: ts, deletedAt: null, syncStatus: 'pending' })
      .where(eq(attributeValues.id, String(row.id)));
  }
}

/** Ранг кода для читателей вне шаблона (неизвестный — боковая ветка). */
export function stageRank(code: string): number {
  return repairStageRank(code);
}

/**
 * Серверный справочник шаблонов с fallback на статику шага 1 (та же философия,
 * что у IPC `workSheets:stages:save`: без сервера экран честно говорит fallback).
 * Общая для IPC-регистров — чтобы авто-простановки не тащили каждая свой fetch.
 */
export async function loadRepairStageTemplates(
  sysDb: BetterSQLite3Database,
  apiBaseUrl: string,
  args?: { includeArchived?: boolean },
): Promise<{ templates: RepairStageTemplate[]; source: 'server' | 'fallback' }> {
  try {
    const qs = args?.includeArchived ? '?includeArchived=1' : '';
    const res = await httpAuthed(sysDb, apiBaseUrl, `/repair-stage-templates${qs}`, { method: 'GET' });
    const json = (res.ok ? res.json : null) as { ok?: boolean; rows?: RepairStageTemplate[] } | null;
    if (res.ok && json?.ok && Array.isArray(json.rows) && json.rows.length > 0) {
      return { templates: json.rows, source: 'server' };
    }
  } catch {
    /* офлайн — статика */
  }
  return { templates: [...DEFAULT_REPAIR_STAGE_TEMPLATES], source: 'fallback' };
}

/**
 * Авто-простановка этапа «если ещё не отмечен» (шаг 8 плана: замена
 * авто-переходам статусов `advanceEngineStatusForWorkOrder`). Идемпотентна:
 * повтор по тому же коду — `{marked:false}`, а не дубль и не вопрос оператору
 * (автомат не спрашивает — спрашивает только ручной ввод через save).
 * Гейты записи те же, что у ручного ввода (субординация дат): отказ автомата —
 * честная `{ok:false}`, вызывающий решает (обычно best-effort).
 */
export async function ensureRepairStageRow(
  db: BetterSQLite3Database,
  engineId: string,
  code: string,
  atMs: number,
  actor: string,
  templates: ReadonlyArray<RepairStageTemplate> = DEFAULT_REPAIR_STAGE_TEMPLATES,
): Promise<
  | { ok: true; marked: boolean; rowId: string | null; pass: number | null }
  | { ok: false; error: string; scrapGate?: ScrapStageGate }
> {
  const id = text(engineId);
  const stageCode = text(code).toLowerCase();
  if (!id) return { ok: false, error: 'Укажите двигатель' };
  if (!stageCode) return { ok: false, error: 'Укажите этап' };
  if (templateByCode(templates, stageCode) === null) {
    return { ok: false, error: `Неизвестный этап: ${stageCode}` };
  }
  const rows = await listRepairStageRows(db, id);
  const existing = rows.find((r) => r.code === stageCode) ?? null;
  if (existing) return { ok: true, marked: false, rowId: existing.id, pass: existing.pass };
  const saved = await saveRepairStageRow(
    db,
    { id: randomUUID(), engineId: id, code: stageCode, atMs },
    actor,
    templates,
  );
  if (!saved.ok) return saved;
  return { ok: true, marked: true, rowId: saved.id, pass: saved.pass };
}

/** Мягкое удаление строки этапа (синк погасит её у остальных клиентов). */
export async function deleteRepairStageRow(
  db: BetterSQLite3Database,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rowId = text(id);
  if (!rowId) return { ok: false, error: 'Нет id строки' };
  const existing = await getOperation(db, rowId);
  const meta = existing ? parseRepairHistoryMeta(existing.metaJson ?? null) : null;
  if (!existing || !meta || repairHistoryEntryType(meta, existing.operationType) !== 'stage') {
    return { ok: false, error: 'Строка этапа не найдена' };
  }
  await softDeleteOperation(db, rowId);
  return { ok: true };
}

/** Что сделала авто-связь этапа с датой карточки. */
export type CardDateStageSyncAction =
  /** этап появился из даты карточки */
  | 'created'
  /** этап приведён к новой дате */
  | 'updated'
  /** дата снята — этап погашен */
  | 'extinguished'
  /** дата не менялась — ничего не делали */
  | 'kept'
  /** этапа нет и даты нет */
  | 'skipped'
  /** этап правили руками — авто-связь его не трогает */
  | 'skipped-manual';

export type CardDateStageSyncResult =
  | { ok: true; action: CardDateStageSyncAction; rowId: string | null }
  | { ok: false; error: string };

/**
 * Погасить этап, порождённый датой карточки (дата снята).
 *
 * Мягко: строка остаётся в базе с пометкой «кто, когда, из-за какой даты» — её видно в
 * истории ремонта и можно вернуть (`restoreRepairStageRow`). Свой способ удаления не
 * заводим: выборки истории уже фильтруют `isNull(operations.deletedAt)`, поэтому погашенный
 * этап сам выпадает из истории, фильтров и отчётов.
 */
async function extinguishCardDateStage(
  db: BetterSQLite3Database,
  rowId: string,
  attr: string,
  actor: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const existing = await getOperation(db, rowId);
  const meta = existing ? parseRepairHistoryMeta(existing.metaJson ?? null) : null;
  if (!existing || !meta) return { ok: false, error: 'Строка этапа не найдена' };
  const { kind: _kind, ...rest } = meta;
  const nextMeta = buildRepairHistoryMeta({
    ...rest,
    extinguished: { attr, by: text(actor) || 'local', at: Date.now() },
  });
  // Штатный путь записи (M146: править строку в базе напрямую нельзя — инкрементальный
  // pull не увидит): upsert с тем же id снимает `deletedAt`, мягкое удаление ставит его
  // обратно, пометка погашения остаётся в meta.
  await upsertOperation(db, {
    id: rowId,
    engineId: String(existing.engineEntityId ?? ''),
    operationType: REPAIR_HISTORY_OPERATION_TYPE,
    status: 'done',
    note: existing.note ?? null,
    performedBy: existing.performedBy ?? null,
    metaJson: JSON.stringify(nextMeta),
  });
  await softDeleteOperation(db, rowId);
  return { ok: true };
}

/**
 * Этап следует за датой карточки (промты КАРМАНА #133/#136, решение владельца 25.11.2026).
 *
 * Правило одно, в обе стороны:
 *  - дата в карточке появилась → этап, ею порождённый, создаётся и помнит свой источник;
 *  - дата изменилась → этап приводится к новой дате;
 *  - дата снята → этап гаснет (мягко, с пометкой), и его можно вернуть.
 *
 * Чего функция НЕ делает: трогать этап, который поставили руками (у него нет следа
 * источника) — решение владельца «ручную правку не затирать». Исторические строки,
 * созданные бэкфиллом, следа источника тоже не носят ⇒ правило работает на новых записях
 * (связь старых восстанавливается отдельным скриптом данных).
 *
 * Запись идёт общим путём (`saveRepairStageRow`): субординация дат и гейт дублей те же,
 * что у ручного ввода, — отказ автомата честный, вызывающий решает.
 */
export async function syncCardDateStageRow(
  db: BetterSQLite3Database,
  engineId: string,
  code: string,
  attr: string,
  atMs: number | null,
  actor: string,
  templates: ReadonlyArray<RepairStageTemplate> = DEFAULT_REPAIR_STAGE_TEMPLATES,
): Promise<CardDateStageSyncResult> {
  const id = text(engineId);
  const stageCode = text(code).toLowerCase();
  const sourceAttr = text(attr);
  if (!id) return { ok: false, error: 'Укажите двигатель' };
  if (!stageCode) return { ok: false, error: 'Укажите этап' };
  if (!sourceAttr) return { ok: false, error: 'Не указан атрибут-источник даты карточки' };
  if (templateByCode(templates, stageCode) === null) {
    return { ok: false, error: `Неизвестный этап: ${stageCode}` };
  }
  const source = { kind: 'card_date' as const, attr: sourceAttr };
  const rows = await listRepairStageRows(db, id);
  const existing = rows.find((r) => r.code === stageCode) ?? null;

  if (!existing) {
    if (atMs === null) return { ok: true, action: 'skipped', rowId: null };
    // Дата вернулась после того, как этап ею был погашен: воскрешаем ТУ ЖЕ строку, а не
    // заводим вторую. Иначе в истории окажется два «Приёмка» — живой и погашенный, —
    // и «Вернуть» на погашенном оживил бы дубль.
    const gone = (await listDeletedRepairStageRows(db, id)).find(
      (r) => r.code === stageCode && r.extinguished?.attr === sourceAttr,
    );
    if (gone) {
      const revived = await saveRepairStageRow(
        db,
        { id: gone.id, engineId: id, code: stageCode, atMs, source },
        actor,
        templates,
      );
      if (!revived.ok) return revived;
      return { ok: true, action: 'created', rowId: revived.id };
    }
    const saved = await saveRepairStageRow(
      db,
      { id: randomUUID(), engineId: id, code: stageCode, atMs, source },
      actor,
      templates,
    );
    if (!saved.ok) return saved;
    return { ok: true, action: 'created', rowId: saved.id };
  }

  const rowSource = existing.source ?? null;
  if (!rowSource || rowSource.kind !== 'card_date' || rowSource.attr !== sourceAttr) {
    // Следа источника нет: этап поставлен руками (или строка старше появления поля) —
    // авто-связь такую строку не трогает.
    return { ok: true, action: 'skipped-manual', rowId: existing.id };
  }

  if (atMs === null) {
    const off = await extinguishCardDateStage(db, existing.id, sourceAttr, actor);
    if (!off.ok) return off;
    return { ok: true, action: 'extinguished', rowId: existing.id };
  }

  if (existing.at === atMs) return { ok: true, action: 'kept', rowId: existing.id };

  const saved = await saveRepairStageRow(
    db,
    {
      id: existing.id,
      engineId: id,
      code: stageCode,
      atMs,
      source,
      ...(existing.note ? { note: existing.note } : {}),
      ...(existing.workshopId ? { workshopId: existing.workshopId } : {}),
    },
    actor,
    templates,
  );
  if (!saved.ok) return saved;
  return { ok: true, action: 'updated', rowId: saved.id };
}

/**
 * Вернуть погашенный этап в историю ремонта.
 *
 * Воскрешение — общий путь записи: `upsertOperation` с тем же id снимает `deletedAt`
 * (и синк разошлёт это остальным клиентам). Пометка погашения снимается: строка снова
 * живая, и «почему исчезла» ей больше не нужно.
 */
export async function restoreRepairStageRow(
  db: BetterSQLite3Database,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rowId = text(id);
  if (!rowId) return { ok: false, error: 'Нет id строки' };
  const existing = await getOperation(db, rowId);
  if (!existing) return { ok: false, error: 'Строка этапа не найдена' };
  if (!existing.deletedAt) return { ok: false, error: 'Строка не погашена' };
  const meta = parseRepairHistoryMeta(existing.metaJson ?? null);
  if (!meta || repairHistoryEntryType(meta, existing.operationType) !== 'stage') {
    return { ok: false, error: 'Эта запись истории — не строка этапа, вернуть её здесь нельзя' };
  }
  // Возвращать нечего, если такой же этап уже есть в истории: двумя живыми строками
  // одного этапа история ремонта становится неправдивой («где двигатель» считает по
  // последней дате, а оператор увидит две).
  const live = await listRepairStageRows(db, String(existing.engineEntityId ?? ''));
  if (live.some((r) => r.code === meta.stage?.code)) {
    return { ok: false, error: 'Такой этап уже есть в истории ремонта — возвращать нечего' };
  }
  const { kind: _kind, ...rest } = meta;
  // Возвращённый этап перестаёт быть КОПИЕЙ даты карточки: решение оператора «факт есть»
  // делает его самостоятельной записью. По тому же правилу, что и ручная правка
  // (решение владельца 25.11.2026: «авто-связь снимается, когда оператор вмешался руками»).
  // Иначе кнопка «Вернуть» была бы пустой: следующий же сейв карточки (а дата там всё
  // ещё пустая) погасил бы этап обратно — и снятую дату он бы не восстановил.
  const nextMeta = buildRepairHistoryMeta({ ...rest, source: null, extinguished: null });
  await upsertOperation(db, {
    id: rowId,
    engineId: String(existing.engineEntityId ?? ''),
    operationType: REPAIR_HISTORY_OPERATION_TYPE,
    status: 'done',
    note: existing.note ?? null,
    performedBy: existing.performedBy ?? null,
    metaJson: JSON.stringify(nextMeta),
  });
  return { ok: true };
}

export type TransferStagesInput = {
  sourceEngineId: string;
  targetEngineId: string;
  /** Подписи для следов («ДВ-123»); только отображение, не ключи. */
  sourceLabel: string;
  targetLabel: string;
};

export type TransferStagesResult =
  | {
      ok: true;
      moved: Array<{ code: string; name: string; at: number | null }>;
      sourceMarkerId: string;
      targetMarkerId: string;
    }
  | { ok: false; error: string };

/**
 * Перенос этапов при перебивке номера (программа владельца, п.4, 10.10.2026):
 * строки среза «от укладки вала и выше» переезжают на другой двигатель.
 * Источник гасится (иначе отчёты посчитают работу дважды), цель получает копии
 * с пометкой происхождения, обе истории — записи о переносе. Номера, платежи
 * и привязки не трогаются; флаги утиля не чистятся (не просили — только движение
 * строк). Гейты `save` не применяются: перенос — осознанное решение оператора,
 * а не ввод факта; дубли по дню гасит вывод.
 */
export async function transferRepairStages(
  db: BetterSQLite3Database,
  input: TransferStagesInput,
  actor: string,
): Promise<TransferStagesResult> {
  const sourceId = text(input.sourceEngineId);
  const targetId = text(input.targetEngineId);
  if (!sourceId || !targetId) return { ok: false, error: 'Укажите оба двигателя' };
  if (sourceId === targetId) return { ok: false, error: 'Источник и цель совпадают' };
  const sourceLabel = text(input.sourceLabel) || 'без номера';
  const targetLabel = text(input.targetLabel) || 'без номера';
  for (const id of [sourceId, targetId]) {
    const found = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, id), isNull(entities.deletedAt)))
      .limit(1);
    if (found.length === 0) return { ok: false, error: 'Двигатель не найден' };
  }
  const moving = (await listRepairStageRows(db, sourceId)).filter((r) => isTransferableStageCode(r.code));
  if (moving.length === 0) return { ok: false, error: 'Нет этапов от укладки вала и выше' };
  const atMs = Date.now();
  const moved: Array<{ code: string; name: string; at: number | null }> = [];
  for (const row of moving) {
    const existing = await getOperation(db, row.id);
    const meta = existing ? parseRepairHistoryMeta(existing.metaJson ?? null) : null;
    await softDeleteOperation(db, row.id);
    const note = [`Этап: ${row.name}`, meta?.note, `перенесено с ${sourceLabel}`].filter(Boolean).join(' · ');
    const nextMeta = buildRepairHistoryMeta({
      action: meta?.action || row.name,
      ...(meta?.workshopId ? { workshopId: meta.workshopId } : {}),
      ...(meta?.workshopName ? { workshopName: meta.workshopName } : {}),
      ...(meta?.reason ? { reason: meta.reason } : {}),
      ...(note ? { note } : {}),
      ...(row.at != null ? { at: row.at } : {}),
      entryType: 'stage',
      stage: { code: row.code, name: row.name },
      ...(meta?.repeat ? { repeat: meta.repeat } : {}),
    });
    await upsertOperation(db, {
      id: randomUUID(),
      engineId: targetId,
      operationType: REPAIR_HISTORY_OPERATION_TYPE,
      status: 'done',
      note,
      performedBy: typeof existing?.performedBy === 'string' && existing.performedBy.trim() ? existing.performedBy : actor,
      metaJson: JSON.stringify(nextMeta),
    });
    moved.push({ code: row.code, name: row.name, at: row.at });
  }
  const movedNames = moved.map((m) => m.name).join(', ');
  const sourceMarkerId = randomUUID();
  await upsertOperation(db, {
    id: sourceMarkerId,
    engineId: sourceId,
    operationType: REPAIR_HISTORY_OPERATION_TYPE,
    status: 'done',
    note: `Этапы перенесены в двигатель ${targetLabel}: ${movedNames}`,
    performedBy: actor,
    metaJson: JSON.stringify(
      buildRepairHistoryMeta({
        action: `Этапы перенесены в двигатель ${targetLabel}`,
        note: movedNames,
        at: atMs,
        entryType: 'transfer',
      }),
    ),
  });
  const targetMarkerId = randomUUID();
  await upsertOperation(db, {
    id: targetMarkerId,
    engineId: targetId,
    operationType: REPAIR_HISTORY_OPERATION_TYPE,
    status: 'done',
    note: `Этапы приняты с двигателя ${sourceLabel}: ${movedNames}`,
    performedBy: actor,
    metaJson: JSON.stringify(
      buildRepairHistoryMeta({
        action: `Этапы приняты с двигателя ${sourceLabel}`,
        note: movedNames,
        at: atMs,
        entryType: 'transfer',
      }),
    ),
  });
  return { ok: true, moved, sourceMarkerId, targetMarkerId };
}

export type EngineStageMarks = {
  /** Последний датированный этап (место двигателя); пусто — этапов с датой нет. */
  lastStageCode: string | null;
  lastStageAt: number | null;
  /** Отметка боковой ветки утиля (с датой или без — решение принято в любом виде). */
  hasScrapBranch: boolean;
};

/**
 * Место и утиль пачкой для читателей поверх EAV-снапшотов (отчёты): у них нет
 * истории операций, а бегать за каждым двигателем — значит убить отчёт на
 * парке (~2500 двигателей). Одним запросом по чанкам, читает только stage-строки
 * (`meta_json` с `"stage":` — тот же паттерн, что у серверного бэкфилла).
 */
export async function loadEngineStageMarks(
  db: BetterSQLite3Database,
  engineIds: string[],
): Promise<Map<string, EngineStageMarks>> {
  const out = new Map<string, EngineStageMarks>();
  const ids = [...new Set(engineIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (ids.length === 0) return out;
  const rows = await collectChunked(ids, (chunk) =>
    db
      .select({ engineEntityId: operations.engineEntityId, metaJson: operations.metaJson })
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, chunk),
          eq(operations.operationType, REPAIR_HISTORY_OPERATION_TYPE),
          isNull(operations.deletedAt),
        ),
      )
      .limit(20000),
  );
  // Как у списка двигателей: позже днём (Москва), внутри дня — старшим приоритетом,
  // при полном равенстве — старшим проходом. Время внутри дня — артефакты ввода.
  const best = new Map<string, { code: string; at: number; pass: number }>();
  for (const row of rows as Array<{ engineEntityId: unknown; metaJson: unknown }>) {
    const engineId = String(row.engineEntityId ?? '').trim();
    if (!engineId) continue;
    const meta = parseRepairHistoryMeta(typeof row.metaJson === 'string' ? row.metaJson : null);
    if (!meta || repairHistoryEntryType(meta, REPAIR_HISTORY_OPERATION_TYPE) !== 'stage' || !meta.stage) continue;
    const code = text(meta.stage.code).toLowerCase();
    if (!code) continue;
    let marks = out.get(engineId);
    if (!marks) {
      marks = { lastStageCode: null, lastStageAt: null, hasScrapBranch: false };
      out.set(engineId, marks);
    }
    if (code === 'scrap_branch') marks.hasScrapBranch = true;
    const at = typeof meta.at === 'number' && Number.isFinite(meta.at) && meta.at > 0 ? meta.at : null;
    if (at === null) continue;
    const pass = meta.repeat?.pass ?? 1;
    const cur = best.get(engineId);
    const cmp = cur ? compareStageRecency({ code, at }, { code: cur.code, at: cur.at }) : 1;
    if (!cur || cmp > 0 || (cmp === 0 && pass > cur.pass)) best.set(engineId, { code, at, pass });
  }
  for (const [engineId, b] of best) {
    const marks = out.get(engineId);
    if (marks) {
      marks.lastStageCode = b.code;
      marks.lastStageAt = b.at;
    }
  }
  // Этапы из акта (унификация актов, 10.10.2026): выведенные arrival/disassembly_defect
  // участвуют в «последнем» наравне с хранимыми.
  const actDatesByEngine = await getEngineActDatesMap(db, ids);
  for (const [engineId, dates] of actDatesByEngine) {
    const derived = actStageEntries(dates);
    if (derived.length === 0) continue;
    let marks = out.get(engineId);
    if (!marks) {
      marks = { lastStageCode: null, lastStageAt: null, hasScrapBranch: false };
      out.set(engineId, marks);
    }
    const cur =
      marks.lastStageCode && marks.lastStageAt != null
        ? { code: marks.lastStageCode, name: '', at: marks.lastStageAt, pass: 1 }
        : null;
    const next = actStageBest(cur, derived);
    if (next && (!cur || next.code !== cur.code || next.at !== cur.at)) {
      marks.lastStageCode = next.code;
      marks.lastStageAt = next.at;
    }
  }
  return out;
}

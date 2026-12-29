import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import {
  looksLikeIdentifier,
  formatProductionProgramPeriod,
  mergeProductionProgramAttachments,
  parseProductionProgramOperatorMark,
  parseProductionProgramState,
  parseProductionProgramAttachments,
  productionProgramNextHalfPeriod,
  productionProgramTitle,
  serializePrintSignatureSlots,
  serializeProductionProgramAttachments,
  type FileRef,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import { directoryWorkshops, erpProductionProgramRows, erpProductionPrograms } from '../database/schema.js';
import {
  productionProgramSignatureTemplateSlots,
  resolveDefaultProductionProgramSignatureTemplate,
} from './productionProgramSignatureTemplateService.js';

/**
 * Производственная программа (ПП) — серверная дверь.
 *
 * Модуль плана производства на две недели/месяц по Word-форме «ПП Цех № 1»
 * (план `docs/plans/proizvodstvennaya-programma-2026-11.md`).
 *
 * Ведёт ТОЛЬКО эта дверь: строки пишутся обычным insert/update с
 * `sync_status = 'pending'`, а публикатор зеркала (`productionProgramSyncPublisherService`)
 * доводит их до журнала — иначе инкрементальный pull их не увидит никогда.
 * Клиент план только читает (реплика), владение таблиц — `shared/domain/ledgerAuthz`.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export type ProductionProgramRow = {
  id: string;
  periodStart: number;
  periodEnd: number;
  /** Снимок имени цеха — ради печати и выгрузки (в образце «Цех № 1»). */
  shop: string;
  /** Цех из справочника `directory_workshops`; null — связи пока нет. */
  workshopId: string | null;
  title: string;
  status: string;
  signatureSlots: string | null;
  /** Шаблон подписей, из которого взят состав; null — шаблон не применялся. */
  signatureTemplateId: string | null;
  /**
   * Фото и документы программы: перечень файлов (JSON-текст со ссылками
   * `FileRef`). null — файлов нет.
   */
  attachments: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

export type ProductionProgramLineRow = {
  id: string;
  programId: string;
  orderNo: number;
  contractId: string | null;
  groupLabel: string;
  contractKind: string | null;
  engineId: string | null;
  engineMark: string;
  engineNumber: string;
  /** Позиция номенклатуры (деталь) — null у строки-двигателя (промт КАРМАНА #876, п.13). */
  nomenclatureId: string | null;
  nomenclatureName: string;
  /** Карточка изделия — третий вид позиции готовой продукции. */
  productId: string | null;
  productName: string;
  productNumber: string;
  state: string | null;
  shippingPlanAt: number | null;
  factors: string;
  note: string;
  /** Ручная отметка оператора ('attention') — свой фон строки; null — отметки нет. */
  operatorNote: string | null;
  /** Из какого периода строка перенесена (подпись периода); пусто — не переносилась. */
  carriedFrom: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

/** Проверенная шапка плана — все поля заполнены. */
type ValidatedProgram = {
  periodStart: number;
  periodEnd: number;
  shop: string;
  workshopId: string | null;
  title: string;
  status: string;
  signatureSlots: string | null;
  signatureTemplateId: string | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

function mapProgram(r: typeof erpProductionPrograms.$inferSelect): ProductionProgramRow {
  return {
    id: String(r.id),
    periodStart: Number(r.periodStart),
    periodEnd: Number(r.periodEnd),
    shop: String(r.shop),
    workshopId: r.workshopId == null ? null : String(r.workshopId),
    title: String(r.title),
    status: String(r.status),
    signatureSlots: r.signatureSlots == null ? null : String(r.signatureSlots),
    signatureTemplateId: r.signatureTemplateId == null ? null : String(r.signatureTemplateId),
    attachments: r.attachments == null ? null : String(r.attachments),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

function mapLine(r: typeof erpProductionProgramRows.$inferSelect): ProductionProgramLineRow {
  return {
    id: String(r.id),
    programId: String(r.programId),
    orderNo: Number(r.orderNo),
    contractId: r.contractId == null ? null : String(r.contractId),
    groupLabel: String(r.groupLabel),
    contractKind: r.contractKind == null ? null : String(r.contractKind),
    engineId: r.engineId == null ? null : String(r.engineId),
    engineMark: String(r.engineMark),
    engineNumber: String(r.engineNumber),
    // Позиция номенклатуры (деталь) — null у строки-двигателя.
    nomenclatureId: r.nomenclatureId == null ? null : String(r.nomenclatureId),
    nomenclatureName: String(r.nomenclatureName ?? ''),
    productId: r.productId == null ? null : String(r.productId),
    productName: String(r.productName ?? ''),
    productNumber: String(r.productNumber ?? ''),
    state: r.state == null ? null : String(r.state),
    shippingPlanAt: r.shippingPlanAt == null ? null : Number(r.shippingPlanAt),
    factors: String(r.factors),
    note: String(r.note),
    operatorNote: r.operatorNote == null ? null : String(r.operatorNote),
    carriedFrom: String(r.carriedFrom ?? ''),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

/** Все планы (живые) и их строки — плану одного периода одного цеха. */
export async function listProductionPrograms(): Promise<
  Result<{ rows: ProductionProgramRow[]; lines: ProductionProgramLineRow[] }>
> {
  const programs = await db
    .select()
    .from(erpProductionPrograms)
    .where(isNull(erpProductionPrograms.deletedAt))
    .orderBy(asc(erpProductionPrograms.periodStart), asc(erpProductionPrograms.createdAt));
  const ids = programs.map((p) => String(p.id));
  const lines =
    ids.length === 0
      ? []
      : await db
          .select()
          .from(erpProductionProgramRows)
          .where(
            and(inArray(erpProductionProgramRows.programId, ids as any), isNull(erpProductionProgramRows.deletedAt)),
          )
          .orderBy(asc(erpProductionProgramRows.orderNo));
  return { ok: true, rows: programs.map(mapProgram), lines: lines.map(mapLine) };
}

export async function getProductionProgram(id: string): Promise<Result<{ row: ProductionProgramRow; lines: ProductionProgramLineRow[] }>> {
  const programId = String(id ?? '').trim();
  if (!isUuid(programId)) return { ok: false, error: 'id программы должен быть uuid' };
  const [program] = await db
    .select()
    .from(erpProductionPrograms)
    .where(and(eq(erpProductionPrograms.id, programId as any), isNull(erpProductionPrograms.deletedAt)))
    .limit(1);
  if (!program) return { ok: false, error: 'программа не найдена' };
  const lines = await db
    .select()
    .from(erpProductionProgramRows)
    .where(and(eq(erpProductionProgramRows.programId, programId as any), isNull(erpProductionProgramRows.deletedAt)))
    .orderBy(asc(erpProductionProgramRows.orderNo));
  return { ok: true, row: mapProgram(program), lines: lines.map(mapLine) };
}

export type ProductionProgramInput = {
  periodStart: number;
  periodEnd: number;
  /** Снимок имени цеха (у legacy-программ — свободный текст). */
  shop: string;
  /**
   * Цех из справочника `directory_workshops`.
   *
   * Если задан — сервер сам берёт имя цеха из справочника и записывает его
   * снимком в `shop` (сервер — единственный авторитет, AGENTS.md §Ценности 5).
   * Если пусто — остаётся legacy-путь: `shop` приходит текстом.
   */
  workshopId?: string | null | undefined;
  title: string;
  status?: string | undefined;
  signatureSlots?: string | null | undefined;
  /**
   * Ссылка на шаблон подписей, из которого взят состав (промт КАРМАНА #120).
   *
   * null — шаблон не применялся. Ссылка, а не содержимое: по ней видно, что
   * состав пришёл из шаблона, а не правлен руками.
   */
  signatureTemplateId?: string | null | undefined;
};

/** Правка шапки: приходят только изменённые поля. */
export type ProductionProgramUpdateInput = {
  periodStart?: number | undefined;
  periodEnd?: number | undefined;
  shop?: string | undefined;
  workshopId?: string | null | undefined;
  title?: string | undefined;
  status?: string | undefined;
  signatureSlots?: string | null | undefined;
  /** Ссылка на шаблон подписей (см. `ProductionProgramInput`). */
  signatureTemplateId?: string | null | undefined;
  /**
   * Фото и документы программы: что ПРИКРЕПИТЬ.
   *
   * Не «перечень целиком»: клиент знает только свой список, а сервер — полный.
   * Замена целиком затирала бы файл, приложенный на другой машине (реплика
   * отстаёт на минуту). Поэтому присылается дельта, а сервер сливает.
   */
  attachments?: FileRef[] | undefined;
  /** Что СНЯТЬ с программы — по id файла. */
  removeAttachmentIds?: string[] | undefined;
};

/** Текущая шапка программы — то, поверх чего ложится правка. */
export type ProductionProgramCurrentHeader = {
  periodStart: number;
  periodEnd: number;
  shop: string;
  workshopId: string | null;
  title: string;
  status: string;
  signatureSlots: string | null;
  /** Шаблон подписей (необязателен: у программ без шаблона ссылки нет). */
  signatureTemplateId?: string | null;
};

/**
 * Слияние правки шапки с текущей строкой.
 *
 * Правило одно и рабочее:
 *  · поля, которых НЕТ в правке, — сервер не трогает (`undefined`);
 *  · `null` — осознанная очистка поля.
 *
 * Разница эта — главная в жалобе владельца 24.11.2026 («подписи то
 * появляются, то исчезают»): клиент слал в PATCH всю шапку из реплики, а
 * реплика отстаёт на минуту — вместе с названием уезжал `signatureSlots:
 * null`, и сервер честно стирал подписи, которые оператор сохранил.
 *
 * Имя цеха (`shop`) и связь с цехом (`workshopId`) приходят уже разрешёнными:
 * сервер берёт имя из справочника сам (см. `resolveProductionProgramWorkshop`).
 */
export function mergeProductionProgramHeader(
  current: ProductionProgramCurrentHeader,
  patch: ProductionProgramUpdateInput,
  resolved: { shop: string; workshopId: string | null },
): ProductionProgramInput {
  return {
    periodStart: patch.periodStart ?? Number(current.periodStart),
    periodEnd: patch.periodEnd ?? Number(current.periodEnd),
    shop: resolved.shop,
    workshopId: resolved.workshopId,
    title: patch.title ?? String(current.title),
    status: patch.status ?? String(current.status),
    signatureSlots:
      patch.signatureSlots === undefined
        ? current.signatureSlots == null
          ? null
          : String(current.signatureSlots)
        : patch.signatureSlots,
    signatureTemplateId:
      patch.signatureTemplateId === undefined
        ? current.signatureTemplateId == null
          ? null
          : String(current.signatureTemplateId)
        : patch.signatureTemplateId,
  };
}

/**
 * Перечень файлов программы после правки: союз по id минус снятые.
 *
 * Правило слияния — в домене (`shared/src/domain/productionProgramAttachments.ts`),
 * сервер только применяет его к своей колонке.
 */
export function mergeProductionProgramAttachmentsJson(args: {
  /** Текущий перечень программы (JSON-текст колонки). */
  current: string | null;
  /** Что прикрепили (дельта от клиента). */
  added: readonly FileRef[] | undefined;
  /** Что сняли (id файлов). */
  removedIds: readonly string[] | undefined;
}): string | null {
  return serializeProductionProgramAttachments(
    mergeProductionProgramAttachments(
      parseProductionProgramAttachments(args.current),
      args.added,
      args.removedIds,
    ),
  );
}

/** Черновик строки плана — как приходит от редактора (частично заполненная). */
export type ProductionProgramLineDraft = {
  id?: string | null | undefined;
  orderNo?: number | undefined;
  contractId?: string | null | undefined;
  groupLabel?: string | undefined;
  contractKind?: string | null | undefined;
  engineId?: string | null | undefined;
  engineMark?: string | undefined;
  engineNumber?: string | undefined;
  /** Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. */
  nomenclatureId?: string | null | undefined;
  nomenclatureName?: string | undefined;
  /** Карточка изделия — третий вид позиции готовой продукции. */
  productId?: string | null | undefined;
  productName?: string | undefined;
  productNumber?: string | undefined;
  state?: string | null | undefined;
  shippingPlanAt?: number | null | undefined;
  factors?: string | undefined;
  note?: string | undefined;
};

/**
 * Постоянный id строки плана.
 *
 * Клиент присылает id строки, которую создал сам (uuid). Пока id не держался,
 * каждое сохранение пересоздавало строку: сервер заводил новый uuid, старую снимал
 * мягко, а журнал увозил пару «удалить + вставить». Клиент применял её по очереди —
 * между удалением и вставкой двигатель ПРОПАДАЛ из плана и через миг возвращался
 * («неправильно сохраняется», владелец 10.11.2026).
 *
 * Чужой id (занятый другой программой) не берём: строка не должна переезжать
 * из плана в план.
 */
export function resolveProductionProgramRowId(args: {
  /** Id, который прислал клиент. */
  requestedId: string | null | undefined;
  /** Id, уже занятые другой программой. */
  foreignIds: ReadonlySet<string>;
  /** Новый id, когда клиентский не годится. */
  fallbackId: () => string;
}): string {
  const requested = String(args.requestedId ?? '').trim();
  if (isUuid(requested) && !args.foreignIds.has(requested)) return requested;
  return args.fallbackId();
}

/** Проверенная строка плана — все поля заполнены. */
export type ProductionProgramLineInput = {
  id: string | null;
  orderNo: number;
  contractId: string | null;
  groupLabel: string;
  contractKind: string | null;
  engineId: string | null;
  engineMark: string;
  engineNumber: string;
  /** Позиция номенклатуры (деталь) — null у строки-двигателя. */
  nomenclatureId: string | null;
  nomenclatureName: string;
  productId: string | null;
  productName: string;
  productNumber: string;
  state: string | null;
  shippingPlanAt: number | null;
  factors: string;
  note: string;
};

/**
 * Цех программы из справочника `directory_workshops`.
 *
 * Возвращает пару «id + имя»: id — связь (по ней ищут, фильтруют и считают
 * статистику по цехам), имя — снимок для печати и выгрузки.
 *
 * Пустой id — legacy-путь: цех остаётся текстом (программа заведена до появления
 * связи, или цех в справочнике не нашёлся и ждёт решения владельца).
 */
export async function resolveProductionProgramWorkshop(
  workshopId: string | null | undefined,
): Promise<Result<{ id: string | null; name: string | null }>> {
  const id = String(workshopId ?? '').trim();
  if (!id) return { ok: true, id: null, name: null };
  if (!isUuid(id)) return { ok: false, error: 'цех должен быть uuid' };
  const [workshop] = await db
    .select({ id: directoryWorkshops.id, name: directoryWorkshops.name })
    .from(directoryWorkshops)
    .where(eq(directoryWorkshops.id, id as any))
    .limit(1);
  // Цех, который отключили (soft-delete), остаётся в справочнике — и программа,
  // что на него ссылается, обязана сохраняться. Поэтому ищем по факту строки,
  // а не по «живой».
  if (!workshop) return { ok: false, error: 'цех не найден в справочнике' };
  return { ok: true, id: String(workshop.id), name: String(workshop.name) };
}

function validateProgramInput(args: ProductionProgramInput): Result<ValidatedProgram> {
  const periodStart = Number(args.periodStart);
  const periodEnd = Number(args.periodEnd);
  if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd)) return { ok: false, error: 'период плана должен быть числами (мс)' };
  if (periodEnd < periodStart) return { ok: false, error: 'конец периода раньше начала' };
  const shop = String(args.shop ?? '').trim();
  if (!shop) return { ok: false, error: 'цех обязателен' };
  const workshopId = args.workshopId == null || String(args.workshopId).trim() === '' ? null : String(args.workshopId).trim();
  const title = String(args.title ?? '').trim();
  if (!title) return { ok: false, error: 'название обязательно' };
  const status = String(args.status ?? 'draft').trim() || 'draft';
  if (status !== 'draft' && status !== 'approved') return { ok: false, error: 'статус плана: draft или approved' };
  const signatureTemplateIdRaw = args.signatureTemplateId == null ? '' : String(args.signatureTemplateId).trim();
  const signatureTemplateId = signatureTemplateIdRaw === '' ? null : signatureTemplateIdRaw;
  if (signatureTemplateId !== null && !isUuid(signatureTemplateId)) {
    return { ok: false, error: 'ссылка на шаблон подписей должна быть uuid' };
  }
  const signatureSlots = args.signatureSlots == null ? null : String(args.signatureSlots);
  if (signatureSlots !== null && signatureSlots.trim()) {
    try {
      const parsed = JSON.parse(signatureSlots);
      if (!Array.isArray(parsed)) return { ok: false, error: 'подписи должны быть списком' };
      // Состав слотов проверяем: сервер — точка правды, а печать берёт слоты
      // как есть. Слот не-объект или с нестроковой должностью — это мусор,
      // который иначе тихо уехал бы в печать.
      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return { ok: false, error: 'подпись должна быть объектом (должность, сотрудник, ФИО)' };
        }
        const rec = item as Record<string, unknown>;
        if (rec.caption !== undefined && typeof rec.caption !== 'string') {
          return { ok: false, error: 'должность в подписи должна быть строкой' };
        }
        if (rec.fullName !== undefined && typeof rec.fullName !== 'string') {
          return { ok: false, error: 'ФИО в подписи должно быть строкой' };
        }
        if (rec.employeeId !== undefined && rec.employeeId !== null && typeof rec.employeeId !== 'string') {
          return { ok: false, error: 'сотрудник в подписи — это id или пустое значение' };
        }
        // Пометка «должность вписана руками»: true/false, иначе — мусор.
        if (rec.captionManual !== undefined && typeof rec.captionManual !== 'boolean') {
          return { ok: false, error: 'пометка «должность вручную» в подписи должна быть true или false' };
        }
      }
    } catch {
      return { ok: false, error: 'подписи должны быть JSON-массивом' };
    }
  }
  return { ok: true, periodStart, periodEnd, shop, workshopId, title, status, signatureSlots, signatureTemplateId };
}

export async function createProductionProgram(args: ProductionProgramInput): Promise<Result<{ id: string }>> {
  // Цех — из справочника: сервер сам берёт имя и кладёт его снимком в `shop`.
  const workshop = await resolveProductionProgramWorkshop(args.workshopId);
  if (!workshop.ok) return workshop;
  const checked = validateProgramInput({
    ...args,
    shop: workshop.name ?? args.shop,
    workshopId: workshop.id,
  });
  if (!checked.ok) return checked;
  // Шаблон подписей по умолчанию (промт КАРМАНА #120): новая программа приходит
  // УЖЕ с доработанным набором подписей — «каждый раз не редактировать печатные
  // формы с подписями».
  //
  // Подставляем ТОЛЬКО когда клиент не прислал состав: `signatureSlots = null`
  // означает «оператор блок не трогал», и это единственный случай, где дефолт
  // уместен. Программа с ручными правками дефолтом не перетирается (критерий
  // приёмки №4): подстановка живёт только на создании.
  const template = await resolveDefaultProductionProgramSignatureTemplate();
  const templateSlots = template ? productionProgramSignatureTemplateSlots(template) : [];
  const signatureSlots =
    checked.signatureSlots === null && template && templateSlots.length > 0
      ? serializePrintSignatureSlots(templateSlots)
      : checked.signatureSlots;
  const signatureTemplateId =
    checked.signatureSlots === null && signatureSlots !== null && template ? template.id : checked.signatureTemplateId;
  const now = Date.now();
  const id = randomUUID();
  await db.insert(erpProductionPrograms).values({
    id: id as any,
    periodStart: checked.periodStart,
    periodEnd: checked.periodEnd,
    shop: checked.shop,
    workshopId: checked.workshopId as any,
    title: checked.title,
    status: checked.status,
    signatureSlots,
    signatureTemplateId: signatureTemplateId as any,
    createdAt: now,
    updatedAt: now,
    syncStatus: 'pending',
  });
  return { ok: true, id };
}

export async function updateProductionProgram(
  id: string,
  args: ProductionProgramUpdateInput,
): Promise<Result<{ id: string }>> {
  const programId = String(id ?? '').trim();
  if (!isUuid(programId)) return { ok: false, error: 'id программы должен быть uuid' };
  const [current] = await db
    .select()
    .from(erpProductionPrograms)
    .where(and(eq(erpProductionPrograms.id, programId as any), isNull(erpProductionPrograms.deletedAt)))
    .limit(1);
  if (!current) return { ok: false, error: 'программа не найдена' };
  // Цех приходит от клиента как id справочника; имя — из справочника, не от клиента.
  const workshop = await resolveProductionProgramWorkshop(
    args.workshopId === undefined ? current.workshopId : args.workshopId,
  );
  if (!workshop.ok) return workshop;
  const merged = mergeProductionProgramHeader(
    {
      periodStart: Number(current.periodStart),
      periodEnd: Number(current.periodEnd),
      shop: String(current.shop),
      workshopId: current.workshopId == null ? null : String(current.workshopId),
      title: String(current.title),
      status: String(current.status),
      signatureSlots: current.signatureSlots == null ? null : String(current.signatureSlots),
      signatureTemplateId: current.signatureTemplateId == null ? null : String(current.signatureTemplateId),
    },
    args,
    { shop: workshop.name ?? args.shop ?? String(current.shop), workshopId: workshop.id },
  );
  const checked = validateProgramInput(merged);
  if (!checked.ok) return checked;
  // Файлы программы — дельта, а не замена списка: чужой файл (приложенный на
  // другой машине) затираться не должен.
  const attachments = mergeProductionProgramAttachmentsJson({
    current: current.attachments == null ? null : String(current.attachments),
    added: args.attachments,
    removedIds: args.removeAttachmentIds,
  });
  await db
    .update(erpProductionPrograms)
    .set({
      periodStart: checked.periodStart,
      periodEnd: checked.periodEnd,
      shop: checked.shop,
      workshopId: checked.workshopId as any,
      title: checked.title,
      status: checked.status,
      signatureSlots: checked.signatureSlots,
      signatureTemplateId: checked.signatureTemplateId as any,
      attachments,
      updatedAt: Date.now(),
      syncStatus: 'pending',
    })
    .where(eq(erpProductionPrograms.id, programId as any));
  return { ok: true, id: programId };
}

/**
 * Снятие плана: шапка и строки уходят мягко (клиент увидит удаление через зеркало).
 *
 * Повторное удаление — НЕ ошибка: клиент, снявший программу, ждёт подтверждения
 * синком и до прихода pull'а видит её в списке. Второй клик по «Удалить» раньше
 * отвечал «программа не найдена» (владелец 10.11.2026) — теперь это успех.
 */
export async function deleteProductionProgram(id: string): Promise<Result<{ id: string }>> {
  const programId = String(id ?? '').trim();
  if (!isUuid(programId)) return { ok: false, error: 'id программы должен быть uuid' };
  const [current] = await db
    .select({ id: erpProductionPrograms.id, deletedAt: erpProductionPrograms.deletedAt })
    .from(erpProductionPrograms)
    .where(eq(erpProductionPrograms.id, programId as any))
    .limit(1);
  if (!current) return { ok: false, error: 'программа не найдена' };
  if (current.deletedAt != null) return { ok: true, id: programId };
  const now = Date.now();
  await db
    .update(erpProductionPrograms)
    .set({ deletedAt: now, updatedAt: now, syncStatus: 'pending' })
    .where(eq(erpProductionPrograms.id, programId as any));
  await db
    .update(erpProductionProgramRows)
    .set({ deletedAt: now, updatedAt: now, syncStatus: 'pending' })
    .where(and(eq(erpProductionProgramRows.programId, programId as any), isNull(erpProductionProgramRows.deletedAt)));
  return { ok: true, id: programId };
}

export function validateLine(input: ProductionProgramLineDraft, index: number): Result<ProductionProgramLineInput> {
  const orderNo = Number(input.orderNo);
  if (!Number.isFinite(orderNo) || orderNo <= 0) return { ok: false, error: `строка ${index + 1}: № п/п должен быть положительным числом` };
  const groupLabel = String(input.groupLabel ?? '').trim();
  if (!groupLabel) return { ok: false, error: `строка ${index + 1}: шапка группы (организация и договор) обязательна — без договора строка в плане не стоит` };
  // Технический идентификатор в подписи группы — это ровно тот «номер вместо
  // наименования», из-за которого печатная форма плана выглядит служебной.
  if (looksLikeIdentifier(groupLabel)) {
    return { ok: false, error: `строка ${index + 1}: в шапке группы технический идентификатор — укажите наименование и номер договора` };
  }
  const contractId = input.contractId == null || String(input.contractId).trim() === '' ? null : String(input.contractId).trim();
  if (contractId !== null && !isUuid(contractId)) return { ok: false, error: `строка ${index + 1}: договор должен быть uuid` };
  const engineId = input.engineId == null || String(input.engineId).trim() === '' ? null : String(input.engineId).trim();
  if (engineId !== null && !isUuid(engineId)) return { ok: false, error: `строка ${index + 1}: двигатель должен быть uuid` };
  // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. Строка-деталь:
  // `engine_id` пуст, наименование детали — в `nomenclature_name`.
  const nomenclatureId =
    input.nomenclatureId == null || String(input.nomenclatureId).trim() === '' ? null : String(input.nomenclatureId).trim();
  if (nomenclatureId !== null && !isUuid(nomenclatureId)) {
    return { ok: false, error: `строка ${index + 1}: позиция номенклатуры должна быть uuid` };
  }
  const nomenclatureName = String(input.nomenclatureName ?? '').trim();
  if (nomenclatureId !== null && !nomenclatureName) {
    return { ok: false, error: `строка ${index + 1}: у детали должно быть наименование` };
  }
  const productId = input.productId == null || String(input.productId).trim() === '' ? null : String(input.productId).trim();
  if (productId !== null && !isUuid(productId)) {
    return { ok: false, error: `строка ${index + 1}: изделие должно быть uuid` };
  }
  const productName = String(input.productName ?? '').trim();
  if (productId !== null && !productName) {
    return { ok: false, error: `строка ${index + 1}: у изделия должно быть наименование` };
  }
  const contractKind = input.contractKind == null || String(input.contractKind).trim() === '' ? null : String(input.contractKind).trim();
  if (contractKind !== null && contractKind !== 'military' && contractKind !== 'civil') {
    return { ok: false, error: `строка ${index + 1}: вид договора — military или civil` };
  }
  const stateRaw = input.state == null || String(input.state).trim() === '' ? null : String(input.state).trim();
  if (stateRaw !== null && parseProductionProgramState(stateRaw) === null) {
    return { ok: false, error: `строка ${index + 1}: состояние — restoration, repairable или capital_repair` };
  }
  const shippingPlanAt = input.shippingPlanAt == null ? null : Number(input.shippingPlanAt);
  if (shippingPlanAt !== null && !Number.isFinite(shippingPlanAt)) {
    return { ok: false, error: `строка ${index + 1}: плановая отгрузка должна быть числом (мс)` };
  }
  return {
    ok: true,
    id: input.id == null || String(input.id).trim() === '' ? null : String(input.id).trim(),
    orderNo,
    contractId,
    groupLabel,
    contractKind,
    engineId,
    engineMark: String(input.engineMark ?? ''),
    engineNumber: String(input.engineNumber ?? ''),
    nomenclatureId,
    nomenclatureName,
    productId,
    productName,
    productNumber: String(input.productNumber ?? '').trim(),
    state: stateRaw,
    shippingPlanAt,
    factors: String(input.factors ?? ''),
    note: String(input.note ?? ''),
  };
}

/**
 * Что делать со строкой плана, id которой уже занят в таблице.
 *
 * Случай «id занят» — не редкость: строку могли снять из плана раньше (мягко
 * удалить), а клиентская реплика отстала и присылает тот же id снова. Слепой
 * INSERT в этом месте ронял всю запись на сервере (PK 23505) — инцидент
 * 20.11.2026: у оператора план переставал сохраняться, а её очередь синка
 * висела с тех пор. Поэтому id, занятый строкой (в том числе мягко удалённой),
 * ведёт себя как обновление, а мягко удалённая строка — восстанавливается.
 *
 * Отдельная функция, а не размазанная по транзакции проверка: правило обязано
 * быть проверяемым без базы (тест в `tests/productionProgramService.test.ts`).
 */
export type ProductionProgramRowWritePlan =
  | { mode: 'insert' }
  | { mode: 'update'; restore: boolean };

export function planProductionProgramRowWrite(args: {
  /** Есть ли в таблице строка с таким id (включая мягко удалённые). */
  idTaken: boolean;
  /** Мягко удалена ли строка с таким id. */
  softDeleted: boolean;
}): ProductionProgramRowWritePlan {
  if (!args.idTaken) return { mode: 'insert' };
  return { mode: 'update', restore: args.softDeleted };
}

/**
 * Полная замена строк плана: план — один документ, редактор отправляет его целиком.
 *
 * Строки с известным id обновляются на месте (id стабилен — реплика клиента не
 * плодит мусор), новые вставляются, пропавшие снимаются мягко. Порядок № п/п
 * перенумеровывается по позиции в массиве.
 *
 * Порядок операций внутри транзакции:
 *  1. снять мягко пропавшие строки — иначе новая строка, занимающая их номер
 *     п/п, упрётся в частичный уникальный индекс
 *     (`erp_production_program_rows_order_uq … WHERE deleted_at IS NULL`);
 *  2. «припарковать» номера п/п строк, у которых номер меняется (перестановка),
 *     — во временные отрицательные, иначе две строки на секунду делят один номер;
 *  3. вставить/обновить строки с их постоянными id.
 */
export async function replaceProductionProgramRows(
  programId: string,
  inputs: ProductionProgramLineDraft[],
): Promise<Result<{ count: number }>> {
  const pid = String(programId ?? '').trim();
  if (!isUuid(pid)) return { ok: false, error: 'id программы должен быть uuid' };
  const [program] = await db
    .select({ id: erpProductionPrograms.id })
    .from(erpProductionPrograms)
    .where(and(eq(erpProductionPrograms.id, pid as any), isNull(erpProductionPrograms.deletedAt)))
    .limit(1);
  if (!program) return { ok: false, error: 'программа не найдена' };

  const checked: ProductionProgramLineInput[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const row = validateLine(inputs[i] ?? {}, i);
    if (!row.ok) return row;
    checked.push(row);
  }

  await db.transaction(async (tx) => {
    // ВСЕ строки программы, включая мягко удалённые: клиентская реплика отстаёт,
    // и та же строка может прийти снова с тем же id. Раньше мягко удалённые в
    // выборку не попадали — и дверь делала слепой INSERT, который ронял запись
    // на PK (23505, инцидент 20.11.2026).
    const allRows = await tx
      .select()
      .from(erpProductionProgramRows)
      .where(eq(erpProductionProgramRows.programId, pid as any));
    const existing = allRows.filter((r) => r.deletedAt == null);
    const existingById = new Map(allRows.map((r) => [String(r.id), r]));

    // Id, занятые другой программой: такой клиентский id не берём.
    const requestedIds = checked.map((r) => (r.id ? String(r.id) : '')).filter((id) => isUuid(id));
    const foreignIds = new Set<string>();
    if (requestedIds.length > 0) {
      const taken = await tx
        .select({ id: erpProductionProgramRows.id, programId: erpProductionProgramRows.programId })
        .from(erpProductionProgramRows)
        .where(inArray(erpProductionProgramRows.id, requestedIds as any));
      for (const row of taken) {
        if (String(row.programId) !== pid) foreignIds.add(String(row.id));
      }
    }

    const now = Date.now();
    const keptIds = new Set<string>();
    const plan: Array<{ id: string; orderNo: number; row: ProductionProgramLineInput }> = [];
    for (let i = 0; i < checked.length; i++) {
      const row = checked[i]!;
      const id = resolveProductionProgramRowId({ requestedId: row.id, foreignIds, fallbackId: () => randomUUID() });
      keptIds.add(id);
      plan.push({ id, orderNo: i + 1, row });
    }

    // 1. Пропавшие строки снимаем мягко ДО вставки новых.
    for (const row of existing) {
      const id = String(row.id);
      if (keptIds.has(id)) continue;
      await tx
        .update(erpProductionProgramRows)
        .set({ deletedAt: now, updatedAt: now, syncStatus: 'pending' })
        .where(eq(erpProductionProgramRows.id, id as any));
    }

    // 2. Номера п/п меняются перестановкой строк: сначала «паркуем» их во временные
    //    отрицательные (уникальный индекс не мешает), потом ставим окончательные.
    for (const item of plan) {
      const current = existingById.get(item.id);
      if (!current) continue;
      if (Number(current.orderNo) === item.orderNo) continue;
      await tx
        .update(erpProductionProgramRows)
        .set({ orderNo: -item.orderNo, updatedAt: now })
        .where(and(eq(erpProductionProgramRows.id, item.id as any), isNull(erpProductionProgramRows.deletedAt)));
    }

    // 3. Вставка и обновление строк с их постоянными id.
    //
    // Правило — через planProductionProgramRowWrite: id, занятый строкой
    // (в том числе мягко удалённой), ведёт себя как обновление, а мягко
    // удалённая строка восстанавливается. Слепой INSERT здесь ронял всю
    // запись на PK (23505) — инцидент 20.11.2026 (оператор: план перестал
    // сохраняться, очередь синка висела).
    for (const item of plan) {
      const row = item.row;
      const values = {
        programId: pid,
        orderNo: item.orderNo,
        contractId: row.contractId,
        groupLabel: row.groupLabel,
        contractKind: row.contractKind,
        engineId: row.engineId,
        engineMark: row.engineMark,
        engineNumber: row.engineNumber,
        // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13.
        nomenclatureId: row.nomenclatureId,
        nomenclatureName: row.nomenclatureName,
        productId: row.productId,
        productName: row.productName,
        productNumber: row.productNumber,
        state: row.state,
        shippingPlanAt: row.shippingPlanAt,
        factors: row.factors,
        note: row.note,
        // `operatorNote` здесь НЕ пишется — намеренно. Отметка оператора живёт
        // своей дверью (setProductionProgramRowOperatorNote): замена набора —
        // полная, и она приходит из клиента, чья реплика отстаёт на минуту.
        // Если бы отметка ехала в наборе, правка соседнего оператора затирала
        // бы чужую отметку (тот же класс, что «строка плана пропадает»).
        updatedAt: now,
        syncStatus: 'pending',
      };
      const current = existingById.get(item.id);
      const write = planProductionProgramRowWrite({
        idTaken: current != null,
        softDeleted: current != null && current.deletedAt != null,
      });
      if (write.mode === 'update') {
        // Восстановление снимает `deleted_at`: клиент прислал строку снова —
        // значит, по его набору она в плане нужна (набор полный, он и есть
        // истина плана). Идентичность строки при этом не меняется — журнал
        // несёт обновление, а не пару «удалить + вставить» (из-за которой
        // двигатель пропадал из плана, владелец 10.11.2026).
        await tx
          .update(erpProductionProgramRows)
          .set({ ...values, ...(write.restore ? { deletedAt: null } : {}) })
          .where(eq(erpProductionProgramRows.id, item.id as any));
      } else {
        await tx.insert(erpProductionProgramRows).values({ id: item.id as any, createdAt: now, ...values });
      }
    }

    await tx
      .update(erpProductionPrograms)
      .set({ updatedAt: now, syncStatus: 'pending' })
      .where(eq(erpProductionPrograms.id, pid as any));
  });

  return { ok: true, count: checked.length };
}

/**
 * Перенести строки плана на следующую половину месяца.
 *
 * Первая половина → вторая того же месяца; вторая → первая следующего
 * (границы — домен `productionProgramNextHalfPeriod`). Программа следующей
 * половины того же цеха находится по периоду и цеху; если её нет — создаётся.
 * Перенесённая строка получает новую идентичность в целевой программе и
 * пометку `carriedFrom` с подписью исходного периода; исходная строка мягко
 * снимается. Всё — одной транзакцией.
 */
export async function moveProductionProgramRowsToNextPeriod(
  programId: string,
  rowIds: string[],
): Promise<Result<{ targetProgramId: string; moved: number; targetCreated: boolean }>> {
  const pid = String(programId ?? '').trim();
  if (!isUuid(pid)) return { ok: false, error: 'id программы должен быть uuid' };
  const ids = [...new Set((rowIds ?? []).map((id) => String(id ?? '').trim()).filter((id) => isUuid(id)))];
  if (ids.length === 0) return { ok: false, error: 'не выбрано ни одной строки' };

  const [source] = await db
    .select()
    .from(erpProductionPrograms)
    .where(and(eq(erpProductionPrograms.id, pid as any), isNull(erpProductionPrograms.deletedAt)))
    .limit(1);
  if (!source) return { ok: false, error: 'программа не найдена' };

  const rows = await db
    .select()
    .from(erpProductionProgramRows)
    .where(
      and(
        eq(erpProductionProgramRows.programId, pid as any),
        inArray(erpProductionProgramRows.id, ids as any),
        isNull(erpProductionProgramRows.deletedAt),
      ),
    );
  if (rows.length === 0) return { ok: false, error: 'выбранные строки не найдены в программе' };

  const next = productionProgramNextHalfPeriod(Number(source.periodStart));
  const sourceLabel = formatProductionProgramPeriod({
    start: Number(source.periodStart),
    end: Number(source.periodEnd),
  });
  const sourceWorkshopId = source.workshopId == null ? null : String(source.workshopId);
  const candidates = await db
    .select()
    .from(erpProductionPrograms)
    .where(
      and(
        isNull(erpProductionPrograms.deletedAt),
        eq(erpProductionPrograms.periodStart, next.start),
        eq(erpProductionPrograms.periodEnd, next.end),
      ),
    );
  const target = candidates.find((candidate) => {
    if (sourceWorkshopId) return candidate.workshopId != null && String(candidate.workshopId) === sourceWorkshopId;
    return String(candidate.shop) === String(source.shop);
  });

  const now = Date.now();
  const targetId = target ? String(target.id) : randomUUID();
  const targetCreated = !target;
  const movedIds = rows.map((row) => String(row.id));

  await db.transaction(async (tx) => {
    if (!target) {
      await tx.insert(erpProductionPrograms).values({
        id: targetId as any,
        periodStart: next.start,
        periodEnd: next.end,
        shop: String(source.shop),
        workshopId: source.workshopId,
        title: productionProgramTitle({ shop: String(source.shop) }),
        status: 'draft',
        signatureSlots: null,
        signatureTemplateId: source.signatureTemplateId ?? null,
        attachments: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'pending',
        lastServerSeq: null,
      });
    }

    const existingTargetRows = await tx
      .select({ orderNo: erpProductionProgramRows.orderNo })
      .from(erpProductionProgramRows)
      .where(
        and(eq(erpProductionProgramRows.programId, targetId as any), isNull(erpProductionProgramRows.deletedAt)),
      );
    let orderNo = existingTargetRows.reduce((max, row) => Math.max(max, Number(row.orderNo) || 0), 0);

    for (const row of rows) {
      orderNo += 1;
      await tx.insert(erpProductionProgramRows).values({
        id: randomUUID() as any,
        programId: targetId as any,
        orderNo,
        contractId: row.contractId,
        groupLabel: row.groupLabel,
        contractKind: row.contractKind,
        engineId: row.engineId,
        engineMark: row.engineMark,
        engineNumber: row.engineNumber,
        nomenclatureId: row.nomenclatureId,
        nomenclatureName: row.nomenclatureName,
        productId: row.productId,
        productName: row.productName,
        productNumber: row.productNumber,
        state: row.state,
        shippingPlanAt: row.shippingPlanAt,
        factors: row.factors,
        note: row.note,
        operatorNote: row.operatorNote,
        carriedFrom: sourceLabel,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'pending',
        lastServerSeq: null,
      });
    }

    await tx
      .update(erpProductionProgramRows)
      .set({ deletedAt: now, updatedAt: now, syncStatus: 'pending' })
      .where(inArray(erpProductionProgramRows.id, movedIds as any));
    await tx
      .update(erpProductionPrograms)
      .set({ updatedAt: now, syncStatus: 'pending' })
      .where(eq(erpProductionPrograms.id, pid as any));
    await tx
      .update(erpProductionPrograms)
      .set({ updatedAt: now, syncStatus: 'pending' })
      .where(eq(erpProductionPrograms.id, targetId as any));
  });

  return { ok: true, targetProgramId: targetId, moved: rows.length, targetCreated };
}
/**
 * Ручная отметка оператора на строке плана (промты КАРМАНА #48/#49, шаг 5
 * плана владельца #49 от 19.11.2026).
 *
 * СВОЯ дверь, а не поле в замене набора строк: замена набора — полная, и она
 * приходит из клиента, чья реплика отстаёт на минуту. Если бы отметка ехала в
 * наборе, правка одного оператора затирала бы отметку, поставленную другим
 * («особое внимание» — это как раз обмен данными между операторами).
 *
 * Отметка не влияет на порядок строк и не трогает остальные поля строки.
 * Пустое значение — снять отметку.
 */
export async function setProductionProgramRowOperatorNote(
  programId: string,
  rowId: string,
  mark: string | null | undefined,
): Promise<Result<{ id: string; operatorNote: string | null }>> {
  const pid = String(programId ?? '').trim();
  const rid = String(rowId ?? '').trim();
  if (!isUuid(pid)) return { ok: false, error: 'id программы должен быть uuid' };
  if (!isUuid(rid)) return { ok: false, error: 'id строки должен быть uuid' };
  const raw = mark == null ? '' : String(mark).trim();
  const parsed = raw ? parseProductionProgramOperatorMark(raw) : null;
  if (raw && !parsed) {
    return { ok: false, error: `отметка оператора неизвестна: ${raw}` };
  }
  const now = Date.now();
  const updated = await db
    .update(erpProductionProgramRows)
    .set({ operatorNote: parsed, updatedAt: now, syncStatus: 'pending' })
    .where(
      and(
        eq(erpProductionProgramRows.id, rid as any),
        eq(erpProductionProgramRows.programId, pid as any),
        isNull(erpProductionProgramRows.deletedAt),
      ),
    )
    .returning({ id: erpProductionProgramRows.id });
  if (updated.length === 0) return { ok: false, error: 'строка плана не найдена' };
  return { ok: true, id: rid, operatorNote: parsed };
}

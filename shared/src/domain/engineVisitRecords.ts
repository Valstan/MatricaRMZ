/**
 * Реестр заездов двигателя — этап A плана engine-visits-and-part-instances-2026-12.
 *
 * Один заезд — одна учётная единица и одна карточка в списке. До этапа A единицей
 * была карточка двигателя: основной цикл — её даты, рекламации — строки очереди.
 * Теперь у каждого заезда свой идентификатор (`erp_engine_visits`), общий конверт
 * (вид, номер по порядку, даты, договор/контрагент, накладные, номер и марка), а
 * доменные подробности (дефект рекламации) остаются в своей таблице по тому же id.
 *
 * Виды заезда (решение владельца 22.12.2026): обычный (main), повторный (repeat),
 * по рекламации (reclamation). Источник строки (`source`) говорит, какая дверь её
 * ведёт: карточка двигателя или очередь рекламаций — до переезда остальных данных.
 *
 * Правила здесь — одни для интерфейса, серверной проекции и отчётов: если вид
 * заезда разойдётся в двух местах, список заездов и карточка разъедутся.
 */

import { timestampMsLoose } from './dateTime.js';

/** Вид заезда: обычный, повторный или по рекламации. */
export const ENGINE_VISIT_KINDS = ['main', 'repeat', 'reclamation'] as const;
export type EngineVisitKind = (typeof ENGINE_VISIT_KINDS)[number];

/** Откуда строка реестра заездов: карточка двигателя или очередь рекламаций. */
export const ENGINE_VISIT_SOURCES = ['engine_card', 'reclamation'] as const;
export type EngineVisitSource = (typeof ENGINE_VISIT_SOURCES)[number];

/** Подписи вида заезда для оператора. */
export const ENGINE_VISIT_KIND_LABELS: Record<EngineVisitKind, string> = {
  main: 'Обычный заезд',
  repeat: 'Повторный заезд',
  reclamation: 'Заезд по рекламации',
};

export function engineVisitKindLabel(kind: string | null | undefined): string {
  return ENGINE_VISIT_KIND_LABELS[String(kind ?? '') as EngineVisitKind] ?? String(kind ?? '');
}

export function isEngineVisitKind(value: unknown): value is EngineVisitKind {
  return typeof value === 'string' && (ENGINE_VISIT_KINDS as readonly string[]).includes(value);
}

/** Вид заезда-строки карточки двигателя: повторный — по её флагу, иначе обычный. */
export function engineVisitKindForCard(isRepeatArrival: boolean | null | undefined): EngineVisitKind {
  return isRepeatArrival === true ? 'repeat' : 'main';
}

/** Заезд в том виде, в каком его видит интерфейс списка и серверная проекция. */
export type EngineVisitRecord = {
  id: string;
  /** Двигатель-владелец (карточка двигателя), для рекламации — её двигатель. */
  engineId: string;
  kind: EngineVisitKind;
  /** Порядковый номер заезда в пределах двигателя: 1 — основной/повторный, 2+ — рекламации. */
  seq: number;
  /** Номер двигателя на момент чтения (снимок из карточки двигателя). */
  engineNumber: string | null;
  /** Марка двигателя на момент чтения. */
  engineBrand: string | null;
  arrivalDate: number | null;
  shippingDate: number | null;
  contractId: string | null;
  customerId: string | null;
  arrivalInvoice: string | null;
  shipmentInvoice: string | null;
  /** Какая дверь ведёт строку (до переезда в неё подробностей заезда). */
  source: EngineVisitSource;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

/**
 * Порядок заездов одного двигателя: по номеру (`seq`), затем по дате прихода.
 * Пустая дата уходит в конец — заезд ещё не начался.
 */
export function sortEngineVisitRecords<T extends Pick<EngineVisitRecord, 'seq' | 'arrivalDate' | 'id'>>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    const seqDiff = Number(a.seq ?? 0) - Number(b.seq ?? 0);
    if (seqDiff !== 0) return seqDiff;
    const da = timestampMsLoose(a.arrivalDate);
    const db = timestampMsLoose(b.arrivalDate);
    if (da == null && db == null) return String(a.id).localeCompare(String(b.id));
    if (da == null) return 1;
    if (db == null) return -1;
    return da - db || String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Заезды по двигателям: одна карта `engineId → заезды по порядку`, без удалённых.
 * Один заезд принадлежит ровно одному двигателю — иначе список показал бы его дважды.
 */
export function groupEngineVisitRecords<T extends EngineVisitRecord>(
  rows: readonly T[],
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows ?? []) {
    if (!row || row.deletedAt != null) continue;
    const engineId = String(row.engineId ?? '').trim();
    if (!engineId) continue;
    const bucket = grouped.get(engineId);
    if (bucket) bucket.push(row);
    else grouped.set(engineId, [row]);
  }
  for (const [engineId, bucket] of grouped) grouped.set(engineId, sortEngineVisitRecords(bucket));
  return grouped;
}

/**
 * Раздаёт строки истории ремонта по заездам реестра: событие относится к тому заезду,
 * который к этому моменту шёл — к последнему начавшемуся (по дате прихода).
 *
 * Событие раньше первого прихода падает в первый заезд (как в `splitEngineHistoryByVisits`);
 * удалённые записи и записи без даты прихода якорем не служат. Заезды — одного двигателя.
 */
export function splitEngineHistoryByVisitRecords<T extends { at: number }>(
  records: readonly EngineVisitRecord[],
  items: readonly T[],
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const anchored = sortEngineVisitRecords(records ?? []).filter(
    (v) => v.deletedAt == null && timestampMsLoose(v.arrivalDate) != null,
  );
  for (const v of anchored) out.set(v.id, []);
  if (anchored.length === 0) return out;
  for (const item of items ?? []) {
    const at = Number(item?.at ?? 0);
    let target: EngineVisitRecord | null = null;
    for (const v of anchored) {
      const from = timestampMsLoose(v.arrivalDate);
      if (from != null && at >= from) target = v;
    }
    if (!target) target = anchored[0] ?? null;
    if (!target) continue;
    out.get(target.id)?.push(item);
  }
  return out;
}

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  PRODUCT_CARD_NAME_REQUIRED_MESSAGE,
  engineInternalNumberDuplicateMessage,
  engineInternalNumberKey,
  engineKindRequirement,
  normalizeLookupCompact,
  productCardNameMissing,
  productCardTypeOf,
  productNameAfterBrandChange,
} from '@matricarmz/shared';

import {
  engineEntityExists,
  engineHasDuplicateBypassFlag,
  ensureEngineRow,
  findEngineDuplicateByNumber,
  findEngineInternalNumberDuplicate,
  getContractKindById,
  getEngineAttrDefs,
} from './engineService.js';
import {
  isKnownEngineCardCode,
  readEngineCardEavBase,
  readEngineCardStrict,
  saveEngineCardStrict,
  strictRowToSnake,
} from './engineCardsReplica.js';
import { syncCardDateStageRow } from './repairStageService.js';

/**
 * Единственная дверь записи карточки двигателя (E3b + пакетный приём списком).
 *
 * Гейты дублей и авто-этапы живут здесь, а не в IPC-обработчике: у карточки с
 * 10.2026 появился второй вход — «Принять двигатели списком» заводит карточки
 * пачкой. Пока логика лежала в `engines:card:save`, второй вход либо копировал
 * бы гейты (и однажды разошёлся бы с ними), либо обходил их вовсе — класс
 * brain G363 (право/гейт держат в одном экране, а не по всему периметру).
 */
export type EngineCardWriteDeps = {
  db: BetterSQLite3Database;
  actor: string;
  /** `work_sheets.edit` ИЛИ `operations.edit` — сверяет вызывающий (у него права под рукой). */
  canWriteStageRow: boolean;
};

/**
 * Что ещё сказал вызывающий про запись (помимо полей карточки).
 *
 * `otherVisitOf` — карточка ДРУГОГО заезда того же номера (двигатель вернулся
 * на завод: у номера есть карточка текущего заезда, а заводится карточка
 * прошлого). Такой случай гейт дублей по номеру пропускает — но только если
 * подтверждено, что указанная карточка жива, имеет тот же канон-номер и её
 * дата приезда отличается от даты приезда новой карточки. Иначе гейт закрыт,
 * как и раньше: дубль номера по-прежнему не заводится молча.
 */
export type EngineCardWriteOptions = {
  otherVisitOf?: string;
};

/**
 * Значения карточки — строгая реплика поверх EAV-подложки.
 *
 * Легаси-карточка (заведённая до появления реплики) лежит только в EAV, а
 * свежая — в реплике; обе должны быть видны гейту заездов.
 */
async function readEngineCardValues(
  db: BetterSQLite3Database,
  id: string,
): Promise<Record<string, unknown> | null> {
  const strict = await readEngineCardStrict(db, id).catch(() => null);
  const eav = await readEngineCardEavBase(db, id).catch(() => null);
  if (!strict && !eav) return null;
  const attrs: Record<string, unknown> = { ...(eav ?? {}) };
  if (strict) {
    for (const [code, value] of Object.entries(strictRowToSnake(strict))) {
      if (value != null) attrs[code] = value;
    }
  }
  return attrs;
}

/**
 * Другая карточка того же номера — а не дубль.
 *
 * Проверка жёсткая: карточка должна существовать, иметь тот же канон-номер
 * и приход, отличный от прихода новой карточки. Без этого гейт дублей
 * остаётся закрытым.
 */
async function isOtherVisitOfSameNumber(args: {
  db: BetterSQLite3Database;
  otherVisitOf: string;
  engineNumber: string;
  arrivalDate: number | null;
}): Promise<boolean> {
  const attrs = await readEngineCardValues(args.db, args.otherVisitOf);
  if (!attrs) return false;
  const otherNumber = String(attrs.engine_number ?? '').trim();
  if (!otherNumber) return false;
  if (normalizeLookupCompact(otherNumber) !== normalizeLookupCompact(args.engineNumber)) return false;
  const otherArrival =
    typeof attrs.arrival_date === 'number' &&
    Number.isFinite(attrs.arrival_date) &&
    attrs.arrival_date > 0
      ? Math.trunc(attrs.arrival_date)
      : null;
  if (otherArrival == null || args.arrivalDate == null) return false;
  return otherArrival !== args.arrivalDate;
}

export type EngineCardWriteResult =
  | { ok: true; changed: boolean; warnings?: string[] }
  | { ok: false; error: string };

/**
 * Значение поля для гейта: присланное (даже пустое — это «оператор снял») либо то,
 * что уже лежит в карточке. Пустая строка и null — «значения нет».
 */
function pickField(incoming: unknown, existing: unknown): string {
  const raw = incoming !== undefined ? incoming : existing;
  return String(raw ?? '').trim();
}

/** Дата из поля карточки (мс) — для сверки заездов. null — даты нет. */
function dateMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  return null;
}

export async function saveEngineCardGated(
  deps: EngineCardWriteDeps,
  idRaw: string,
  rawFields: Record<string, unknown>,
  options?: EngineCardWriteOptions,
): Promise<EngineCardWriteResult> {
  try {
    const id = String(idRaw ?? '').trim();
    if (!id) return { ok: false, error: 'пустой id двигателя' };
    const fields = rawFields ?? {};
    if (typeof fields !== 'object' || Array.isArray(fields)) {
      return { ok: false, error: 'ожидался объект полей карточки' };
    }
    const bad = Object.keys(fields).filter((k) => !isKnownEngineCardCode(k));
    if (bad.length > 0) return { ok: false, error: `неизвестные поля карточки двигателя: ${bad.join(', ')}` };
    const db = deps.db;
    const replica = await readEngineCardStrict(db, id);
    if (fields.engine_number !== undefined && fields.engine_number !== null) {
      const next = String(fields.engine_number ?? '');
      const key = normalizeLookupCompact(next);
      if (key) {
        const dup = await findEngineDuplicateByNumber(db, next, id);
        if (dup) {
          // Другой заезд того же номера — не дубль: двигатель вернулся на
          // завод, и заводится карточка ПРОШЛОГО заезда (см. `EngineCardWriteOptions`).
          const otherVisitOf = String(options?.otherVisitOf ?? '').trim();
          const otherVisit =
            !!otherVisitOf &&
            (await isOtherVisitOfSameNumber({
              db,
              otherVisitOf,
              engineNumber: next,
              arrivalDate: dateMs(fields.arrival_date),
            }));
          if (!otherVisit) {
            const explicit = fields.repeat_arrival_flag !== undefined || fields.number_collision_flag !== undefined;
            const bypass = explicit
              ? fields.repeat_arrival_flag === true || fields.number_collision_flag === true
              : Boolean(replica?.repeatArrivalFlag || replica?.numberCollisionFlag) ||
                (await engineHasDuplicateBypassFlag(db, id, await getEngineAttrDefs(db)));
            if (!bypass) {
              return {
                ok: false,
                error: `Двигатель с номером «${dup.engineNumber}» уже существует. Откройте его карточку вместо создания дубля.`,
              };
            }
          }
        }
      }
    }
    if (fields.engine_internal_number !== undefined || fields.engine_internal_number_year !== undefined) {
      const rep = replica as Record<string, unknown> | null;
      const num =
        fields.engine_internal_number !== undefined && fields.engine_internal_number !== null
          ? String(fields.engine_internal_number ?? '')
          : rep?.engineInternalNumber != null
            ? String(rep.engineInternalNumber)
            : null;
      const year =
        fields.engine_internal_number_year !== undefined && fields.engine_internal_number_year !== null
          ? (fields.engine_internal_number_year as number)
          : ((rep?.engineInternalNumberYear as number | null) ?? null);
      if (num !== null) {
        const key = engineInternalNumberKey(num, year);
        if (key) {
          const dup = await findEngineInternalNumberDuplicate(db, num, year, id);
          if (dup) return { ok: false, error: engineInternalNumberDuplicateMessage(dup) };
        }
      }
    }
    // Гейт вида при ЗАВЕДЕНИИ (промты КАРМАНА #36 + #37): новый двигатель нельзя
    // сохранить без вида — договор уже выбран (вид возьмётся из него) либо оператор
    // поставил вид руками. Строго только при первичном заведении: правка старой
    // карточки, заведённой до появления вида, блокироваться не должна (иначе
    // программа станет непригодна) — такие карточки видны в списке по ступени
    // «Вид не задан».
    // Гейт живёт здесь, а не в форме: у карточки два входа записи (карточка и
    // пачечный приём), и проверка в форме обошлась бы пачкой (класс brain G363).
    if (!(await engineEntityExists(db, id))) {
      const contractId = pickField(fields.contract_id, (replica as Record<string, unknown> | null)?.contractId);
      const manualKind = pickField(fields.engine_kind, (replica as Record<string, unknown> | null)?.engineKind);
      // Вид экземпляра карточки (Э4.3): у изделия или детали вида двигателя (ГОЗ/
      // гражданский) нет, и требовать его нельзя — иначе карточку изделия не
      // сохранить (а офлайн-приём изделия создаёт именно такую карточку).
      const productType = pickField(fields.product_type, (replica as Record<string, unknown> | null)?.productType);
      const contractKind = contractId ? await getContractKindById(db, contractId) : null;
      const required = engineKindRequirement({ contractKind, cardKind: manualKind, productType });
      if (!required.ok) return { ok: false, error: required.error };
    }
    // Наименование изделия (Э5.2a): изделие называется своим именем (двигатель —
    // маркой), и карточка изделия без имени — не изделие: в списке «Продукция» она
    // была бы пустой строкой, а оператор не понял бы, что принял.
    //
    // Правило действует на ВСЕ записи карточки, а не только на заведение: перевод
    // двигателя в изделие (и снятие имени) проходит через эту же дверь. Итоговые
    // значения — «присланное, если оператор его назвал, иначе то, что лежит в
    // карточке»: пустое значение значит «снято», а отсутствие поля — «не меняли».
    const cardReplica = replica as Record<string, unknown> | null;
    const effectiveProductType =
      fields.product_type != null ? String(fields.product_type) : String(cardReplica?.productType ?? '');
    let effectiveProductName =
      fields.product_name != null ? String(fields.product_name) : String(cardReplica?.productName ?? '');
    // Массовый ввод/импорт присылает марку без product_name: если имя карточки
    // продукции пустое, подставляем марку (решение владельца 23.12.2026). Явно
    // присланное пустое имя (ручное сохранение карточки) не подставляем — его
    // отбивает гейт ниже. Заполненное имя не перетираем.
    if (fields.product_name == null && productCardTypeOf({ productType: effectiveProductType }) !== 'engine') {
      const brand = pickField(fields.engine_brand, cardReplica?.engineBrand);
      const nextName = productNameAfterBrandChange({
        productName: effectiveProductName,
        previousBrand: '',
        nextBrand: brand,
      });
      if (nextName !== effectiveProductName) {
        fields.product_name = nextName;
        effectiveProductName = nextName;
      }
    }
    if (productCardNameMissing({ productType: effectiveProductType, productName: effectiveProductName })) {
      return { ok: false, error: PRODUCT_CARD_NAME_REQUIRED_MESSAGE };
    }
    // Deferred-create (как setAttr): сущность материализуется первой реальной
    // записью — брошенная пустая карточка призрака не оставляет. Строго после
    // гейтов: отбитая запись не должна создавать сущность.
    await ensureEngineRow(db, id, Date.now(), deps.actor);
    const saved = await saveEngineCardStrict(db, id, fields, Date.now());
    // Даты «Основного» — в этапы единого списка (таблица 05.10.2026). В main, а не
    // в рендерере: там запись шла через `workSheets:stages:save` под правом
    // `work_sheets.edit` (поимённое, у производственных ролей его нет) — дату
    // сохраняли, а этап молча не появлялся (замер 07.10: 70 записей от инженера
    // за утро без единого этапа). Права сверяет вызывающий: у `engines:card:save`
    // это `engines.edit`, у пакетного приёма — он же.
    // На сервере строку этапа примет дизъюнкция `work_sheets.edit` ИЛИ
    // `operations.edit` (ledgerAuthz); роль без обоих прав (technolog) строку не
    // получит — сверяемся заранее, чтобы не создавать её в реплике и не гонять
    // отклонённый push. Даты берём из СВЕЖЕЙ строки реплики, а не из присланных
    // полей: тогда любой сейв карточки долечивает недостающий этап, даже если саму
    // дату не трогали (иначе 78 старых движков ждали бы ручной правки даты).
    //
    // Этап помнит СВОЙ ИСТОЧНИК (промты КАРМАНА #133/#136, решение владельца
    // 25.11.2026): сняли дату — этап, ею порождённый, погас; поменяли — этап пришёл к
    // новой дате. Раньше было mark-if-absent: дата удалялась, а этап оставался навсегда.
    // Отказ по правам больше не проглатывается молча — возвращается предупреждением,
    // карточка его показывает (решение владельца: «дата сохранена, этап не записан»).
    const warnings: string[] = [];
    const fresh = await readEngineCardStrict(db, id);
    const actor = deps.actor || 'local';
    const dateOf = (raw: unknown): number | null =>
      typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
    const cardDateStages: Array<{ code: string; name: string; attr: string; at: number | null }> = [
      { code: 'arrival', name: 'Приемка двигателя на завод', attr: 'arrival_date', at: dateOf(fresh?.arrivalDate) },
      { code: 'shipped', name: 'Отгрузка двигателя заказчику', attr: 'status_customer_sent_date', at: dateOf(fresh?.statusCustomerSentDate) },
      { code: 'accepted', name: 'Приемка двигателя заказчиком', attr: 'status_customer_accepted_date', at: dateOf(fresh?.statusCustomerAcceptedDate) },
    ];
    if (deps.canWriteStageRow) {
      for (const stage of cardDateStages) {
        try {
          const res = await syncCardDateStageRow(db, id, stage.code, stage.attr, stage.at, actor);
          if (!res.ok) warnings.push(`Этап «${stage.name}» не записан: ${res.error}`);
        } catch (e) {
          warnings.push(`Этап «${stage.name}» не записан: ${String(e)}`);
        }
      }
    } else if (cardDateStages.some((s) => s.at !== null)) {
      // Права нет — дата сохранилась, этап не появился. Молчать об этом нельзя:
      // оператор увидит в истории двигателя одно, а в карточке другое.
      warnings.push('Нет права на запись этапов: даты карточки сохранены, этапы ремонта не обновлены');
    }
    return { ok: true, changed: saved.changed, warnings };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * ДАТЫ ПРИЁМКИ И ОТГРУЗКИ — ОДНО ПРАВИЛО ДЛЯ ВСЕХ ЛИНЕЕК ЭТАПОВ.
 *
 * Заказ владельца 17.12.2026: «приход на завод и отгрузку… отслеживать их
 * движение на заводе». Движение — это этапы, а даты приёмки и отгрузки
 * должны читаться из них одинаково и у двигателя, и у изделия.
 *
 * ПОЧЕМУ ОТДЕЛЬНЫЙ МОДУЛЬ, А НЕ ПО ПРАВИЛУ В КАЖДОЙ СЕМЬЕ:
 * когда карточка одна (карточка продукции: двигатели, изделия, детали — решение
 * владельца 17.12.2026), правило дат должно быть ОДНО. Две копии (в домене
 * двигателей и в домене изделий) разъедутся при первой же правке — а это
 * ровно тот класс расхождений, который проект уже ловит сторожами.
 *
 * ИСТОЧНИК ПРАВДЫ — ЖУРНАЛ (`operations`), а не колонки карточки: этап может
 * быть отмечен на клиенте офлайн и приехать в push, а колонки карточки тогда
 * устареют. Колонки `arrival_date` / `shipping_date` — денормализация для
 * быстрых списков.
 *
 * ПРАВИЛА ВЫБОРА ДАТ:
 *  · **приёмка** — ПЕРВОЕ поступление на завод (изделие может вернуться
 *    повторно, но «принят на завод» — это первый приём);
 *  · **отгрузка** — ПОСЛЕДНЯЯ отгрузка заказчику (изделие, уехавшее и
 *    вернувшееся, отгружается заново — дата обновляется).
 *
 * Рекламационные этапы двигателя (`arrival_reclamation` /
 * `shipped_reclamation`) — приёмка/отгрузка по сути: владелец 11.11.2026 —
 * «приход по рекламации приравнивается к приёмке двигателя на заводе».
 *
 * ⚠️ ГРАНИЦА МОДУЛЯ: здесь ТОЛЬКО линейка изделия. У двигателя даты уже
 * выводятся по своему правилу (`resolveEngineTruthDates`,
 * `shared/src/domain/engineReclamation.ts`): приоритет РЕКЛАМАЦИИ над основным
 * циклом — там «приёмка» не «самая ранняя», а «приёмка текущего заезда».
 * Второе правило дат для двигателей было бы второй правдой, поэтому этот
 * модуль двигателей НЕ касается; свести два правила в одно — задача нитки
 * «карточка продукции» (см. `docs/council/2026-12-17-product-card-unification/`).
 */

import {
  PRODUCT_ARRIVAL_STAGE_CODE,
  PRODUCT_SHIPPED_STAGE_CODE,
} from './productItems.js';

/** Коды этапов «приёмка на завод» и «отгрузка заказчику». */
export type StageDateCodes = {
  /** Коды этапов приёмки. */
  arrival: readonly string[];
  /** Коды этапов отгрузки. */
  shipped: readonly string[];
};

/**
 * Коды этапов приёмки и отгрузки ЛИНЕЙКИ ИЗДЕЛИЯ.
 *
 * ⚠️ Коды берутся ИЗ ДОМЕНА, а не пишутся строкой: переименование этапа
 * должно ломать даты громко (тест сверяет коды с линейкой), а не молча.
 */
export const PRODUCT_STAGE_DATE_CODES: StageDateCodes = {
  arrival: [PRODUCT_ARRIVAL_STAGE_CODE],
  shipped: [PRODUCT_SHIPPED_STAGE_CODE],
};

/**
 * Этап с датой — вход правила.
 *
 * Имя НЕ `DatedStage`: такой тип уже есть в домене двигателей
 * (`repairStages.ts:287`) и в домене изделий (`productItems.ts`), и оба
 * заточены под свой код этапа. Правило дат — над обеими линейками сразу, ему
 * нужен код строкой.
 */
export type StageDateRecord = {
  code: string;
  /** ms epoch; null/0 — дата не проставлена, в выбор не входит. */
  at: number | null;
};

/**
 * Даты приёмки и отгрузки по этапам.
 *
 * Возвращает `null` там, где события ещё не было. Этап без даты и чужой код
 * в выбор не входят; боковая ветка (утиль/брак) на даты не влияет.
 */
export function stageDatesFromStages(
  stages: readonly StageDateRecord[],
  codes: StageDateCodes,
): {
  /** Дата приёмки на завод (ms); null — приёмки ещё не было. */
  arrivalDate: number | null;
  /** Дата отгрузки заказчику (ms); null — отгрузки ещё не было. */
  shippingDate: number | null;
} {
  const arrivalCodes = new Set(codes.arrival.map((c) => c.toLowerCase()));
  const shippedCodes = new Set(codes.shipped.map((c) => c.toLowerCase()));
  let arrivalDate: number | null = null;
  let shippingDate: number | null = null;
  for (const stage of stages) {
    const at = Number(stage?.at);
    if (!Number.isFinite(at) || at <= 0) continue;
    const code = String(stage?.code ?? '').trim().toLowerCase();
    if (arrivalCodes.has(code)) {
      if (arrivalDate === null || at < arrivalDate) arrivalDate = at;
      continue;
    }
    if (shippedCodes.has(code)) {
      if (shippingDate === null || at > shippingDate) shippingDate = at;
    }
  }
  return { arrivalDate, shippingDate };
}

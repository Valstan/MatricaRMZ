import { describe, expect, it } from 'vitest';

import type { EngineListItem } from '../ipc/types.js';
import {
  ENGINE_FACTORY_STAGE_LABELS,
  engineFactoryStage,
  engineFactoryStageOrder,
  formatEngineFactoryStageLabel,
  isEngineAtPlant,
} from './engineFactoryStage.js';
import { applyEngineFacets, engineHasRepeatStagePass, engineRepeatStageSummary } from './engineListFacets.js';

const ids = (rows: readonly EngineListItem[]): string[] => rows.map((r) => String(r.id));

const TYPES = [
  { code: 'ukladka', name: 'Укладка', sortOrder: 10 },
  { code: 'val', name: 'Вал', sortOrder: 20 },
  { code: 'sborka', name: 'Сборка', sortOrder: 30 },
  { code: 'obkatka', name: 'Обкатка', sortOrder: 40 },
];

const DAY = 24 * 60 * 60 * 1000;
function engine(patch: Partial<EngineListItem>): EngineListItem {
  return { id: 'e', updatedAt: 0, syncStatus: 'ok', arrivalDate: 10 * DAY, ...patch };
}

describe('isEngineAtPlant — пришёл и не отгружен', () => {
  it('дата прихода есть, отгрузки нет → на заводе; иначе нет', () => {
    expect(isEngineAtPlant({ arrivalDate: 5, shippingDate: null })).toBe(true);
    expect(isEngineAtPlant({ arrivalDate: 5, shippingDate: 9 })).toBe(false);
    expect(isEngineAtPlant({ arrivalDate: null, shippingDate: null })).toBe(false);
    expect(isEngineAtPlant({ arrivalDate: 0, shippingDate: undefined })).toBe(false);
  });

  // Заказ владельца 09.12.2026 (голосовой): «на заводе» — по ИСТОРИИ этапов, а не по
  // текущему статусу карточки. Прежнее правило (только даты карточки) давало две ошибки
  // счётчика: не приезжавший считался на заводе, и уже отгруженный — тоже.
  it('двигатель, который не приезжал, на заводе НЕ числится', () => {
    expect(isEngineAtPlant({ arrivalDate: null, shippingDate: null })).toBe(false);
    expect(isEngineAtPlant({ arrivalDate: null, shippingDate: null, stageEntries: [] })).toBe(false);
    // Приехал только этап ремонта — приёмки не было.
    expect(
      isEngineAtPlant({
        arrivalDate: null,
        shippingDate: null,
        stageEntries: [{ code: 'ukladka', name: 'Укладка вала', at: 5 * DAY, pass: 1 }],
      }),
    ).toBe(false);
  });

  it('отгруженный по истории — на заводе НЕ числится, даже если дата отгрузки не проставлена', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: 5 * DAY,
        shippingDate: null,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 },
          { code: 'shipped', name: 'Отгрузка двигателя заказчику', at: 9 * DAY, pass: 1 },
        ],
      }),
    ).toBe(false);
    // Приёмка заказчиком — тоже уезд.
    expect(
      isEngineAtPlant({
        arrivalDate: 5 * DAY,
        shippingDate: null,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 },
          { code: 'accepted', name: 'Приемка двигателя заказчиком', at: 12 * DAY, pass: 1 },
        ],
      }),
    ).toBe(false);
  });

  it('приезд по этапу без даты в карточке — на заводе', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: null,
        shippingDate: null,
        stageEntries: [{ code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 }],
      }),
    ).toBe(true);
  });

  it('на промежуточном этапе (например, «на ремонте») — на заводе', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: 5 * DAY,
        shippingDate: null,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 },
          { code: 'ukladka', name: 'Укладка вала', at: 7 * DAY, pass: 1 },
        ],
      }),
    ).toBe(true);
  });

  it('уехал и вернулся по рекламации — снова на заводе (уезд был ДО нового заезда)', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: 5 * DAY,
        shippingDate: 9 * DAY,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 },
          { code: 'shipped', name: 'Отгрузка двигателя заказчику', at: 9 * DAY, pass: 1 },
          { code: 'arrival_reclamation', name: 'Приемка двигателя на завод по рекламации', at: 20 * DAY, pass: 1 },
        ],
      }),
    ).toBe(true);
  });

  it('отгрузка по рекламации — уезд (на заводе его нет)', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: 5 * DAY,
        shippingDate: null,
        reclamationShippedDate: 9 * DAY,
        stageEntries: [{ code: 'arrival_reclamation', name: 'Приемка по рекламации', at: 6 * DAY, pass: 1 }],
      }),
    ).toBe(false);
  });

  it('прошлый заезд не действует: текущий заезд без отгрузки — на заводе', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: 20 * DAY,
        shippingDate: null,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: 5 * DAY, pass: 1 },
          { code: 'shipped', name: 'Отгрузка двигателя заказчику', at: 9 * DAY, pass: 1 },
          { code: 'arrival_reclamation', name: 'Приемка двигателя на завод по рекламации', at: 20 * DAY, pass: 1 },
        ],
      }),
    ).toBe(true);
  });
});

describe('isEngineAtPlant — приход и отгрузка в один день (заказ владельца 22.12.2026)', () => {
  // Даты прихода и отгрузки дневной гранулярности: обе указывают на полночь одного
  // дня. Раньше сравнение шло по миллисекундам (равны ⇒ «уезд не позже заезда»), и
  // отгруженный в день прихода двигатель оставался в отборе «На заводе».
  const noon = Date.UTC(2026, 11, 22, 12, 0, 0);

  it('одинаковая дата прихода и отгрузки — двигатель уже НЕ на заводе', () => {
    expect(isEngineAtPlant({ arrivalDate: noon, shippingDate: noon })).toBe(false);
  });

  it('в один день время не различает: отгрузка раньше прихода по часам всё равно уезд', () => {
    expect(isEngineAtPlant({ arrivalDate: noon + 3 * 60 * 60 * 1000, shippingDate: noon })).toBe(false);
  });

  it('приёмка и отгрузка этапами одним днём — побеждает отгрузка (старший ранг)', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: noon,
        shippingDate: null,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: noon, pass: 1 },
          { code: 'shipped', name: 'Отгрузка двигателя заказчику', at: noon, pass: 1 },
        ],
      }),
    ).toBe(false);
  });

  it('дата отгрузки в день прихода и этап отгрузки в тот же день — не на заводе', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: noon,
        shippingDate: noon,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: noon, pass: 1 },
          { code: 'accepted', name: 'Приемка двигателя заказчиком', at: noon, pass: 1 },
        ],
      }),
    ).toBe(false);
  });

  it('приёмка по рекламации на СЛЕДУЮЩИЙ день после отгрузки — снова на заводе', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: noon,
        shippingDate: noon,
        stageEntries: [
          { code: 'arrival', name: 'Приемка двигателя на завод', at: noon, pass: 1 },
          { code: 'shipped', name: 'Отгрузка двигателя заказчику', at: noon, pass: 1 },
          { code: 'arrival_reclamation', name: 'Приемка по рекламации', at: noon + DAY, pass: 1 },
        ],
      }),
    ).toBe(true);
  });

  it('отгрузка по рекламации в день приёмки — тоже уезд', () => {
    expect(
      isEngineAtPlant({
        arrivalDate: null,
        shippingDate: null,
        reclamationShippedDate: noon,
        stageEntries: [{ code: 'arrival_reclamation', name: 'Приемка по рекламации', at: noon, pass: 1 }],
      }),
    ).toBe(false);
  });
});

describe('engineFactoryStage — побеждает поздний признак', () => {
  it('утиль перебивает всё, даже отремонтированного с этапом работ', () => {
    const s = engineFactoryStage(engine({ isScrap: true, statusFlags: { status_repaired: true }, lastSheetNode: 'Обкатка' }), TYPES);
    expect(s.key).toBe('scrap');
    expect(s.label).toBe('Утиль');
  });

  it('отремонтирован перебивает этап работ', () => {
    const s = engineFactoryStage(engine({ statusFlags: { status_repaired: true }, lastSheetNode: 'Укладка', lastSheetAt: 11 * DAY }), TYPES);
    expect(s.key).toBe('repaired');
  });

  it('этап работ перебивает дефектовку, ранг растёт по порядку видов работ', () => {
    const ukladka = engineFactoryStage(engine({ hasDefectAct: true, lastSheetTypeCode: 'ukladka', lastSheetNode: 'Укладка', lastSheetAt: 12 * DAY }), TYPES);
    const obkatka = engineFactoryStage(engine({ hasDefectAct: true, lastSheetTypeCode: 'obkatka', lastSheetNode: 'Обкатка', lastSheetAt: 13 * DAY }), TYPES);
    expect(ukladka).toMatchObject({ key: 'sheet:ukladka', label: 'Укладка', at: 12 * DAY });
    expect(obkatka.key).toBe('sheet:obkatka');
    expect(obkatka.rank).toBeGreaterThan(ukladka.rank);
    expect(ukladka.rank).toBeGreaterThan(engineFactoryStage(engine({ hasDefectAct: true }), TYPES).rank);
  });

  it('старая строка без кода вида сопоставляется по имени без регистра; неизвестный вид — базовый ранг и подпись строки', () => {
    const byName = engineFactoryStage(engine({ lastSheetNode: 'обкатка' }), TYPES);
    expect(byName).toMatchObject({ key: 'sheet:obkatka', label: 'Обкатка' });
    const unknown = engineFactoryStage(engine({ lastSheetNode: 'Покраска' }), TYPES);
    expect(unknown).toMatchObject({ key: 'sheet:покраска', label: 'Покраска', rank: 10 });
  });

  it('дефектовка > комплектовка > ремонт начат > пришёл; даты — где есть', () => {
    const defect = engineFactoryStage(engine({ hasDefectAct: true, hasCompletenessAct: true, statusFlags: { status_repair_started: true }, defectDate: 9 * DAY }), TYPES);
    const compl = engineFactoryStage(engine({ hasCompletenessAct: true, statusFlags: { status_repair_started: true } }), TYPES);
    const started = engineFactoryStage(engine({ statusFlags: { status_repair_started: true } }), TYPES);
    const arrived = engineFactoryStage(engine({}), TYPES);
    expect(defect).toMatchObject({ key: 'defect_act', at: 9 * DAY });
    expect(compl.key).toBe('completeness_act');
    expect(started.key).toBe('repair_started');
    expect(arrived).toMatchObject({ key: 'arrived', label: 'Пришёл, ремонт не начат', at: 10 * DAY });
    expect(defect.rank).toBeGreaterThan(compl.rank);
    expect(compl.rank).toBeGreaterThan(started.rank);
    expect(started.rank).toBeGreaterThan(arrived.rank);
  });

  it('у комплектовки появилась дата: дата осмотра из акта становится «Датой этапа»', () => {
    // 17.09.2026: «Провести комплектность» пишет дату осмотра в лист, main несёт её в строке
    // списка. До этого `at` у группы был зашит в null — единственная группа отчёта с прочерком
    // в колонке «Дата этапа».
    const s = engineFactoryStage(engine({ completenessActDate: 8 * DAY }), TYPES);
    expect(s).toMatchObject({ key: 'completeness_act', label: 'Комплектовка сделана', at: 8 * DAY });
  });

  it('дата даёт этап сама по себе — галочки «на месте» для этого не нужны', () => {
    // `hasCompletenessAct` зажигается от галочек списка деталей, дату ставит проводка: это два
    // разных вопроса. Проведённый акт, где комиссия не нашла ни одной детали, всё равно на этапе.
    const s = engineFactoryStage(engine({ completenessActDate: 8 * DAY, hasCompletenessAct: false }), TYPES);
    expect(s).toMatchObject({ key: 'completeness_act', at: 8 * DAY });
  });

  it('прежний признак без даты держит членство в группе, но «Дата этапа» остаётся пустой', () => {
    // Осознанный промежуточный шаг: сузить этап до одной лишь даты — значит разом вывести из
    // группы все двигатели, которым дату никто не проставлял. Это решение владельца, не рефакторинг.
    const s = engineFactoryStage(engine({ hasCompletenessAct: true }), TYPES);
    expect(s.key).toBe('completeness_act');
    expect(s.at).toBeNull();
  });

  it('порядок веток не изменился: дефектовка побеждает и датированную комплектовку', () => {
    // По ключам этапов группируется отчёт, поэтому порядок веток — свойство, а не деталь:
    // появление даты у комплектовки не должно поднимать её над дефектовкой.
    const defect = engineFactoryStage(engine({ hasDefectAct: true, completenessActDate: 8 * DAY, defectDate: 9 * DAY }), TYPES);
    const compl = engineFactoryStage(engine({ completenessActDate: 8 * DAY, statusFlags: { status_repair_started: true } }), TYPES);
    expect(defect).toMatchObject({ key: 'defect_act', at: 9 * DAY });
    expect(compl).toMatchObject({ key: 'completeness_act', at: 8 * DAY });
    expect(defect.rank).toBeGreaterThan(compl.rank);
  });

  it('даты стадий карточки — из statusDates: утиль, отремонтирован, ремонт начат', () => {
    // Владелец 16.09: в отчёте у этих этапов стоял прочерк — строка списка дат не несла.
    const scrap = engineFactoryStage(engine({ isScrap: true, statusDates: { status_scrap_confirmed: 20 * DAY, status_rejected: 18 * DAY } }), TYPES);
    const rejectedOnly = engineFactoryStage(engine({ isScrap: true, statusDates: { status_rejected: 18 * DAY } }), TYPES);
    const repaired = engineFactoryStage(engine({ statusFlags: { status_repaired: true }, statusDates: { status_repaired: 15 * DAY } }), TYPES);
    const started = engineFactoryStage(engine({ statusFlags: { status_repair_started: true }, statusDates: { status_repair_started: 11 * DAY } }), TYPES);
    const noDates = engineFactoryStage(engine({ statusFlags: { status_repaired: true } }), TYPES);
    expect(scrap).toMatchObject({ key: 'scrap', at: 20 * DAY });
    expect(rejectedOnly).toMatchObject({ key: 'scrap', at: 18 * DAY });
    expect(repaired).toMatchObject({ key: 'repaired', at: 15 * DAY });
    expect(started).toMatchObject({ key: 'repair_started', at: 11 * DAY });
    expect(noDates).toMatchObject({ key: 'repaired', at: null });
  });

  it('без справочника видов этап работ всё равно узнаётся', () => {
    expect(engineFactoryStage(engine({ lastSheetNode: 'Сборка' })).key).toBe('sheet:сборка');
  });
});

describe('engineFactoryStageOrder — ряд групп от позднего к раннему', () => {
  it('утиль, отремонтирован, единый список (поздние выше), виды работ, дефектовка, комплектовка, начат, пришёл (B4: строки «Возвраты» нет — повторы в группах этапов)', () => {
    const keys = engineFactoryStageOrder(TYPES).map((g) => g.key);
    expect(keys).toEqual([
      'scrap',
      'repaired',
      'stage:accepted',
      // Отгрузка по рекламации — этап линейки (владелец 13.11.2026), рангом сразу за
      // обычной отгрузкой: в отчёте по группам видно, что движок уехал по рекламации.
      'stage:shipped_reclamation',
      'stage:shipped',
      'stage:otk',
      'stage:obkatka',
      'stage:sborka',
      'stage:faza',
      'stage:ukladka',
      'stage:parts_repair',
      'stage:disassembly_defect',
      'stage:incoming_otk',
      // Приёмка по рекламации — этап линейки (владелец 11.11.2026), рангом сразу за
      // обычной приёмкой: в отчёте по группам видно, что движок приехал по рекламации.
      'stage:arrival_reclamation',
      'stage:arrival',
      // Служебного этапа («Создание карточки двигателя») в группах отчёта нет:
      // это отметка о заведении карточки, а не этап ремонта (решение владельца 02.11.2026).
      'sheet:obkatka',
      'sheet:sborka',
      'sheet:val',
      'sheet:ukladka',
      'defect_act',
      'completeness_act',
      'repair_started',
      'stage:scrap_branch',
      'arrived',
    ]);
    const ranks = engineFactoryStageOrder(TYPES).map((g) => g.rank);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
  });
});

describe('engineStateLabel / engineDaysOnSite — отчёт «Двигатели» (B3 осень-2026)', async () => {
  const { engineStateLabel, engineDaysOnSite } = await import('./engineFactoryStage.js');
  const DAY = 86_400_000;
  const T0 = Date.UTC(2026, 8, 1);
  it('состояние — поздний признак: утиль выше отгрузки, отгрузка выше готовности', () => {
    expect(engineStateLabel({ isScrap: true, shippingDate: T0 })).toBe('Утиль');
    expect(engineStateLabel({ shippingDate: T0, statusFlags: { status_repaired: true } })).toBe('Отгружен');
    expect(engineStateLabel({ arrivalDate: T0, statusFlags: { status_customer_sent: true } })).toBe('Отгружен');
    expect(engineStateLabel({ arrivalDate: T0, statusFlags: { status_repaired: true, status_repair_started: true } })).toBe('Готов, не отгружен');
    expect(engineStateLabel({ arrivalDate: T0, statusFlags: { status_repair_started: true } })).toBe('В ремонте');
    expect(engineStateLabel({ arrivalDate: T0, statusFlags: { status_storage_received: true } })).toBe('Принят');
    expect(engineStateLabel({ arrivalDate: T0 })).toBe('На заводе');
    expect(engineStateLabel({})).toBe('Заведён');
  });
  it('состояние считается по этапам ремонта, а не по замороженным флагам карточки', () => {
    // Промты КАРМАНА #133/#135: в договоре статус двигателя берётся из истории
    // ремонта. Флаги карточки с 01.08 никто не пишет (шаг 8 unified-stages) — подпись
    // на них отставала от факта.
    // Этап «Приемка двигателя заказчиком» без флага ⇒ состояние «Отгружен».
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'accepted', lastStageAt: T0 }),
    ).toBe('Отгружен');
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'shipped', lastStageAt: T0 }),
    ).toBe('Отгружен');
    // Этап «Приемка двигателя на завод» ⇒ «Принят».
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'arrival', lastStageAt: T0 }),
    ).toBe('Принят');
  });

  it('служебный этап (создание карточки) состоянием не считается', () => {
    // `card_created` — не этап ремонта: как и в `engineFactoryStage`, он не должен
    // определять, где двигатель.
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'card_created', lastStageAt: T0 }),
    ).toBe('На заводе');
    expect(engineStateLabel({ lastStageCode: 'card_created', lastStageAt: T0 })).toBe('Заведён');
  });

  it('фаза — двигатель «В ремонте», а не «На заводе» (этап 24.11.2026)', () => {
    // Фаза (ранг 45) выше приёмки (10) и ниже обкатки (60): движок, отмеченный
    // фазой, ремонтируется — он не «на заводе» и ещё не «готов, не отгружен».
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'faza', lastStageAt: T0 }),
    ).toBe('В ремонте');
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'ukladka', lastStageAt: T0 }),
    ).toBe('В ремонте');
    // Обкатка — уже «готов, не отгружен», фаза до неё не дотягивает.
    expect(
      engineStateLabel({ arrivalDate: T0, lastStageCode: 'obkatka', lastStageAt: T0 }),
    ).toBe('Готов, не отгружен');
  });
  it('рекламация выше основного цикла: состояние решает ветка рекламации', () => {
    // Двигатель уехал заказчику по основному ремонту и вернулся по рекламации: его
    // основной цикл в прошлом, и «отправлен заказчику» из него больше не значит,
    // что двигатель уехал. Пока он на заводе по рекламации — он «На заводе».
    expect(
      engineStateLabel({
        isReclamation: true,
        arrivalDate: T0,
        statusFlags: { status_customer_sent: true },
        lastStageCode: 'obkatka',
        lastStageAt: T0,
      }),
    ).toBe('На заводе');
    // Уехал с рекламации — «Отгружен».
    expect(
      engineStateLabel({
        isReclamation: true,
        arrivalDate: T0,
        reclamationShippedDate: T0 + DAY,
        statusFlags: { status_customer_sent: true },
      }),
    ).toBe('Отгружен');
    // Утиль важнее рекламации.
    expect(engineStateLabel({ isReclamation: true, isScrap: true, arrivalDate: T0 })).toBe('Утиль');
  });
  it('состояние — единый список бьёт замороженные флаги (шаг 8)', () => {
    expect(engineStateLabel({ arrivalDate: T0, lastStageCode: 'accepted', lastStageAt: T0 })).toBe('Отгружен');
    expect(engineStateLabel({ arrivalDate: T0, lastStageCode: 'obkatka', lastStageAt: T0 })).toBe('Готов, не отгружен');
    expect(engineStateLabel({ arrivalDate: T0, lastStageCode: 'sborka', lastStageAt: T0 })).toBe('В ремонте');
    expect(engineStateLabel({ arrivalDate: T0, lastStageCode: 'arrival', lastStageAt: T0 })).toBe('Принят');
    expect(engineStateLabel({ arrivalDate: T0, lastStageCode: 'obkatka', lastStageAt: null })).toBe('На заводе');
    expect(
      engineStateLabel({
        arrivalDate: T0,
        statusFlags: { status_repair_started: true },
        lastStageCode: 'otk',
        lastStageAt: T0,
      }),
    ).toBe('Готов, не отгружен');
  });
  it('дней на заводе: до отгрузки — по ней, иначе по сегодняшнему дню; без прихода — нет', () => {
    expect(engineDaysOnSite({ arrivalDate: T0, shippingDate: T0 + 10 * DAY }, T0 + 100 * DAY)).toBe(10);
    expect(engineDaysOnSite({ arrivalDate: T0 }, T0 + 3 * DAY)).toBe(3);
    expect(engineDaysOnSite({ shippingDate: T0 }, T0)).toBeNull();
    expect(engineDaysOnSite({ arrivalDate: null }, T0)).toBeNull();
  });
});

describe('engineFactoryStage — строки единого списка (шаг 6 плана)', () => {
  it('датированный этап бьёт узел, дефектовку и комплектовку', () => {
    const s = engineFactoryStage(
      engine({ hasDefectAct: true, lastSheetTypeCode: 'sborka', lastStageCode: 'otk', lastStageName: 'Выходной контроль ОТК', lastStageAt: 20 * DAY }),
      TYPES,
    );
    expect(s.key).toBe('stage:otk');
    expect(s.label).toBe('Выходной контроль ОТК');
  });

  it('этап бьёт и взведённый «Отремонтирован» — возврат виден местом, а не готовностью', () => {
    const s = engineFactoryStage(
      engine({ statusFlags: { status_repaired: true }, lastStageCode: 'sborka', lastStageName: 'Сборка', lastStageAt: 21 * DAY }),
      TYPES,
    );
    expect(s.key).toBe('stage:sborka');
  });

  it('утиль выше этапа — флаг решает', () => {
    const s = engineFactoryStage(
      engine({ isScrap: true, lastStageCode: 'sborka', lastStageName: 'Сборка', lastStageAt: 21 * DAY }),
      TYPES,
    );
    expect(s.key).toBe('scrap');
  });

  // B4 (решение владельца 13.10.2026): повтор остаётся в группе своего этапа —
  // отбор «Обкатка» показывает все обкатки. Отдельной строки «Возвраты» больше нет.
  it('возврат (проход ≥ 2) остаётся в группе своего этапа с пометкой прохода', () => {
    const s = engineFactoryStage(
      engine({ lastStageCode: 'sborka', lastStageName: 'Сборка', lastStageAt: 21 * DAY, lastStagePass: 2 }),
      TYPES,
    );
    expect(s).toMatchObject({ key: 'stage:sborka', label: 'Сборка', at: 21 * DAY, repeatPass: 2 });
  });

  it('первый проход остаётся в группе своего этапа (возвратов нет)', () => {
    expect(engineFactoryStage(engine({ lastStageCode: 'sborka', lastStageAt: 21 * DAY, lastStagePass: 1 }), TYPES).key).toBe(
      'stage:sborka',
    );
    // Старая реплика поля не знает — отсутствие это первый проход, а не «неизвестно».
    expect(engineFactoryStage(engine({ lastStageCode: 'sborka', lastStageAt: 21 * DAY }), TYPES).key).toBe('stage:sborka');
  });

  it('утиль бьёт возврат: уход в брак важнее повторного прохода', () => {
    const s = engineFactoryStage(
      engine({ isScrap: true, lastStageCode: 'sborka', lastStageAt: 21 * DAY, lastStagePass: 3 }),
      TYPES,
    );
    expect(s.key).toBe('scrap');
  });

  it('этап без даты место не определяет — падает на узел', () => {
    const s = engineFactoryStage(
      engine({ lastSheetTypeCode: 'sborka', lastStageCode: 'otk', lastStageName: 'Выходной контроль ОТК', lastStageAt: null }),
      TYPES,
    );
    expect(s.key).toBe('sheet:sborka');
  });

  it('ряд групп содержит этапы шаблона после готового', () => {
    const keys = engineFactoryStageOrder(TYPES).map((g) => g.key);
    expect(keys.indexOf('stage:otk')).toBeGreaterThan(keys.indexOf('repaired'));
    expect(keys).toContain('stage:scrap_branch');
  });
});

describe('formatEngineFactoryStageLabel — подпись колонки (B4)', () => {
  it('возврат несёт суффикс и называет этап', () => {
    expect(formatEngineFactoryStageLabel({ key: 'stage:sborka', label: 'Сборка', repeatPass: 2 })).toBe('Сборка · возврат');
  });

  it('остальные называют свой label как есть', () => {
    expect(formatEngineFactoryStageLabel({ key: 'stage:sborka', label: 'Сборка', repeatPass: 1 })).toBe('Сборка');
    expect(formatEngineFactoryStageLabel({ key: 'scrap', label: ENGINE_FACTORY_STAGE_LABELS.scrap, repeatPass: 1 })).toBe('Утиль');
  });

  it('сквозной: возврат из engineFactoryStage подписывается с суффиксом', () => {
    const s = engineFactoryStage(
      engine({ lastStageCode: 'sborka', lastStageName: 'Сборка', lastStageAt: 21 * DAY, lastStagePass: 2 }),
      TYPES,
    );
    expect(formatEngineFactoryStageLabel(s)).toBe('Сборка · возврат');
  });

  it('повторы считаются, но НЕ отбирают и не прячут двигатели (владелец 22.12.2026)', () => {
    const first = engine({ id: 'a', lastStageCode: 'obkatka', lastStageAt: 21 * DAY, lastStagePass: 1 });
    const repeat = engine({ id: 'b', lastStageCode: 'obkatka', lastStageAt: 21 * DAY, lastStagePass: 2 });
    expect(ids(applyEngineFacets([first, repeat], { repairStage: ['repair:obkatka'] }, TYPES))).toEqual(['a', 'b']);
    expect(engineHasRepeatStagePass(first)).toBe(false);
    expect(engineHasRepeatStagePass(repeat)).toBe(true);
    expect(engineRepeatStageSummary([first, repeat])).toEqual({ engines: 1, repeats: 1 });
    // Старый сохранённый выбор ступени «Повторный заход» больше не сужает список.
    const legacy = { hasRepeatPass: ['first'] } as unknown as Parameters<typeof applyEngineFacets>[1];
    expect(ids(applyEngineFacets([first, repeat], legacy, TYPES))).toEqual(['a', 'b']);
  });
});

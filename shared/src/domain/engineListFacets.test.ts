import { describe, expect, it } from 'vitest';

import type { EngineListItem } from '../ipc/types.js';
import type { RepairStageTemplate } from './repairStages.js';

import {
  ENGINE_FACETS,
  activeEngineFacetCount,
  applyEngineFacets,
  clearEngineFacet,
  engineFacetById,
  engineFacetOptions,
  engineFacets,
  isFactoryStageActive,
  isStageEntriesActive,
  migrateEngineFacetSelection,
  migrateEngineListFacetSelection,
  setEngineFacetDateBound,
  sanitizeEngineFacetSelection,
  stripStageDateWhenWhereNow,
  toggleEngineFacetValue,
} from './engineListFacets.js';
import { applyFacets, facetOptions, setFacetDay } from './listFacets.js';

/**
 * Набор ступеней ОТЧЁТА «Сейчас на заводе» — тот, где этап ремонта и текущее состояние
 * живут раздельными ступенями (промт КАРМАНА #277 слил их в списке двигателей, а отчёт
 * на своём наборе остаётся).
 */
const reportFacets = () => engineFacets(undefined, undefined, {});

// Ступенчатый фильтр списка двигателей (просьба владельца 07.09.2026): выбираем поля, затем
// значения, и каждый выбор отсекает лишнее в остальных ступенях.
const YEAR_2025 = Date.UTC(2025, 5, 1);
const YEAR_2026 = Date.UTC(2026, 1, 1);

// Строка списка несёт ещё служебные поля (updatedAt/syncStatus) — отбору они не нужны,
// поэтому фикстура частичная и приводится к типу строки явно.
const engines = [
  { id: 'e1', engineNumber: '1', customerId: 'CP1', customerName: 'Первый', contractId: 'C1', contractName: '125/2026', engineBrandId: 'BR1', engineBrand: 'Д-245', arrivalDate: YEAR_2025 },
  { id: 'e2', engineNumber: '2', customerId: 'CP1', customerName: 'Первый', contractId: 'C1', contractName: '125/2026', engineBrandId: 'BR2', engineBrand: 'ЯМЗ-238', arrivalDate: YEAR_2025 },
  { id: 'e3', engineNumber: '3', customerId: 'CP2', customerName: 'Второй', contractId: 'C2', contractName: '7/2026', engineBrandId: 'BR1', engineBrand: 'Д-245', arrivalDate: YEAR_2026 },
  { id: 'e4', engineNumber: '4', customerId: 'CP2', customerName: 'Второй', contractId: 'C2', contractName: '7/2026', engineBrandId: 'BR3', engineBrand: 'КамАЗ-740', arrivalDate: YEAR_2026, isScrap: true },
] as unknown as EngineListItem[];

const ids = (list: EngineListItem[]) => list.map((e) => e.id).sort();

// Договор состоит из основного договора и ДС; двигатель сидит на конкретной секции
// (владелец 02.11.2026: «из договора выбрать фильтр по дополнительным соглашениям»).
const contractWithAddons = [
  { id: 'a1', contractId: 'C1', contractName: '125/2026' },
  { id: 'a2', contractId: 'C1', contractName: '125/2026', contractSectionNumber: 'ДС 2' },
  { id: 'a3', contractId: 'C1', contractName: '125/2026', contractSectionNumber: 'ДС 3' },
  { id: 'a4', contractId: 'C2', contractName: '7/2026' },
] as unknown as EngineListItem[];

describe('ступень «Контракт» — договор и его дополнительные соглашения', () => {
  it('в вариантах есть и договор, и его ДС — с подписями', () => {
    const options = engineFacetOptions(contractWithAddons, {}, 'contract');
    const labels = options.map((o) => o.label);
    expect(labels).toContain('125/2026');
    expect(labels).toContain('125/2026 — ДС 2');
    expect(labels).toContain('125/2026 — ДС 3');
  });

  it('счётчик договора — все его двигатели, счётчик ДС — только его', () => {
    const options = engineFacetOptions(contractWithAddons, {}, 'contract');
    const contract = options.find((o) => o.label === '125/2026');
    const addon2 = options.find((o) => o.label === '125/2026 — ДС 2');
    expect(contract?.count).toBe(3);
    expect(addon2?.count).toBe(1);
  });

  it('выбор ДС отбирает только двигатели этого соглашения', () => {
    const options = engineFacetOptions(contractWithAddons, {}, 'contract');
    const addon2 = options.find((o) => o.label === '125/2026 — ДС 2');
    expect(addon2).toBeTruthy();
    expect(ids(applyEngineFacets(contractWithAddons, { contract: [addon2!.value] }))).toEqual(['a2']);
  });

  it('выбор договора оставляет все его двигатели, включая ДС', () => {
    const options = engineFacetOptions(contractWithAddons, {}, 'contract');
    const contract = options.find((o) => o.label === '125/2026');
    expect(ids(applyEngineFacets(contractWithAddons, { contract: [contract!.value] }))).toEqual(['a1', 'a2', 'a3']);
  });

  it('двигатель без секции относится к основному договору', () => {
    // Легаси-значение (номер договора вместо ключа секции) — тоже основной договор.
    const legacy = [{ id: 'l1', contractId: 'C1', contractName: '125/2026', contractSectionNumber: '125/2026' }] as unknown as EngineListItem[];
    const options = engineFacetOptions(legacy, {}, 'contract');
    expect(options.map((o) => o.label)).toEqual(['125/2026']);
  });
});

describe('ступенчатый фильтр списка двигателей', () => {
  it('пустой фильтр не отбирает ничего', () => {
    expect(ids(applyEngineFacets(engines, {}))).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(activeEngineFacetCount({})).toBe(0);
  });

  it('одна ступень отбирает по нескольким значениям сразу', () => {
    expect(ids(applyEngineFacets(engines, { brand: ['BR1', 'BR3'] }))).toEqual(['e1', 'e3', 'e4']);
  });

  it('ступени складываются по «И»', () => {
    expect(ids(applyEngineFacets(engines, { customer: ['CP2'], brand: ['BR1'] }))).toEqual(['e3']);
  });

  it('варианты ступени считаются по строкам, прошедшим ОСТАЛЬНЫЕ ступени', () => {
    const brands = engineFacetOptions(engines, { customer: ['CP1'] }, 'brand');
    expect(brands.map((o) => o.value).sort()).toEqual(['BR1', 'BR2']);
    expect(brands.every((o) => o.count === 1)).toBe(true);
  });

  it('отсечение работает в обе стороны — порядок выбора не важен', () => {
    // Выбрали марку: в заказчиках остаётся только тот, у кого она есть.
    const customers = engineFacetOptions(engines, { brand: ['BR3'] }, 'customer');
    expect(customers.map((o) => o.value)).toEqual(['CP2']);
    // И наоборот — жёсткая лесенка «сперва заказчик» этого бы не дала.
    const brands = engineFacetOptions(engines, { customer: ['CP2'] }, 'brand');
    expect(brands.map((o) => o.value).sort()).toEqual(['BR1', 'BR3']);
  });

  it('своя ступень из подсчёта исключена: выбранное значение не схлопывает свой же список', () => {
    // Иначе, выбрав одну марку, оператор увидел бы в списке только её и не смог бы добавить вторую.
    const brands = engineFacetOptions(engines, { brand: ['BR1'] }, 'brand');
    expect(brands.map((o) => o.value).sort()).toEqual(['BR1', 'BR2', 'BR3']);
    expect(brands.find((o) => o.value === 'BR1')?.selected).toBe(true);
  });

  it('выбранное значение, которого не осталось в отборе, показывается нулём — иначе его не снять', () => {
    const options = engineFacetOptions(engines, { customer: ['CP1'], brand: ['BR3'] }, 'brand');
    const br3 = options.find((o) => o.value === 'BR3');
    expect(br3).toBeDefined();
    expect(br3?.count).toBe(0);
    expect(br3?.selected).toBe(true);
  });

  it('переключение значения добавляет и убирает, а пустая ступень исчезает целиком', () => {
    let sel = toggleEngineFacetValue({}, 'brand', 'BR1');
    expect(sel).toEqual({ brand: ['BR1'] });
    sel = toggleEngineFacetValue(sel, 'brand', 'BR2');
    expect(sel.brand).toEqual(['BR1', 'BR2']);
    sel = toggleEngineFacetValue(sel, 'brand', 'BR1');
    expect(sel.brand).toEqual(['BR2']);
    sel = toggleEngineFacetValue(sel, 'brand', 'BR2');
    expect(sel.brand).toBeUndefined();
    expect(activeEngineFacetCount(sel)).toBe(0);
  });

  it('снятие ступени целиком', () => {
    const sel = clearEngineFacet({ customer: ['CP1'], brand: ['BR1'] }, 'customer');
    expect(sel).toEqual({ brand: ['BR1'] });
    expect(clearEngineFacet(sel, 'customer')).toBe(sel);
  });

  it('двигатель без значения поля в отбор по этому полю не попадает', () => {
      const noBrand = [{ id: 'x', engineNumber: 'x' }] as unknown as EngineListItem[];
    expect(applyEngineFacets(noBrand, { brand: ['BR1'] })).toEqual([]);
    expect(applyEngineFacets(noBrand, {})).toHaveLength(1);
  });

  it('санитайзер: состояние списка роумится, мусор в нём не должен ломать отбор', () => {
    expect(sanitizeEngineFacetSelection(null)).toEqual({});
    expect(sanitizeEngineFacetSelection({ brand: 'BR1' })).toEqual({});
    expect(sanitizeEngineFacetSelection({ brand: ['BR1', 'BR1', ''], нет_такого: ['x'] })).toEqual({ brand: ['BR1'] });
  });
});

// Ступени, добавленные по просьбе владельца 08.09.2026: стадия ремонта, цех, акт дефектовки
// и диапазоны дат. Диапазон — не список значений, поэтому у него свои правила отбора.
const DAY_05 = Date.parse('2026-09-05T10:00:00');
const DAY_07 = Date.parse('2026-09-07T10:00:00');
const DAY_09 = Date.parse('2026-09-09T10:00:00');
const DAY_01 = Date.parse('2026-09-01T10:00:00');

const dated = [
  { id: 'd1', arrivalDate: DAY_05, defectDate: DAY_05, workshopId: 'W1', workshopName: 'Цех 1', hasDefectAct: true, statusFlags: { status_repair_started: true } },
  { id: 'd2', arrivalDate: DAY_07, defectDate: DAY_09, workshopId: 'W2', workshopName: 'Цех 2', statusFlags: { status_repair_started: true, status_repaired: true } },
  { id: 'd3', arrivalDate: DAY_09, workshopId: '', statusFlags: {} },
] as unknown as EngineListItem[];

describe('ступени по датам', () => {
  it('диапазон включает обе границы целиком, а не с полуночи', () => {
    expect(ids(applyEngineFacets(dated, { arrivalDate: { from: '2026-09-05', to: '2026-09-07' } }))).toEqual(['d1', 'd2']);
  });

  it('одна дата означает ровно этот день', () => {
    expect(ids(applyEngineFacets(dated, { arrivalDate: { from: '2026-09-07', to: '2026-09-07' } }))).toEqual(['d2']);
  });

  it('открытая граница отбирает в одну сторону', () => {
    expect(ids(applyEngineFacets(dated, { arrivalDate: { to: '2026-09-05' } }))).toEqual(['d1']);
    expect(ids(applyEngineFacets(dated, { arrivalDate: { from: '2026-09-09' } }))).toEqual(['d3']);
  });

  it('двигатель без даты в отбор по диапазону не попадает', () => {
    expect(ids(applyEngineFacets(dated, { defectDate: { from: '2026-09-01' } }))).toEqual(['d1', 'd2']);
  });

  it('рекламация: отбор по дате приёмки, а не по флагу', () => {
    const rows = [
      { id: 'r1', isReclamation: true, reclamationAcceptedDate: DAY_05 },
      { id: 'r2', isReclamation: true, reclamationAcceptedDate: DAY_09 },
      { id: 'r3' },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { reclamationAccepted: { from: '2026-09-05', to: '2026-09-07' } }))).toEqual(['r1']);
    expect(ids(applyEngineFacets(rows, { reclamationAccepted: { from: '2026-09-09' } }))).toEqual(['r2']);
    expect(engineFacetById('reclamationAccepted')?.label).toBe('Дата приёмки рекламации');
  });

  it('рекламация: отбор по дате отправки — симметрично приёмке (владелец 13.11.2026)', () => {
    const rows = [
      { id: 'r1', isReclamation: true, reclamationShippedDate: DAY_05 },
      { id: 'r2', isReclamation: true, reclamationShippedDate: DAY_09 },
      { id: 'r3', isReclamation: true },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { reclamationShipped: { from: '2026-09-05', to: '2026-09-07' } }))).toEqual(['r1']);
    expect(ids(applyEngineFacets(rows, { reclamationShipped: { from: '2026-09-09' } }))).toEqual(['r2']);
    expect(engineFacetById('reclamationShipped')?.label).toBe('Дата отправки по рекламации');
  });

  it('пустой диапазон не отбирает и не считается активной ступенью', () => {
    expect(ids(applyEngineFacets(dated, { arrivalDate: {} }))).toEqual(['d1', 'd2', 'd3']);
    expect(activeEngineFacetCount({ arrivalDate: {} })).toBe(0);
    expect(activeEngineFacetCount({ arrivalDate: { from: '2026-09-05' } })).toBe(1);
  });

  it('у ступени по датам нет списка вариантов', () => {
    expect(engineFacetOptions(dated, {}, 'arrivalDate')).toEqual([]);
  });

  it('диапазон и значения сужают вместе', () => {
    expect(ids(applyEngineFacets(dated, { arrivalDate: { from: '2026-09-05' }, workshop: ['W2'] }))).toEqual(['d2']);
  });

  it('санитайзер пропускает только YYYY-MM-DD и режет мусор', () => {
    expect(sanitizeEngineFacetSelection({ arrivalDate: { from: '2026-09-05', to: 'вчера' } })).toEqual({ arrivalDate: { from: '2026-09-05' } });
    expect(sanitizeEngineFacetSelection({ arrivalDate: ['2026-09-05'] })).toEqual({});
    expect(sanitizeEngineFacetSelection({ workshop: { from: '2026-09-05' } })).toEqual({});
  });

  it('setEngineFacetDateBound снимает ступень, когда обе границы пусты', () => {
    const one = setEngineFacetDateBound({}, 'arrivalDate', 'from', '2026-09-05');
    expect(one).toEqual({ arrivalDate: { from: '2026-09-05' } });
    expect(setEngineFacetDateBound(one, 'arrivalDate', 'from', '')).toEqual({});
  });
});

describe('стадия ремонта, цех и акт дефектовки', () => {
  it('стадия — самый поздний выставленный флаг, а не все сразу', () => {
    expect(engineFacetById('status')?.kind).toBe('values');
    expect(ids(applyEngineFacets(dated, { status: ['status_repaired'] }))).toEqual(['d2']);
    expect(ids(applyEngineFacets(dated, { status: ['status_repair_started'] }))).toEqual(['d1']);
  });

  it('двигатель без единого флага попадает в «без стадии»', () => {
    expect(ids(applyEngineFacets(dated, { status: ['none'] }))).toEqual(['d3']);
  });

  it('двигатель без цеха отбирается отдельным значением', () => {
    expect(ids(applyEngineFacets(dated, { workshop: ['none'] }))).toEqual(['d3']);
  });

  it('акт дефектовки делит список надвое без «нет значения»', () => {
    expect(ids(applyEngineFacets(dated, { defectAct: ['yes'] }))).toEqual(['d1']);
    expect(ids(applyEngineFacets(dated, { defectAct: ['no'] }))).toEqual(['d2', 'd3']);
  });
});

// Этапы единого списка (владелец 01.10.2026). Было четыре ступени об одном и том же —
// «Последнее событие», «Дата события», «Последний этап работ», «Дата этапа работ» — плюс
// «Текущее состояние» (до 14.10.2026 — «Этап на заводе», до 19.10.2026 — «Где сейчас?»).
// Осталось две: «История» (проходил ли, без привязки к дате; подписи «Все этапы» с 12.10.2026
// и «История» с 19.10.2026) и «Дата этапа». Ступень «Последний этап» снята 07.10.2026
// (владелец: она берёт один последний этап и вводит в заблуждение — разрез по всему движению
// даёт «Текущее состояние»).
const stageCodeRows = [
  { id: 'c1', stageCodes: ['arrival', 'disassembly_defect', 'sborka'], lastStageCode: 'sborka', lastStageName: 'Сборка', lastStageAt: DAY_09 },
  { id: 'c2', stageCodes: ['arrival', 'disassembly_defect', 'sborka', 'obkatka'], lastStageCode: 'obkatka', lastStageName: 'Обкатка', lastStageAt: DAY_09 },
  { id: 'c3', stageCodes: [] },
] as unknown as EngineListItem[];

describe('ступени этапов: одна ступень «Этапы и место» (промт КАРМАНА #277)', () => {
  it('ступень по этапам одна: «История», «Этап ремонта» и «Текущее состояние» слиты', () => {
    // Три ступени об одном вопросе — из-за них цифры по этапам не сходились. Теперь ступень
    // по этапам одна, и ряд значений у неё один.
    expect(engineFacetById('stage')?.label).toBe('Этапы и место');
    expect(engineFacetById('hasStage')).toBeUndefined();
    expect(engineFacetById('repairStage')).toBeUndefined();
    expect(engineFacetById('factoryStage')).toBeUndefined();
  });

  it('объединённая ступень находит двигатель по ЛЮБОМУ пройденному этапу, а не только по последнему', () => {
    // Ключевая разница с прежней ступенью «Последний этап работ»: двигатель c2 дошёл до обкатки,
    // но и сборку проходил — «есть сборка» должно находить обоих, а «последний этап = сборка»
    // только c1. Иначе ступень молчала бы там, где оператор ищет именно прохождение этапа.
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stage:sborka'] }))).toEqual(['c1', 'c2']);
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stage:obkatka'] }))).toEqual(['c2']);
  });

  it('двигатель без этапов собирается в «этапов нет», и он же не попадает под выбор этапа', () => {
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['none'] }))).toEqual(['c3']);
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stage:sborka', 'none'] }))).toEqual(['c1', 'c2', 'c3']);
  });

  it('фильтра «Последний этап» больше нет — снят 07.10.2026 (берёт один последний этап, путает)', () => {
    expect(engineFacetById('lastStage')).toBeUndefined();
    // Старое состояние списка роумится: выбор снятой ступени не должен оживать и отбирать.
    expect(sanitizeEngineFacetSelection({ lastStage: ['stage:sborka'] })).toEqual({});
  });

  it('«Дата этапа» отбирается диапазоном по дате ПОСЛЕДНЕГО этапа, когда проходов нет', () => {
    // Старая история без строк проходов: остаётся `lastStageAt` — другого источника дат нет.
    expect(ids(applyEngineFacets(stageCodeRows, { stageDate: { from: '2026-09-07' } }))).toEqual(['c1', 'c2']);
    // Двигатель без даты в отбор по диапазону не попадает.
    expect(ids(applyEngineFacets(stageCodeRows, { stageDate: { from: '2026-01-01' } }))).toEqual(['c1', 'c2']);
  });

  it('«Дата этапа» — дата КОНКРЕТНОГО прохода: двигатель попадает в день, когда был ЛЮБОЙ его этап', () => {
    // Владелец 19.10.2026. d1 прошёл укладку 1 сентября и обкатку 9-го; прежний отбор по
    // `lastStageAt` нашёл бы его только 9-го, и вопрос «кто укладывал первого» остался бы без
    // ответа — а на экране это выглядело бы как «таких двигателей нет».
    const rows = [
      {
        id: 'd1',
        stageCodes: ['ukladka', 'obkatka'],
        stageDates: { ukladka: DAY_01, obkatka: DAY_09 },
        stageEntries: [
          { code: 'ukladka', name: 'Укладка', at: DAY_01, pass: 1 },
          { code: 'obkatka', name: 'Обкатка', at: DAY_09, pass: 1 },
        ],
        lastStageCode: 'obkatka',
        lastStageAt: DAY_09,
      },
      {
        id: 'd2',
        stageCodes: ['ukladka'],
        stageDates: { ukladka: DAY_09 },
        stageEntries: [{ code: 'ukladka', name: 'Укладка', at: DAY_09, pass: 1 }],
        lastStageCode: 'ukladka',
        lastStageAt: DAY_09,
      },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { stageDate: { from: '2026-09-01', to: '2026-09-01' } }))).toEqual(['d1']);
    expect(ids(applyEngineFacets(rows, { stageDate: { from: '2026-09-09', to: '2026-09-09' } }))).toEqual(['d1', 'd2']);
  });

  it('выбранный этап сужает даты: «Укладка» + чужой день двигатель не находит', () => {
    // Иначе отбор читался бы «проходил укладку когда-то и в этот день был где-то ещё» — на
    // экране это двигатель с датой чужого события, ровно та путаница, от которой уходили.
    const rows = [
      {
        id: 'd1',
        stageCodes: ['ukladka', 'obkatka'],
        stageDates: { ukladka: DAY_01, obkatka: DAY_09 },
        stageEntries: [
          { code: 'ukladka', name: 'Укладка', at: DAY_01, pass: 1 },
          { code: 'obkatka', name: 'Обкатка', at: DAY_09, pass: 1 },
        ],
        lastStageAt: DAY_09,
      },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { stage: ['stage:ukladka'], stageDate: { from: '2026-09-01', to: '2026-09-01' } }))).toEqual(['d1']);
    expect(ids(applyEngineFacets(rows, { stage: ['stage:ukladka'], stageDate: { from: '2026-09-09', to: '2026-09-09' } }))).toEqual([]);
  });

  it('один день ставит обе границы разом, а пустой день снимает отбор', () => {
    const day = setFacetDay({}, 'stageDate', '2026-09-01');
    expect(day).toEqual({ stageDate: { from: '2026-09-01', to: '2026-09-01' } });
    expect(setFacetDay(day, 'stageDate', '')).toEqual({});
    // Прочие ступени разовый день не трогает.
    expect(setFacetDay({ customer: ['CP1'], stageDate: { from: '2026-09-01' } }, 'stageDate', '2026-09-02')).toEqual({
      customer: ['CP1'],
      stageDate: { from: '2026-09-02', to: '2026-09-02' },
    });
  });

  it('«проходил» и «сейчас на этом этапе» — разные значения одной ступени', () => {
    // Внутри этапа остаются два разных вопроса (владелец: разница должна быть видимой и
    // выбираемой), но ряд значений — один: этап не выводится вторым списком.
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stageNow:obkatka'] }))).toEqual(['c2']);
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stageNow:sborka'] }))).toEqual(['c1']);
    // «Проходил» — шире: сборку проходивали оба.
    expect(ids(applyEngineFacets(stageCodeRows, { stage: ['stage:sborka'] }))).toEqual(['c1', 'c2']);
  });

  it('ряд ступеней полный и в порядке шаблона: новый этап виден до того, как в нём никого нет', () => {
    const options = engineFacetOptions(stageCodeRows, {}, 'stage');
    // Служебного этапа («Создание карточки двигателя») в ступенях нет: это отметка о
    // заведении карточки, а не этап ремонта (решение владельца 02.11.2026).
    expect(options[0]?.value).toBe('stage:arrival');
    expect(options.some((o) => o.value === 'stage:card_created')).toBe(false);
    expect(options.find((o) => o.value === 'stage:sborka')).toMatchObject({ label: 'Сборка' });
    expect(options.find((o) => o.value === 'none')).toMatchObject({ label: 'этапов нет' });
  });

  it('счётчик ступени считает двигатели по каждому их этапу', () => {
    // Строка с несколькими значениями засчитывается под каждым: счётчик отвечает на вопрос
    // «сколько двигателей проходили обкатку», а не «сколько строк в списке».
    const options = engineFacetOptions(stageCodeRows, {}, 'stage');
    expect(options.find((o) => o.value === 'stage:obkatka')?.count).toBe(1);
    expect(options.find((o) => o.value === 'stage:sborka')?.count).toBe(2);
  });

  it('у этапа есть пометка «сейчас» — сколько двигателей стоит на нём СЕЙЧАС', () => {
    const options = engineFacetOptions(stageCodeRows, {}, 'stage');
    const obkatka = options.find((o) => o.value === 'stage:obkatka');
    expect(obkatka?.now).toMatchObject({ value: 'stageNow:obkatka', count: 1 });
    // Отдельной строки в ряду нет — этап один (иначе «цифры по этапам не сходятся»).
    expect(options.some((o) => o.value.startsWith('stageNow:'))).toBe(false);
  });

  it('приёмка по рекламации ловится отбором «приёмка двигателя на завод» (владелец 11.11.2026)', () => {
    // «Приход по рекламации приравнивается к приемке двигателя на заводе»: выбрана
    // обычная приёмка — отбор находит и движок, приехавший по рекламации.
    const rows = [
      { id: 'r1', stageCodes: ['arrival', 'arrival_reclamation'], lastStageCode: 'arrival_reclamation', lastStageName: 'Приемка двигателя на завод по рекламации', lastStageAt: DAY_09 },
      { id: 'r2', stageCodes: ['arrival'], lastStageCode: 'arrival', lastStageName: 'Приемка двигателя на завод', lastStageAt: DAY_09 },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { stage: ['stage:arrival'] }))).toEqual(['r1', 'r2']);
    expect(ids(applyEngineFacets(rows, { stage: ['stage:arrival_reclamation'] }))).toEqual(['r1']);
    // И «сейчас на этапе» так же: приезд по рекламации виден и под обычной приёмкой.
    expect(ids(applyEngineFacets(rows, { stage: ['stageNow:arrival'] }))).toEqual(['r1', 'r2']);
    expect(ids(applyEngineFacets(rows, { stage: ['stageNow:arrival_reclamation'] }))).toEqual(['r1']);
  });

  it('в ступенях есть «приёмка по рекламации» — счётчик считает и обычную приёмку, и рекламационную', () => {
    const rows = [
      { id: 'r1', stageCodes: ['arrival_reclamation'], lastStageCode: 'arrival_reclamation', lastStageName: 'Приемка двигателя на завод по рекламации', lastStageAt: DAY_09 },
      { id: 'r2', stageCodes: ['arrival'], lastStageCode: 'arrival', lastStageName: 'Приемка двигателя на завод', lastStageAt: DAY_09 },
    ] as unknown as EngineListItem[];
    const options = engineFacetOptions(rows, {}, 'stage');
    expect(options.find((o) => o.value === 'stage:arrival_reclamation')).toMatchObject({
      label: 'Приемка на завод по рекламации',
      count: 1,
    });
    // Под «приёмкой» — оба: приёмка по рекламации отвечает на приёмку.
    expect(options.find((o) => o.value === 'stage:arrival')?.count).toBe(2);
  });

  it('B4: повторные проходы остаются видны внутри ступеней своих этапов', () => {
    const rows = [
      { id: 'd1', lastStageCode: 'obkatka', lastStageName: 'Обкатка', lastStageAt: DAY_09, lastStagePass: 1 },
      { id: 'd2', lastStageCode: 'obkatka', lastStageName: 'Обкатка', lastStageAt: DAY_09, lastStagePass: 2 },
    ] as unknown as EngineListItem[];
    // Этапный отбор показывает все обкатки, включая повторную.
    expect(ids(applyEngineFacets(rows, { stage: ['stageNow:obkatka'] }))).toEqual(['d1', 'd2']);
    // Счётчик повторов уехал под спойлер, но пометка «повторов N» осталась у этапа.
    const options = engineFacetOptions(rows, {}, 'stage');
    expect(options.find((o) => o.value === 'stage:obkatka')?.note).toBe('повторов 1');
  });

  it('у шаблона, заданного сервером, ряд и подписи берутся из него', () => {
    // Название этапа меняет владелец; ступень не должна показывать статичное имя шаблона.
    const custom = [{ code: 'sborka', name: 'Сборка узла', sortOrder: 50, sideBranch: false }] as unknown as RepairStageTemplate[];
    const options = engineFacetOptions(stageCodeRows, {}, 'stage', undefined, custom);
    expect(options.find((o) => o.value === 'stage:sborka')?.label).toBe('Сборка узла');
  });

  it('код этапа вне шаблона в ступень не попадает — иначе в списке появился бы чужой ключ', () => {
    const rows = [{ id: 'x1', stageCodes: ['выдуманный'], lastStageCode: 'выдуманный' }] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { stage: ['stage:выдуманный'] }))).toEqual([]);
    expect(ids(applyEngineFacets(rows, { stage: ['none'] }))).toEqual(['x1']);
  });

  it('ступень по этапам называется «Этапы и место»', () => {
    expect(engineFacetById('stage')?.label).toBe('Этапы и место');
  });
});

describe('«Текущее состояние» гасит «Дату этапа» (владелец 14.10.2026)', () => {
  it('активен, когда выбрано хоть одно значение', () => {
    expect(isFactoryStageActive({})).toBe(false);
    expect(isFactoryStageActive({ factoryStage: [] })).toBe(false);
    expect(isFactoryStageActive({ factoryStage: ['stage:ukladka'] })).toBe(true);
  });

  it('чистит период, но не трогает остальные ступени', () => {
    expect(stripStageDateWhenWhereNow({ factoryStage: ['stage:ukladka'], stageDate: { from: '2026-10-01' }, customer: ['CP1'] })).toEqual({
      factoryStage: ['stage:ukladka'],
      customer: ['CP1'],
    });
    // Без «Текущего состояния» период живёт.
    const sel = { stageDate: { from: '2026-10-01' } };
    expect(stripStageDateWhenWhereNow(sel)).toBe(sel);
  });

  it('в объединённой ступени вопрос «где сейчас» задают МЕСТА, а не этапы', () => {
    // «Утиль» — это место двигателя сейчас: период при нём не отвечает ни на что.
    expect(isFactoryStageActive({ stage: ['scrap'] })).toBe(true);
    expect(stripStageDateWhenWhereNow({ stage: ['scrap'], stageDate: { from: '2026-10-01' } })).toEqual({ stage: ['scrap'] });
    // Этап — другой вопрос («проходил»), и при нём период осмыслен.
    expect(isFactoryStageActive({ stage: ['stage:ukladka'] })).toBe(false);
    expect(isFactoryStageActive({ stage: ['stageNow:ukladka'] })).toBe(false);
    expect(stripStageDateWhenWhereNow({ stage: ['stage:ukladka'], stageDate: { from: '2026-10-01' } })).toEqual({
      stage: ['stage:ukladka'],
      stageDate: { from: '2026-10-01' },
    });
  });

  it('раскрытие в проходы — только вопрос про движение (этапы или период), не «где»', () => {
    expect(isStageEntriesActive({})).toBe(false);
    expect(isStageEntriesActive({ factoryStage: ['stage:ukladka'] })).toBe(false);
    expect(isStageEntriesActive({ factoryStage: ['stage:ukladka'], hasStage: ['stage:sborka'] })).toBe(false);
    expect(isStageEntriesActive({ hasStage: ['stage:sborka'] })).toBe(true);
    expect(isStageEntriesActive({ stageDate: { from: '2026-10-01' } })).toBe(true);
    // «Этап ремонта» — тоже вопрос про движение: в отчёте «Сейчас на заводе» выбранный этап
    // раскрывает список в строки-проходы (прежде это делала ступень «История» — отбор по
    // этапу в отчёте должен давать тот же результат, промт КАРМАНА #181).
    expect(isStageEntriesActive({ repairStage: ['repair:sborka'] })).toBe(true);
    expect(isStageEntriesActive({ factoryStage: ['scrap'], repairStage: ['repair:sborka'] })).toBe(false);
    // Объединённая ступень списка: этап — вопрос про движение.
    expect(isStageEntriesActive({ stage: ['stage:sborka'] })).toBe(true);
    expect(isStageEntriesActive({ stage: ['stageNow:sborka'] })).toBe(true);
    expect(isStageEntriesActive({ stage: ['scrap'] })).toBe(false);
  });

  it('ни одна ступень списка не предлагает значение этапа, которое предлагает другая', () => {
    // Задвоение этапов в выпадающем списке (жалоба владельца): один и тот же этап не должен
    // предлагаться двумя ступенями сразу. После слияния ступень по этапам одна — значит,
    // этап предлагает ровно одна ступень списка.
    const owners = new Map<string, string[]>();
    for (const facet of ENGINE_FACETS) {
      if (facet.kind !== 'values') continue;
      for (const option of facet.options ?? []) {
        if (!option.value.startsWith('stage:') && !option.value.startsWith('repair:')) continue;
        owners.set(option.value, [...(owners.get(option.value) ?? []), facet.id]);
      }
    }
    for (const [value, ids] of owners) {
      expect(ids, `этап «${value}» предлагают две ступени: ${ids.join(', ')}`).toHaveLength(1);
    }
    // Служебный этап в ряд не попадает ни в одну ступень.
    expect([...owners.keys()].some((v) => v.endsWith('card_created'))).toBe(false);
    // И в отчёте «Сейчас на заводе» ряд этапов тоже один (промт КАРМАНА #181).
    const reportOwners = new Map<string, string[]>();
    for (const facet of reportFacets()) {
      if (facet.kind !== 'values') continue;
      for (const option of facet.options ?? []) {
        if (!option.value.startsWith('stage:') && !option.value.startsWith('repair:')) continue;
        reportOwners.set(option.value, [...(reportOwners.get(option.value) ?? []), facet.id]);
      }
    }
    for (const [value, ids] of reportOwners) {
      expect(ids, `этап «${value}» предлагают две ступени отчёта: ${ids.join(', ')}`).toHaveLength(1);
    }
  });
});
// Владелец 16.09.2026: «в фильтре этапа нет обкатки» — ни один двигатель в ней не стоял, а ряд
// ступени собирался только из строк. Со справочником видов работ ряд полный и в его порядке.
const STAGE_TYPES = [
  { code: 'ukladka', name: 'Укладка', sortOrder: 10 },
  { code: 'sborka', name: 'Сборка', sortOrder: 30 },
  { code: 'obkatka', name: 'Обкатка', sortOrder: 40 },
];
const stageRows = [
  { id: 'f1', arrivalDate: DAY_05, lastSheetNode: 'Укладка', lastSheetTypeCode: 'ukladka', lastSheetAt: DAY_09 },
  { id: 'f2', arrivalDate: DAY_05, lastSheetNode: 'сборка', lastSheetAt: DAY_09 },
  { id: 'f3', arrivalDate: DAY_05 },
] as unknown as EngineListItem[];

describe('места двигателя — в объединённой ступени «Этапы и место»', () => {
  it('места из «Текущего состояния» стоят в ряду вместе с этапами (промт КАРМАНА #277)', () => {
    // Раньше места и этапы жили в разных ступенях, и этап выводился в двух списках сразу.
    // Теперь ступень одна: сначала этапы по линейке, потом места, и «этапов нет».
    const options = engineFacetOptions(stageRows, {}, 'stage', STAGE_TYPES);
    const values = options.map((o) => o.value);
    expect(values.slice(0, 2)).toEqual(['stage:arrival', 'stage:arrival_reclamation']);
    expect(values).toContain('scrap');
    expect(values).toContain('repaired');
    expect(values).toContain('sheet:obkatka');
    expect(values).toContain('arrived');
    expect(values[values.length - 1]).toBe('none');
    expect(options.find((o) => o.value === 'sheet:obkatka')).toMatchObject({ label: 'Обкатка', count: 0 });
    expect(options.find((o) => o.value === 'sheet:ukladka')?.count).toBe(1);
  });

  it('этап работ без кода узнаётся по имени и отбирается тем же ключом, что и в отчёте', () => {
    expect(engineFacetOptions(stageRows, {}, 'stage', STAGE_TYPES).find((o) => o.value === 'sheet:sborka')?.count).toBe(1);
    expect(ids(applyEngineFacets(stageRows, { stage: ['sheet:sborka'] }, STAGE_TYPES))).toEqual(['f2']);
  });

  it('вид работ вне справочника не теряется — идёт после ряда', () => {
    const rows = [...stageRows, { id: 'f4', arrivalDate: DAY_05, lastSheetNode: 'Покраска', lastSheetAt: DAY_09 }] as unknown as EngineListItem[];
    const options = engineFacetOptions(rows, {}, 'stage', STAGE_TYPES);
    const extra = options.find((o) => o.value === 'sheet:покраска');
    expect(extra).toMatchObject({ label: 'Покраска', count: 1 });
    // Вне ряда справочника вид работ идёт после мест, а не внутри этапов.
    expect(options.indexOf(extra!)).toBeGreaterThan(options.findIndex((o) => o.value === 'arrived'));
  });


  it('без справочника постоянные места всё равно в ряду, этапы работ — по строкам', () => {
    const values = engineFacetOptions(stageRows, {}, 'stage').map((o) => o.value);
    expect(values).toContain('scrap');
    expect(values).toContain('repaired');
    // Этап работ без кода получает ключ по имени — со справочником он стал бы `sheet:sborka`.
    expect(values.filter((v) => v.startsWith('sheet:')).sort()).toEqual(['sheet:ukladka', 'sheet:сборка']);
  });
});

// Срок ремонта (владелец 22.09.2026): «чтобы показывал горящие контракты… и добавить в фильтры
// нужных отчётов, чтобы по горящим двигателям можно было отфильтровать». Строка несёт крайний
// день и остаток дней готовыми (их считает listEngines от даты поступления и срока контракта) —
// ступень только раскладывает их по порогам подсветки.
const DEADLINE_ARRIVAL = Date.parse('2026-06-01T10:00:00');
// Срок контракта = (крайний день − поступление): 90 дней у C1 и 30 у C2. Пороги масштабируются,
// поэтому «горит» у короткого контракта начинается раньше по остатку, чем у длинного.
const due = (days: number) => DEADLINE_ARRIVAL + days * 86_400_000;

const deadlineRows = [
  // 90 дней: осталось 25 из 90 — прошло больше половины, но до красной зоны (20) ещё не дошло.
  { id: 'w1', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: 25 },
  // 90 дней: осталось 20 — ровно порог «горит», и просрочка туда же.
  { id: 'w2', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: 20 },
  { id: 'w3', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: -5 },
  // 90 дней: осталось 70 — в сроке.
  { id: 'w4', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: 70 },
  // 30 дней: остаток тот же 20, но у короткого контракта это ещё «в сроке» (красная зона — 7).
  { id: 'w5', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(30), daysLeftForRepair: 20 },
  // Двигатель не приехал: срок не от чего считать.
  { id: 'w6' },
  // Ремонт закончен — отсчёт погашен, даже если день уже вышел.
  { id: 'w7', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), statusFlags: { status_repaired: true } },
  // Этап «Обкатка» гасит отсчёт и без флага (шаг 8), «Сборка» — нет.
  { id: 'w8', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), lastStageCode: 'obkatka', lastStageAt: DEADLINE_ARRIVAL },
  { id: 'w9', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: -5, lastStageCode: 'sborka', lastStageAt: DEADLINE_ARRIVAL },
] as unknown as EngineListItem[];

describe('ступень «Срок ремонта»', () => {
  it('раскладывает горящие, близкие к сроку и спокойные двигатели', () => {
    expect(engineFacetById('repairDeadline')?.label).toBe('Срок ремонта');
    expect(ids(applyEngineFacets(deadlineRows, { repairDeadline: ['danger'] }))).toEqual(['w2', 'w3', 'w9']);
    expect(ids(applyEngineFacets(deadlineRows, { repairDeadline: ['warning'] }))).toEqual(['w1']);
    expect(ids(applyEngineFacets(deadlineRows, { repairDeadline: ['ok'] }))).toEqual(['w4', 'w5']);
  });

  it('двигатель без даты поступления и законченный ремонт стоят отдельно', () => {
    expect(ids(applyEngineFacets(deadlineRows, { repairDeadline: ['no_arrival'] }))).toEqual(['w6']);
    expect(ids(applyEngineFacets(deadlineRows, { repairDeadline: ['done'] }))).toEqual(['w7', 'w8']);
  });

  it('ряд значений полный и идёт от срочного к спокойному', () => {
    const options = engineFacetOptions(deadlineRows, {}, 'repairDeadline');
    expect(options.map((o) => o.value)).toEqual(['danger', 'warning', 'ok', 'stale', 'no_arrival', 'done']);
    expect(options.map((o) => o.label)).toEqual(['горит', 'скоро', 'в сроке', 'без движения', 'без даты поступления', 'ремонт закончен']);
    // «Без движения» пуст: ни у одной строки выше нет даты последней работы, и это прежнее
    // поведение — без сведений о работах карточку забытой не объявляем.
    expect(options.map((o) => o.count)).toEqual([3, 1, 2, 0, 1, 2]);
  });
});

// Индикатор ограничен двигателями, по которым реально работают (владелец 22.09.2026): вышедший
// срок у брошенной карточки — это незакрытый учёт, а не срыв ремонта. Порог общий
// (`COUNTDOWN_STALE_DAYS`), «сегодня» ступень берёт сама — поэтому даты работ здесь от текущего дня.
const daysAgo = (days: number) => Date.now() - days * 86_400_000;

const staleRows = [
  // Просрочен и 90 дней без единой работы — «без движения», а не «горит».
  { id: 's1', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: -5, lastActivityAt: daysAgo(90) },
  // Просрочен, но работали на днях — горит по-прежнему.
  { id: 's2', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: -5, lastActivityAt: daysAgo(3) },
  // В сроке и без работ 90 дней — остаётся «в сроке»: спокойное состояние в «без движения» не превращаем.
  { id: 's3', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: 70, lastActivityAt: daysAgo(90) },
  // Сведений о работах нет — прежнее поведение, карточка остаётся горящей.
  { id: 's4', arrivalDate: DEADLINE_ARRIVAL, repairDueDate: due(90), daysLeftForRepair: -5 },
] as unknown as EngineListItem[];

describe('ступень «Срок ремонта»: забытые карточки', () => {
  it('просроченный без работ уходит в «без движения», со свежей работой — остаётся горящим', () => {
    expect(ids(applyEngineFacets(staleRows, { repairDeadline: ['stale'] }))).toEqual(['s1']);
    expect(ids(applyEngineFacets(staleRows, { repairDeadline: ['danger'] }))).toEqual(['s2', 's4']);
  });

  it('«в сроке» без работ остаётся «в сроке» — гасить там нечего', () => {
    expect(ids(applyEngineFacets(staleRows, { repairDeadline: ['ok'] }))).toEqual(['s3']);
  });
});

// Повторный заезд (владелец 22.09.2026): «чтобы потом в отчётах мы могли разобрать, где старый
// заезд, где новый». Роль заезда строка несёт готовой — ступень её только раскладывает.
const arrivalRows = [
  { id: 'r1', engineNumber: '77', arrival: { role: 'archived', index: 1, total: 2, year: 2025 } },
  { id: 'r2', engineNumber: '77', arrival: { role: 'current', index: 2, total: 2, year: 2026 } },
  { id: 'r3', engineNumber: '78' },
] as unknown as EngineListItem[];

describe('ступень «Заезд»', () => {
  it('отбирает свежий и архивный заезд врозь, а двигатель без заездов — «единственный»', () => {
    expect(engineFacetById('arrival')?.label).toBe('Заезд');
    expect(ids(applyEngineFacets(arrivalRows, { arrival: ['current'] }))).toEqual(['r2']);
    expect(ids(applyEngineFacets(arrivalRows, { arrival: ['archived'] }))).toEqual(['r1']);
    expect(ids(applyEngineFacets(arrivalRows, { arrival: ['single'] }))).toEqual(['r3']);
  });

  it('ряд значений полный и в порядке свежий → архивный → единственный', () => {
    const options = engineFacetOptions(arrivalRows, {}, 'arrival');
    expect(options.map((o) => o.value)).toEqual(['current', 'archived', 'single']);
    expect(options.map((o) => o.label)).toEqual(['свежий', 'архивный', 'единственный']);
    expect(options.map((o) => o.count)).toEqual([1, 1, 1]);
  });
});

// Вид двигателя (ГОЗ / гражданский) — ступень списка (владелец 18.11.2026): отдельно военка,
// отдельно гражданка, и двигатели без вида отбираются отдельным значением, а не молча
// выпадают из отбора.
const kindRows = [
  { id: 'k1', engineNumber: '1', kind: 'military' },
  { id: 'k2', engineNumber: '2', kind: 'military' },
  { id: 'k3', engineNumber: '3', kind: 'civil' },
  { id: 'k4', engineNumber: '4', kind: null },
] as unknown as EngineListItem[];

describe('ступень «Вид» — ГОЗ / гражданский / вид не задан', () => {
  it('ряд полный: вид, которого нет ни на одном двигателе, из фильтра не исчезает', () => {
    const options = engineFacetOptions(kindRows, {}, 'kind');
    expect(options.map((o) => o.value)).toEqual(['military', 'civil', 'none']);
    // Подпись в ступени — короткая («Гражд.»): в кнопке панели фильтров длинное
    // «Гражданский» не влезает (промт КАРМАНА #163). Полная подпись остаётся в
    // карточках и печати.
    expect(options.map((o) => o.label)).toEqual(['ГОЗ', 'Гражд.', 'Вид не задан']);
  });

  it('счётчики считаются по тем же правилам, что и остальные ступени', () => {
    const options = engineFacetOptions(kindRows, {}, 'kind');
    expect(options.map((o) => o.count)).toEqual([2, 1, 1]);
  });

  it('выбор вида отбирает ровно его двигатели, а «без вида» — тех, у кого вида нет', () => {
    expect(ids(applyEngineFacets(kindRows, { kind: ['military'] }))).toEqual(['k1', 'k2']);
    expect(ids(applyEngineFacets(kindRows, { kind: ['civil'] }))).toEqual(['k3']);
    expect(ids(applyEngineFacets(kindRows, { kind: ['none'] }))).toEqual(['k4']);
  });
});

// Промт КАРМАНА #181: в списке двигателей появилась ступень «Этап ремонта», а этап ремонта
// ушёл из «Текущего состояния». Промт КАРМАНА #277 слил «Историю», «Этап ремонта» и
// «Текущее состояние» в одну ступень — но ОТЧЁТ «Сейчас на заводе» на своём наборе
// остался: там ступень «Этап ремонта» отбирает этап САМОЙ строки-прохода.
describe('ступень «Этап ремонта» в отчёте «Сейчас на заводе» (промт КАРМАНА #181)', () => {
  const stageRows2 = [
    { id: 's1', lastStageCode: 'ukladka', lastStageName: 'Укладка вала', lastStageAt: DAY_09 },
    { id: 's2', lastStageCode: 'sborka', lastStageName: 'Сборка двигателя', lastStageAt: DAY_09 },
    { id: 's3', lastStageCode: 'card_created', lastStageName: 'Создание карточки двигателя', lastStageAt: DAY_09 },
    { id: 's4' },
  ] as unknown as EngineListItem[];

  it('ступень называется «Этап ремонта» и ряд её — этапы из справочника шаблонов', () => {
    const facet = reportFacets().find((f) => f.id === 'repairStage');
    expect(facet?.label).toBe('Этап ремонта');
    const options = facetOptions(reportFacets(), stageRows2, {}, 'repairStage');
    expect(options[0]?.value).toBe('repair:arrival');
    expect(options.some((o) => o.value === 'repair:card_created')).toBe(false);
    expect(options.find((o) => o.value === 'repair:ukladka')).toMatchObject({ label: 'Укладка вала', count: 1 });
  });

  it('отбирает двигатель по ТЕКУЩЕМУ этапу ремонта', () => {
    expect(ids(applyFacets(reportFacets(), stageRows2, { repairStage: ['repair:ukladka'] }))).toEqual(['s1']);
    expect(ids(applyFacets(reportFacets(), stageRows2, { repairStage: ['repair:sborka'] }))).toEqual(['s2']);
  });

  it('служебный этап и двигатель без этапа под отбор не попадают', () => {
    expect(ids(applyFacets(reportFacets(), stageRows2, { repairStage: ['repair:card_created'] }))).toEqual([]);
    expect(ids(applyFacets(reportFacets(), stageRows2, { repairStage: ['repair:ukladka'] }))).not.toContain('s4');
  });

  it('этап строки важнее последнего этапа двигателя (проход отчёта «Сейчас на заводе»)', () => {
    const passage = [{ id: 'p1', lastStageCode: 'obkatka', rowStageCode: 'ukladka' }] as unknown as EngineListItem[];
    expect(ids(applyFacets(reportFacets(), passage, { repairStage: ['repair:ukladka'] }))).toEqual(['p1']);
    expect(ids(applyFacets(reportFacets(), passage, { repairStage: ['repair:obkatka'] }))).toEqual([]);
  });

  it('старый выбор этапа в «Текущем состоянии» переезжает в «Этап ремонта» сам', () => {
    const migrated = migrateEngineFacetSelection({ factoryStage: ['stage:ukladka'] });
    expect(migrated.factoryStage).toBeUndefined();
    expect(migrated.repairStage).toEqual(['repair:ukladka']);
    // Прочие места ступени не трогаются.
    const mixed = migrateEngineFacetSelection({ factoryStage: ['scrap', 'stage:ukladka'], customer: ['c1'] });
    expect(mixed.factoryStage).toEqual(['scrap']);
    expect(mixed.repairStage).toEqual(['repair:ukladka']);
    expect(mixed.customer).toEqual(['c1']);
  });

  it('в отчёте «Сейчас на заводе» ступени «История» больше нет — этап один', () => {
    // Отчёт отдаёт ступень «Этап ремонта», а «История» убрана: один и тот же этап в
    // выпадающем списке выводился дважды, второй раз нерабочим (жалоба владельца).
    const dropped = migrateEngineFacetSelection({ hasStage: ['stage:ukladka'] }, { dropHistory: true });
    expect(dropped.hasStage).toBeUndefined();
    expect(dropped.repairStage).toEqual(['repair:ukladka']);
  });

  it('этап ремонта НЕ в ряду «Текущего состояние» — ряд этапов один', () => {
    const options = facetOptions(reportFacets(), stageRows2, {}, 'factoryStage');
    expect(options.some((o) => o.value.startsWith('stage:'))).toBe(false);
    expect(options.some((o) => o.value.startsWith('repair:'))).toBe(false);
  });
});

// Промт КАРМАНА #277: сохранённый выбор при слиянии трёх ступеней в одну переезжает сам —
// иначе фильтр у оператора включится «в никуда» или пропадёт молча.
describe('переезд сохранённого выбора при слиянии ступеней (промт КАРМАНА #277)', () => {
  it('«История» переезжает в «Этапы и место» тем же значением', () => {
    const migrated = migrateEngineListFacetSelection({ hasStage: ['stage:ukladka'] });
    expect(migrated.hasStage).toBeUndefined();
    expect(migrated.stage).toEqual(['stage:ukladka']);
  });

  it('«Этап ремонта» переезжает как «СЕЙЧАС на этом этапе» — смысл отбора не расширяется', () => {
    const migrated = migrateEngineListFacetSelection({ repairStage: ['repair:ukladka'] });
    expect(migrated.repairStage).toBeUndefined();
    expect(migrated.stage).toEqual(['stageNow:ukladka']);
  });

  it('«Текущее состояние» переезжает местами, а этапы внутри — как «сейчас на этапе»', () => {
    const migrated = migrateEngineListFacetSelection({ factoryStage: ['scrap', 'stage:ukladka'] });
    expect(migrated.factoryStage).toBeUndefined();
    expect(migrated.stage).toEqual(['scrap', 'stageNow:ukladka']);
  });

  it('прочие ступени не трогаются, а уже выбранное в «Этапах» не теряется', () => {
    const migrated = migrateEngineListFacetSelection({ customer: ['c1'], stage: ['stage:sborka'], hasStage: ['stage:ukladka'] });
    expect(migrated.customer).toEqual(['c1']);
    expect(migrated.stage).toEqual(['stage:sborka', 'stage:ukladka']);
  });

  it('пустой выбор миграцию не портит', () => {
    expect(migrateEngineListFacetSelection(undefined)).toEqual({});
    expect(migrateEngineListFacetSelection({ customer: ['c1'] })).toEqual({ customer: ['c1'] });
  });
});

// Лишние ступени списка уходят под спойлер (промт КАРМАНА #277): в основном ряду кнопок их
// нет, но они остаются в наборе — значит, счётчик активных ступеней их считает.
describe('лишние ступени списка — под спойлер (промт КАРМАНА #277)', () => {
  it('в основном ряду их нет, а в наборе они есть', () => {
    const secondary = ENGINE_FACETS.filter((f) => f.secondary).map((f) => f.id);
    expect(secondary.sort()).toEqual([
      'arrival',
      'reclamationAccepted',
      'reclamationShipped',
      'repairStartedDate',
      'repairedDate',
    ]);
  });

  it('ступени «Повторный заход» в фильтрах больше нет — она ничего не отсеивает', () => {
    expect(ENGINE_FACETS.some((f) => f.id === 'hasRepeatPass')).toBe(false);
    expect(activeEngineFacetCount({ hasRepeatPass: ['repeat'] } as unknown as Parameters<typeof activeEngineFacetCount>[0])).toBe(0);
    const rows = [
      { id: 'r1', lastStageCode: 'obkatka', lastStageName: 'Обкатка', lastStageAt: DAY_09, lastStagePass: 1 },
      { id: 'r2', lastStageCode: 'obkatka', lastStageName: 'Обкатка', lastStageAt: DAY_09, lastStagePass: 2 },
    ] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { hasRepeatPass: ['first'] } as unknown as Parameters<typeof applyEngineFacets>[1]))).toEqual(['r1', 'r2']);
    // Старое сохранённое значение снимается переездом выбора.
    expect(migrateEngineListFacetSelection({ hasRepeatPass: ['first'], customer: ['c1'] })).toEqual({ customer: ['c1'] });
  });

  it('выбор спрятанной ступени считается активной ступенью', () => {
    expect(activeEngineFacetCount({ arrival: ['current'] })).toBe(1);
  });

  it('спрятанные ступени по-прежнему отбирают', () => {
    const rows = [{ id: 'r1', arrival: { role: 'archived', index: 1, total: 2, year: 2025 } }] as unknown as EngineListItem[];
    expect(ids(applyEngineFacets(rows, { arrival: ['archived'] }))).toEqual(['r1']);
  });
});

describe('ступень «На заводе» — по истории этапов (владелец 09.12.2026)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  // Три случая, которые прежнее правило («есть дата прихода и нет даты отгрузки»)
  // различало неверно.
  const atPlantRows = [
    // приехал и в ремонте — на заводе
    { id: 'p1', arrivalDate: 5 * DAY, stageEntries: [{ code: 'arrival', name: 'Приемка', at: 5 * DAY, pass: 1 }, { code: 'ukladka', name: 'Укладка', at: 7 * DAY, pass: 1 }] },
    // приехал и уехал — на заводе его нет
    { id: 'p2', arrivalDate: 5 * DAY, stageEntries: [{ code: 'arrival', name: 'Приемка', at: 5 * DAY, pass: 1 }, { code: 'shipped', name: 'Отгрузка', at: 9 * DAY, pass: 1 }] },
    // не приезжал — на заводе его тоже нет
    { id: 'p3', stageEntries: [{ code: 'ukladka', name: 'Укладка', at: 7 * DAY, pass: 1 }] },
    // приход и отгрузка одной датой (дневная гранулярность) — уже не на заводе
    { id: 'p4', arrivalDate: 5 * DAY, shippingDate: 5 * DAY },
  ] as unknown as EngineListItem[];

  it('ступень называется «На заводе» и в ней ОДИН вариант', () => {
    expect(engineFacetById('presence')?.label).toBe('На заводе');
    const options = engineFacetOptions(atPlantRows, {}, 'presence');
    expect(options.map((o) => o.value)).toEqual(['on_site']);
    expect(options[0]?.label).toBe('на заводе');
  });

  it('счётчик считает по истории этапов, а не по одному признаку карточки', () => {
    // Прежде сюда попадали и «не приезжал», и «уехал по истории» — счётчик врал.
    const options = engineFacetOptions(atPlantRows, {}, 'presence');
    expect(options[0]?.count).toBe(1);
  });

  it('отбор по ступени оставляет только тех, кто на заводе', () => {
    const out = applyEngineFacets(atPlantRows, { presence: ['on_site'] });
    expect(ids(out)).toEqual(['p1']);
  });

  it('старое значение «отгружен» переезжает, а не остаётся в пустоту', () => {
    // Санитайзер значения ступеней не проверяет: без переезда отбор молча дал бы пустой
    // список.
    expect(migrateEngineListFacetSelection({ presence: ['shipped'] }).presence).toBeUndefined();
    expect(migrateEngineListFacetSelection({ presence: ['on_site'] }).presence).toEqual(['on_site']);
  });
});

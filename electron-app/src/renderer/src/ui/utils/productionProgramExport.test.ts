import { describe, expect, it } from 'vitest';

import { productionProgramNumbering, productionProgramNumberingPlan } from '@matricarmz/shared';

import {
  buildProductionProgramClipboardText,
  buildProductionProgramExportRows,
  buildProductionProgramExportSpec,
} from './productionProgramExport.js';
import { productionProgramPrintHtml } from './productionProgramPrintHtml.js';

// Выгрузка плана ПП в Word/Excel и в буфер обмена (промты КАРМАНА #50/#51).
//
// Что тут важно: файл собирается из ТОЙ ЖЕ модели печати, что и лист, поэтому
// проверяем не «как выглядит файл», а совпадение чисел, блоков и подписей с
// планом: сквозной «№ п/п», номер внутри договора, шапки групп, подписи.
// Расхождение здесь — это «на бумаге одно, в Excel другое».
//
// Промт КАРМАНА #876, п.5–6: файл повторяет лист (группы, шапки, составной
// номер, блок подписей), а столбца «Организация» в нём больше нет — он
// дублировал шапку группы.

const INPUT = {
  title: 'ПРОИЗВОДСТВЕННАЯ ПРОГРАММА (ЦЕХ № 1)',
  shop: 'Цех № 1',
  period: { start: Date.UTC(2026, 10, 1, 12), end: Date.UTC(2026, 10, 15, 12) },
  rows: [
    {
      id: 'r1',
      contractId: 'c1',
      groupLabel: 'ООО «Заказчик» № 125/2026',
      contractKind: 'military' as const,
      engineId: 'e1',
      engineMark: 'Д-245',
      engineNumber: '001',
      state: 'restoration',
      note: '',
    },
    {
      id: 'r2',
      contractId: 'c1',
      groupLabel: 'ООО «Заказчик» № 125/2026',
      contractKind: 'military' as const,
      engineId: 'e2',
      engineMark: 'Д-245',
      engineNumber: '002',
      state: 'repairable',
      note: 'ждать деталь',
    },
    {
      id: 'r3',
      contractId: 'c2',
      groupLabel: 'АО «Второй заказчик» № 7/2026',
      contractKind: 'civil' as const,
      engineId: 'e3',
      engineMark: 'Д-245',
      engineNumber: '003',
      state: 'capital_repair',
      note: '',
    },
  ],
  engines: [
    {
      id: 'e1',
      engineNumber: '001',
      engineBrand: 'Д-245',
      customerName: 'ООО «Заказчик»',
      contractName: '125/2026',
      statusFlags: { status_repaired: true },
      lastStageCode: 'otk',
      lastStageAt: Date.UTC(2026, 10, 13, 12),
    },
    {
      id: 'e2',
      engineNumber: '002',
      engineBrand: 'Д-245',
      customerName: 'ООО «Заказчик»',
      contractName: '125/2026',
      statusFlags: { status_customer_sent: true },
      shippingDate: Date.UTC(2026, 10, 12, 12),
    },
    {
      id: 'e3',
      engineNumber: '003',
      engineBrand: 'Д-245',
      customerName: 'АО «Второй заказчик»',
      contractName: '7/2026',
      statusFlags: {},
    },
  ] as never[],
};

describe('выгрузка плана производственной программы', () => {
  it('строки идут в порядке групп, сквозной номер — по позиции', () => {
    const rows = buildProductionProgramExportRows(INPUT as never);
    expect(rows.map((r) => r.orderNo)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.inContractNo)).toEqual([1, 2, 1]);
    // Составной номер — одна строка, как на листе: «сквозной / внутри договора».
    expect(rows.map((r) => r.number)).toEqual(['1 / 1', '2 / 2', '3 / 1']);
  });

  it('позиция, состояние и примечание — как на экране (подпись, а не значение из базы)', () => {
    const rows = buildProductionProgramExportRows(INPUT as never);
    expect(rows[0]?.item).toBe('Д-245 001');
    expect(rows[0]?.state).toBe('Восстановление');
    expect(rows[1]?.note).toBe('ждать деталь');
    expect(rows[2]?.state).toBe('Капитальный ремонт');
  });

  it('столбца «Организация» в выгрузке нет — он дублировал шапку группы', () => {
    const { spec } = buildProductionProgramExportSpec(INPUT as never);
    expect(spec.columns.map((c) => c.label)).not.toContain('Организация');
    expect(spec.columns.map((c) => c.label)).not.toContain('Договор');
    // Шапка группы (организация и договор) осталась — в файле она есть.
    expect(spec.groups?.map((g) => g.label)).toEqual([
      'ООО «Заказчик» № 125/2026',
      'АО «Второй заказчик» № 7/2026',
    ]);
  });

  it('этап у отгруженного без строки этапа — «Отгружен», а не пусто', () => {
    const rows = buildProductionProgramExportRows(INPUT as never);
    // У e2 этапа нет, но он отгружен: на листе гриф «Отгружен» — в файле должно быть то же.
    expect(rows[1]?.stage).toBe('Отгружен');
    // У e3 нет ни этапа, ни отгрузки — пусто, а не выдуманный гриф.
    expect(rows[2]?.stage).toBe('');
  });

  it('спека для общего экспортёра: составной номер первым, блок подписей на месте', () => {
    const { spec } = buildProductionProgramExportSpec(INPUT as never);
    expect(spec.columns.map((c) => c.label)).toEqual([
      '№ п/п',
      'Готовая продукция',
      'Состояние',
      'Этап',
      'Примечание',
    ]);
    expect(spec.rows).toHaveLength(3);
    expect(spec.rows[0]?.[0]).toBe('1 / 1');
    expect(spec.filters.some((f) => f.includes('Цех № 1'))).toBe(true);
    expect(spec.filters.some((f) => f.includes('Готовая продукция в плане: 3'))).toBe(true);
    // Блок подписей — как на листе (промт КАРМАНА #876, п.5).
    expect(spec.signatures?.map((s) => s.caption)).toContain('Коммерческий директор');
  });

  it('марка и номер — живые (карточка), снимок строки — запасной вариант', () => {
    // Карточка двигателя переименована после того, как строка попала в план:
    // план не живёт отдельной жизнью — показываем живое, снимок только как запасной.
    const stale = buildProductionProgramExportRows({
      ...INPUT,
      rows: [
        {
          id: 'r1',
          contractId: 'c1',
          groupLabel: 'ООО «Заказчик» № 125/2026',
          engineId: 'e1',
          engineMark: 'СТАРЫЙ',
          engineNumber: 'СТАРЫЙ-001',
          state: 'restoration',
          note: '',
        },
        {
          id: 'r2',
          contractId: 'c1',
          groupLabel: 'ООО «Заказчик» № 125/2026',
          engineId: 'e9',
          engineMark: 'ИЗ СНИМКА',
          engineNumber: 'ИЗ-СНИМКА-002',
          state: 'restoration',
          note: '',
        },
      ],
      engines: [
        { id: 'e1', engineBrand: 'Д-245', engineNumber: '001', statusFlags: {} },
        // Карточки e9 нет (двигатель уехал из картотеки) — показываем снимок строки.
      ] as never[],
    } as never);
    expect(stale[0]?.item).toBe('Д-245 001');
    expect(stale[1]?.item).toBe('ИЗ СНИМКА ИЗ-СНИМКА-002');
  });

  it('буфер обмена: шапка и строки через табуляцию — вставится таблицей', () => {
    const text = buildProductionProgramClipboardText(INPUT as never);
    const lines = text.split('\n');
    expect(lines[0]).toBe('№ п/п\tГотовая продукция\tСостояние\tЭтап\tПримечание');
    // Шапка группы идёт между строками — как на листе и в файле.
    expect(lines[1]).toBe('— ООО «Заказчик» № 125/2026 —');
    expect(lines[2]?.startsWith('1 / 1\t')).toBe(true);
    expect(lines[2]).toContain('Д-245 001');
  });

  it('буфер обмена режет длинный список и говорит об этом', () => {
    const text = buildProductionProgramClipboardText(INPUT as never, 2);
    const lines = text.split('\n');
    expect(lines[lines.length - 1]).toContain('и ещё 1 строк');
  });
});

/**
 * Файл и лист считают номер одинаково (промт КАРМАНА #104).
 *
 * Прежде номер внутри договора считался в трёх местах: на экране — доменом, в
 * файле выгрузки — `index + 1`, в печати — его не было вовсе. Теперь считалка
 * одна (`productionProgramNumberingCounters`), и этот сторож не даёт разъезду
 * вернуться: строка в Excel, строка на листе и строка на экране обязаны нести
 * одно и то же число.
 */
describe('лист, файл и экран считают номер по одному правилу', () => {
  /**
   * Номера напечатанного листа: у строки первая ячейка — сквозной номер,
   * вторая — номер внутри договора (заказ 07.12.2026: номер разделён на две
   * колонки; раньше это была одна ячейка «сквозной / в договоре»).
   */
  function printedNumbers(html: string): { global: string; inContract: string }[] {
    return html
      .split('</tr>')
      .filter((row) => row.includes('padding:3px 4px'))
      .map((row) => {
        const cells = row.split('<td').slice(1);
        const text = (cell: string): string =>
          cell.replace(/^[^>]*>/, '').replace(/<\/td>[\s\S]*$/, '').trim();
        return { global: text(cells[0] ?? ''), inContract: text(cells[1] ?? '') };
      });
  }

  it('«№ в договоре» в файле совпадает с номером на листе — построчно', () => {
    const rows = buildProductionProgramExportRows(INPUT as never);
    const printed = printedNumbers(productionProgramPrintHtml(INPUT as never));

    expect(printed.map((cell) => cell.global)).toEqual(['1', '2', '3']);
    expect(printed.map((cell) => cell.inContract)).toEqual(['1', '2', '1']);
    expect(rows.map((row) => row.inContractNo)).toEqual([1, 2, 1]);
    expect(printed.map((cell) => cell.inContract)).toEqual(
      rows.map((row) => String(row.inContractNo)),
    );
    expect(printed.map((cell) => cell.global)).toEqual(rows.map((row) => String(row.orderNo)));
  });

  it('номер на экране совпадает с номером в файле и на листе', () => {
    const rows = buildProductionProgramExportRows(INPUT as never);
    const numbering = productionProgramNumbering(INPUT.rows);
    const printed = printedNumbers(productionProgramPrintHtml(INPUT as never));

    rows.forEach((row, index) => {
      const screen = numbering.get(INPUT.rows[index]!.id);
      expect(row.orderNo, 'сквозной номер').toBe(screen?.global);
      expect(row.inContractNo, 'номер внутри договора').toBe(screen?.inContract);
      expect(printed[index]?.global, 'сквозной номер на листе').toBe(String(row.orderNo));
      expect(printed[index]?.inContract, 'номер внутри договора на листе').toBe(
        String(row.inContractNo),
      );
    });
  });

  it('после перестановки строк номер внутри договора пересчитывается во всех трёх местах', () => {
    const swappedRows = [INPUT.rows[1]!, INPUT.rows[0]!, INPUT.rows[2]!];
    const swapped = {
      ...INPUT,
      rows: swappedRows,
    } as never;

    const rows = buildProductionProgramExportRows(swapped);
    const printed = printedNumbers(productionProgramPrintHtml(swapped));
    const numbering = productionProgramNumbering(swappedRows);

    // Первой в договоре стала «r2» — её номер внутри договора — 1.
    expect(rows.map((row) => row.inContractNo)).toEqual([1, 2, 1]);
    expect(printed.map((cell) => cell.global)).toEqual(['1', '2', '3']);
    expect(printed.map((cell) => cell.inContract)).toEqual(['1', '2', '1']);
    expect(numbering.get('r2')?.inContract).toBe(1);
    expect(numbering.get('r1')?.inContract).toBe(2);
  });
});

/**
 * Сквозной «№ п/п» на разобранных договорах (промт КАРМАНА #167).
 *
 * Жалоба владельца: сквозной номер в производственной программе собирался в
 * разнобой. Причина: номер считался по позиции строки в ПЛОСКОМ массиве, а
 * показ идёт по ГРУППАМ (договор → строки). Строки одного договора в плоском
 * массиве разбросаны — и показ их собирал вместе, а номер оставался привязан к
 * плоской позиции. На экране выходило 1, 2, 3, 8, 18, 19, 7…
 *
 * Скелет ниже — форма боевой программы «Производственная программа (Цех №2)»
 * (16–30.11.2026): 23 строки, пять договоров, строки договора вернулись после
 * чужого блока. Данные вымышленные (канон репозитория), форма — боевая.
 */
describe('сквозной номер на разобранных договорах', () => {
  const LABELS: Record<string, string> = {
    A: 'Заказчик А · 111/2026',
    B: 'Заказчик Б · 222/2026',
    C: 'Заказчик В · 333/2026',
    D: 'Заказчик Г · 444/2026',
    E: 'Заказчик Д · 555/2026',
  };
  const SKELETON = [
    'A', 'A', 'A', 'A', 'A', 'A',
    'B',
    'A',
    'B',
    'C', 'C',
    'D',
    'C', 'C',
    'D', 'D', 'D',
    'A', 'A',
    'E',
    'D',
    'C',
    'D',
  ] as const;

  const SCATTERED_ROWS = SKELETON.map((letter, index) => ({
    id: `r${index + 1}`,
    contractId: `contract-${letter}`,
    groupLabel: LABELS[letter] ?? 'Заказчик',
    engineId: `e${index + 1}`,
    engineMark: 'Д-245',
    engineNumber: String(index + 1).padStart(3, '0'),
    state: 'restoration',
    note: '',
    /** Сохранённый номер строки — снимок с сервера, он номерами быть не должен. */
    orderNo: (index % 4) + 1,
  }));

  const SCATTERED = {
    title: 'ПРОИЗВОДСТВЕННАЯ ПРОГРАММА (ЦЕХ № 1)',
    shop: 'Цех № 1',
    period: { start: Date.UTC(2026, 10, 1, 12), end: Date.UTC(2026, 10, 15, 12) },
    rows: SCATTERED_ROWS,
    engines: SCATTERED_ROWS.map((row) => ({
      id: row.engineId,
      engineNumber: row.engineNumber,
      engineBrand: row.engineMark,
      statusFlags: {},
    })) as never[],
  };

  /**
   * Номера напечатанного листа: у строки первая ячейка — сквозной номер,
   * вторая — номер внутри договора (заказ 07.12.2026: номер разделён на две
   * колонки; раньше это была одна ячейка «сквозной / в договоре»).
   */
  function printedNumbers(html: string): { global: string; inContract: string }[] {
    return html
      .split('</tr>')
      .filter((row) => row.includes('padding:3px 4px'))
      .map((row) => {
        const cells = row.split('<td').slice(1);
        const text = (cell: string): string =>
          cell.replace(/^[^>]*>/, '').replace(/<\/td>[\s\S]*$/, '').trim();
        return { global: text(cells[0] ?? ''), inContract: text(cells[1] ?? '') };
      });
  }

  it('экран: сквозной номер идёт подряд по порядку показа', () => {
    const plan = productionProgramNumberingPlan(SCATTERED_ROWS);
    const shown = plan.displayOrder.map((index) => plan.global[index] ?? 0);
    expect(shown).toEqual(SCATTERED_ROWS.map((_, index) => index + 1));
    expect(new Set(shown).size).toBe(shown.length);
  });

  it('файл и лист несут то же число, что и экран, — для той же строки', () => {
    const plan = productionProgramNumberingPlan(SCATTERED_ROWS);
    const exportRows = buildProductionProgramExportRows(SCATTERED as never);
    const printed = printedNumbers(productionProgramPrintHtml(SCATTERED as never));

    // Файл и лист идут в порядке показа — так же, как экран.
    expect(exportRows.map((row) => row.orderNo)).toEqual(
      plan.displayOrder.map((_, index) => index + 1),
    );
    expect(printed.map((cell) => cell.global)).toEqual(
      exportRows.map((row) => String(row.orderNo)),
    );
    // Номер внутри договора — с единицы в каждом договоре.
    const inContract = new Map<string, number[]>();
    for (const index of plan.displayOrder) {
      const key = String(SCATTERED_ROWS[index]!.contractId);
      const bucket = inContract.get(key) ?? [];
      bucket.push(plan.inContract[index] ?? 0);
      inContract.set(key, bucket);
    }
    for (const numbers of inContract.values()) {
      expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    }
  });

  it('колонка «№ п/п» в файле выгрузки — тот же сквозной номер', () => {
    const { spec, rows } = buildProductionProgramExportSpec(SCATTERED as never);
    expect(spec.columns[0]?.label).toBe('№ п/п');
    // Файл несёт составной номер («сквозной / в договоре»), лист — те же два
    // числа в двух колонках. Числа обязаны совпадать.
    expect(spec.rows.map((row) => row[0])).toEqual(rows.map((row) => row.number));
    expect(rows.map((row) => row.number)).toEqual(
      printedNumbers(productionProgramPrintHtml(SCATTERED as never)).map(
        (cell) => `${cell.global} / ${cell.inContract}`,
      ),
    );
  });

  it('сохранённый номер строки не вылезает ни на лист, ни в файл', () => {
    // В `SCATTERED_ROWS` сохранённые номера намеренно сбиты (1, 2, 3, 4, 1, …).
    const withOtherSaved = {
      ...SCATTERED,
      rows: SCATTERED_ROWS.map((row, index) => ({ ...row, orderNo: 99 - index })),
    } as never;
    expect(buildProductionProgramExportRows(withOtherSaved).map((row) => row.orderNo)).toEqual(
      buildProductionProgramExportRows(SCATTERED as never).map((row) => row.orderNo),
    );
    expect(printedNumbers(productionProgramPrintHtml(withOtherSaved))).toEqual(
      printedNumbers(productionProgramPrintHtml(SCATTERED as never)),
    );
  });
});

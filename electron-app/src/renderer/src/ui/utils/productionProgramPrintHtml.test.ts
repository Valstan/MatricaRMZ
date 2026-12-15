import { describe, expect, it } from 'vitest';

import { productionProgramPrintHtml, productionProgramPrintPagination } from './productionProgramPrintHtml.js';

// Печатная форма ПП — по образцу «ПП Цех № 1»: A4 landscape, поля 12,7 мм, пять
// колонок заданной ширины (столбец «Организация» убран — промт КАРМАНА #876, п.6),
// составной номер «12 / 3», шапки групп, гриф «УТВЕРЖДАЮ» и сетка подписей.
//
// РАЗБИВКУ ПО СТРАНИЦАМ РЕШАЕТ ПРОГРАММА (п.9–10): лист — отдельная страница
// документа с явным разрывом, поэтому предпросмотр и бумага совпадают по
// построению, а не «примерно».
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
      note: 'уже отгружен',
    },
  ],
  engines: [
    {
      id: 'e1',
      engineNumber: '001',
      engineBrand: 'Д-245',
      statusFlags: { status_repaired: true },
      lastStageCode: 'otk',
      lastStageAt: Date.UTC(2026, 10, 13, 12),
    },
    {
      id: 'e2',
      engineNumber: '002',
      engineBrand: 'Д-245',
      statusFlags: { status_customer_sent: true },
      shippingDate: Date.UTC(2026, 10, 12, 12),
    },
  ] as never[],
};

describe('печатная форма производственной программы', () => {
  const html = productionProgramPrintHtml(INPUT as never);

  it('лист: A4 landscape, поля 12,7 мм, Times New Roman', () => {
    expect(html).toContain('@page { size: A4 landscape; margin: 12.7mm; }');
    expect(html).toContain('"Times New Roman"');
  });

  it('кегль по умолчанию — 10 pt (промт КАРМАНА #1059, п.5)', () => {
    // Было 14 pt: программа не помещалась на один лист. Теперь дефолтный кегль
    // один на печать, превью и подсчёт листов — 10 pt.
    expect(html).toContain('font-size:10pt');
    expect(html).not.toContain('font-size:14pt');
  });

  it('семь колонок: номер разделён, этап разделён, ширины пересчитаны под полосу листа', () => {
    // Заказ владельца 07.12.2026, 17:06: сквозной номер и номер внутри договора
    // стали двумя колонками, этап — тоже двумя (название + дата). Ширины взяты
    // с прежней пятёрки (21 / 84 / 46 / 54 / 66 мм) и пересчитаны: новые
    // колонки отняли место у «Марка и номер», «Состояния», «Этапа» и «Примечания».
    expect(html).toContain('<colgroup>');
    // Ширина колонки «№» — по своему номеру (заказ 09.12.2026: цифры номера
    // превращались в многоточие, потому что ширина была константой 16 мм).
    expect(html).toContain('class="pp-num"');
    // Сумма ширин — ровно ПЕЧАТНАЯ полоса A4 landscape при полях 12,7 мм
    // (297 − 2×12,7 = 271,6 мм): больше — таблица уедет на второй лист,
    // меньше — пустое поле справа.
    //
    // Раньше здесь было 271 мм: объявленные ширины были меньше полосы, и
    // Chromium растягивал их сам — то есть на бумаге колонки были шире
    // объявленных, и модель разбивки считала по одним числам, а печатала по
    // другим. Теперь объявленная ширина = настоящая.
    const widths = [...html.matchAll(/<col style="width:([\d.]+)mm"\/>/g)].map((m) => Number(m[1]));
    expect(widths).toHaveLength(7);
    expect(widths.reduce((sum, w) => sum + w, 0)).toBeCloseTo(271.6, 1);
    // Каждая колонка — базовая, пересчитанная под полосу (база: 16/16/68/42/52/24/53).
    const base = [16, 16, 68, 42, 52, 24, 53];
    widths.forEach((width, i) => {
      expect(width).toBeGreaterThanOrEqual(base[i]! - 0.01);
      expect(width).toBeLessThan(base[i]! + 0.2);
    });
    // Ширин прежней формы (пять колонок) больше нет.
    expect(html).not.toContain('width:84mm');
    expect(html).not.toContain('width:66mm');
  });

  it('столбца «Организация» нет ни в шапке, ни в строках', () => {
    expect(html).not.toContain('Организация');
    // Шапка группы (организация и договор) осталась — она и называет договор.
    expect(html).toContain('ООО «Заказчик» № 125/2026');
  });

  it('номер — в двух колонках: сквозной и внутри договора (заказ 07.12.2026)', () => {
    // Раньше это была одна ячейка через дробь («1 / 1»), и пара чисел читалась
    // как дробь. Теперь — два числа в двух ячейках.
    const dataRows = html.split('</tr>').filter((r) => r.includes('padding:3px 4px'));
    const firstCells = dataRows[0]!.split('<td').slice(1);
    expect(firstCells[0]).toContain('>1</td>');
    expect(firstCells[1]).toContain('>1</td>');
    // Дроби в ячейке номера больше нет.
    expect(firstCells[0]).not.toMatch(/>\s*\d+\s*\/\s*\d+\s*</);
    expect(firstCells[1]).not.toMatch(/>\s*\d+\s*\/\s*\d+\s*</);
    // Пояснение — под каждой своей колонкой.
    expect(html).toContain('№ п/п — по программе');
    expect(html).toContain('№ в договоре — по своему контракту');
  });

  it('этап — в двух колонках: название стадии и дата её произведения', () => {
    // Первая строка фикстуры: этап «Выходной контроль ОТК» от 13.11.2026.
    expect(html).toContain('>Дата этапа</th>');
    expect(html).toContain('Выходной контроль ОТК');
    expect(html).toContain('13.11.2026');
  });

  it('заголовок колонки не переносится', () => {
    expect(html).toContain('white-space:nowrap');
  });

  it('структурные колонки — в одну строку, «Примечание» переносится', () => {
    // Шесть колонок не переносятся и обрезаются многоточием: ширины рассчитаны
    // руками (`table-layout: fixed` + `<colgroup>`), поэтому длинное значение
    // иначе расписало бы строку на две.
    const dataRows = html.split('</tr>').filter((r) => r.includes('padding:3px 4px'));
    expect(dataRows).toHaveLength(2);
    for (const row of dataRows) {
      const cells = row.split('<td').slice(1);
      expect(cells).toHaveLength(7);
      expect(cells.slice(0, 6).every((c) => c.includes('white-space:nowrap'))).toBe(true);
      expect(cells.slice(0, 6).every((c) => c.includes('text-overflow:ellipsis'))).toBe(true);
      // «Примечание» — свободный текст: в нём причина ошибки строки (D-246),
      // обрезать её на бумаге нельзя ⇒ перенос разрешён.
      expect(cells[6]).not.toContain('white-space:nowrap');
    }
  });

  it('заголовки колонок — как в образце, с этапом вместо отгрузки и факторов', () => {
    for (const head of [
      '№ п/п',
      '№ в договоре',
      'Марка и номер / наименование',
      'Состояние',
      'Этап',
      'Дата этапа',
      'Примечание',
    ]) {
      expect(html).toContain(`>${head}</th>`);
    }
    expect(html).not.toContain('Отгрузка');
    expect(html).not.toContain('Факторы');
  });

  it('гриф «УТВЕРЖДАЮ» и сетка подписей на месте', () => {
    expect(html).toContain('УТВЕРЖДАЮ');
    expect(html).toContain('Директор АО «Малмыжский РМЗ»');
    expect(html).toContain('Коммерческий директор');
    expect(html).toContain('Начальник цеха №1');
  });

  it('строка двигателя: состояние подписью, номер п/п и марка с номером', () => {
    expect(html).toContain('Восстановление');
    expect(html).toContain('Д-245 001');
    expect(html).toContain('ООО «Заказчик» № 125/2026');
  });

  it('готовый к отгрузке двигатель подсвечен, отгруженный — грифом без заливки', () => {
    expect(html).toContain('background:#dcfce7');
    expect(html).toContain('Отгружен');
    // Этап — из карточки: у первого двигателя это «Выходной контроль ОТК».
    expect(html).toContain('Выходной контроль ОТК');
    const shippedRow = html.slice(html.indexOf('002'));
    expect(shippedRow).not.toContain('background:#dcfce7');
  });
});

/**
 * Разрывы страниц: блок договора и блок подписей не рвутся, а лист — отдельная
 * страница документа (промт #74 + промт КАРМАНА #876, п.9–10).
 */
describe('разрывы страниц печатной формы ПП', () => {
  const twoGroups = {
    ...INPUT,
    rows: [
      ...INPUT.rows,
      {
        id: 'r3',
        contractId: 'c2',
        groupLabel: 'ООО «Второй заказчик» № 9/2026',
        contractKind: 'military' as const,
        engineId: 'e2',
        engineMark: 'Д-245',
        engineNumber: '002',
        state: 'repairable',
        note: '',
      },
    ],
  } as never;

  it('у каждого блока контракта — свой tbody', () => {
    const html = productionProgramPrintHtml(twoGroups);
    expect(html.match(/<tbody/g) ?? []).toHaveLength(2);
  });

  it('шапка группы не отрывается от своих строк', () => {
    const html = productionProgramPrintHtml(twoGroups);
    expect(html).toContain('break-after:avoid;page-break-after:avoid');
  });

  it('подписи не рвутся между страницами', () => {
    const html = productionProgramPrintHtml(INPUT as never);
    expect(html).toContain(
      '<table style="width:100%;border-collapse:collapse;margin-top:14px;break-inside:avoid;page-break-inside:avoid">',
    );
  });

  it('шапка колонок повторяется на каждом листе', () => {
    const html = productionProgramPrintHtml(INPUT as never);
    expect(html).toContain('display: table-header-group');
  });

  it('между листами — явный разрыв: предпросмотр и бумага совпадают', () => {
    // Лист — отдельная страница документа (`page-break-after: always`), а не
    // «как браузер разложит». Поэтому разбивка, посчитанная программой, и есть
    // та, что получится на бумаге.
    //
    // План на 400 строк заведомо не влезает в один лист — без этого проверка
    // была бы пустой (у одностраничного документа разрывов нет вовсе).
    const many = {
      ...INPUT,
      rows: Array.from({ length: 400 }, (_, index) => ({
        id: `r${index}`,
        contractId: `c${Math.floor(index / 10)}`,
        groupLabel: `Заказчик ${Math.floor(index / 10)} · 1/1`,
        engineId: `e${index}`,
        engineMark: 'Д-245',
        engineNumber: String(index),
        state: 'restoration' as const,
        note: '',
      })),
    } as never;
    const pagination = productionProgramPrintPagination(many);
    expect(pagination.pageCount).toBeGreaterThan(1);
    const html = productionProgramPrintHtml(many);
    expect(html).toContain('break-after:page;page-break-after:always');
    expect(html.match(/class="pp-page"/g) ?? []).toHaveLength(pagination.pageCount);
  });

  it('число листов совпадает с расчётом программы', () => {
    const pagination = productionProgramPrintPagination(INPUT as never);
    const html = productionProgramPrintHtml(INPUT as never);
    expect(html.match(/class="pp-page"/g) ?? []).toHaveLength(pagination.pageCount);
  });
});

/**
 * Настройки печати (владелец 10.11.2026): превью с галочками подписей и
 * регулировкой кеглей, подписи вертикально в два столбца.
 */
describe('настройки печатной формы ПП', () => {
  it('подписи идут вертикально в два столбца, а не в одну строку', () => {
    const html = productionProgramPrintHtml(INPUT as never);
    const signatureTable = html.slice(html.indexOf('Коммерческий директор'));
    expect(signatureTable).toContain('width:50%');
    const rows = signatureTable.match(/<tr>/g) ?? [];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThan(8);
  });

  it('блок подписи: должность — черта — расшифровка, всё в одной строке', () => {
    // Заказ владельца 07.12.2026, 17:06: сначала ДОЛЖНОСТЬ, потом черта (место
    // для подписи рукой), в конце расшифровка. Раньше было наоборот (сначала
    // расшифровка, под ней должность) — владелец переставил части местами.
    const html = productionProgramPrintHtml(INPUT as never, {
      signatureSlots: [{ caption: 'Старший мастер участка', employeeId: null, fullName: 'П.П. Петров' }],
    });
    const cell = html.slice(html.indexOf('Старший мастер участка') - 600, html.indexOf('П.П. Петров') + 200);
    const captionAt = cell.indexOf('Старший мастер участка');
    const ruleAt = cell.indexOf('border-bottom:1px solid #111827');
    const nameAt = cell.indexOf('П.П. Петров');
    expect(captionAt).toBeGreaterThan(-1);
    expect(ruleAt).toBeGreaterThan(-1);
    expect(nameAt).toBeGreaterThan(-1);
    // Порядок: должность → черта → расшифровка.
    expect(captionAt).toBeLessThan(ruleAt);
    expect(ruleAt).toBeLessThan(nameAt);
    // Всё в ОДНОЙ строке (flex) — второй строки с должностью больше нет.
    expect(cell).toContain('display:flex');
    expect(cell).not.toContain('margin-top:2px');
    expect(html).toContain('padding:0 14px 18px 0');
  });

  it('ширины частей строки подписи берутся из общего слоя раскладки', () => {
    // Модель разбивки и рендер обязаны считать одно и то же — иначе блок
    // подписей не влезет на лист и предпросмотр соврёт (дефект 07.12.2026).
    const html = productionProgramPrintHtml(INPUT as never, {
      signatureSlots: [{ caption: 'Старший мастер участка', employeeId: null, fullName: 'П.П. Петров' }],
    });
    // Ширина черты — 30 мм, ширины частей заданы явно (flex-basis).
    expect(html).toContain('flex:0 0 30mm');
    expect(html).toMatch(/flex:0 0 \d+(\.\d+)?mm;width:\d+(\.\d+)?mm/);
    // Отбивка между подписантами — на месте.
    expect(html).toContain('padding:0 14px 18px 0');
  });

  it('черта подписи не под фамилией: подпись печатается рядом с расшифровкой', () => {
    // Старая вёрстка клала черту ПОД расшифровкой (border-bottom у блока с ФИО).
    const html = productionProgramPrintHtml(INPUT as never, {
      signatureSlots: [{ caption: 'Старший мастер участка', employeeId: null, fullName: 'П.П. Петров' }],
    });
    // Имени в блоке с подчёркиванием больше нет — черта отдельная, справа.
    expect(html).not.toMatch(/border-bottom:1px solid #111827;margin-top:22px/);
  });

  it('кегли разделов настраиваются: шапка, список, подписи', () => {
    const html = productionProgramPrintHtml(INPUT as never, {
      headerFontSize: 18,
      tableFontSize: 11,
      signatureFontSize: 12,
    });
    expect(html).toContain('font-size:18pt');
    expect(html).toContain('font-size:11pt');
    expect(html).toContain('font-size:12pt');
  });

  it('снятая подпись не печатается', () => {
    // Фильтр — по слотам, а не по должности: должность оператор теперь меняет, и две
    // подписи могут оказаться с одинаковой должностью.
    const html = productionProgramPrintHtml(INPUT as never, {
      signatureSlots: [{ caption: 'Коммерческий директор', employeeId: null, fullName: 'Беркута А.А.' }],
    });
    expect(html).toContain('Коммерческий директор');
    expect(html).not.toContain('Начальник цеха №1');
  });

  it('добавленная подпись печатается наравне с образцовыми', () => {
    // Заказ владельца 23.11.2026: «надо добавить ещё одну подпись, а мы не можем».
    const html = productionProgramPrintHtml(INPUT as never, {
      signatureSlots: [
        { caption: 'Коммерческий директор', employeeId: null, fullName: 'Беркута А.А.' },
        { caption: 'Главный инженер', employeeId: null, fullName: 'Сидоров С.С.' },
      ],
    });
    expect(html).toContain('Главный инженер');
    expect(html).toContain('Сидоров С.С.');
  });

  it('кегль не выходит за разумные пределы', () => {
    const html = productionProgramPrintHtml(INPUT as never, { tableFontSize: 2 });
    expect(html).toContain('font-size:8pt');
    expect(html).not.toContain('font-size:2pt');
  });

  it('подпись сотрудника печатается как «И.О. Фамилия» (промт КАРМАНА #876, п.4)', () => {
    const html = productionProgramPrintHtml(
      {
        ...INPUT,
        employees: [
          {
            id: 'emp-1',
            fullName: 'Петров Пётр Петрович',
            lastName: 'Петров',
            firstName: 'Пётр',
            middleName: 'Петрович',
            position: 'Начальник цеха',
            employmentStatus: 'working',
          },
        ],
      } as never,
      {
        signatureSlots: [{ caption: 'Начальник цеха', employeeId: 'emp-1', fullName: '' }],
      },
    );
    expect(html).toContain('П.П. Петров');
    expect(html).not.toContain('Петров П.П.');
  });
});

/**
 * ПОДПИСИ ПП — ЖИВЫЕ У ЧЕРНОВИКА И ЗАФИКСИРОВАННЫЕ У УТВЕРЖДЁННОЙ (заказ
 * владельца 07.12.2026): черновик подтягивает подпись из текущей базы
 * сотрудников, утверждённая программа печатается как есть.
 */
describe('подписи на листе: черновик — живая, утверждённая — снимок', () => {
  const EMPLOYEE = {
    id: 'emp-1',
    fullName: 'Петров Пётр Петрович',
    lastName: 'Петров',
    firstName: 'Пётр',
    middleName: 'Петрович',
    position: 'Старший мастер участка',
    employmentStatus: 'working',
  };
  const SLOT = { caption: 'Мастер участка', employeeId: 'emp-1', fullName: 'П.П. Петров' };

  it('черновик: на листе — должность и ФИО из карточки', () => {
    const html = productionProgramPrintHtml({
      ...INPUT,
      status: 'draft',
      employees: [EMPLOYEE],
      signatureSlots: [SLOT],
    } as never);
    expect(html).toContain('Старший мастер участка');
    expect(html).toContain('П.П. Петров');
  });

  it('утверждённая программа: на листе — снимок, карточка её не перебила', () => {
    const html = productionProgramPrintHtml({
      ...INPUT,
      status: 'approved',
      employees: [EMPLOYEE],
      signatureSlots: [SLOT],
    } as never);
    // Снимок, зафиксированный при утверждении: прежняя должность.
    expect(html).toContain('Мастер участка');
    expect(html).not.toContain('Старший мастер участка');
  });

  it('введённая руками должность печатается как введена — даже у черновика', () => {
    const html = productionProgramPrintHtml({
      ...INPUT,
      status: 'draft',
      employees: [EMPLOYEE],
      signatureSlots: [{ ...SLOT, caption: 'Мастер смены', captionManual: true }],
    } as never);
    expect(html).toContain('Мастер смены');
    expect(html).not.toContain('Старший мастер участка');
  });
});

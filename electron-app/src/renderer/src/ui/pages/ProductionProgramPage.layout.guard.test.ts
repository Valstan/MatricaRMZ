import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Экран производственных программ после промтов владельца 29.12.2026:
// лента из трёх вертикальных линий (месяц → половина → цех), новые программы
// сверху; одна кнопка «Список»/«Лента» вверху панели; одна строка управляющих
// кнопок; редактируемые колонки списка позиций; перенос строк на следующую
// половину месяца.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./ProductionProgramPage.tsx');
const RIBBON = src('../components/ProductionProgramRibbon.tsx');

describe('производственная программа — лента и сортировка (29.12.2026)', () => {
  it('программы идут в календарном порядке — новые сверху', () => {
    expect(PAGE, 'порядок ленты — через правило календарного порядка').toContain(
      'sortProductionProgramsByPeriod(programs)',
    );
    expect(PAGE, 'лента и список перечисляются в календарном порядке').toContain(
      'programsByCalendar.map',
    );
    expect(PAGE, 'на экран выводится несортированный список программ').not.toContain('allPrograms.map');
  });

  it('лента — три вертикальные линии: месяц, половина, цех', () => {
    expect(PAGE).toContain('ProductionProgramRibbon');
    expect(RIBBON).toContain('data-pp-ribbon-month');
    expect(RIBBON).toContain('data-pp-ribbon-half');
    expect(RIBBON).toContain('data-pp-ribbon-shop');
    expect(RIBBON).toContain("writingMode: 'vertical-rl'");
    expect(RIBBON).toContain('gridColumn: 1');
    expect(RIBBON).toContain('gridColumn: 2');
    expect(RIBBON).toContain('gridColumn: 3');
  });

  it('каталог-аккордеон убран', () => {
    expect(PAGE).not.toContain('ProductionProgramNavigator');
    expect(PAGE).not.toContain('toggle-catalog');
  });

  it('одна кнопка переключения «Список» / «Лента» вверху панели', () => {
    expect(PAGE).toContain('data-pp-action="toggle-rail"');
    expect(PAGE).toContain('toggleRailMode');
    expect(PAGE).toMatch(/>\s*Список\s*</);
    expect(PAGE).toMatch(/>\s*Лента\s*</);
    expect(PAGE).not.toContain('data-pp-action="toggle-list"');
  });

  it('лента прокручивается вверх-вниз и прижата влево', () => {
    expect(PAGE).toContain("overflowY: 'auto'");
    expect(PAGE).toContain("justifyItems: 'start'");
  });
});

describe('управляющие кнопки — одна строка и график исполнения', () => {
  it('верхняя панель — одна строка PageToolbar с «+ Новый план» и ИИ', () => {
    expect(PAGE).toContain('data-pp-top-toolbar="true"');
    expect(PAGE).toContain('position: \'sticky\'');
    expect(PAGE.indexOf('data-pp-top-toolbar'), 'панель должна идти до двухколоночной раскладки').toBeLessThan(
      PAGE.indexOf('gridTemplateColumns:'),
    );
    expect(PAGE).toContain('+ Новый план');
    expect(PAGE).toContain('AiSectionButton');
  });

  it('в строке кнопок есть «График исполнения»', () => {
    expect(PAGE).toContain('График исполнения');
    expect(PAGE).toContain('data-pp-action="build-chart"');
    expect(PAGE).toContain('ProductionProgramPlanFactChart');
  });
});

describe('шапка карточки программы — компактная', () => {
  it('нет дублирующего поля названия, построчной расшифровки и счётчика листов в шапке', () => {
    expect(PAGE).toContain('data-pp-program-title="true"');
    expect(PAGE).toContain('data-pp-program-period="true"');
    expect(PAGE).not.toContain("'Название программы'");
    expect(PAGE).not.toContain('data-pp-live-preview-pages');
    expect(PAGE).not.toContain('data-pp-page-breakdown');
    expect(PAGE).not.toContain('Как ляжет на печать — вкладка');
  });

  it('список позиций без заголовка секции, шапка не перехватывает sticky-контекст', () => {
    expect(PAGE).not.toContain('title={PRODUCTION_PROGRAM_ITEM_LIST_TITLE}');
    expect(PAGE).toContain("overflow: 'visible'");
  });
});

describe('редактируемые колонки списка позиций', () => {
  it('колонки описаны одним списком и живут в useColumnLayout', () => {
    expect(PAGE).toContain('PP_COLUMN_DEFS');
    expect(PAGE).toContain('useColumnLayout(');
    expect(PAGE).toContain("'list:production-program:columns'");
    expect(PAGE).toContain('ListColumnHeaderCell');
  });

  it('марка и номер — отдельные колонки; нумерация — тоже две', () => {
    expect(PAGE).toContain("{ id: 'engineMark', label: 'Марка' }");
    expect(PAGE).toContain("{ id: 'engineNumber', label: 'Номер' }");
    expect(PAGE).toContain("{ id: 'rowNumber', label: '№ п/п' }");
    expect(PAGE).toContain("{ id: 'contractNumber', label: '№ в договоре' }");
  });
});

describe('перенос строк на следующую половину месяца', () => {
  it('действие есть в контекстном меню и ходит серверной дверью', () => {
    expect(PAGE).toContain('Перенести в следующий период');
    expect(PAGE).toContain('moveRowsToNextPeriod');
    expect(PAGE).toContain('productionProgram.moveRowsToNextPeriod');
    expect(PAGE).toContain('data-pp-carried-from');
  });
});

describe('раскладка: лента узкая, список шире, программа забирает остаток', () => {
  it('раскладка собирается правилом, а не руками', () => {
    expect(PAGE).toContain('productionProgramLayout(');
    expect(PAGE).toContain('gridTemplateColumns: `${layout.listColumn} ${layout.programColumn}`');
  });
});

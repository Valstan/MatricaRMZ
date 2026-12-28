import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Ширина колонок списка — по содержимому, а не по заголовку (владелец 09.12.2026).
 *
 * Правило ломается молча: список «работает», просто снова уезжает за край окна
 * горизонтальной прокруткой, а важная колонка сжимается до ниточки. Поэтому здесь
 * проверяются все три части, без которых правило не работает:
 *
 *  1. замер идёт по содержимому строк, а не по длине подписи в шапке;
 *  2. план считается и на десктопе (раньше — только на планшете), и сумма ширин
 *     не превышает ширину контейнера — горизонтальной прокрутки нет;
 *  3. ячейка умеет стать уже своего содержимого — иначе потолок ширины не действует.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const HOOK = src('./useAdaptiveListTables.ts');
const CSS = src('../global.css');

describe('ширина колонок по содержимому', () => {
  it('план считается на всех режимах — иначе список уезжает за край окна', () => {
    expect(HOOK, 'замер ширин не вызывается — таблица не знает своей ширины').toContain(
      'const measured = measureTableColumns(table, textMaxCh);',
    );
    // Старый гейт снимал расчёт на десктопе в режиме single — его больше нет.
    expect(HOOK, 'расчёт снова выключен для десктопа в режиме single').not.toContain(
      'if (!singleMode || tabletLayout) recalcTableColumnPlan(',
    );
  });

  it('ширина колонки меряется по содержимому строк, а не по длине подписи', () => {
    expect(HOOK, 'подпись снова раздувала бы колонку').not.toContain('lengths.push(headerText.length);');
    // Замер идёт по реальному тексту ячеек (canvas), а не по числу знаков подписи.
    expect(HOOK, 'ширина содержимого меряется не по тексту').toContain('measureTextPx(text, font)');
  });

  it('выборка строк ограничена — весь список мерять долго', () => {
    expect(HOOK).toContain('const MEASURE_ROW_SAMPLE = 60;');
    expect(HOOK).toContain('const MEASURE_ROW_LIMIT = 240;');
  });

  it('бюджет берётся у прокручиваемого бокса — сумма ширин не превышает его ширину', () => {
    expect(HOOK, 'ширина контейнера не измеряется').toContain('function availableWidthPx(');
    expect(HOOK, 'бюджет колонок не считается от ширины окна').toContain(
      'fitColumnWidthsToWidth(candidates, availableCh, {',
    );
    // Экран ужимает минимумы, когда по ним не влезает: список должен помещаться
    // в окно (главная жалоба владельца). Печать и планшет минимумы держат.
    expect(HOOK, 'на экране минимумы не ужимаются — список уедет вбок').toContain(
      'scaleMinimums: true',
    );
    expect(HOOK, 'бюджет не переводится в единицы содержимого').toContain(
      'planForTable(table, availablePx / chPx, textMaxCh, tabletLayout, measured)',
    );
    // Рамки обёртки между прокручиваемым боксом и таблицей тоже съедают ширину:
    // без этого таблица встаёт впритык и прокрутка возвращается.
    expect(HOOK, 'рамки обёртки не вычитаются из бюджета').toContain('borderLeftWidth');
  });

  it('план пересчитывается, если ширина бокса устоялась после расчёта', () => {
    // Панель открывается не сразу: первый расчёт может попасть в неустоявшуюся
    // ширину, и список остаётся шире окна. План считается повторно, если после
    // записи ширина бокса изменилась.
    expect(HOOK, 'план не пересчитывается под изменившуюся ширину бокса').toContain(
      'if (Math.abs(availableWidthPx(table) - availablePx) <= 1) break;',
    );
    expect(HOOK, 'бокс не наблюдается — смена его ширины осталась бы незамеченной').toContain(
      'sizeObserver.observe(box)',
    );
  });

  it('при неизвестной ширине бокса план не пишется — иначе таблица уедет вбок', () => {
    expect(HOOK, 'план пишется вслепую').toContain('if (!(availablePx > 0)) break;');
  });

  it('кап ширины кладётся в пиксели — единица плана и единица CSS совпадают', () => {
    // Жирный заголовок рисуется более широким «ch», чем ячейка: кап в ch разъезжался
    // с планом на 6-7%, и список уезжал вбок (жалоба владельца 09.12.2026).
    expect(HOOK, 'кап в пикселях не пишется').toContain('--ui-list-col-${col}-max-px');
    expect(HOOK, 'пиксельный кап не пересчитывается из ch').toContain('widthCh * chPx');
    expect(CSS, 'кап берётся из ch, а план считается в другой единице').toContain(
      'var(--ui-list-col-1-max-px, calc(var(--ui-list-col-1-max-ch',
    );
    for (const col of [1, 10, 20]) {
      expect(CSS, `пиксельный кап для колонки ${col} не задан`).toContain(
        `var(--ui-list-col-${col}-max-px, calc(var(--ui-list-col-${col}-max-ch`,
      );
    }
  });

  it('единица замера — шрифт ячейки, а не жирного заголовка', () => {
    expect(HOOK, 'ch меряется не по шрифту ячейки').toContain(
      "const cell = table.querySelector('tbody td') ?? table;",
    );
  });

  it('план приходит из общего доменного слоя — правило одно на экран и печать', () => {
    expect(HOOK).toContain("from '@matricarmz/shared'");
    expect(HOOK).toContain('fitColumnWidthsToWidth');
    expect(HOOK).toContain('screenColumnBounds');
  });

  it('пересчёт ловит и изменение окна, и смену масштаба', () => {
    expect(HOOK, 'изменение размера окна не пересчитывает ширины').toContain(
      "window.addEventListener('resize', schedule);",
    );
    expect(HOOK, 'смена масштаба интерфейса не пересчитывает ширины').toContain(
      "scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });",
    );
  });

  it('ячейка умеет стать уже своего содержимого — иначе потолок ширины не действует', () => {
    expect(CSS, 'потолок ширины не действует: ячейка не может сжаться').toMatch(
      /table\.list-table\[data-list-width-plan\] th,\s*\r?\ntable\.list-table\[data-list-width-plan\] td \{\s*\r?\n\s*\/\*[^}]*\*\/\s*\r?\n\s*min-width: 0;/,
    );
  });

  it('план помечен на таблице — без метки правило не действует', () => {
    expect(HOOK, 'таблица не помечена планом ширин').toContain(
      "table.setAttribute('data-list-width-plan', '1');",
    );
  });

  it('список заполняет ширину, а последняя колонка не забирает весь остаток (29.12.2026)', () => {
    expect(CSS, 'обёртка списка снова по содержимому').not.toMatch(
      /\.list-table-wrap\s*\{[^}]*width:\s*fit-content/,
    );
    expect(CSS, 'обёртка списка не на всю ширину').toMatch(/\.list-table-wrap\s*\{[^}]*width:\s*100%/);
    expect(HOOK, 'кап последней колонки не пишется').toContain('--ui-list-last-col-max-px');
    expect(CSS, 'жадная последняя колонка не перебита для плана').toContain(
      'table.list-table[data-list-width-plan] thead tr:last-child > th:last-child:not([data-manual-w])',
    );
  });

  it('план накрывает все двадцать колонок — списки бывают шире десяти', () => {
    for (const col of [1, 10, 20]) {
      expect(CSS, `кап ширины для колонки ${col} не задан`).toContain(
        `table.list-table[data-list-width-plan] th:nth-child(${col})`,
      );
    }
  });

  it('полноширинная ячейка и филлер правила не касаются — это не колонки данных', () => {
    expect(CSS, 'полка редактора попадает под кап ширины').toContain(':not([colspan])');
    expect(CSS, 'колонка-филлер попадает под кап ширины').toContain(':not(.list-col-filler)');
  });
});

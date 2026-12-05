import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Режим «Сейчас на заводе» в списке двигателей (владелец 13.11.2026): показывать только
// двигателей, которые сейчас на заводе, и считать ТЕКУЩИЙ заезд — этапы прошлого цикла и
// сброшенные шагом назад не действуют. Ломается молча: список выглядит обычным, просто в
// отборах и колонке «Этап» живёт прошлый заезд.
//
// Промт КАРМАНА #493 (01.12.2026): отчётная копия среза убрана из системы, но сам срез в
// списке ОСТАЛСЯ — и стал частью шаблона (шаблон «Сейчас на заводе» возвращает срез целиком).

const PAGE = readFileSync(resolve(__dirname, './EnginesPage.tsx'), 'utf-8');
const SHEETS_REPORT = readFileSync(resolve(__dirname, './reports/WorkSheetsReportPage.tsx'), 'utf-8');

describe('режим «Сейчас на заводе» в списке двигателей', () => {
  it('переключатель режима есть и помечен — иначе смоук и оператор его не найдут', () => {
    expect(PAGE).toContain('data-at-plant-mode');
    expect(PAGE).toContain('Сейчас на заводе');
    expect(PAGE).toContain('patchState({ atPlantOnly: !atPlantOnly');
  });

  it('режим показывает только двигателей, которые сейчас на заводе', () => {
    expect(PAGE).toContain('currentPassRows(props.engines).filter(isEngineAtPlant)');
  });

  it('отборы и поиск считаются по строкам режима, а не по всей истории', () => {
    // Поиск и ступени фильтров берут одни и те же строки: иначе в режиме «сейчас» отбор
    // «Отгрузка двигателя заказчику» ловил бы двигателя, вернувшегося по рекламации.
    expect(PAGE).toContain('useListDeepFilter(modeRows');
    expect(PAGE).toContain('applyEngineFacets(facetRows');
  });

  it('оператор видит, что режим включён: кнопка помечена, а лишней надписи нет', () => {
    // Решение владельца 18.11.2026: поясняющая надпись под рядом кнопок убрана — она
    // занимала место. Признак включённого режима остался на самой кнопке: primary-вариант
    // и метка data-at-plant-mode="on". Если надпись вернётся — она опять съест высоту
    // списка, поэтому сторож следит и за тем, что её НЕТ.
    expect(PAGE).toContain("variant={atPlantOnly ? 'primary' : 'ghost'}");
    expect(PAGE).toContain("data-at-plant-mode={atPlantOnly ? 'on' : 'off'}");
    expect(PAGE).not.toContain('data-at-plant-mode-note');
    expect(PAGE).not.toContain('Режим «Сейчас на заводе»: показаны только');
  });

  // Промт КАРМАНА #493, пункт 4: режим едет в шаблон. Без этого шаблон «Сейчас на заводе»
  // сохранил бы набор ступеней, а срез не восстановился бы — и владелец решил бы, что
  // шаблоны не работают.
  it('режим сохраняется в шаблоне и возвращается при его применении', () => {
    expect(PAGE, 'шаблон собирается без режима').toContain(
      'mode: atPlantOnly ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT : ENGINE_LIST_TEMPLATE_MODE_ALL',
    );
    expect(PAGE, 'режим не восстанавливается из шаблона').toContain(
      'atPlantOnly: applied.mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT',
    );
  });

  // Владелец 05.12.2026: «обе эти кнопки — это фильтры, их нужно перенести в панель
  // фильтров» и «нужно просто сделать вверху этого списка один большой переключатель».
  it('переключатель режима живёт в панели фильтров — в шапке ступени «Этапы и место»', () => {
    expect(PAGE, 'переключатель не отдан панели фильтров').toContain('stepHeader={renderStageStepHeader}');
    expect(PAGE, 'в шапке ступени нет переключателя режима').toContain('data-facet-at-plant-toggle');
    // Режим — ТОТ ЖЕ `atPlantOnly`, своего состояния он не заводит: словарь режимов
    // шаблона закрыт (`all` | `atPlant`), третье значение выпало бы молча.
    expect(PAGE, 'режим заведён отдельным состоянием').not.toContain('atPlantStep');
  });

  it('включённый режим меняет смысл строки этапа: «проходил» ⇄ «стоит сейчас»', () => {
    expect(PAGE, 'выбор этапа не переводится под режим').toContain('retargetStageSelection(facets, !atPlantOnly)');
    expect(PAGE, 'ступень не знает про режим').toContain('nowMode={atPlantOnly}');
  });

  it('повторные проходы — переключатель в той же ступени, состояние едет в шаблон', () => {
    expect(PAGE, 'в шапке ступени нет переключателя повторов').toContain('data-facet-repeats-toggle');
  });
});

describe('отчёты статистики — все операции, без приоритета', () => {
  it('отчёт «Этапы ремонта» считает ВСЕ проходы, а не текущий заезд', () => {
    // Прямое требование владельца: в статистике операции равны и считаются по всем датам.
    expect(SHEETS_REPORT).not.toContain('currentPassRow');
  });
});

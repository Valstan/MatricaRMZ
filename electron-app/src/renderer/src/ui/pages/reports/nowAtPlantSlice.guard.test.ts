import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { REPORT_PRESET_DEFINITIONS, resolveReportPresetId } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { LIST_REPORT_PAGES } from './listReportPages.js';

// Промт КАРМАНА #493 (01.12.2026): срез «Сейчас на заводе» остаётся в списке двигателей
// (режим + шаблоны фильтров), а отчётная копия и пункт меню УБРАНЫ из системы — чтобы не
// плодить копии одного и того же. Сторож держит новое правило:
//
//  1) отчётной копии в системе нет (пресет, страница, пункт меню, кнопка из «Этапов ремонта»);
//  2) срез в списке двигателей ОСТАЛСЯ и работает (кнопка режима на месте);
//  3) старые id не ведут в пустоту — они резолвятся в живой пресет.
//
// Молчаливый обрыв старой ссылки (избранное, ярлык, история) — ровно тот класс поломки,
// который этот сторож не даёт допустить.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const APP = src('../../App.tsx');
const LIST_PAGES = src('./listReportPages.ts');
const DISPATCH = src('../../../../../main/services/reports/dispatch.ts');
const WORK_SHEETS = src('../WorkSheetsPage.tsx');
const ENGINES_LIST = src('../EnginesPage.tsx');
const SHARED_SECTIONS = src('../../../../../../../shared/src/domain/uiSections.ts');
const SHARED_REPORTS = src('../../../../../../../shared/src/domain/reports.ts');
const SHARED_TEMPLATES = src('../../../../../../../shared/src/domain/engineListFilterTemplates.ts');

describe('срез «Сейчас на заводе» живёт в одном месте (промт КАРМАНА #493)', () => {
  it('отчётной копии в системе нет: ни пресета, ни страницы, ни регистрации', () => {
    const catalogIds = REPORT_PRESET_DEFINITIONS.map((p) => String(p.id));
    expect(catalogIds, 'пресет «Сейчас на заводе» снова в каталоге отчётов').not.toContain('engines_now_at_plant');
    expect(
      existsSync(fileURLToPath(new URL('./EnginesNowAtPlantReportPage.tsx', import.meta.url))),
      'страница отчёта «Сейчас на заводе» снова в системе',
    ).toBe(false);
    expect(LIST_PAGES, 'отчётная копия снова зарегистрирована').not.toContain('EnginesNowAtPlantReportPage');
    // Ключ регистрации — проверкой по живому реестру, а не по тексту: в комментарии файла
    // id снятого пресета упомянут намеренно (откуда он ушёл).
    expect(Object.keys(LIST_REPORT_PAGES)).not.toContain('engines_now_at_plant');
    expect(Object.keys(LIST_REPORT_PAGES)).not.toContain('engine_factory_stages');
    expect(Object.keys(LIST_REPORT_PAGES)).not.toContain('engines_at_plant');
    expect(SHARED_REPORTS, 'пресет снова объявлен в реестре').not.toContain("id: 'engines_now_at_plant'");
    expect(DISPATCH, 'сервис отчётов снова знает снятый пресет').not.toContain("case 'engines_now_at_plant':");
  });

  it('пункта «Сейчас на заводе» нет ни в меню, ни в поиске, ни в оболочке', () => {
    expect(SHARED_SECTIONS, 'пункт меню «Производство» снова есть').not.toContain("now_at_plant: 'Сейчас на заводе'");
    expect(SHARED_SECTIONS).not.toContain("'now_at_plant',");
    // Вкладка-дубль в оболочке: рендера пресета больше нет. ОСТАЁТСЯ только переход по
    // старой ссылке — он ведёт на живой раздел (см. следующий тест).
    expect(APP, 'в оболочке снова вкладка «Сейчас на заводе»').not.toContain("t === 'now_at_plant'");
    expect(APP, 'в оболочке снова рендерится снятый пресет').not.toContain('presetId="engines_now_at_plant"');
  });

  it('старая ссылка ведёт на живой раздел, а не в пустоту', () => {
    expect(APP, 'старая ссылка на снятый раздел больше никуда не ведёт').toContain(
      "if (route.id === 'now_at_plant') {",
    );
    expect(APP).toContain("openSectionTab('engines');");
  });

  it('кнопки «Сейчас на заводе» из «Этапов ремонта» больше нет', () => {
    expect(WORK_SHEETS, 'кнопка из этапов ремонта снова ведёт в отчёт').not.toContain('data-now-at-plant-open');
    expect(WORK_SHEETS).not.toContain('onOpenNowAtPlant');
  });

  it('срез в списке двигателей ОСТАЛСЯ: он живёт в шаблоне, кнопка режима убрана', () => {
    // Убиралась отчётная копия, а не сам срез (промт КАРМАНА #493, пункт 10).
    // Владелец 09.12.2026 (голосовой): кнопку режима из панели фильтров убрали — она
    // дублировала ступень «На заводе». Срез как шаблонный режим остался.
    expect(ENGINES_LIST, 'режим перестал быть источником строк').toContain('currentPassRows(props.engines).filter(isEngineAtPlant)');
    expect(ENGINES_LIST, 'кнопка режима вернулась в панель фильтров').not.toContain('data-facet-at-plant-toggle');
    expect(ENGINES_LIST, 'режим перестал ехать в шаблон').toContain('mode: atPlantOnly ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT');
  });

  it('старые id ведут на живое место, а не в «отчёт не найден»', () => {
    // Алиасы `engine_factory_stages` и `engines_at_plant` держат сохранённые ссылки,
    // избранное, шаблоны фильтров и историю. Молчаливый обрыв — потерянный ярлык.
    expect(resolveReportPresetId('engine_factory_stages')).toBe('engines');
    expect(resolveReportPresetId('engines_at_plant')).toBe('engines');
    const target = resolveReportPresetId('engine_factory_stages');
    expect(LIST_REPORT_PAGES[target], 'алиас ведёт на пресет без страницы').toBeDefined();
    expect(REPORT_PRESET_DEFINITIONS.some((p) => p.id === target), 'алиас ведёт на несуществующий пресет').toBe(true);
  });

  it('режим едет в шаблоне: шаблон «Сейчас на заводе» возвращает срез целиком', () => {
    expect(SHARED_TEMPLATES).toContain('mode?: EngineListTemplateMode | undefined;');
    expect(SHARED_TEMPLATES).toContain('ENGINE_LIST_TEMPLATE_MODE_AT_PLANT');
    expect(ENGINES_LIST, 'страница собирает шаблон без режима').toContain('mode: atPlantOnly ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT');
    expect(ENGINES_LIST, 'страница не восстанавливает режим из шаблона').toContain(
      'atPlantOnly: applied.mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT',
    );
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Промт КАРМАНА #181: шаблоны фильтров для списка двигателей.
// Промт КАРМАНА #493 (01.12.2026): шаблон — это КНОПКА (не выпадающий список), ряд кнопок
// в шапке списка; рядом — поле названия и «запомнить»; главный шаблон «Все» есть всегда;
// и в шаблон входит РЕЖИМ списка («Сейчас на заводе»), а не только набор ступеней.
//
// Механика сохранения шаблонов в программе уже была — для отчётов по пресетам: именованные
// шаблоны хранятся в профиле пользователя, едут за оператором на другой компьютер и хранят
// значения фильтров и перечень отключённых фильтров. Список двигателей берёт ТОТ ЖЕ
// механизм, а не новую сущность. Сторож стоит на свойствах: шаблон есть, он сохраняется
// тем же IPC, едет в профиль, помнит режим и НЕ тащит выбранного заказчика и договор.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./EnginesPage.tsx');
const MAIN = src('../../../../main/ipc/register/reports.ts');
const HOOK = src('../hooks/useListFilterTemplates.ts');
const HEADER_STORE = src('../hooks/listHeaderStore.ts');
const FACET_STORE = src('../hooks/facetPanelStore.ts');
const SHARED_TEMPLATES = src('../../../../../../shared/src/domain/engineListFilterTemplates.ts');
const SHARED_REPORTS = src('../../../../../../shared/src/domain/reports.ts');
const SHARED_PROFILE = src('../../../../../../shared/src/domain/userUiProfile.ts');

describe('шаблоны фильтров списка двигателей (промт КАРМАНА #181, #493)', () => {
  it('шаблоны — ряд кнопок, а не выпадающий список', () => {
    expect(PAGE, 'нет ряда шаблонов').toContain('data-engine-filter-template');
    expect(PAGE, 'нет кнопки шаблона').toContain('data-engine-filter-template-btn');
    expect(PAGE, 'выпадающий список шаблонов вернулся').not.toContain('<select\n              value={selectedFilterTemplateId}');
    expect(PAGE, 'нет поля названия шаблона').toContain('data-engine-filter-template-name');
    expect(PAGE, 'нет кнопки сохранения шаблона').toContain('data-engine-filter-template-save');
    expect(PAGE, 'нет удаления шаблона').toContain('data-engine-filter-template-delete');
  });

  it('нажатие на кнопку шаблона применяет его сразу — без диалога и без кнопки «применить»', () => {
    expect(PAGE).toContain('onClick={() => applyFilterTemplate(t.id)}');
    expect(PAGE, 'появилась кнопка «применить» — шаблон должен применяться нажатием').not.toContain(
      'Применить шаблон',
    );
    expect(PAGE).not.toContain('applyFilterTemplateOpen');
  });

  it('главный шаблон «Все» есть всегда и снимает все фильтры и режим', () => {
    expect(SHARED_TEMPLATES).toContain("export const ENGINE_LIST_TEMPLATE_ALL_NAME = 'Все';");
    expect(PAGE).toContain('data-engine-filter-template-all');
    expect(PAGE).toContain('{ENGINE_LIST_TEMPLATE_ALL_NAME}');
    const applyAll = PAGE.slice(
      PAGE.indexOf('const applyAllFilterTemplate ='),
      PAGE.indexOf('const applyAllFilterTemplate =') + 1200,
    );
    expect(applyAll, '«Все» не снимает отбор').toContain('facets: {}');
    expect(applyAll, '«Все» не сбрасывает режим').toContain('atPlantOnly: false');
  });

  it('шаблон сохраняется тем же IPC, что у отчётов, — своим ключом списка', () => {
    expect(HOOK).toContain('window.matrica.reports.filterTemplateSave(');
    expect(HOOK).toContain('window.matrica.reports.filterTemplatesList(');
    expect(HOOK).toContain('window.matrica.reports.filterTemplateDelete(');
    expect(PAGE, 'ключ шаблона списка не тот').toContain("key: 'list:engines'");
    // Ключ списка — в общем реестре шаблонов, а не новая сущность.
    expect(SHARED_REPORTS).toContain("export const LIST_FILTER_TEMPLATE_KEYS = ['list:engines'] as const;");
    expect(MAIN, 'ключ списка не проходит дверь шаблонов').toContain(
      'const VALID_FILTER_TEMPLATE_KEYS = new Set<string>([...VALID_PRESET_IDS, ...LIST_FILTER_TEMPLATE_KEYS]);',
    );
  });

  it('шаблон едет в профиль: выгрузка и вливание берут ключи шаблонов, а не только пресеты', () => {
    // Роуминг шаблонов идёт через ui_profile (секция reportFilterTemplates). Если ключ
    // списка отрежется на выгрузке, шаблоны не переживут другой компьютер.
    expect(MAIN).toContain('resolveFilterTemplateKey(presetKeyRaw)');
    expect(MAIN).toContain('resolveFilterTemplateKey(String(presetKeyRaw))');
    expect(MAIN).toContain('VALID_FILTER_TEMPLATE_KEYS.has(presetKey)');
    // Санитайзер секции профиля не должен выбрасывать перечень включённых ступеней и режим.
    expect(SHARED_PROFILE).toContain('const enabled = Array.isArray(r.enabled)');
    expect(SHARED_PROFILE, 'режим шаблона теряется по дороге на другой компьютер').toContain(
      "const mode = modeRaw === 'all' || modeRaw === 'atPlant' ? modeRaw : '';",
    );
    expect(MAIN, 'режим шаблона выбрасывается санитайзером main-процесса').toContain(
      "const FILTER_TEMPLATE_MODES = new Set<string>(['all', 'atPlant']);",
    );
  });

  it('в шаблон не попадает выбранный заказчик и договор — это правило в домене', () => {
    expect(SHARED_TEMPLATES).toContain(
      "export const ENGINE_LIST_TEMPLATE_EXCLUDED_FACETS = ['customer', 'contract'] as const;",
    );
    expect(SHARED_TEMPLATES).toContain('if (isTemplateExcludedFacet(facetId)) continue;');
    // Страница собирает шаблон общим сборщиком, а не своей копией правила.
    expect(PAGE).toContain('buildEngineListTemplatePayload(');
    expect(PAGE).toContain('applyEngineListTemplatePayload(');
  });

  it('применение шаблона не трогает сортировку и видимость колонок', () => {
    const apply = PAGE.slice(PAGE.indexOf('const applyFilterTemplate ='), PAGE.indexOf('const applyFilterTemplate =') + 1800);
    expect(apply).toContain('patchState({');
    expect(apply, 'шаблон сортирует список — обстановка оператора поехала').not.toContain('sortKey');
    expect(apply, 'шаблон меняет колонки — обстановка оператора поехала').not.toContain('columnLayout');
    expect(apply, 'шаблон не открывает нужные ступени — отбор не видно').toContain('facetFields:');
  });

  it('после применения заказчик и договор пусты', () => {
    const apply = PAGE.slice(PAGE.indexOf('const applyFilterTemplate ='), PAGE.indexOf('const applyFilterTemplate =') + 1800);
    expect(apply, 'старый фильтр заказчика остался — после шаблона он не пуст').toContain("customerFilter: ''");
  });
});

// Промт КАРМАНА #493: шапка списка сворачивается по частям и целиком, состояние живёт на
// машине оператора и переживает перезапуск программы.
describe('шапка списка двигателей сворачивается (промт КАРМАНА #493)', () => {
  it('у каждой части шапки своя кнопка свернуть/развернуть', () => {
    expect(PAGE).toContain('data-engines-header');
    expect(PAGE).toContain('data-engines-header-bar');
    expect(PAGE).toContain('data-engines-header-toggle="all"');
    expect(PAGE).toContain('data-engines-header-toggle="toolbar"');
    expect(PAGE).toContain('data-engines-header-toggle="templates"');
    // Часть «фильтры» сворачивается общей кнопкой — своей у экрана не заводим.
    expect(PAGE).toContain('<FacetPanelToggle usageKey="list:engines" />');
  });

  it('шапка сворачивается целиком: остаются кнопки шаблонов и список', () => {
    expect(PAGE).toContain('header.collapsedAll');
    expect(PAGE, 'свёрнутая шапка прячет и ряд шаблонов — их бы нечем было переключать').toContain(
      'header.isPartCollapsed(\'templates\')',
    );
    expect(PAGE, 'свёрнутая шапка не убирает панель фильтров').toContain('{!header.collapsedAll ? (');
  });

  it('состояние сворачивания живёт на машине оператора и переживает перезапуск', () => {
    // Ключ с id оператора + localStorage: переживает перезапуск и обновление, но на другую
    // машину не уезжает (критерий приёмки: «на другой машине шапка в исходном состоянии»).
    expect(HEADER_STORE).toContain("const STORAGE_PREFIX = 'matrica:listHeader:'");
    expect(HEADER_STORE).toContain('window.localStorage.setItem');
    expect(HEADER_STORE).toContain('window.localStorage.getItem');
    expect(HEADER_STORE, 'состояние шапки не привязано к оператору').toContain(
      "const user = String(userId ?? '').trim() || 'guest';",
    );
    expect(HEADER_STORE, 'состояние шапки уехало бы в профиль — на другой машине это лишнее').not.toContain(
      'ui_profile',
    );
    // Часть «фильтры» — общий стор; он тоже должен переживать перезапуск.
    expect(FACET_STORE).toContain('window.localStorage.setItem');
    expect(FACET_STORE, 'панель фильтров не привязана к оператору').toContain('let currentUserId = \'\';');
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { applyEngineFacets, engineFacetOptions, type EngineListItem } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

// Ступенчатый фильтр списка двигателей: логика чистая и покрыта своими тестами, а рвётся провод —
// список может остаться на прежнем массиве, и тогда фильтр рисуется, считает, показывает числа
// и НИЧЕГО не отбирает. Сторож держит именно цепочку «отбор → сортировка → таблица».
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const PAGE = src('./EnginesPage.tsx');
// Разметка ступеней общая для двигателей и контрактов; двигательный компонент — тонкая обёртка,
// подставляющая свои ступени. Сторожим обе половины: обёртка без ступеней рисует пустую панель.
const WRAPPER = src('../components/EngineFacetFilter.tsx');
const FILTER = src('../components/FacetFilter.tsx');
const TOOLBAR = src('../components/PageToolbar.tsx');
// Движок ступеней: разовый день — правило отбора, а не украшение панели.
const SHARED_FACETS = src('../../../../../../shared/src/domain/listFacets.ts');

describe('ступенчатый фильтр доезжает до строк списка', () => {
  it('таблица строится по отфильтрованному ступенями массиву', () => {
    expect(PAGE).toContain('applyEngineFacets(facetRows, facets, sheetTypes, stageTemplates, { nowMode: atPlantOnly })');
    expect(PAGE, 'сортировка снова берёт список до ступеней').toContain('const items = [...facetFiltered];');
    expect(PAGE).toContain("if (String(query ?? '').trim()) return facetFiltered;");
  });

  it('печать этикеток печатает то же, что видно в списке', () => {
    expect(PAGE).toContain('facetFiltered.map((e) => ({');
  });

  it('старые одиночные фильтры тулбара сняты, а их значения переезжают в ступени', () => {
    expect(PAGE, 'два фильтра об одном и том же — один из них невидим').not.toContain('<option value="">Контрагент: все</option>');
    expect(PAGE).not.toContain('<option value="all">Акт компл.: все</option>');
    expect(PAGE, 'кнопка «Рекламационные» дублировала свою же ступень').not.toContain('>\n          Рекламационные\n        </Button>');
    for (const migration of [
      "if (customerFilter && !engineFacetIsActive(base, 'customer')) out.customer = [customerFilter];",
      "if (onlyReclamation && !engineFacetIsActive(base, 'reclamation')) out.reclamation = ['yes'];",
      "if (completenessFilter !== 'all' && !engineFacetIsActive(base, 'completenessAct')) out.completenessAct = [completenessFilter];",
    ]) {
      expect(PAGE).toContain(migration);
    }
    // Полей дат прихода в тулбаре нет вовсе (владелец 08.09.2026), и сохранённая граница
    // НЕ переезжает в ступень: снять её потом было бы нечем — поля, которое её показывало,
    // на экране больше не существует.
    expect(PAGE).not.toContain('contractDateFrom');
    expect(PAGE).not.toContain('contractDateTo');
  });

  it('ступень с выбранными значениями показывается всегда', () => {
    // Иначе отбор идёт, а чем именно — на экране не видно.
    expect(PAGE).toContain('Array.from(new Set([...known, ...active]))');
  });

  it('кнопка сброса чистит ступени, их значения и все легаси-поля', () => {
    for (const cleared of ['facets: {},', 'facetFields: [],', "customerFilter: '',", 'onlyReclamation: false,', "completenessFilter: 'all',"]) {
      expect(PAGE).toContain(cleared);
    }
    expect(FILTER).toContain('data-facet-reset');
  });

  it('тулбар очищен от кнопок, чью работу делает шапка столбцов и раздел «Отчёты»', () => {
    // Владелец 08.09.2026: колонку превью убирают в шапке, а отчёт «Двигатели» живёт в
    // каталоге отчётов (пресет engines) — вторые точки входа только дублировали.
    expect(PAGE).not.toContain('Отключить превью');
    // Ищем сам вызов, а не слова: упоминание отчёта осталось в комментарии — и это правильно,
    // он объясняет, куда делась кнопка.
    expect(PAGE).not.toContain('props.onOpenReport');
    expect(PAGE, 'мёртвый механизм видимости не должен остаться в коде').not.toContain('requireShowPreviews');
  });

  it('кнопка «Фильтры» есть и всегда достижима — панель открывается и сворачивается ею', () => {
    // ⚠️ Разворот решения 12.11.2026 («убери кнопку „Фильтры“ отовсюду»), решение владельца
    // 25.11.2026 (промт КАРМАНА #151): кнопка ВЕРНУЛАСЬ в верхнюю панель управляющих кнопок и
    // открывает/сворачивает панель фильтров. Свёрнутая панель исчезает с экрана целиком — без
    // кнопки до неё не добраться.
    //
    // Промт КАРМАНА #493: в списке двигателей шапка сворачивается по частям и целиком, и
    // кнопка «Фильтры» переехала в РЯД ШАПКИ (`data-engines-header-bar`): этот ряд не
    // сворачивается целиком и не уезжает в меню переполнения «⋯» — значит, кнопка остаётся
    // на экране даже тогда, когда управляющие кнопки убраны.
    expect(PAGE).toContain('<FacetPanelToggle usageKey="list:engines" />');
    const at = PAGE.indexOf('<FacetPanelToggle');
    expect(at, 'кнопки «Фильтры» нет').toBeGreaterThan(-1);
    expect(PAGE.slice(Math.max(0, at - 4000), at)).toContain('data-engines-header-bar');
    // Панель при этом на месте — под шапкой, как и просили.
    expect(PAGE).toContain('<EngineFacetFilter');
    // Поиск и его спутники не уезжают в меню переполнения: без них список неуправляем.
    expect(PAGE).toContain('<ToolbarPin');
  });

  it('ряд кнопок — влево, лишнее переносится на вторую строку, дальше — в меню', () => {
    // Владелец 24.11.2026 (промт КАРМАНА #118) отменил прежнее «строго одна строка»:
    // кнопка, не поместившаяся по ширине, переносится ВЛЕВО (на вторую строку), а не
    // уезжает за правый край. Предел — две строки (выше тулбар съедал бы высоту списка).
    expect(PAGE).toContain('<PageToolbar');
    expect(TOOLBAR).toContain("flexWrap: 'wrap'");
    expect(TOOLBAR).toContain("justifyContent: 'flex-start'");
    expect(TOOLBAR).toContain('const MAX_ROWS = 2;');
    expect(TOOLBAR).toContain('data-toolbar-overflow');
    expect(TOOLBAR, 'закреплённые элементы в меню не уезжают').toContain('if (!it || measured.pinned[it.key]) continue;');
    expect(TOOLBAR, 'уехавший элемент рисуется в ОДНОМ месте, иначе диалог раздвоится').toContain(
      '.filter((it) => !hiddenKeys.has(it.key))',
    );
  });

  it('выбор колонок — рядом плашек между фильтрами и шапкой списка, а не кнопкой в тулбаре', () => {
    // Владелец 12.11.2026: «та кнопка, которая у нас сейчас есть в панели кнопок управления
    // списками, нужно убрать кнопку колонки списка полностью… теперь этими колонками нужно
    // управлять вот этими плашками». Ряд плашек — между панелью фильтров и шапкой списка.
    expect(PAGE, 'кнопка «Колонки списка» вернулась бы в тулбар').not.toContain('ColumnSettingsButton');
    expect(PAGE, 'ряд плашек колонок на месте').toContain('<ListColumnChips');
    const toolbar = PAGE.slice(PAGE.indexOf('<PageToolbar'), PAGE.indexOf('</PageToolbar>'));
    expect(toolbar, 'в тулбаре колонок больше нет').not.toContain('<ListColumnChips');
    // Порядок на экране: панель фильтров → ряд плашек → шапка списка.
    const chips = PAGE.indexOf('<ListColumnChips');
    expect(chips, 'ряд плашек на месте').toBeGreaterThan(PAGE.indexOf('<EngineFacetFilter'));
    expect(chips, 'ряд плашек — до шапки списка').toBeLessThan(PAGE.indexOf('<VirtualTable'));
    expect(PAGE, 'в панель фильтров кнопка больше не отдаётся').not.toContain('columnsControl={');
    expect(FILTER, 'слот колонок из панели убран — иначе останется мёртвая разметка').not.toContain('data-facet-columns');
  });

  // Владелец 16.09.2026: «Сбросить фильтр» — самой первой кнопкой панели, до ступеней.
  // Владелец 25.11.2026 (промт КАРМАНА #151): в ряду панели порядок стал [сворачивание]
  // [«Сбросить фильтры»] [плашки], но выход из фильтра по-прежнему ищут в начале панели, а не
  // в её хвосте, который на узком окне уезжает под перенос ступеней.
  // Свойство, а не написание: сторож сравнивает ПОРЯДОК В РАЗМЕТКЕ (где клетка сброса
  // вызывается раньше ряда ступеней), поэтому переживёт и смену стилей, и переименование
  // подписи, но поймает возврат кнопки в хвост ряда. Именно разметка, а не позиция
  // атрибута в файле: обработчик клика по ячейке тоже упоминает имя атрибута.
  it('выход из фильтра стоит в начале панели — до кнопок ступеней', () => {
    const reset = FILTER.indexOf('{renderResetButton()}');
    const firstFacet = FILTER.indexOf('mainFields.map(renderFacetColumn)');
    expect(reset, 'кнопка сброса на месте').toBeGreaterThan(0);
    expect(firstFacet, 'кнопки ступеней на месте').toBeGreaterThan(0);
    expect(reset, 'выход из фильтра ищут в начале панели, а не в её хвосте').toBeLessThan(firstFacet);
  });

  it('панель фильтров сворачивается кнопкой, а отбор продолжает работать', () => {
    // Владелец 25.11.2026 (промт КАРМАНА #151): панель открывается и сворачивается кнопкой
    // «Фильтры» в тулбаре; свёрнутая — исчезает с экрана целиком, но отбор остаётся.
    expect(FILTER, 'у панели нет кнопки сворачивания').toContain('data-facet-collapse');
    expect(FILTER, 'у кнопки нет признака раскрытости').toContain('aria-expanded={expanded}');
    // Свёрнутая панель исчезает целиком — ни рамки, ни сброса, ни плашек.
    expect(FILTER, 'панель должна исчезать с экрана целиком').toContain('if (!expanded) return null;');
    // Раскрытость живёт в общем сторе (его же читает кнопка в тулбаре) — странице знать о ней
    // не надо, и своего состояния у списка не появляется.
    expect(PAGE, 'у списка не должно быть своего состояния раскрытости панели').not.toContain('facetsOpen');
    expect(PAGE, 'у списка не должно быть своего состояния раскрытости панели').not.toContain(
      'facetPanelExpanded',
    );
    // Отбор живёт в `selection`, а не в раскрытости панели.
    expect(PAGE).toContain('applyEngineFacets(facetRows, facets, sheetTypes, stageTemplates, { nowMode: atPlantOnly })');
  });

  it('обёртка двигателей подставляет в общий фильтр именно свои ступени — со справочником видов работ', () => {
    // Владелец 16.09.2026: «обкатки нет в фильтре» — ряд этапов должен сеяться справочником,
    // а не собираться из строк; справочник доезжает до ступеней и до отбора одним и тем же путём.
    // Промт КАРМАНА #277: у списка двигателей свой набор ступеней (`engineListFacets`) — одна
    // ступень по этапам вместо трёх, лишние под спойлером.
    // Владелец 05.12.2026: ступени ещё знают про режим «Сейчас на заводе» — он меняет смысл
    // строки этапа («проходил» ⇄ «стоит сейчас»), и ступень об этом сказать должна.
    expect(WRAPPER).toContain('engineListFacets(types, stageTemplates, selection, { nowMode }) as readonly FacetDescriptor<EngineListItem>[]');
    expect(WRAPPER).toContain('rows={props.engines}');
    expect(PAGE).toContain('const sheetTypes = useWorkSheetTypeRefs();');
    expect(PAGE).toContain('types={sheetTypes}');
  });

  it('шаблон этапов доезжает до ступеней тем же путём, что виды работ', () => {
    expect(WRAPPER).toContain('stageTemplates?: readonly RepairStageTemplate[]');
    expect(PAGE).toContain('const stageTemplates = useRepairStageTemplateRefs();');
    expect(PAGE).toContain('stageTemplates={stageTemplates}');
  });

  it('ступень по датам рисует две границы, а не список значений', () => {
    expect(FILTER).toContain("if (facet.kind === 'dateRange') {");
    expect(FILTER).toContain('data-facet-date={`${fieldId}:from`}');
    expect(FILTER).toContain('data-facet-date={`${fieldId}:to`}');
  });

  // Владелец 19.10.2026: «быстрый выбор одного дня» — одна дата ставит обе границы разом.
  // Своё поле у диапазона не заводим: список не должен знать второго способа отбора по датам.
  it('у ступени по датам есть быстрый выбор ровно одного дня', () => {
    expect(FILTER).toContain('data-facet-day={fieldId}');
    expect(FILTER).toContain('setFacetDay(props.selection, fieldId, e.target.value)');
    expect(SHARED_FACETS).toContain('export function setFacetDay(');
    expect(SHARED_FACETS).toContain('else out[facetId] = { from: value, to: value };');
  });

  it('варианты считаются по отобранному, а имя цеха подставляется до подсчёта', () => {
    expect(PAGE).toContain('engines={facetRows}');
    // Цех приходит идентификатором (+ снимок имени из истории) — без имени ступень
    // показала бы UUID/«без названия». Резолв — общим хуком со списком и отчётом.
    expect(PAGE, 'цех приходит идентификатором — без имени ступень покажет UUID').toContain(
      'resolveWorkshopName(workshopNameById, engine.workshopId, engine.workshopName)',
    );
  });

  it('контроль на живых данных: отбор и варианты работают вместе', () => {
    // Строка списка несёт ещё служебные поля (updatedAt/syncStatus) — для отбора они не нужны,
    // поэтому фикстура частичная и приводится к типу строки явно.
    const engines = [
      { id: 'a', engineNumber: 'a', customerId: 'CP1', customerName: 'Первый', engineBrandId: 'BR1', engineBrand: 'Д-245' },
      { id: 'b', engineNumber: 'b', customerId: 'CP2', customerName: 'Второй', engineBrandId: 'BR2', engineBrand: 'ЯМЗ' },
    ] as unknown as EngineListItem[];
    expect(applyEngineFacets(engines, { customer: ['CP1'] }).map((e) => e.id)).toEqual(['a']);
    expect(engineFacetOptions(engines, { customer: ['CP1'] }, 'brand').map((o) => o.value)).toEqual(['BR1']);
  });
});

// Бирки на двигатель (владелец 22.09.2026) — единственная печать списка, которая идёт от
// ВЫДЕЛЕНИЯ, а не от фильтра. Соседние кнопки («Печать этикеток») берут отфильтрованное, и
// стоит перепутать источник — оператор молча получит пачку листов на весь парк.
describe('бирки печатаются по выделенным строкам, а не по фильтру', () => {
  it('набор бирок собирается из выделения списка', () => {
    expect(PAGE).toContain('props.engines.filter((e) => selection.selectedIds.has(String(e.id)))');
    expect(PAGE, 'диалогу бирок отдаётся выделение, а не отфильтрованный список').toContain('setTagInitial(selectedEngines.map(');
    expect(PAGE).toContain('initial={tagInitial ?? []}');
  });

  it('этикетки по-прежнему берут отфильтрованное — источники не перепутаны', () => {
    expect(PAGE).toContain('facetFiltered.map((e) => ({');
    const tagDialog = PAGE.slice(PAGE.indexOf('<EngineTagPrintDialog'), PAGE.indexOf('<EngineTagPrintDialog') + 260);
    expect(tagDialog, 'бирки не должны питаться списком этикеток').not.toContain('labelTargets');
    expect(tagDialog).not.toContain('facetFiltered');
  });

  it('пустое выделение проговаривается словами, а не печатает весь список', () => {
    expect(PAGE).toContain('selectedEngines.length === 0 && tagQueue.items.length === 0');
    expect(PAGE).toContain('setTagHintVisible(true);');
    expect(PAGE, 'подсказка должна называть, что делать').toContain('Бирки печатаются на выделенные двигатели');
  });

  it('пункт ПКМ-меню для пачки выделенных строк есть и не зависит от наряда на сборку', () => {
    // Пункт объявлен списком как групповое действие (промт КАРМАНА #67): счётчик
    // «(N)» к подписи добавляет сам кит.
    expect(PAGE).toContain("id: 'engine-tags-bulk'");
    expect(PAGE).toContain("label: '🏷️ Бирки на выбранные'");
    expect(PAGE).toContain("scope: 'bulk'");
    // Раньше меню вовсе не открывалось без onCreateAssemblyOrder — тогда пункт был бы недостижим.
    expect(PAGE).not.toContain('if (!result.openMenu || !props.onCreateAssemblyOrder) return;');
  });
});

const TAG_DIALOG = src('../components/EngineTagPrintDialog.tsx');
const ENGINE_CARD = src('./EngineDetailsPage.tsx');

// Одна форма печати с очередью (владелец 01.10.2026): список и карточка добирают
// в общий набор, снятие галочки убирает из превью, добор — поиском по номеру.
describe('очередь печати бирок', () => {
  it('диалог держит очередь с галочками и добором поиском', () => {
    expect(TAG_DIALOG).toContain('useTagPrintQueue()');
    expect(TAG_DIALOG).toContain('data-tag-queue');
    expect(TAG_DIALOG).toContain('data-tag-search');
    expect(TAG_DIALOG).toContain('data-tag-check={item.engineId}');
    expect(TAG_DIALOG).toContain('data-tag-remove={item.engineId}');
    expect(TAG_DIALOG).toContain('data-tag-add={m.engineId}');
    expect(TAG_DIALOG).toContain('queue.enqueue([...props.initial])');
  });

  it('в печать идут только отмеченные — снятые остаются в наборе', () => {
    expect(TAG_DIALOG).toContain('queue.items.filter((i) => i.checked)');
  });

  it('карточка добирает себя в очередь по engineId, а не печатает сразу', () => {
    expect(ENGINE_CARD).toContain('setEngineTagInitial([{ ...engineTagSource, engineId: String(props.engineId) }])');
    expect(ENGINE_CARD).toContain('initial={engineTagInitial ?? []}');
  });

  it('пустые список и очередь проговариваются словами, а не печатают парк', () => {
    expect(PAGE).toContain('selectedEngines.length === 0 && tagQueue.items.length === 0');
    expect(PAGE).toContain('setTagHintVisible(true);');
  });

  it('по умолчанию — портрет и 4 бирки, ориентация переключается', () => {
    expect(TAG_DIALOG).toContain('data-engine-tags-orientation={o}');
    expect(TAG_DIALOG).toContain("orientation: 'portrait'");
    expect(TAG_DIALOG).toContain('{ perSheet: 4, orientation: ');
  });
});

const SELECTION_HOOK = src('../hooks/useListSelection.ts');

// Выделение обязано переживать поиск и возврат из карточки (владелец 01.10.2026):
// вторая галочка больше не гасит первую, поиск не выкидывает выбранное из печати.
describe('выделение списка липнет, а не слетает', () => {
  it('набор персистится в sessionStorage и читается обратно', () => {
    expect(PAGE).toContain("persistKey: 'list:engines:selection'");
    expect(SELECTION_HOOK).toContain('matrica:listSelection:');
    expect(SELECTION_HOOK).toContain('window.sessionStorage.getItem(storageKey)');
    expect(SELECTION_HOOK).toContain('window.sessionStorage.setItem(storageKey, JSON.stringify(');
  });

  it('клик внутри списка и открытие карточки набор не чистят', () => {
    expect(SELECTION_HOOK).toContain("target.closest('[data-list-root=\"true\"]')");
    expect(PAGE).toContain('data-list-root="true"');
    const primary = SELECTION_HOOK.slice(
      SELECTION_HOOK.indexOf('const onRowPrimaryAction'),
      SELECTION_HOOK.indexOf('const onRowContextMenu'),
    );
    expect(primary, 'открытие карточки гасило весь набор').not.toContain('clearSelection()');
  });

  it('клавиатура гасит только по Escape, а не любым символом', () => {
    expect(SELECTION_HOOK).toContain("if (e.key === 'Escape') clearSelection();");
    expect(SELECTION_HOOK).not.toContain('if (!e.shiftKey) clearSelection();');
  });
});

// Поиск по значениям ступени (владелец 02.10.2026: 50 заказчиков глазами не найти).
describe('ступень с кучей значений ищется вводом', () => {
  it('поле поиска, выбранное не прячется, пустой результат проговаривается', () => {
    expect(FILTER).toContain('data-facet-value-search={fieldId}');
    expect(FILTER).toContain('FACET_VALUE_SEARCH_THRESHOLD');
    expect(FILTER, 'выбранное видно всегда — иначе снять его можно только сбросом').toContain(
      'if (option.selected) return true;',
    );
    expect(FILTER).toContain('по запросу ничего нет');
  });
});

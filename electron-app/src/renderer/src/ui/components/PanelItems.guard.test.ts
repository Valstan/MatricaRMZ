import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Промт КАРМАНА #281: кнопки панели управления и плашки фильтров переставляются мышью,
// ненужные уходят под спойлер (перетаскиванием или правой кнопкой) и возвращаются обратно.
//
// Правило держится на ТРЁХ вещах, и все три рвутся молча:
//  1) ОДНО правило на обе панели — общий модуль `PanelItems.tsx`, а не две копии;
//  2) раскладка живёт в профиле пользователя (секция `panelLayouts`) — иначе перестановка
//     не пережила бы перезапуск и не доехала бы до другой машины;
//  3) «Похожие» стоит рядом с поиском, а поиск и «искать везде» не улетают под спойлер.
//
// Перевод строки нормализуется: на копии с CRLF многострочные ожидания не совпали бы ни при
// какой вёрстке, и сторож краснел бы от настройки Git, а не от кода.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const TOOLBAR = src('./PageToolbar.tsx');
const FILTER = src('./FacetFilter.tsx');
const ITEMS = src('./PanelItems.tsx');
const STORE = src('../hooks/panelLayoutStore.ts');
const HOOK = src('../hooks/usePanelLayout.ts');
const PROFILE = src('../../../../../../shared/src/domain/userUiProfile.ts');

/** Экраны, где «Похожие» обязано стоять рядом с поиском (владелец 30.11.2026). */
const PAGES: ReadonlyArray<{ name: string; source: string }> = [
  { name: 'EnginesPage', source: src('../pages/EnginesPage.tsx') },
  { name: 'ContractsPage', source: src('../pages/ContractsPage.tsx') },
  { name: 'CounterpartiesPage', source: src('../pages/CounterpartiesPage.tsx') },
  { name: 'EmployeesPage', source: src('../pages/EmployeesPage.tsx') },
  { name: 'WorkSheetsPage', source: src('../pages/WorkSheetsPage.tsx') },
  { name: 'reports/EnginesReportPage', source: src('../pages/reports/EnginesReportPage.tsx') },
  { name: 'reports/WorkSheetsReportPage', source: src('../pages/reports/WorkSheetsReportPage.tsx') },
];

describe('переставляемый ряд: одно правило на кнопки тулбара и плашки фильтров', () => {
  it('обе панели берут поведение из ОДНОГО модуля', () => {
    expect(ITEMS, 'общий модуль поведения ряда').toContain('export function usePanelItemDrag(');
    expect(ITEMS).toContain('export function usePanelMoveMode(');
    expect(ITEMS).toContain('export function PanelMoveHandle(');
    expect(ITEMS).toContain('export function PanelSpoiler(');
    expect(ITEMS).toContain('export function PanelItemContextMenu(');
    expect(TOOLBAR).toContain("from './PanelItems.js'");
    expect(FILTER).toContain("from './PanelItems.js'");
  });

  it('спойлер и правая кнопка есть у обеих панелей', () => {
    for (const [name, code] of [
      ['тулбар', TOOLBAR],
      ['плашки фильтров', FILTER],
    ] as const) {
      expect(code, `${name}: спойлера нет`).toContain('PanelSpoiler');
      expect(code, `${name}: правой кнопки нет`).toContain('onContextMenu');
      expect(code, `${name}: клавиатурного режима нет`).toContain('usePanelMoveMode');
      expect(code, `${name}: ручки перемещения нет`).toContain('PanelMoveHandle');
    }
  });

  it('кнопка-спойлер принимает отпущенный элемент, а список спойлера — отдаёт его обратно', () => {
    // Приём броска: элемент, отпущенный на кнопке-спойлере, улетает под спойлер.
    expect(ITEMS).toContain('actionsRef.current.onHide(dragged);');
    // Возврат: элемент из списка спойлера вытаскивается обратно в ряд.
    expect(ITEMS).toContain('props.onRestore(item.id)');
    expect(ITEMS).toContain('onShow: (id: string, targetId?: string) => void;');
  });

  it('запасной путь для тач-планшета — ручка и стрелки, как у ручки строк', () => {
    expect(ITEMS).toContain('data-panel-move-handle');
    expect(ITEMS).toContain("event.key === 'ArrowLeft'");
    expect(ITEMS).toContain("event.key === 'ArrowRight'");
    // В поле ввода стрелки двигают курсор, а не элемент ряда.
    expect(ITEMS).toContain("tag === 'INPUT'");
  });
});

describe('раскладка ряда живёт в профиле пользователя', () => {  it('модель одна — порядок + состав (что под спойлером)', () => {
    expect(STORE).toContain('export function readPanelLayout(');
    expect(STORE).toContain('export function writePanelLayout(');
    expect(STORE).toContain('export function hydratePanelLayouts(');
    expect(STORE).toContain('export function setPanelLayoutUser(');
    expect(HOOK).toContain('export function usePanelLayout(');
    // Ключ привязан к оператору: чужая перестановка не видна.
    expect(STORE).toContain('matrica:panelLayout:');
  });

  it('профиль знает секцию panelLayouts (она едет на любой клиент)', () => {
    expect(PROFILE).toContain('panelLayouts?: Record<string, UserUiProfilePanelLayout>;');
    expect(PROFILE).toContain('sanitizePanelLayouts(r.panelLayouts)');
  });
});

describe('«Похожие» рядом с поиском, а поиск — под спойлер не уходит', () => {
  it('на главных списках «Похожие» стоит сразу за полем поиска', () => {
    for (const page of PAGES) {
      const searchAt = page.source.indexOf('<ToolbarSearchField');
      expect(searchAt, `${page.name}: поля поиска в тулбаре нет`).toBeGreaterThan(-1);
      const similarAt = page.source.indexOf('<SearchModeToggle');
      expect(similarAt, `${page.name}: кнопки «Похожие» нет`).toBeGreaterThan(-1);
      // Между поиском и «Похожие» не должно быть другой кнопки.
      const between = page.source.slice(searchAt, similarAt);
      expect(between, `${page.name}: между поиском и «Похожие» что-то встало`).not.toContain('<Button');
    }
  });

  it('поиск помечен «не убирать под спойлер», а «Похожие» — обычная кнопка', () => {
    expect(TOOLBAR).toContain('data-toolbar-keep');
    expect(TOOLBAR).toContain('if (isKept(id)) return;');
    for (const page of PAGES) {
      expect(page.source, `${page.name}: поиск не защищён от спойлера`).toMatch(/<ToolbarPin key="search" keep>/);
    }
  });

  it('у каждой панели свой ключ раскладки, и он не пустой', () => {
    expect(TOOLBAR, 'у тулбара ключа раскладки нет').toContain('layoutId');
    expect(FILTER, 'у плашек фильтров ключа раскладки нет').toContain('chipLayoutId');
    expect(FILTER).toContain('facetchips:');
  });
});

// Дефекты, найденные живым смоуком 30.11.2026: оба выглядели как «всё работает»
// в коде, но ломались на живой машине. Сторож держит оба.
describe('дефекты, найденные живым смоуком (30.11.2026)', () => {
  it('перетаскиваемый элемент помнится в ref, а не только в state', () => {
    // Между `dragstart` и `drop` React не обязан успеть перерисоваться: если id
    // перетаскиваемого лежит только в state, обработчик `drop` увидит null и
    // потеряет элемент (порядок не меняется, элемент не улетает под спойлер).
    expect(ITEMS).toContain('const dragIdRef = useRef<string | null>(null);');
    expect(ITEMS).toContain('dragIdRef.current = id;');
    expect(ITEMS).toContain('const dragged = dragIdRef.current;');
    // Сброс перетаскивания обязан чистить и ref — иначе следующий бросок утащит
    // не тот элемент.
    expect(ITEMS).toContain('dragIdRef.current = null;');
  });

  it('кнопка-спойлер открывает список спрятанного', () => {
    // Без клика по кнопке список спойлера не открывался: оператор прятал кнопку
    // и не мог её вернуть (в списке пусто, а кнопка молча ничего не делала).
    expect(ITEMS).toContain('onClick={() => setOpen((v) => !v)}');
    expect(ITEMS).toContain('data-panel-spoiler-list');
  });
});

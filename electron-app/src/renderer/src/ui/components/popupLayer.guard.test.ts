import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { POPUP_Z_INDEX } from './PopupLayer.js';

// Сторож этажа всплывающих меню.
//
// Владелец 18.09.2026 (планшет): «всплывающее меню уходит на задний план, под список».
// Корень — не маленькое число `z-index`, а КОНТЕКСТ НАЛОЖЕНИЯ предка: меню кнопочной
// панели живёт внутри `.v3-menu-overlay` (z-index 40), меню тулбара — внутри липкой
// шапки, меню строки — внутри вкладки. Любое число внутри такого предка не поднимает
// меню выше самого предка, поэтому лечение — портал в `body` (`PopupLayer`).
//
// Порвать это молча легко: достаточно «починить» меню обратно на `position:absolute`
// или вернуть локальный `zIndex`. Ни типы, ни линт этого не заметят — на десктопе
// в большинстве мест меню всё равно будет видно.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

/** Меню, которые ОБЯЗАНЫ рисоваться порталом. Файл → как выглядит его меню в коде. */
const PORTALED = [
  ['./ListContextMenu.tsx', 'меню строки списка и меню аккаунта'],
  ['./PageToolbar.tsx', '«Ещё кнопки» тулбара'],
  ['./WarehouseDocumentStatusFilterDropdown.tsx', 'отбор статусов документов'],
  ['../shellV2/ButtonPanel.tsx', 'меню кнопки в панели МЕНЮ'],
  ['../pages/HistoryPage.tsx', 'меню ярлыка «Моего круга»'],
  ['./DesktopFileActionsPanel.tsx', 'панель действий над выделенными файлами на Верстаке'],
  ['./FileActionsMenu.tsx', 'меню действий над отмеченными файлами (поиск по файлам, вложения карточки)'],
  ['./AttachmentOriginalViewer.tsx', 'полноэкранный просмотр вложения (планшет)'],
] as const;

describe('всплывающие меню живут в портале поверх окна', () => {
  for (const [file, what] of PORTALED) {
    it(`${what} рисуется через PopupLayer`, () => {
      const text = src(file);
      expect(text, `${file}: пропал импорт PopupLayer`).toContain('PopupLayer');
      expect(text, `${file}: меню больше не обёрнуто в <PopupLayer>`).toContain('<PopupLayer>');
    });
  }

  it('этаж меню выше всех диалогов приложения', () => {
    // Самый высокий слой, кроме меню: смена аккаунта и !important-слой global.css.
    expect(POPUP_Z_INDEX).toBeGreaterThan(12000);
  });

  it('CSS-меню кнопочной панели стоит на том же этаже, что и портал', () => {
    const css = src('../shellV2/buttonPanel.css');
    const rule = css.match(/\.v2-context-menu\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule, 'у .v2-context-menu пропал z-index').toMatch(/z-index:\s*(\d+)/);
    const value = Number(rule.match(/z-index:\s*(\d+)/)?.[1] ?? 0);
    expect(value, 'z-index меню кнопки разошёлся с POPUP_Z_INDEX').toBe(POPUP_Z_INDEX);
  });

  it('у переведённых меню не осталось собственного локального этажа', () => {
    for (const [file] of PORTALED) {
      const text = src(file);
      expect(text, `${file}: вернулся локальный zIndex — портал перестанет решать задачу`).not.toMatch(
        /zIndex:\s*(?:40|50|60|13000)\b/,
      );
    }
  });
});

describe('PR-H: компактная ширина и таймаут 15 с', () => {
  it('опция compactWidth в AnchoredOptions', () => {
    expect(src('./PopupLayer.tsx')).toContain('compactWidth?: boolean');
  });

  it('таймаут автоскрытия 15 секунд', () => {
    expect(src('./PopupLayer.tsx')).toContain('15_000');
  });

  it('автоскрытие не срабатывает при курсоре на меню', () => {
    expect(src('./PopupLayer.tsx')).toContain("!node.matches(':hover')");
  });

  it('событие popup-auto-close для закрытия по таймауту', () => {
    expect(src('./PopupLayer.tsx')).toContain('popup-auto-close');
  });
});

/**
 * Меню, привязанные к кнопке общим хуком `useAnchoredPopup` — их правило одно
 * (промт КАРМАНА #1086: меню отбора по виду выскакивало не под кнопкой и было
 * прозрачным; владелец жаловался на одно меню — правило должно быть одно на всех).
 */
const ANCHORED_MENUS = [
  ['./KindQuickFilter.tsx', 'отбор по виду (ГОЗ / Гражд.)'],
  ['./PageToolbar.tsx', '«Ещё кнопки» в ряду управляющих кнопок'],
  ['./SearchFieldPicker.tsx', 'выбор поля поиска'],
  ['./WarehouseDocumentStatusFilterDropdown.tsx', 'отбор статусов складского документа'],
] as const;

describe('всплывающее меню: одно правило на все', () => {
  for (const [file, what] of ANCHORED_MENUS) {
    it(`${what}: фон плашки из темы, а не из несуществующей переменной`, () => {
      const text = src(file);
      expect(text, `${file}: фон меню задан переменной, которой нет ни в одной теме`).not.toContain(
        'var(--panel)',
      );
      expect(text, `${file}: плашка не берёт общий стиль поверхности`).toContain('POPUP_SURFACE_STYLE');
    });
  }

  it('меню меряется в своей раскладке, а не в растянутом на окно блоке', () => {
    const text = src('./PopupLayer.tsx');
    // Прежде скрытый стиль был `{ visibility: 'hidden' }` — без `position`, и меню
    // растягивалось на ширину окна, из-за чего зажим уводил его к левому краю.
    expect(text, 'меню до замера должно быть уже в системе окна').toContain(
      'useState<React.CSSProperties>(POPUP_HIDDEN_STYLE)',
    );
    expect(text, 'скрытое меню должно быть в своей раскладке').toContain("position: 'fixed'");
  });

  it('меню выбора поля применяет координаты хука', () => {
    // Отдельный дефект того же класса: меню получало только ref — координаты
    // не применялись, и оно открывалось вообще не под своей кнопкой.
    const text = src('./SearchFieldPicker.tsx');
    expect(text, 'меню выбора поля не позиционируется хуком').toContain('menuStyle={popup.style}');
    expect(text, 'стиль хука не применяется к корню меню').toContain('...props.menuStyle');
  });
});

/**
 * Владелец 09.12.2026: контекстное меню плашки фильтра уезжало вправо и вниз за
 * пределы окна — нижние пункты («Отгрузка двигателя», «Выходной контроль»)
 * обрезались краем экрана.
 *
 * Причина была не «в плашке», а в том, что это меню вообще НЕ пользовалось общим
 * механизмом: оно стояло внутри плашки (`position: absolute`), про края окна ничего
 * не знало, а потолок высоты был константой. Лечение — общее: место считает
 * `PopupLayer` (замер → зажим по всем четырём сторонам → переворот → прокрутка).
 */
const SHARED_PLACEMENT_MENUS = [
  ['./FacetFilter.tsx', 'меню ступени фильтра (плашка выбранного значения)', 'useAnchoredPopup'],
  ['./PanelItems.tsx', 'список спойлера ряда', 'useAnchoredPopup'],
  ['./ListContextMenu.tsx', 'меню строки списка', 'usePointPopup'],
  ['./PanelItems.tsx', 'меню элемента ряда (правая кнопка мыши)', 'usePointPopup'],
] as const;

describe('всплывающие меню считают место по общему механизму', () => {
  for (const [file, what, hook] of SHARED_PLACEMENT_MENUS) {
    it(`${what}: место считает общий хук (${hook})`, () => {
      const text = src(file);
      expect(text, `${file}: меню не пользуется общим механизмом ${hook}`).toContain(hook);
    });
  }

  it('меню ступени фильтра не стоит внутри плашки — только в портале', () => {
    // Прежний вид — плавающий слой под плашкой: у края окна меню уезжало вправо и
    // вниз за пределы окна, и нижние пункты обрезались.
    const filter = src('./FacetFilter.tsx');
    expect(filter, 'меню ступени снова встало внутрь плашки').not.toContain("top: '100%'");
    expect(filter, 'меню ступени снова абсолютный слой').not.toContain("position: 'absolute'");
    expect(filter, 'меню ступени должно быть в портале').toContain('<PopupLayer>');
  });

  it('у меню ступени фильтра потолок высоты — от окна, а не константа', () => {
    // Потолок 320 пикселей не знал про высоту окна: на низком окне низ меню срезался.
    const filter = src('./FacetFilter.tsx');
    expect(filter, 'у меню ступени снова свой потолок высоты').not.toContain('maxHeight: 320');
    expect(filter, 'потолок высоты должен приходить от механизма').toContain('...menuPopup.style');
  });

  it('контекстные меню клиента тоже считают место по общему механизму', () => {
    // Меню строки списка и меню элемента ряда — те же контекстные меню клиента:
    // правило одно, иначе одно из них снова уедет за край окна.
    expect(src('./ListContextMenu.tsx'), 'меню строки списка не в портале').toContain('<PopupLayer>');
    expect(src('./PanelItems.tsx'), 'меню элемента ряда не в портале').toContain('<PopupLayer>');
    // Прежнее «как было»: координаты из щелчка без зажима.
    expect(src('./PanelItems.tsx'), 'меню элемента ряда снова ставится по координатам щелчка').not.toContain(
      'left: Math.round(state.x)',
    );
  });
});

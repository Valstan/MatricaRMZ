import { describe, expect, it } from 'vitest';

import {
  applyPanelLayout,
  hidePanelItem,
  movePanelItem,
  normalizePanelOrder,
  sanitizePanelLayoutEntry,
  sanitizePanelLayouts,
  shiftPanelItem,
  showPanelItem,
} from './panelLayout.js';

describe('модель раскладки переставляемого ряда', () => {
  it('чужие id выбрасываются, недостающие дописываются в конец', () => {
    expect(normalizePanelOrder(['b', 'zzz'], ['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
  });

  it('порядок без записи — порядок умолчания, спойлер пуст', () => {
    const state = applyPanelLayout(null, ['a', 'b']);
    expect(state).toEqual({ order: ['a', 'b'], hidden: [] });
  });

  it('элемент под спойлером не виден в ряду, но остаётся в порядке', () => {
    const entry = sanitizePanelLayoutEntry({ order: ['a', 'b', 'c'], hidden: ['b'], updatedAt: 10 });
    const state = applyPanelLayout(entry, ['a', 'b', 'c']);
    expect(state.order).toEqual(['a', 'b', 'c']);
    expect(state.hidden).toEqual(['b']);
    expect(state.order.filter((id) => !state.hidden.includes(id))).toEqual(['a', 'c']);
  });

  it('спрятанный под спойлер элемент возвращается на прежнее место', () => {
    const state = { order: ['a', 'b', 'c'], hidden: ['b'] };
    expect(showPanelItem(state, 'b')).toEqual({ order: ['a', 'b', 'c'], hidden: [] });
  });

  it('возврат из спойлера мышью ставит элемент туда, куда его положили', () => {
    // Порядок в раскладке полный (включая спрятанные), поэтому «куда положили» —
    // это место ТОГО элемента, на которого оператор опустил плашку.
    const state = { order: ['a', 'c', 'b'], hidden: ['b'] };
    expect(showPanelItem(state, 'b', 'a')).toEqual({ order: ['b', 'a', 'c'], hidden: [] });
  });

  it('перетаскивание меняет порядок, спойлер при этом не трогается', () => {
    const state = { order: ['a', 'b', 'c'], hidden: ['c'] };
    expect(movePanelItem(state.order, 'c', 'a')).toEqual(['c', 'a', 'b']);
  });

  it('перетаскивание на СОСЕДА ставит элемент на его место, а не возвращает исходный порядок', () => {
    // Промт КАРМАНА #881: элемент встаёт на исходную позицию цели. Прежде цель
    // бралась из массива, из которого источник уже убран, — бросок на правого соседа
    // возвращал исходный порядок, и перетаскивание выглядело как «не работает».
    expect(movePanelItem(['a', 'b', 'c'], 'a', 'b')).toEqual(['b', 'a', 'c']);
    expect(movePanelItem(['a', 'b', 'c'], 'b', 'a')).toEqual(['b', 'a', 'c']);
    expect(movePanelItem(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(movePanelItem(['a', 'b', 'c'], 'c', 'b')).toEqual(['a', 'c', 'b']);
    // Элемент на самого себя и чужой id — ряд не трогаем.
    expect(movePanelItem(['a', 'b'], 'a', 'a')).toEqual(['a', 'b']);
    expect(movePanelItem(['a', 'b'], 'a', 'нет')).toEqual(['a', 'b']);
  });

  it('клавиатурный сдвиг двигает элемент на шаг и упирается в край', () => {
    expect(shiftPanelItem(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(shiftPanelItem(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(shiftPanelItem(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
  });

  it('элемент уходит под спойлер один раз, повтор не меняет ничего', () => {
    const state = { order: ['a', 'b'], hidden: [] };
    const once = hidePanelItem(state, 'b');
    expect(once.hidden).toEqual(['b']);
    expect(hidePanelItem(once, 'b')).toEqual(once);
  });

  it('битая запись не проходит: не массив — пусто, штамп — ноль', () => {
    expect(sanitizePanelLayoutEntry({ order: 'нет', hidden: 5, updatedAt: 'нет' })).toEqual({
      order: [],
      hidden: [],
      updatedAt: 0,
    });
    expect(sanitizePanelLayoutEntry(null)).toBeNull();
  });

  it('дубли в порядке и в спойлере не проходят', () => {
    const entry = sanitizePanelLayoutEntry({ order: ['a', 'a', 'b'], hidden: ['b', 'b'], updatedAt: 5 });
    expect(entry?.order).toEqual(['a', 'b']);
    expect(entry?.hidden).toEqual(['b']);
  });

  it('раскладки профиля: чужие ключи и битые записи выбрасываются', () => {
    const layouts = sanitizePanelLayouts({
      'toolbar:list:engines': { order: ['a'], hidden: [], updatedAt: 5 },
      'toolbar:list:contracts': 'битый',
      '': { order: ['x'], hidden: [], updatedAt: 1 },
    });
    expect(Object.keys(layouts ?? {})).toEqual(['toolbar:list:engines']);
    expect(layouts?.['toolbar:list:engines']?.order).toEqual(['a']);
    expect(sanitizePanelLayouts(null)).toBeUndefined();
  });
});

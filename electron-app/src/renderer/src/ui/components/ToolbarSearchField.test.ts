import { describe, expect, it } from 'vitest';

import { fitPlaceholder } from './ToolbarSearchField.js';

// Промт КАРМАНА #881: ширина поля поиска — от содержимого. Подсказка поля длиннее
// места в ряду, и её надо укоротить — но по границе слова: обрезанная посередине
// подсказка читается как поломка, а целая — как подсказка. Полный текст остаётся
// в подсказке (tooltip) поля.
describe('подсказка поля поиска', () => {
  // Мерялка вместо DOM: 7 px на символ — моноширинная правка.
  const measure = (sample: string) => sample.length * 7;

  it('короткая подсказка остаётся целой', () => {
    expect(fitPlaceholder('Поиск по всем данным…', 400, measure)).toBe('Поиск по всем данным…');
  });

  it('длинная подсказка обрезается по границе слова, а не по середине', () => {
    const full = 'Поиск по всем данным двигателя (и внутри карточек)…';
    const fitted = fitPlaceholder(full, 160, measure);
    expect(fitted.endsWith('…')).toBe(true);
    expect(fitted.length).toBeLessThan(full.length);
    // Каждое слово осталось СЛОВОМ: обрезки посреди слова («данны…») быть не должно.
    const words = fitted.replace(/…$/, '').split(/\s+/);
    const original = new Set(full.replace(/…$/, '').split(/\s+/));
    for (const word of words) {
      expect(original.has(word), `обрыв слова «${word}»`).toBe(true);
    }
    expect(fitted).not.toContain('карточек');
  });

  it('подсказка, которая не влезает ни в одно слово, сжимается до многоточия', () => {
    expect(fitPlaceholder('Поиск', 5, measure)).toBe('…');
  });

  it('пустая подсказка — пустая, а неизмеримая (места нет) — как есть', () => {
    expect(fitPlaceholder('', 200, measure)).toBe('');
    expect(fitPlaceholder('Поиск', 0, measure)).toBe('Поиск');
    expect(fitPlaceholder('Поиск', Number.POSITIVE_INFINITY, measure)).toBe('Поиск');
  });
});

import { describe, expect, it } from 'vitest';

import { valentinkiOverlayMenuModel } from './menu.js';

describe('меню виджета «Календарь РМЗ»', () => {
  it('показывает «Календарь…» и три модуля с галочками', () => {
    const items = valentinkiOverlayMenuModel({ clock: true, neonEnabled: false, fireworksEnabled: true });
    expect(items[0]).toEqual({ type: 'action', action: 'openCalendar', label: 'Календарь…' });
    const toggles = items.filter((item) => item.type === 'toggle');
    expect(toggles).toEqual([
      { type: 'toggle', key: 'calendarWidget', label: 'Календарь РМЗ', checked: true },
      { type: 'toggle', key: 'neonEdges', label: 'Неоновые огни по краям', checked: false },
      { type: 'toggle', key: 'fireworks', label: 'Фейерверки (салют по экрану)', checked: true },
    ]);
  });

  it('галочки отражают текущее состояние модулей', () => {
    const off = valentinkiOverlayMenuModel({ clock: false, neonEnabled: true, fireworksEnabled: false });
    const toggles = off.filter((item) => item.type === 'toggle');
    expect(toggles.map((item) => (item.type === 'toggle' ? item.checked : null))).toEqual([false, true, false]);
  });
});

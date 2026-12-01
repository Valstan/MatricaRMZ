import { describe, expect, it } from 'vitest';

import { DEFAULT_GROUP_TABS, GROUP_LABELS, MENU_TAB_LABELS, groupForTab, resolveMenuTab, sectionLabelForTabKey } from './uiSections.js';

describe('uiSections', () => {
  it('maps menu tab keys to Russian labels', () => {
    expect(sectionLabelForTabKey('engines')).toBe('Двигатели');
    expect(sectionLabelForTabKey('timesheets')).toBe('Табель');
    expect(sectionLabelForTabKey('stock_balances')).toBe('Остатки');
  });

  it('maps detail tab keys through the parent menu tab', () => {
    expect(sectionLabelForTabKey('engine')).toBe('Двигатели');
    expect(sectionLabelForTabKey('work_order')).toBe('Наряды');
    expect(sectionLabelForTabKey('timesheet')).toBe('Табель');
    expect(sectionLabelForTabKey('report_preset')).toBe('Отчёты');
  });

  it('keeps unknown keys visible instead of dropping them', () => {
    expect(sectionLabelForTabKey('mystery_tab')).toBe('«mystery_tab»');
    expect(sectionLabelForTabKey('')).toBe('—');
    expect(sectionLabelForTabKey('  ')).toBe('—');
  });

  it('resolveMenuTab falls back to null for unknown keys', () => {
    expect(resolveMenuTab('engine')).toBe('engines');
    expect(resolveMenuTab('engines')).toBe('engines');
    expect(resolveMenuTab('nope')).toBeNull();
  });

  it('every menu tab has a label and a group', () => {
    for (const key of Object.keys(MENU_TAB_LABELS) as Array<keyof typeof MENU_TAB_LABELS>) {
      expect(MENU_TAB_LABELS[key]).toBeTruthy();
      expect(GROUP_LABELS[groupForTab(key)]).toBeTruthy();
    }
  });

  // Промт КАРМАНА #493 (01.12.2026): срез «Сейчас на заводе» остался в списке двигателей
  // (режим + шаблоны фильтров), а отдельный пункт меню УБРАН — копий одного и того же
  // плодить не надо. Сторож держит: пункта в «Производстве» нет и он не вернётся.
  it('в разделе «Производство» пункта «Сейчас на заводе» нет', () => {
    expect((MENU_TAB_LABELS as Record<string, string>).now_at_plant).toBeUndefined();
    expect(resolveMenuTab('now_at_plant')).toBeNull();
    expect(DEFAULT_GROUP_TABS.production as string[]).not.toContain('now_at_plant');
  });
});

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PRINT_TYPOGRAPHY,
  PRINT_SETTINGS_ENTITY_KEY,
  parsePrintTemplateLayout,
  printTypographyToPatch,
  resolvePrintTypography,
  type PrintTemplateRow,
} from '@matricarmz/shared';

import {
  printTypographyPatchFromRow,
  resolvePrintTypographyFromRows,
} from './printTypographySettings.js';

/**
 * Настройки печати — общие для программы. Проверяем порядок: личная перекрывает общую,
 * а незаданное берётся из общей настройки, а не из «пустоты».
 */
function row(ownerId: string, typography: unknown): PrintTemplateRow {
  return {
    id: `id_${ownerId}`,
    ownerId,
    entityKey: PRINT_SETTINGS_ENTITY_KEY,
    formKey: PRINT_SETTINGS_ENTITY_KEY,
    name: 'Настройки печати',
    layoutJson: JSON.stringify({ typography }),
    isDefault: true,
    updatedAt: 0,
    updatedBy: null,
  };
}

describe('настройки печати: где живут и как применяются', () => {
  it('настройки печати — служебный вид объекта, отдельный от печатных форм', () => {
    expect(PRINT_SETTINGS_ENTITY_KEY).toBe('__print_settings__');
  });

  it('пустой список настроек даёт значения по умолчанию', () => {
    const resolved = resolvePrintTypographyFromRows([]);
    expect(resolved).toEqual(DEFAULT_PRINT_TYPOGRAPHY);
  });

  it('личная настройка перекрывает общую', () => {
    const resolved = resolvePrintTypographyFromRows([
      row('shared', { roles: { row: { fontSizePt: 11 }, footer: { fontSizePt: 8 } } }),
      row('user-1', { roles: { row: { fontSizePt: 9 } } }),
    ]);
    expect(resolved.roles.row.fontSizePt).toBe(9);
    // Незаданное личной — осталось от общей: оператор не теряет настройку отдела.
    expect(resolved.roles.footer.fontSizePt).toBe(8);
  });

  it('общая настройка действует, пока личной нет', () => {
    const resolved = resolvePrintTypographyFromRows([
      row('shared', { marginMm: 15, orientation: 'landscape', roles: { row: { fontSizePt: 10 } } }),
    ]);
    expect(resolved.marginMm).toBe(15);
    expect(resolved.orientation).toBe('landscape');
    expect(resolved.roles.row.fontSizePt).toBe(10);
  });

  it('битый JSON шаблона не ломает печать — настройка остаётся пустой', () => {
    const broken: PrintTemplateRow = {
      ...row('user-1', {}),
      layoutJson: '{ это не json',
    };
    expect(printTypographyPatchFromRow(broken)).toEqual({});
    expect(resolvePrintTypographyFromRows([broken])).toEqual(DEFAULT_PRINT_TYPOGRAPHY);
  });

  it('разбор шаблона формы отдаёт её типографику', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({ typography: { roles: { row: { fontSizePt: 8, fontWeight: 'bold' } } } }),
    );
    expect(layout.typography?.roles?.row?.fontSizePt).toBe(8);
    expect(layout.typography?.roles?.row?.fontWeight).toBe('bold');
  });

  it('общая настройка сохраняется целиком, личная — разницей с общей', () => {
    const shared = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      marginMm: 14,
      roles: { row: { fontSizePt: 10 } },
    });
    const personal = resolvePrintTypography(shared, { roles: { row: { fontSizePt: 9 } } });
    // Общая хранится целиком — она база.
    expect(printTypographyToPatch(shared)).toEqual({
      orientation: 'auto',
      marginMm: 14,
      roles: expect.objectContaining({ row: { fontSizePt: 10, fontWeight: 'normal' } }),
    });
    // Личная — только то, что отличается: иначе она заморозила бы общую.
    const diff = printTypographyToPatch(personal);
    expect(diff.marginMm).toBe(14);
  });
});

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PRINT_TYPOGRAPHY,
  PRINT_FONT_WEIGHTS,
  PRINT_ORIENTATION_CHOICES,
  PRINT_TYPOGRAPHY_ROLES,
  parsePrintTypographyPatch,
  printTypographyCss,
  resolvePrintTypography,
  resolvePrintTypographySizes,
  type PrintTypography,
} from './printTypography.js';

describe('типографика печати: контракт', () => {
  it('роли те же, что в настройке печати программы', () => {
    expect([...PRINT_TYPOGRAPHY_ROLES]).toEqual(['docHeader', 'columnHeader', 'row', 'rowNumber', 'footer']);
    expect([...PRINT_FONT_WEIGHTS]).toEqual(['normal', 'medium', 'bold']);
    expect([...PRINT_ORIENTATION_CHOICES]).toEqual(['auto', 'portrait', 'landscape']);
  });

  it('по умолчанию кегль строк и шапок подбирается, а шапка документа и подвал заданы', () => {
    expect(DEFAULT_PRINT_TYPOGRAPHY.roles.row.fontSizePt).toBeNull();
    expect(DEFAULT_PRINT_TYPOGRAPHY.roles.columnHeader.fontSizePt).toBeNull();
    expect(DEFAULT_PRINT_TYPOGRAPHY.roles.docHeader.fontSizePt).toBe(16);
    expect(DEFAULT_PRINT_TYPOGRAPHY.roles.footer.fontSizePt).toBe(9);
    expect(DEFAULT_PRINT_TYPOGRAPHY.orientation).toBe('auto');
    expect(DEFAULT_PRINT_TYPOGRAPHY.marginMm).toBe(12);
  });
});

describe('типографика печати: разбор', () => {
  it('битое значение — «не задано», а не падение', () => {
    expect(parsePrintTypographyPatch(null)).toEqual({});
    expect(parsePrintTypographyPatch('текст')).toEqual({});
    expect(parsePrintTypographyPatch(42)).toEqual({});
    expect(parsePrintTypographyPatch({ roles: 'не объект' })).toEqual({});
  });

  it('оставляет только заданные поля — незаполненное не затирает общую настройку', () => {
    const patch = parsePrintTypographyPatch({ roles: { row: { fontSizePt: 9 } } });
    expect(patch).toEqual({ roles: { row: { fontSizePt: 9 } } });
    expect(patch.roles?.row?.fontWeight).toBeUndefined();
  });

  it('«по ширине» (null) — осмысленное значение, его нельзя спутать с «не задано»', () => {
    const patch = parsePrintTypographyPatch({ roles: { row: { fontSizePt: null } } });
    expect(patch.roles?.row?.fontSizePt).toBeNull();
  });

  it('кегль и поля зажимаются в разумные границы, мусор отбрасывается', () => {
    const patch = parsePrintTypographyPatch({
      marginMm: 999,
      roles: { row: { fontSizePt: 999 }, footer: { fontSizePt: 1 }, docHeader: { fontWeight: 'жирный' } },
    });
    expect(patch.marginMm).toBe(25);
    expect(patch.roles?.row?.fontSizePt).toBe(24);
    expect(patch.roles?.footer?.fontSizePt).toBe(6);
    expect(patch.roles?.docHeader?.fontWeight).toBeUndefined();
  });

  it('начертание принимается только из белого списка', () => {
    expect(parsePrintTypographyPatch({ roles: { row: { fontWeight: 'bold' } } }).roles?.row?.fontWeight).toBe('bold');
    expect(parsePrintTypographyPatch({ roles: { row: { fontWeight: '900' } } }).roles?.row?.fontWeight).toBeUndefined();
  });
});

describe('типографика печати: слияние слоёв', () => {
  it('поздний слой перекрывает ранний по полям, незаданное остаётся', () => {
    const merged = resolvePrintTypography(
      DEFAULT_PRINT_TYPOGRAPHY,
      { marginMm: 15, roles: { row: { fontSizePt: 10 } } },
      { roles: { row: { fontWeight: 'bold' } } },
    );
    expect(merged.marginMm).toBe(15);
    expect(merged.roles.row.fontSizePt).toBe(10);
    expect(merged.roles.row.fontWeight).toBe('bold');
    // Незаданное в слоях — осталось от основы.
    expect(merged.roles.docHeader.fontSizePt).toBe(16);
  });

  it('ориентация из настройки побеждает «авто» основы', () => {
    expect(resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, { orientation: 'landscape' }).orientation).toBe('landscape');
  });

  it('настройка формы не затирает общую настройку программы', () => {
    const global: PrintTypography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      marginMm: 18,
      roles: { row: { fontSizePt: 9, fontWeight: 'medium' } },
    });
    const form = resolvePrintTypography(global, { roles: { columnHeader: { fontWeight: 'bold' } } });
    expect(form.marginMm).toBe(18);
    expect(form.roles.row.fontSizePt).toBe(9);
    expect(form.roles.columnHeader.fontWeight).toBe('bold');
  });
});

describe('типографика печати: подстановка размеров', () => {
  it('«по ширине» у ролей таблицы берёт размер строк, у шапки и подвала — свой', () => {
    const resolved = resolvePrintTypographySizes(DEFAULT_PRINT_TYPOGRAPHY, 9);
    expect(resolved.roles.row.fontSizePt).toBe(9);
    expect(resolved.roles.columnHeader.fontSizePt).toBe(9);
    expect(resolved.roles.rowNumber.fontSizePt).toBe(9);
    expect(resolved.roles.docHeader.fontSizePt).toBe(16);
    expect(resolved.roles.footer.fontSizePt).toBe(9);
  });

  it('заданный кегль роли не перебивается подбором', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      roles: { columnHeader: { fontSizePt: 14 }, row: { fontSizePt: 8 } },
    });
    const resolved = resolvePrintTypographySizes(typography, 11);
    expect(resolved.roles.columnHeader.fontSizePt).toBe(14);
    expect(resolved.roles.row.fontSizePt).toBe(8);
  });

  it('CSS ролей различает начертание и кегль каждой роли', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      roles: {
        docHeader: { fontSizePt: 18, fontWeight: 'bold' },
        columnHeader: { fontSizePt: 11, fontWeight: 'bold' },
        row: { fontSizePt: 9, fontWeight: 'normal' },
        rowNumber: { fontSizePt: 8, fontWeight: 'medium' },
        footer: { fontSizePt: 8, fontWeight: 'normal' },
      },
    });
    const css = printTypographyCss(resolvePrintTypographySizes(typography, 9));
    expect(css).toContain('.doc-head h1 { font-size: 18pt; font-weight: 700; }');
    expect(css).toContain('table th { font-size: 11pt; font-weight: 700; }');
    expect(css).toContain('table td { font-size: 9pt; font-weight: 400; }');
    expect(css).toContain('table th.print-num, table td.print-num { font-size: 8pt; font-weight: 600; }');
    expect(css).toContain('.doc-footer { font-size: 8pt; font-weight: 400; }');
  });
});

import { describe, expect, it } from 'vitest';

import {
  applyPrintTemplate,
  applyPrintTemplateColumns,
  applyPrintTemplateRows,
  buildPrintTemplateLayout,
  parsePrintTemplateLayout,
  printSectionTypographyCss,
  printTemplateDisabledColumns,
  resolvePrintTemplate,
  type PrintSection,
  type PrintTemplateRow,
} from './printTemplate.js';

function section(id: string, title = id): PrintSection {
  return { id, title, html: `<div>${id}</div>` };
}

describe('parsePrintTemplateLayout', () => {
  it('битый JSON — пустой шаблон, а не падение', () => {
    expect(parsePrintTemplateLayout('{не json')).toEqual({});
    expect(parsePrintTemplateLayout(null)).toEqual({});
    expect(parsePrintTemplateLayout('')).toEqual({});
  });

  it('не-объект отбрасывается', () => {
    expect(parsePrintTemplateLayout('"строка"')).toEqual({});
    expect(parsePrintTemplateLayout('42')).toEqual({});
  });

  it('секции, колонки и примечания переносятся', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        sections: [{ id: 'norms', enabled: false, title: 'Нормы' }],
        columns: [{ id: 'article', enabled: true, order: 2, width: 30 }],
        headerNote: 'Примечание к шапке',
        footerNote: 'Подпись в подвале',
      }),
    );
    expect(layout.sections?.[0]).toEqual({ id: 'norms', enabled: false, title: 'Нормы' });
    expect(layout.columns?.[0]?.order).toBe(2);
    expect(layout.headerNote).toBe('Примечание к шапке');
    expect(layout.footerNote).toBe('Подпись в подвале');
  });

  it('картинка без data-URI и с неизвестным размещением — не берётся', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        images: [
          { id: 'ok', dataUri: 'data:image/png;base64,AAA', placement: 'top' },
          { id: 'нет картинки', placement: 'top' },
          { id: 'неизвестное размещение', dataUri: 'data:image/png;base64,AAA', placement: 'center' },
        ],
      }),
    );
    expect(layout.images?.map((i) => i.id)).toEqual(['ok']);
  });

  it('поле с неизвестным источником — не берётся', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        fields: [
          { id: 'a', label: 'Директор', source: 'signature_role', role: 'директор' },
          { id: 'b', label: '???', source: 'from_nowhere' },
        ],
      }),
    );
    expect(layout.fields?.map((f) => f.id)).toEqual(['a']);
  });
});

describe('applyPrintTemplate', () => {
  it('выключенный блок снимается, порядок остаётся формы', () => {
    const sections = [section('title'), section('norms'), section('sign')];
    const result = applyPrintTemplate(sections, { sections: [{ id: 'norms', enabled: false }] });
    expect(result.map((s) => s.id)).toEqual(['title', 'sign']);
  });

  it('неизвестный id игнорируется', () => {
    const sections = [section('title'), section('norms')];
    const result = applyPrintTemplate(sections, { sections: [{ id: 'нет такого', enabled: false }] });
    expect(result.map((s) => s.id)).toEqual(['title', 'norms']);
  });

  it('включённый блок остаётся на месте', () => {
    const sections = [section('title'), section('norms')];
    const result = applyPrintTemplate(sections, { sections: [{ id: 'norms', enabled: true }] });
    expect(result.map((s) => s.id)).toEqual(['title', 'norms']);
  });

  it('пустой шаблон ничего не меняет', () => {
    const sections = [section('title')];
    expect(applyPrintTemplate(sections, {})).toBe(sections);
  });
});

describe('buildPrintTemplateLayout', () => {
  it('снятый чекбоксом блок попадает в шаблон выключенным', () => {
    const layout = buildPrintTemplateLayout({
      sections: [section('title'), { ...section('history'), checked: false }],
    });
    expect(layout.sections).toEqual([
      { id: 'title', enabled: true, title: 'title' },
      { id: 'history', enabled: false, title: 'history' },
    ]);
  });

  it('картинки и поля сохраняются, пустые не попадают', () => {
    const layout = buildPrintTemplateLayout({
      sections: [section('title')],
      images: [{ id: 'logo', dataUri: 'data:image/png;base64,AAA', placement: 'top' }],
      fields: [{ id: 'f1', label: 'Директор', source: 'signature_role' }],
    });
    expect(layout.images).toHaveLength(1);
    expect(layout.fields).toHaveLength(1);

    const empty = buildPrintTemplateLayout({ sections: [section('title')] });
    expect(empty.images).toBeUndefined();
    expect(empty.fields).toBeUndefined();
  });
});

describe('resolvePrintTemplate', () => {
  const row = (over: Partial<PrintTemplateRow>): PrintTemplateRow => ({
    id: 'id',
    ownerId: 'shared',
    entityKey: 'ppe_card',
    formKey: 'ppe_card',
    name: 'Шаблон',
    layoutJson: '{}',
    isDefault: false,
    updatedAt: 0,
    updatedBy: null,
    createdAt: 0,
    ...over,
  });

  it('пустой список — null', () => {
    expect(resolvePrintTemplate([])).toBeNull();
    expect(resolvePrintTemplate(null)).toBeNull();
  });

  it('личный шаблон перекрывает общий, даже если общий помечен по умолчанию', () => {
    const shared = row({ id: 'shared', ownerId: 'shared', isDefault: true });
    const personal = row({ id: 'personal', ownerId: 'user-1' });
    expect(resolvePrintTemplate([shared, personal])?.id).toBe('personal');
  });

  it('внутри одного уровня побеждает помеченный по умолчанию', () => {
    const first = row({ id: 'first' });
    const def = row({ id: 'default', isDefault: true });
    expect(resolvePrintTemplate([first, def])?.id).toBe('default');
  });

  it('если по умолчанию нет — берётся первый', () => {
    const first = row({ id: 'first' });
    const second = row({ id: 'second' });
    expect(resolvePrintTemplate([first, second])?.id).toBe('first');
  });
});

describe('applyPrintTemplateColumns', () => {
  const columns = [
    { id: 'number', width: 8 },
    { id: 'mark', width: 40 },
    { id: 'state', width: 30 },
  ];

  it('без шаблона колонки не трогаются', () => {
    expect(applyPrintTemplateColumns(columns, {})).toEqual(columns);
  });

  it('выключенная колонка не печатается', () => {
    const result = applyPrintTemplateColumns(columns, { columns: [{ id: 'mark', enabled: false }] });
    expect(result.map((c) => c.id)).toEqual(['number', 'state']);
  });

  it('порядок из шаблона применяется, без порядка — в исходном', () => {
    const result = applyPrintTemplateColumns(columns, {
      columns: [{ id: 'state', order: 1 }, { id: 'number', order: 2 }],
    });
    expect(result.map((c) => c.id)).toEqual(['state', 'number', 'mark']);
  });

  it('ширина из шаблона перекрывает ширину раскладки', () => {
    const result = applyPrintTemplateColumns(columns, { columns: [{ id: 'mark', width: 55 }] });
    expect(result.find((c) => c.id === 'mark')?.width).toBe(55);
  });

  it('колонка без ширины в шаблоне сохраняет ширину раскладки', () => {
    const result = applyPrintTemplateColumns(columns, { columns: [{ id: 'mark', order: 1 }] });
    expect(result.find((c) => c.id === 'mark')?.width).toBe(40);
  });

  it('неизвестный id колонки игнорируется, форма не ломается', () => {
    const result = applyPrintTemplateColumns(columns, { columns: [{ id: 'нет-такой', enabled: false }] });
    expect(result.map((c) => c.id)).toEqual(['number', 'mark', 'state']);
  });
});

describe('колонки, снятые печатной формой', () => {
  it('без шаблона снятых колонок нет', () => {
    expect(printTemplateDisabledColumns({})).toEqual([]);
  });

  it('колонка, снятая формой, не печатается', () => {
    expect(printTemplateDisabledColumns({ columns: [{ id: 'mark', enabled: false }] })).toEqual(['mark']);
  });

  it('включённая колонка не считается снятой', () => {
    expect(
      printTemplateDisabledColumns({ columns: [{ id: 'mark', enabled: true }, { id: 'state', enabled: false }] }),
    ).toEqual(['state']);
  });
});

describe('сортировка и группировка в шаблоне', () => {
  it('разбираются и едут в шаблон', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({ sort: { key: 'engineNumber', dir: 'desc' }, groupBy: 'stage' }),
    );
    expect(layout.sort).toEqual({ key: 'engineNumber', dir: 'desc' });
    expect(layout.groupBy).toBe('stage');
  });

  it('битая сортировка отбрасывается, а не ломает шаблон', () => {
    const layout = parsePrintTemplateLayout(JSON.stringify({ sort: { dir: 'desc' }, groupBy: '  ' }));
    expect(layout.sort).toBeUndefined();
    expect(layout.groupBy).toBeUndefined();
  });

  it('сборка шаблона помнит сортировку и группировку', () => {
    const layout = buildPrintTemplateLayout({
      sections: [{ id: 'rows', title: 'Строки', html: '' }],
      sort: { key: 'engineNumber', dir: 'asc' },
      groupBy: 'customer',
    });
    expect(layout.sort).toEqual({ key: 'engineNumber', dir: 'asc' });
    expect(layout.groupBy).toBe('customer');
  });
});

describe('applyPrintTemplateRows', () => {
  const rows = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];

  it('без шаблона строки не трогаются', () => {
    expect(applyPrintTemplateRows(rows, {})).toEqual(rows);
  });

  it('снятая строка не печатается', () => {
    const result = applyPrintTemplateRows(rows, { rows: [{ id: 'r2', enabled: false }] });
    expect(result.map((r) => r.id)).toEqual(['r1', 'r3']);
  });

  it('строка, которой нет в шаблоне, печатается как есть', () => {
    const result = applyPrintTemplateRows(rows, { rows: [{ id: 'нет-такой', enabled: false }] });
    expect(result).toHaveLength(3);
  });
});

describe('разбор новых полей шаблона', () => {
  it('строки и лист разбираются', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        rows: [{ id: 'r1', enabled: false }],
        sheet: { orientation: 'landscape', marginMm: 12.7 },
      }),
    );
    expect(layout.rows?.[0]).toEqual({ id: 'r1', enabled: false });
    expect(layout.sheet).toEqual({ orientation: 'landscape', marginMm: 12.7 });
  });

  it('битые строки и лист отбрасываются, а не ломают шаблон', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        rows: [{ enabled: false }, { id: 'r1' }],
        sheet: { orientation: 'книжная', marginMm: -3 },
      }),
    );
    expect(layout.rows).toEqual([{ id: 'r1' }]);
    expect(layout.sheet).toBeUndefined();
  });

  it('типографика по разделам разбирается', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({
        sectionTypography: {
          list: { roles: { row: { fontSizePt: 8, fontWeight: 'bold' } } },
        },
      }),
    );
    expect(layout.sectionTypography?.list?.roles?.row?.fontSizePt).toBe(8);
  });

  it('битая типографика разделов отбрасывается', () => {
    const layout = parsePrintTemplateLayout(
      JSON.stringify({ sectionTypography: { list: 'не объект', other: {} } }),
    );
    expect(layout.sectionTypography).toBeUndefined();
  });
});

describe('типографика по разделам — CSS', () => {
  const base = {
    orientation: 'auto' as const,
    marginMm: 12,
    roles: {
      docHeader: { fontSizePt: 16, fontWeight: 'normal' as const },
      columnHeader: { fontSizePt: 12, fontWeight: 'normal' as const },
      row: { fontSizePt: 12, fontWeight: 'normal' as const },
      rowNumber: { fontSizePt: 12, fontWeight: 'normal' as const },
      footer: { fontSizePt: 9, fontWeight: 'normal' as const },
    },
  };

  it('правило раздела ограничено своим блоком', () => {
    const css = printSectionTypographyCss(
      { sectionTypography: { list: { roles: { row: { fontSizePt: 8 } } } } },
      base,
    );
    expect(css).toContain('[data-print-section="list"] table td');
    expect(css).toContain('font-size: 8pt');
    // Другие разделы не затронуты.
    expect(css).not.toContain('[data-print-section="sign"]');
  });

  it('что не названо — остаётся от общей типографики', () => {
    const css = printSectionTypographyCss(
      { sectionTypography: { list: { roles: { row: { fontSizePt: 8 } } } } },
      base,
    );
    // Начертание не задано в разделе — берётся от общей роли (обычное).
    expect(css).toContain('font-weight: 400');
  });

  it('без типографики разделов CSS пустой', () => {
    expect(printSectionTypographyCss({}, base)).toBe('');
    expect(printSectionTypographyCss({ sectionTypography: {} }, base)).toBe('');
  });
});

import { describe, expect, it } from 'vitest';

import { SYNTHETIC_NOMENCLATURE_CODE_REJECT } from '@matricarmz/shared';

import { promptNomenclatureArticle } from './promptNomenclatureArticle.js';

type PromptOptions = {
  title: string;
  detail?: string;
  confirmLabel?: string;
  emptyLabel?: string;
  validate?: (value: string) => string | null;
};

// Диалог артикула (промт КАРМАНА #494): тестов не было вовсе, хотя это единственный
// способ спросить артикул и единственное место, где живёт стоп-кан синтетики.

/** Первый снятый запрос: без него тест не имеет смысла — падаем громко. */
function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('диалог не был вызван');
  return row;
}

describe('диалог артикула позиции', () => {
  it('отмена оператора возвращает null — создание не идёт', async () => {
    const result = await promptNomenclatureArticle(async () => null, 'Фильтр масляный');
    expect(result).toBeNull();
  });

  it('«без артикула» — пустая строка, а не null (разные исходы)', async () => {
    const result = await promptNomenclatureArticle(async () => '', 'Фильтр масляный');
    expect(result).toBe('');
  });

  it('диалог называет артикул позиции и предлагает «Создать» / «Без артикула»', async () => {
    const captured: PromptOptions[] = [];
    await promptNomenclatureArticle(async (opts) => {
      captured.push(opts as PromptOptions);
      return '3301-15-30';
    }, 'Фильтр масляный');
    expect(captured).toHaveLength(1);
    const options = first(captured);
    expect(options.title).toBe('Артикул позиции');
    expect(options.confirmLabel).toBe('Создать');
    expect(options.emptyLabel).toBe('Без артикула');
    expect(options.detail ?? '').toContain('Фильтр масляный');
  });

  it('стоп-кан синтетики: штампованный код не проходит', async () => {
    const validators: Array<(value: string) => string | null> = [];
    await promptNomenclatureArticle(async (opts) => {
      if (opts.validate) validators.push(opts.validate);
      return 'DET-12345678';
    }, 'Фильтр масляный');
    expect(validators).toHaveLength(1);
    const validate = first(validators);
    expect(validate('DET-12345678')).toBe(SYNTHETIC_NOMENCLATURE_CODE_REJECT);
    // Легаси-форма: префикс + 8 hex-символов.
    expect(validate('NM-1050ABCD')).toBe(SYNTHETIC_NOMENCLATURE_CODE_REJECT);
    // Настоящий артикул проходит.
    expect(validate('3301-15-30')).toBeNull();
    expect(validate('SRV-001')).toBeNull();
    // Вендорские коды под форму не подходят — остаются нетронутыми.
    expect(validate('NM-1050')).toBeNull();
  });

  it('без названия позиции диалог всё равно спрашивает (текст без имени)', async () => {
    const captured: PromptOptions[] = [];
    await promptNomenclatureArticle(async (opts) => {
      captured.push(opts as PromptOptions);
      return '';
    }, '   ');
    const options = first(captured);
    expect(options.title).toBe('Артикул позиции');
    expect(options.detail ?? '').not.toContain('«');
  });
});

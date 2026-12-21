import { describe, expect, it } from 'vitest';

import { dedupNomenclatureByCode } from './nomenclatureDedup.js';

/**
 * Регрессия: строки номенклатуры БЕЗ артикула терялись из реплики клиента.
 *
 * Дедуп по коду схлопывал пустой артикул в один ключ, а строки без ключа — выкидывал
 * совсем. Из-за этого в реплику не попадали ни детали без артикула, ни позиции изделий
 * (артикула у изделия нет вовсе, шаг Э6.1) ⇒ пикер позиций номенклатуры был пуст, и приём
 * изделия на ремонт не давал выбрать позицию (поймано смоуком 21.12.2026 на стенде lane1).
 */
describe('дедуп номенклатуры по артикулу', () => {
  it('строки без артикула остаются — каждая своя', () => {
    const rows = dedupNomenclatureByCode([
      { id: 'a', code: '', name: 'Гильза' },
      { id: 'b', code: '', name: 'Вкладыши' },
    ]);
    expect(rows.map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('строки с одним артикулом схлопываются в одну (новейшая)', () => {
    const rows = dedupNomenclatureByCode([
      { id: 'a', code: 'DET-1', lastServerSeq: 10, name: 'Старая' },
      { id: 'b', code: 'DET-1', lastServerSeq: 20, name: 'Новая' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('Новая');
  });

  it('пустой артикул и непустой не схлопываются', () => {
    const rows = dedupNomenclatureByCode([
      { id: 'a', code: '', name: 'Без артикула' },
      { id: 'b', code: 'DET-1', name: 'С артикулом' },
    ]);
    expect(rows).toHaveLength(2);
  });

  it('строки с одним id в батче схлопываются до одной', () => {
    const rows = dedupNomenclatureByCode([
      { id: 'a', code: 'DET-1', lastServerSeq: 5, name: 'Старая' },
      { id: 'a', code: 'DET-1', lastServerSeq: 7, name: 'Новая' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('Новая');
  });

  it('артикул из пробелов — тоже пустой (строка своя)', () => {
    const rows = dedupNomenclatureByCode([
      { id: 'a', code: '   ', name: 'Пробелы' },
      { id: 'b', code: '   ', name: 'Пробелы' },
    ]);
    expect(rows).toHaveLength(2);
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Сценарий создания позиции номенклатуры (промт КАРМАНА #494) был написан в шести
// местах, и в шести местах вёл себя по-разному. Сторож держит новое правило:
// сценарий реализован ОДИН раз, шесть мест его вызывают, а отличия передаются
// параметрами. Правка проверяется по исходному тексту — как и остальные сторожи этого
// экрана: тесты поведения React-компонента здесь не заводятся (среда node, без DOM).

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const SCENARIO = src('./nomenclatureCreateScenario.ts');
const PAGES = {
  'страница номенклатуры': src('../pages/NomenclaturePage.tsx'),
  'справочник по видам': src('../pages/NomenclatureDirectoryPage.tsx'),
  'карточка складского документа': src('../pages/StockDocumentDetailsPage.tsx'),
  'карточка заявки на поставку': src('../pages/SupplyRequestDetailsPage.tsx'),
  'карточка инструмента': src('../pages/ToolDetailsPage.tsx'),
  'карточка прочих справочников': src('../pages/SimpleMasterdataDetailsPage.tsx'),
};

describe('сценарий создания позиции — один на шесть мест', () => {
  it('все шесть мест вызывают общую функцию', () => {
    for (const [name, code] of Object.entries(PAGES)) {
      expect(code, name).toContain('runNomenclatureCreateScenario(');
      expect(code, name).toContain("from '../utils/nomenclatureCreateScenario.js'");
    }
  });

  it('в шести местах не осталось своих копий сценария', () => {
    for (const [name, code] of Object.entries(PAGES)) {
      // Ни одно место не спрашивает артикул самостоятельно и не создаёт позицию самостоятельно.
      expect(code, name).not.toContain('promptNomenclatureArticle(');
      expect(code, name).not.toContain('createNomenclatureLineFromPreset(');
    }
  });

  it('вопрос об артикуле и создание позиции живут только в общем сценарии', () => {
    expect(SCENARIO).toContain('promptNomenclatureArticle(');
    expect(SCENARIO).toContain('createNomenclatureLineFromPreset');
  });

  it('сценарий всегда разблокировывает интерфейс и показывает ошибку текстом', () => {
    // Флаг «Создаём…» снимается в finally — иначе после неудачи вторая позиция
    // не создаётся без перезапуска программы.
    expect(SCENARIO).toMatch(/finally\s*\{[\s\S]*onBusy\?\.\(false\)/);
    expect(SCENARIO).toContain('Ошибка: ');
    expect(SCENARIO).toContain('NOMENCLATURE_WRITE_PENDING_MESSAGE');
  });

  it('у ответа на запись есть потолок ожидания, а список догоняет запись сам', () => {
    expect(SCENARIO).toContain('NOMENCLATURE_WRITE_TIMEOUT_MS');
    expect(SCENARIO).toContain('withDeadline(');
    expect(SCENARIO).toContain('catchUpNomenclatureList(');
    // Список перечитывается ПОСЛЕ возврата управления оператору, а не до него.
    expect(SCENARIO).toMatch(/void catchUpNomenclatureList\(/);
  });

  it('принудительный прогон синка между попытками в карточке прочих справочников убран', () => {
    expect(PAGES['карточка прочих справочников']).not.toContain('window.matrica.sync.run()');
  });
});

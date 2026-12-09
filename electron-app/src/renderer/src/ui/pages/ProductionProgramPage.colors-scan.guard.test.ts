import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Подсветка уровней каталога ПП и кнопка «Сканировать» (заказ владельца
// 09.12.2026).
//
// Сторож смотрит в КОД, а не в скриншот: правило «у каждого уровня свой цвет» и
// «свой сканер в программе не заводим» нельзя проверить глазами на каждой
// правке, а вот «цвета разъехались по двум отрисовкам» или «кнопка скана
// открывает второе окно» — можно.
//
// Разведка установила: подсветки по уровням в истории репозитория НЕ БЫЛО (ни
// один коммит не добавлял и не удалял её), поэтому правило новое — и оно должно
// быть ОДНО: год/месяц/половина/цех красятся одним тоном и в аккордеоне
// каталога, и в широкой таблице «по периодам».
//
// Пункт 2: кнопка «Сканировать» в управляющих кнопках модуля «Производственная
// программа» должна идти через ОБЩУЮ систему сканирования (`ScanModule` —
// один модальный на все карточки), а не через своё окно: копия окна разъехалась
// бы с общей при первой же правке.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./ProductionProgramPage.tsx');
const NAVIGATOR = src('../components/ProductionProgramNavigator.tsx');
const TABLE = src('../components/ProductionProgramPlanFactTable.tsx');
const ACCORDION = src('../components/CollapsibleSection.tsx');
const SCAN_MODULE = src('../components/ScanModule.tsx');
const PANEL = src('../components/AttachmentsPanel.tsx');
const MODULE = src('../components/AttachmentsModule.tsx');
const CSS = src('../global.css');
const HIERARCHY_DOMAIN = src('../../../../../../shared/src/domain/productionProgramHierarchy.ts');

describe('подсветка уровней каталога ПП', () => {
  it('тон уровня задаёт ДОМЕН — одна карта на обе отрисовки', () => {
    expect(HIERARCHY_DOMAIN).toContain('export function productionProgramHierarchyLevelTone(');
    expect(HIERARCHY_DOMAIN).toContain("'year'");
    expect(HIERARCHY_DOMAIN).toContain("'month'");
    expect(HIERARCHY_DOMAIN).toContain("'half'");
    expect(HIERARCHY_DOMAIN).toContain("'shop'");
  });

  it('аккордеон каталога красит узел по уровню', () => {
    expect(NAVIGATOR).toContain('productionProgramHierarchyLevelTone(group.level)');
    // Тон достаётся доменным правилом, а не «цветом в компоненте» — иначе
    // вторая отрисовка разъедется с первой.
    expect(NAVIGATOR).toContain('tone={tone}');
  });

  it('широкая таблица «по периодам» красит строку тем же тоном', () => {
    // Маркер `data-pp-period-row` в коде был и до правки — не хватало только
    // стилей по нему.
    expect(TABLE).toContain('data-pp-period-row={item.level}');
    expect(TABLE).toContain('productionProgramHierarchyLevelTone(item.level)');
  });

  it('общий аккордеон умеет тон — и без тона вид прежний', () => {
    expect(ACCORDION).toContain('tone?: CollapsibleSectionTone');
    // Правило по умолчанию, а не отдельная ветка поведения: без тона секция
    // выглядит как раньше (кит этим аккордеоном пользуются и другие карточки).
    expect(ACCORDION).toContain("tone ? tone.background : 'var(--surface-2, #f8fafc)'");
  });

  it('цвета уровней заданы токенами темы во всех трёх темах', () => {
    for (const level of ['year', 'month', 'half', 'shop']) {
      expect(CSS, `нет токенов уровня ${level}`).toContain(`--pp-level-${level}-bg`);
      expect(CSS, `нет токенов уровня ${level}`).toContain(`--pp-level-${level}-text`);
    }
    // Тёмная и «цеховая» темы — свои значения: жёсткий hex сломал бы их.
    expect(CSS).toContain(":root[data-theme='dark']");
    expect(CSS).toContain(":root[data-theme='warm']");
  });

  it('на живом клиенте уровень проверяется по МАРКЕРУ, а не по картинке', () => {
    expect(ACCORDION).toContain('data-pp-level={props.dataLevel}');
    expect(NAVIGATOR).toContain('dataLevel={group.level}');
  });
});

describe('кнопка «Сканировать» в управляющих кнопках модуля ПП', () => {
  it('кнопка есть в ряду управляющих кнопок', () => {
    expect(PAGE).toContain('data-pp-action="scan"');
    expect(PAGE).toContain('Сканировать');
  });

  it('свой сканер в программе НЕ заводим — кнопка идёт через общий ScanModule', () => {
    // Общая система сканирования (PR #2388): одно окно и один набор кнопок на
    // все карточки. Своё окно в программе = вторая копия, которая разъедется.
    expect(PAGE).toContain('setScanRequest((n) => n + 1)');
    expect(MODULE).toContain('scanRequest');
    expect(PANEL).toContain('openRequest: props.scanRequest');
    expect(SCAN_MODULE).toContain('openRequest?: number');
  });

  it('скан привязывается к ПРОГРАММЕ — тем же scope, что и её файлы', () => {
    expect(PAGE).toContain("ownerType: 'production_program'");
    expect(PAGE).toContain("category: 'attachments'");
  });

  it('скан НЕ трогает подписи программы и её статус', () => {
    // Правка перечня файлов уходит ДЕЛЬТОЙ: в PATCH идут только `attachments`
    // и `removeAttachmentIds`, без полей шапки. Значит, слоты подписей
    // утверждённой программы остаются тем же снимком, а статус не меняется
    // (вложение — доказательство, а не статус; решение совета 04.12.2026).
    expect(PAGE).toContain('removeAttachmentIds: removedIds');
    expect(PAGE).toContain('diffProductionProgramAttachments');
    // В PATCH скана нет полей подписей.
    expect(PAGE).not.toMatch(/productionProgram\.update\(\{[^}]*signatureSlots/);
    expect(PAGE).not.toMatch(/productionProgram\.update\(\{[^}]*status:/);
  });

  it('кнопка без права на файлы не работает — иначе «кнопка, которая ничего не делает»', () => {
    expect(PAGE).toContain('!props.canViewFiles || !props.canUploadFiles || !props.canEdit');
  });
});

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
const PALETTE_DOMAIN = src('../../../../../../shared/src/domain/productionProgramPalette.ts');

describe('заливка плашек каталога ПП', () => {
  it('палитра и правило её вычисления — в ДОМЕНЕ, одном месте', () => {
    // Правило одно на клиент и веб-оболочку: веб — оболочка над тем же
    // рендерером, поэтому «своя копия палитры» в компоненте разъехала бы цвета.
    expect(PALETTE_DOMAIN).toContain('export function productionProgramPaletteTone(');
    expect(PALETTE_DOMAIN).toContain('export function productionProgramPaletteYearTone(');
    expect(PALETTE_DOMAIN).toContain('export function productionProgramPaletteMonthTone(');
    expect(PALETTE_DOMAIN).toContain('export function productionProgramPaletteHalfTone(');
    expect(PALETTE_DOMAIN).toContain('export function productionProgramPaletteShopTone(');
    // Градации считаются, а не перечислены: месяц — по сезону, цех — по порядку.
    expect(PALETTE_DOMAIN).toContain('MONTH_SEASONS');
    expect(PALETTE_DOMAIN).toContain('SHOP_LIGHTNESS');
    // Иерархия отдаёт палитре измерения узла.
    expect(HIERARCHY_DOMAIN).toContain('export function productionProgramHierarchyPaletteTarget(');
  });

  it('аккордеон каталога красит узел палитрой домена', () => {
    expect(NAVIGATOR).toContain('productionProgramPaletteTone(productionProgramHierarchyPaletteTarget(group))');
    // Тон достаётся доменным правилом, а не «цветом в компоненте» — иначе
    // вторая отрисовка разъедется с первой.
    expect(NAVIGATOR).toContain('tone={tone}');
  });

  it('широкая таблица «по периодам» красит строку тем же тоном', () => {
    // Маркер `data-pp-period-row` в коде был и до правки — не хватало только
    // стилей по нему.
    expect(TABLE).toContain('data-pp-period-row={item.level}');
    expect(TABLE).toContain('productionProgramPaletteTone(productionProgramHierarchyPaletteTarget(item))');
  });

  it('залита ВСЯ плашка, а не только заголовок', () => {
    // Заказ владельца 09.12.2026: «окрашены только заголовки разделов (обводка),
    // а сам цвет нужно довести до заливки — вся плашка должна быть одноцветной».
    expect(ACCORDION).toContain('data-pp-tile={props.dataLevel}');
    expect(ACCORDION).toContain('background: tone.background');
    // Заголовок внутри прозрачный — иначе плашка выглядела бы полосатой.
    expect(ACCORDION).toContain("background: 'transparent'");
  });

  it('общий аккордеон умеет тон — и без тона вид прежний', () => {
    expect(ACCORDION).toContain('tone?: CollapsibleSectionTone');
    // Правило по умолчанию, а не отдельная ветка поведения: без тона секция
    // выглядит как раньше (кит этим аккордеоном пользуются и другие карточки).
    expect(ACCORDION).toContain('...(tone ? { borderColor: tone.border, background: tone.background, color: tone.text } : {}),');
  });

  it('цвета уровней считаются в домене — токенов темы для них больше нет', () => {
    // Цвет уровня значит ПЕРИОД, а не оформление темы: палитра от темы не зависит,
    // поэтому токенов `--pp-level-*` в стилях быть не должно (мёртвые токены
    // вводили бы в заблуждение: казалось бы, что цвет настраивается темой).
    expect(CSS).not.toContain('--pp-level-');
  });

  it('на живом клиенте уровень проверяется по МАРКЕРУ, а не по картинке', () => {
    expect(ACCORDION).toContain('data-pp-level={props.dataLevel}');
    expect(ACCORDION).toContain('data-pp-tile={props.dataLevel}');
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

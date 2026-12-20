import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э5.2b — ПРИЁМ ИЗДЕЛИЯ НА РЕМОНТ (нитка «карточка продукции»).
 *
 * Кнопка «+Изделие» в списке «Продукция» открывает диалог, который создаёт карточку
 * изделия: та же строка карточки двигателя, но с `product_type` = product.
 *
 * Что держит сторож:
 *
 *  1) **Наименование задаётся уже при создании.** Дверь записи карточки
 *     (`saveEngineCardGated`) требует имени у карточки изделия (домен
 *     `productCardNameMissing`, Э5.2a) — создать карточку без него нельзя, и оператор
 *     увидит отказ вместо принятого изделия.
 *  2) **Позиции номенклатуры грузятся лениво и из локальной реплики** — в реплике их
 *     больше двух тысяч, а приём идёт в цеху, где сети может не быть (правило Э3.2).
 *  3) **Запись идёт через ту же дверь, что у двигателей** (`engines:card:save` →
 *     `saveEngineCardGated`) ⇒ гейты имени (Э5.2a) и дублей применяются к карточке,
 *     созданной диалогом.
 *  4) **Отбитая запись не оставляет «призрачную» карточку**: `engines.create()` только
 *     выделяет id (deferred-create) — строка появляется на первой реальной записи.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8').replace(/\r\n/g, '\n');

const DIALOG = read('../components/ProductIntakeDialog.tsx');
const PAGE = read('./EnginesPage.tsx');
const APP = read('../App.tsx');
const IPC = read('../../../../main/ipc/register/engineCards.ts');

describe('Э5.2b: приём изделия на ремонт', () => {
  it('в списке «Продукция» есть кнопка «+Изделие» рядом с «+Двигатель»', () => {
    expect(PAGE).toContain('+Изделие');
    expect(PAGE).toContain('data-product-intake-open');
    expect(PAGE).toContain('Принять изделие на ремонт');
    expect(PAGE).toContain('ProductIntakeDialog');
  });

  it('диалог задаёт наименование и вид экземпляра при создании карточки', () => {
    expect(DIALOG).toContain("product_type: 'product'");
    expect(DIALOG).toContain('product_name: trimmedName');
    // Наименование проверяется ДО записи — иначе дверь (Э5.2a) отобьёт карточку.
    expect(DIALOG).toContain('У изделия должно быть наименование');
  });

  it('запись идёт через ту же дверь, что у двигателей', () => {
    expect(DIALOG).toContain('window.matrica.engines.card.save');
    expect(IPC).toContain("ipcMain.handle('engines:card:save'");
    expect(IPC).toContain('saveEngineCardGated');
  });

  it('создание карточки — deferred-create: отбитая запись не оставит призрака', () => {
    expect(DIALOG).toContain('window.matrica.engines.create()');
    expect(DIALOG).toContain('не удалось записать карточку изделия');
  });

  it('позиции номенклатуры грузятся лениво (по первому клику) и постранично', () => {
    expect(DIALOG).toContain('onPointerDown={() => void loadNomenclatureOptions()}');
    expect(DIALOG).toContain('onFocusCapture={() => void loadNomenclatureOptions()}');
    expect(DIALOG).toContain('nomenclatureRequestedRef');
    expect(DIALOG).toContain('limit: pageSize');
  });

  it('позиция обязательна, только когда её реально можно выбрать', () => {
    // Право есть И список поднялся при нажатии «Принять» и непуст ⇒ позиция нужна.
    // Иначе (нет права или список не поднялся — офлайн без реплики) принимаем без неё:
    // приём не должен упираться в тупик, позицию допишут в карточке.
    expect(DIALOG).toContain('const mustPickPosition = canPickPosition && nomenclatureCountRef.current > 0;');
    expect(DIALOG).toContain('if (!positionId && mustPickPosition)');
    expect(DIALOG).toContain('if (canPickPosition && !nomenclatureLoaded) {');
    expect(DIALOG).toContain('await loadNomenclatureOptions();');
    expect(PAGE).toContain('canViewNomenclature?: boolean');
    // Проверяем именно блок пропсов `<EnginesPage`: та же строка есть и у карточки
    // двигателя, и без привязки к блоку проверка прошла бы и без правки.
    const enginesBlock = APP.slice(APP.indexOf('<EnginesPage'), APP.indexOf('<EnginesPage') + 3000);
    expect(enginesBlock).toContain('canViewNomenclature={caps.canViewNomenclature}');
  });

  it('приём не упирается в тупик, когда список позиций недоступен (офлайн без реплики)', () => {
    // Право есть, но выбрать нечего (список пуст) — требовать позицию нельзя: оператор
    // принял бы изделие, а позицию дописал бы в карточке.
    expect(DIALOG).toContain('nomenclatureLoaded');
    expect(DIALOG).toContain('data-product-intake-position-hint');
    expect(DIALOG).toContain('принимаем без позиции');
  });
});

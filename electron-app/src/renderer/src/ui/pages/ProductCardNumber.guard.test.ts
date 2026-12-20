import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Э5.2c — НОМЕР КАРТОЧКИ ИЗДЕЛИЯ ИЗ РЕЕСТРА.
 *
 * Пункт 10 шага Э5 плана нитки: «показ номера из реестра в карточке и в списке
 * «Продукция»». Номер изделия (`ИЗД12`) выдаёт сервер (Э5.1) и лежит в РЕЕСТРЕ
 * `erp_product_card_numbers`, а не в строке карточки: колонки `product_number` у
 * `erp_engine_cards` нет и заводить её не надо — номер берётся из реестра по
 * `product_id` (= id карточки).
 *
 * Что держит сторож:
 *
 *  1) **Номер берётся из реестра по `product_id`.** Реплика реестра едет к клиенту
 *     обычным pull (как `erp_engine_numbers` для номера RMZ), поэтому список и карточка
 *     читают его из локальной копии реестра, а не из строки карточки.
 *  2) **В строке карточки такой колонки нет.** Если её заведут, номер поедет двумя
 *     путями (строка карточки и реестр) и разъедется — а «ровно один номер у карточки»
 *     держит сам ключ реестра.
 *  3) **Показ — и в списке, и в карточке.** Номер, который никто не показывает, —
 *     это номер в никуда: оператор не найдёт принятое изделие.
 *  4) **Пустой номер — честная пустота.** Сервер выдаёт номер при создании карточки;
 *     пока не выдал — показываем «присваивается», а не выдуманный номер.
 *  5) **Поиск знает номер изделия** — иначе принятое изделие не найти по номеру.
 */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('repo root with pnpm-workspace.yaml not found');
}
function src(rel: string): string {
  return readFileSync(join(repoRoot(), rel), 'utf8').replace(/\r\n/g, '\n');
}

const SERVICE = src('electron-app/src/main/services/engineService.ts');
const APP = src('electron-app/src/renderer/src/ui/App.tsx');
const PAGE = src('electron-app/src/renderer/src/ui/pages/EnginesPage.tsx');
const CARD = src('electron-app/src/renderer/src/ui/pages/EngineDetailsPage.tsx');
const SCHEMA = src('electron-app/src/main/database/schema.ts');
const TYPES = src('shared/src/ipc/types.ts');
const SEARCH_FIELDS = src('shared/src/domain/searchFields.ts');
const NUMBER_DOMAIN = src('shared/src/domain/productCardNumber.ts');
const DOMAIN = src('shared/src/domain/productCard.ts');

describe('Э5.2c: номер карточки изделия — из реестра, в списке и в карточке', () => {
  it('номер изделия выдаёт сервер, а формат и разбор — в домене', () => {
    expect(NUMBER_DOMAIN).toContain('export const PRODUCT_CARD_NUMBER_PREFIX');
    expect(NUMBER_DOMAIN).toContain('export function parseProductCardNumber');
    expect(NUMBER_DOMAIN).toContain('export function productCardNumberSortKey');
  });

  it('строка списка несёт номер изделия', () => {
    expect(TYPES).toContain('productNumber?: string | null;');
  });

  it('список читает номер из реестра по product_id — не из строки карточки', () => {
    // Реестр реплицируется на клиент обычным pull — значит, номер есть в локальной
    // копии и читается по `product_id` (= id карточки).
    expect(SERVICE).toContain('erpProductCardNumbers');
    expect(SERVICE).toContain('inArray(erpProductCardNumbers.productId, idsChunk)');
    // Реестр спрашивается только для карточек-продуктов: у двигателя номера изделия
    // не бывает, и вид экземпляра — по доменному набору.
    expect(SERVICE).toContain('PRODUCT_CARD_PRODUCT_TYPES');
  });

  it('в строке карточки колонки product_number нет — номер живёт в реестре', () => {
    // Проверяем ОБЪЯВЛЕНИЕ колонки, а не любое упоминание: в схеме есть объяснение
    // «колонки product_number у erp_engine_cards нет» — это про правило, а не про колонку.
    // Срез — САМА таблица карточки (до следующего объявления), а не всё до реестра:
    // рядом стоит legacy-таблица изделий `erp_product_cards`, у которой колонка
    // `product_number` есть (это другая сущность, Э2.2).
    const cardStart = SCHEMA.indexOf('export const erpEngineCards =');
    expect(cardStart, 'в схеме нет реплики карточки erp_engine_cards').toBeGreaterThan(-1);
    const cardEnd = SCHEMA.indexOf('export const ', cardStart + 10);
    const cardTable = SCHEMA.slice(cardStart, cardEnd === -1 ? undefined : cardEnd);
    expect(cardTable, 'в реплике карточки появилась колонка product_number').not.toContain(
      "text('product_number')",
    );
    expect(cardTable).not.toMatch(/productNumber:\s*text\('product_number'\)/);
    // А в самом реестре — есть: это его дома.
    expect(SCHEMA.slice(SCHEMA.indexOf('export const erpProductCardNumbers ='))).toContain(
      "text('product_number')",
    );
  });

  it('в списке «Продукция» есть колонка номера изделия', () => {
    expect(PAGE).toContain("id: 'productNumber'");
    expect(PAGE).toContain("label: '№ изделия'");
    expect(PAGE).toContain('render: (e) => String(e.productNumber ?? \'\') || \'-\'');
    // Сортировка — по числу из номера: строковое сравнение поставило бы `ИЗД100`
    // раньше `ИЗД12`.
    expect(PAGE).toContain('case \'productNumber\':');
    expect(PAGE).toContain('productCardNumberSortKey(parseProductCardNumber(');
  });

  it('в карточке номер изделия показан, а пока не выдан — сказано честно', () => {
    expect(CARD).toContain("code: 'product_number',");
    expect(CARD).toContain("label: 'Номер изделия'");
    expect(CARD).toContain('const productNumber = String(props.engine.productNumber ?? \'\').trim();');
    expect(CARD).toContain('присваивается — карточка ещё не доехала до сервера');
  });

  it('поле номера изделия — только у изделия/детали, у двигателя его не бывает', () => {
    // Двигатель получает номер RMZ, а не «ИЗД»: поле с обещанием номера, которого не
    // будет никогда, вводит оператора в заблуждение (ждёт несуществующего номера).
    expect(CARD).toMatch(/productType !== 'engine'\s*\?\s*\{\s*code: 'product_number'/);
  });

  it('поиск знает номер изделия', () => {
    expect(SEARCH_FIELDS).toContain("{ id: 'product_number', label: 'номеру изделия'");
    expect(SEARCH_FIELDS).toContain("keys: ['productNumber']");
  });

  it('подпись строки включает номер — иначе список не обновится', () => {
    // Номер изделия выдаёт сервер и он приезжает СВОИМ pull'ом — правки карточки в этот
    // момент может не быть. Список сравнивается по подписи строки (`sameEngineList`):
    // без номера в подписи перечитанный список выглядит «тем же», отбрасывается — и
    // оператор не увидит номер, пока не изменится что-то другое.
    const signature = APP.slice(
      APP.indexOf('function engineRowSignature('),
      APP.indexOf('function sameEngineList('),
    );
    expect(signature).toContain('e.productNumber ??');
    expect(signature, 'номер RMZ — из того же реестра, ему нужна та же подпись').toContain(
      'e.rmzCode ??',
    );
  });
});

/**
 * Э5.2c (продолжение) — НАИМЕНОВАНИЕ ИЗДЕЛИЯ в списке «Продукция».
 *
 * Изделие называется своим именем, а не маркой двигателя (Э5.2a). Пока наименование не
 * показано в списке, принятое изделие в списке не опознать: номер карточки выдаёт сервер
 * (до прихода номера он пуст), а «Вид» скажет только, что это изделие.
 */
describe('Э5.2c: наименование изделия в списке «Продукция»', () => {
  it('правило «отобран только двигатель» живёт в домене', () => {
    expect(DOMAIN).toContain('export function productTypeSelectionHasOnlyEngine');
  });

  it('в списке есть колонка «Наименование» с сортировкой', () => {
    expect(PAGE).toContain("id: 'productName',");
    expect(PAGE).toContain("label: 'Наименование'");
    expect(PAGE).toContain("sortKey: 'productName'");
    expect(PAGE).toContain("case 'productName':");
  });

  it('изделиевые колонки уходят из показа, когда отобран только двигатель', () => {
    expect(PAGE).toContain(
      "const PRODUCT_ONLY_COLUMN_IDS = new Set(['productName', 'productNumber'])",
    );
    // Тело и шапка — оба: иначе в шапке колонка есть, а ячеек под ней нет.
    const bodyGate = PAGE.slice(PAGE.indexOf('const visibleColumns = useMemo('));
    expect(bodyGate).toContain(
      '!productOnlyColumnsHidden || !PRODUCT_ONLY_COLUMN_IDS.has(col.id)',
    );
    const headerGate = PAGE.slice(PAGE.indexOf('function renderTableHeader()'));
    expect(headerGate).toContain(
      '!productOnlyColumnsHidden || !PRODUCT_ONLY_COLUMN_IDS.has(col.id)',
    );
    expect(PAGE).toContain('productTypeSelectionHasOnlyEngine(facets.productType)');
  });

  it('наименование изделия ищется по названию', () => {
    expect(SEARCH_FIELDS).toContain("{ id: 'product_name', label: 'наименованию изделия'");
    expect(SEARCH_FIELDS).toContain("keys: ['productName']");
    // Строка списка такое поле несёт — иначе группа поиска была бы пустой.
    expect(TYPES).toContain('productName?: string | null;');
  });
});

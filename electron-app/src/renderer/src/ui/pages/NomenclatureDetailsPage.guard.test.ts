import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Карточка позиции номенклатуры: сохранение НЕ теряет признаки зеркала.
 *
 * Находка 21.12.2026 (журнал lane1, seq 1480): строку зеркала изделия переписала
 * именно эта карточка. Она (1) заворачивала прежнюю спеку в `raw` — плоские признаки
 * зеркала (`source`, `partId`, `productId`) прятались, и разбор переставал видеть
 * зеркало; (2) не присылала `directoryKind`/`directoryRefId`, а сервер трактовал
 * отсутствие поля как «обнулить» ⇒ зеркало теряло признаки, срез «Продукция на
 * заводе» пустел, отчёт и кнопки выгрузки гасли.
 *
 * Сторож держит оба правила: спека пишется СЛИЯНИЕМ (домен), а признаки источника
 * клиент не пересылает — их хранит сервер.
 */
const PAGE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'NomenclatureDetailsPage.tsx'), 'utf8').replace(
  /\r\n/g,
  '\n',
);
const DIRECTORY_PAGE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'NomenclatureDirectoryPage.tsx'),
  'utf8',
).replace(/\r\n/g, '\n');

function upsertPayloadBlock(): string {
  const start = PAGE.indexOf('nomenclatureUpsert({');
  return start === -1 ? '' : PAGE.slice(start, start + 2000);
}

describe('карточка позиции номенклатуры: сохранение не теряет признаки зеркала', () => {
  it('спека пишется слиянием через домен, а не обёрткой raw', () => {
    expect(PAGE).toContain('mergeNomenclatureSpecPayload');
    // Прежняя обёртка прятала признаки зеркала — её быть не должно.
    expect(PAGE).not.toContain('raw: specJson.trim()');
  });

  it('прежняя спека читается доменным разбором — вложенная тоже', () => {
    expect(PAGE).toContain('readWarehouseNomenclatureSpec');
  });

  it('признаки источника позиции клиент не пересылает — их хранит сервер', () => {
    // Клиент не присылает directoryKind: сервер иначе зашёл бы в резолв источника и
    // для изделия завёл бы фиктивную строку справочника товаров (Э6.1 запрещает).
    const payload = upsertPayloadBlock();
    expect(payload).not.toContain('directoryKind');
    expect(payload).not.toContain('directoryRefId');
  });
});

describe('каталог номенклатуры: позиция не выпадает из своей директории', () => {
  it('признак источника спеки читается доменом — вложенная спека видна тоже', () => {
    expect(DIRECTORY_PAGE).toContain('readWarehouseNomenclatureSpec');
    expect(DIRECTORY_PAGE).toContain("specSource === 'good'");
    expect(DIRECTORY_PAGE).toContain("specSource === 'service'");
    // Литеральный поиск по тексту вложенную спеку не видел ⇒ товар или услуга
    // выпадали из своего каталога (тот же писатель, находка 21.12.2026).
    expect(DIRECTORY_PAGE).not.toContain('specJson.includes(');
  });
});

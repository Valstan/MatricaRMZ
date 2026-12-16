import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Окно «Двигатели на заводе» — выбор по договору или поставщику (заказ
// владельца 10.12.2026).
//
// Сторож держит три вещи:
//  1. признак «на заводе» — ОБЩИЙ доменный (`productionProgramAtPlantEngines`),
//     а не своя копия правила в окне: свой фильтр разошёлся бы с фильтром
//     программы, и оператор взял бы в план то, чего в цеху нет;
//  2. сборка строк — тем же доменом, что и «Добавить списком»
//     (`productionProgramAddByNumbersRows`): правило добавления и проверка
//     дублей должны быть ОДНИМИ для всех способов;
//  3. запись идёт через страницу программы (`onDone`), а не из окна: набор
//     строк заменяется целиком, и своя запись снесла бы строку, добавленную
//     другим оператором.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DIALOG = src('./ProductionProgramAtPlantDialog.tsx');
const DOMAIN = src('../../../../../../shared/src/domain/productionProgram.ts');
const ADD_BY_NUMBERS_DOMAIN = src('../../../../../../shared/src/domain/productionProgramAddByNumbers.ts');
const PAGE = src('../pages/ProductionProgramPage.tsx');

describe('окно «Двигатели на заводе»', () => {
  it('«на заводе» — общий доменный признак, а не копия правила в окне', () => {
    expect(DIALOG).toContain('productionProgramAtPlantEngines({');
    expect(DOMAIN).toContain('export function productionProgramAtPlantEngines');
    // Домен опирается на признак программы (приход есть, отгрузки нет).
    expect(DOMAIN).toContain('isProductionProgramEngineAtPlant(engine)');
    // Своей копии дат в окне быть не должно.
    expect(DIALOG, 'у окна своя копия правила «на заводе»').not.toContain('arrivalDate');
    expect(DIALOG, 'у окна своя копия правила «на заводе»').not.toContain('shippingDate');
  });

  it('строки собираются тем же доменом, что и в «Добавить списком»', () => {
    expect(DIALOG).toContain('productionProgramAddByNumbersRows({');
    expect(ADD_BY_NUMBERS_DOMAIN).toContain('export function productionProgramAddByNumbersRows');
    // Дубль по плану — тоже доменный.
    expect(DIALOG).toContain('productionProgramAddByNumbersAlreadyInProgram');
  });

  it('запись идёт через страницу программы — одной дверью', () => {
    expect(DIALOG).toContain('props.onDone({ rows, added: rows.length, skipped, serverRows });');
    expect(PAGE).toContain('onDone={addRowsByNumbers}');
  });

  it('список с галочками и одним действием добавления', () => {
    expect(DIALOG).toContain('type="checkbox"');
    expect(DIALOG).toContain('data-pp-at-plant-submit');
    expect(DIALOG).toContain('Отметить все');
    expect(DIALOG).toContain('Снять отметки');
  });

  it('уже стоящие в плане по умолчанию не отмечены', () => {
    expect(DIALOG).toContain('return !alreadyInProgram.get(row.number);');
  });
});

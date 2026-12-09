import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Колонка «сокращённый номер контракта» (владелец 09.12.2026):
 * «в номерах контрактов нужно сокращать до трёх цифр… показывать в колонке именно эти
 * три цифры, а при наведении мышки на него показывать целиком весь номер контракта».
 *
 * Правило ломается молча: колонка есть, но показывает что-то другое (слово «договор»
 * или полный номер) — оператор сверяет не тот контракт. Поэтому здесь проверяется и
 * САМА колонка, и то, что сокращение взято из домена (второго правила в проекте быть
 * не должно).
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Домен лежит в общем пакете `shared/` — путь к нему ищем вверх по дереву, а не
 * считаем уровни: файл сторожа переезжает вместе с тестом, и жёсткий путь однажды
 * разъезжается.
 */
function domainSrc(rel: string): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i += 1) {
    const candidate = resolve(dir, 'shared/src/domain', rel);
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8').replace(/\r\n/g, '\n');
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('не найден файл общего домена shared/src/domain');
}

const CONTRACTS_PAGE = src('../pages/ContractsPage.tsx');
const ENGINES_PAGE = src('../pages/EnginesPage.tsx');
const COMPONENT = src('../components/ContractShortNumberText.tsx');
const DOMAIN = domainSrc('contract.ts');

describe('колонка сокращённого номера контракта', () => {
  it('заведена в обоих списках — контрактов и двигателей', () => {
    expect(CONTRACTS_PAGE, 'в списке контрактов колонки нет').toContain("id: 'shortNumber'");
    expect(ENGINES_PAGE, 'в списке двигателей колонки нет').toContain("id: 'contractShort'");
  });

  it('подпись колонки объясняет, что это за числа', () => {
    expect(CONTRACTS_PAGE).toContain("label: 'Сокращённый номер'");
    expect(ENGINES_PAGE).toContain("label: 'Сокращённый номер'");
  });

  it('три цифры — жирным, полный номер — по наведению', () => {
    expect(COMPONENT, 'цифры не выделены жирным').toContain('fontWeight: 800');
    expect(COMPONENT, 'полный номер не показывается по наведению').toContain('title={raw}');
    expect(COMPONENT, 'нет метки для смоука').toContain('data-contract-short-number');
  });

  it('сокращение переиспользовано из домена — второго правила в проекте быть не должно', () => {
    expect(COMPONENT, 'компонент разбирает номер сам').toContain("from '@matricarmz/shared'");
    expect(COMPONENT, 'компонент не берёт доменное правило').toContain('shortContractDigits');
    expect(DOMAIN, 'в домене нет правила сокращения').toContain('export function shortContractDigits');
    // Правило сокращения — то же, что у печатной метки и у колонки «Договор».
    expect(DOMAIN, 'сокращение считается не тем же правилом, что печатная метка').toContain(
      'shortContractSuffix(contractNumber).replace(/^\\*/, \'\')',
    );
  });

  it('в списке контрактов номера ДС-ки нет — контракт один, ДС-ки внутри', () => {
    const column = /id: 'shortNumber'[\s\S]*?\n {6}\},/.exec(CONTRACTS_PAGE)?.[0] ?? '';
    expect(column, 'колонка сокращённого номера не найдена').not.toContain('contractSectionNumber');
    expect(column, 'в колонку попал номер ДС-ки').not.toContain('ДС');
  });

  it('колонка уходит и в печать, и в выгрузку — тем же коротким номером', () => {
    expect(CONTRACTS_PAGE, 'у колонки нет печатного значения').toContain(
      'printValue: (row) => shortContractDigits(row.number) || row.number || \'\',',
    );
    expect(ENGINES_PAGE, 'у колонки нет печатного значения').toContain(
      'printValue: (e) => shortContractDigits(e.contractName) || e.contractName || \'\',',
    );
  });

  it('колонка видима по умолчанию — иначе оператор её не найдёт', () => {
    // Колонка «Договор» в списке двигателей выключена по умолчанию намеренно (владелец
    // 12.11.2026). Новая колонка — для ориентировки, значит она должна быть видна.
    const hidden = /ENGINE_LIST_HIDDEN_BY_DEFAULT\s*=\s*\[(.*?)\]/s.exec(ENGINES_PAGE)?.[1] ?? '';
    expect(hidden, 'новая колонка спрятана по умолчанию').not.toContain('contractShort');
  });
});

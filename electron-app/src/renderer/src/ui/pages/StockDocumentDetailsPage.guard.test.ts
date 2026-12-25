import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Выгрузка накладной расхода в Word (P5b-3, 19.10.2026): форма у печати и выгрузки одна —
// `buildIssueDocumentForm` (шапка, позиции, подписи). Печать — `openPrintPreview`, выгрузка —
// канал `exports:card`; заведи каждая свой сборщик HTML, файл и лист разошлись бы молча.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const PAGE = src('./StockDocumentDetailsPage.tsx');

function fn(from: string, to: string): string {
  const at = PAGE.indexOf(from);
  const end = PAGE.indexOf(to, at);
  expect(at, `«${from}» не найдена — сторож ослеп`).toBeGreaterThan(-1);
  expect(end, `конец «${from}» не найден — срез захватил бы пол-страницы`).toBeGreaterThan(at);
  return PAGE.slice(at, end);
}

describe('StockDocumentDetailsPage: выгрузка накладной в Word идёт той же формой, что печать', () => {
  const FORM = fn('function buildIssueDocumentForm', 'function printIssueDocument');
  const PRINT = fn('function printIssueDocument', 'async function exportIssueDocumentToWord');
  const EXPORT = fn('async function exportIssueDocumentToWord', 'const nomenclatureOptions');

  it('обе двери берут форму у одного сборщика', () => {
    expect(FORM, 'сборщик формы накладной перестал собирать основные реквизиты').toContain('const mainHtml = ');
    expect(FORM, 'сборщик формы накладной перестал собирать позиции').toContain('const linesHtml = ');
    expect(PRINT, 'печать накладной перестала брать общую форму').toContain('openPrintPreview(buildIssueDocumentForm())');
    expect(EXPORT, 'выгрузка накладной собирает форму своим путём — лист и файл разъедутся').toContain(
      'buildIssueDocumentForm()',
    );
    expect(EXPORT, 'выгрузка накладной больше не идёт каналом выгрузки').toContain('window.matrica.exports.card(');
  });

  it('заголовок листа печатается: без него ни бумага, ни файл Word не носят номера', () => {
    expect(
      FORM,
      'в форме накладной пропала секция заголовка — в окне печати h1 живёт в зоне .no-print, и лист с файлом останутся без номера документа',
    ).toContain("{ id: 'title', title: 'Заголовок', html: titleHtml, hideTitle: true }");
    expect(FORM, 'заголовок накладной перестал брать номер документа').toContain('${escapeHtml(title)}');
  });
});

/**
 * Промт КАРМАНА #877: договор в складском документе — ссылка из справочника, а не
 * свободный текст; у списания по договору своя причина.
 */
describe('StockDocumentDetailsPage: договор выбирается из справочника', () => {
  it('договор берётся из справочника, а не вписывается строкой', () => {
    expect(PAGE, 'опции договоров обязаны браться из справочника склада').toContain(
      'lookupToSelectOptions(lookups.contracts)',
    );
    expect(PAGE, 'свободный текст в поле договора больше не принимается').not.toContain(
      'placeholder="ID/номер договора"',
    );
  });

  it('поле «Договор» есть и у прихода, и у акта списания', () => {
    const contractField = PAGE.split('<div>Договор</div>').length - 1;
    expect(contractField, 'договор должен быть и в приходе, и в акте списания').toBe(2);
    expect(PAGE, 'списание по договору обязано уметь нести договор').toContain(
      '(isIncoming || isWriteoff) && contractIdToSave',
    );
    expect(PAGE, 'договор сохраняется только идентификатором — сервер проверяет, что такой договор есть').toContain(
      'isUuidLike(contractId.trim()) ? contractId.trim() :',
    );
  });

  it('списание по договору выбирает свою причину и не даёт выбрать чужую', () => {
    expect(PAGE, 'причина списания по договору обязана быть своей в справочнике').toContain(
      'WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE',
    );
    expect(PAGE, 'при выбранном договоре список причин сужается до своей').toContain(
      'writeoffReasonOptionsForForm',
    );
  });

  it('режим прихода «оприходование по контракту» в словаре режимов', () => {
    expect(PAGE, 'режимы прихода берутся из общего словаря').toContain('WAREHOUSE_INCOMING_SOURCE_LABELS');
    expect(PAGE, 'режим прихода документа виден и у документов вне списка приходов').toContain(
      'warehouseIncomingSourceLabel(document.header.sourceType)',
    );
  });
});

/**
 * T13 (решение владельца 25.12.2026): недоговорное списание брака/утиля
 * привязывается к партии и этапу в строке документа; при договоре в шапке
 * партия отгружается по-прежнему автоматически, ручные поля не нужны.
 */
describe('StockDocumentDetailsPage: списание брака привязано к партии', () => {
  it('в строке есть выбор партии и этапа для недоговорного списания', () => {
    expect(PAGE, 'страница обязана различать недоговорное списание').toContain('const showPartLotLink = isWriteoff && !contractSelected;');
    expect(PAGE, 'в строке нет выбора партии').toContain('data-part-lot-id');
    expect(PAGE, 'в строке нет выбора этапа партии').toContain('data-part-lot-state');
    expect(PAGE, 'список партий получается через IPC').toContain('window.matrica.partLots.list({})');
  });

  it('партия и этап уходят в payload строки и проверяются до сохранения', () => {
    expect(PAGE, 'payload строки не несёт партию').toContain('payload.partLotId = line.partLotId');
    expect(PAGE, 'payload строки не несёт этап').toContain('payload.partLotFromState = line.partLotFromState');
    expect(PAGE, 'сохранение не проверяет выбранный этап').toContain('выберите этап списания партии');
  });

  it('выбор договора снимает ручную привязку к партии', () => {
    expect(PAGE, 'смена договора не очищает поля партии').toContain('partLotId: null, partLotFromState: \'\'');
  });
});

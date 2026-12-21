import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э7.3 — подписи печатной карточки изделия (решение владельца 21.12.2026).
 *
 * Совет Печатника (21.12.2026) слот подписи не заводил: «кто подписывает — вопрос к
 * владельцу». Владелец ответил: слот нужен, делать всё, что для него надо.
 *
 * Правила блока:
 *  - блок печатается ТОЛЬКО у изделия — бланк двигателя не трогаем;
 *  - состав правится в карточке, а не в окне печати (на бумаге — то, что выбрал
 *    оператор; правило владельца 07.12.2026);
 *  - состав живёт в личном шаблоне печати (новая схема хранения не заводится);
 *  - нет прав или сервера — печать идёт с ролями по умолчанию, а не падает;
 *  - оператор снял все подписи (пустой набор) — блока на листе нет.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./EngineDetailsPage.tsx');
const DIALOG = src('../components/ProductSignatureDialog.tsx');
const STORE = src('../services/productSignatureStore.ts');
const TEMPLATE_EDITOR = src('../components/PrintTemplateEditorDialog.tsx');
const DOMAIN = src('../../../../../../shared/src/domain/productSignatures.ts');

describe('Э7.3: подписи печатной карточки изделия', () => {
  it('блок подписей печатается только у изделия', () => {
    expect(PAGE).toContain("id: 'signatures'");
    expect(PAGE).toContain("title: 'Подписи'");
    // Блок набирается ВНУТРИ ветки изделия (`isProduct`), а не у всех карточек.
    const branch = PAGE.slice(PAGE.indexOf('const isProduct = productType ==='));
    const section = branch.indexOf("id: 'signatures'");
    expect(section, 'блок подписей не в ветке изделия').toBeGreaterThan(0);
  });

  it('состав подписей задаётся в карточке, а не в окне печати', () => {
    expect(PAGE).toContain('data-product-signatures-open');
    expect(PAGE).toContain('<ProductSignatureDialog');
    expect(DIALOG).toContain('<PrintSignatureBlockEditor');
    // Окно печати состав не правит — правило владельца 07.12.2026.
    expect(PAGE).not.toContain('onSignatureSlotsChange');
  });

  it('состав живёт в личном шаблоне печати — новая схема хранения не заводится', () => {
    expect(STORE).toContain('window.matrica.printForms.templates.list');
    expect(STORE).toContain('window.matrica.printForms.templates.save');
    expect(STORE).toContain('PRODUCT_SIGNATURE_TEMPLATE_NAME');
    // Правка шаблона не должна стирать состав подписей.
    expect(TEMPLATE_EDITOR).toContain('signatureSlots');
  });

  it('нет прав или сервера — печать идёт с ролями по умолчанию, а не падает', () => {
    expect(STORE).toContain('return null;');
    expect(PAGE).toContain('resolveProductSignatureSlots(signatureSlots)');
    expect(DOMAIN).toContain('resolvePrintSignatureSlots(saved, PRODUCT_SIGNATURE_DEFAULTS)');
  });

  it('роли по умолчанию — сдал и принял', () => {
    expect(DOMAIN).toContain('Изделие сдал');
    expect(DOMAIN).toContain('Изделие принял');
  });

  it('пустой состав уважается: блока на листе нет', () => {
    expect(PAGE).toContain('if (slots.length > 0)');
  });
});

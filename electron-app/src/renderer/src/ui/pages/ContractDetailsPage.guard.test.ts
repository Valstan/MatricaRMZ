import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Карточка контракта (баг 10.10.2026): частичное сохранение одной вкладки
// затирало несохранённые другие — «Сохранить реквизиты ГОЗ» стирал заполненное
// «Контракт и ДС» у новой карточки (общий ресид стейта из строки двери +
// безусловный loadContract после записи), и наоборот. Скрепы ниже держат
// инвариант «чужой срез не трогаем» написанием: если кто-то вернёт общий
// ресид — тест покраснеет до того, как оператор потеряет введённое.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./ContractDetailsPage.tsx');

describe('карточка контракта — частичное сохранение не трогает чужие вкладки', () => {
  it('ответ двери применяется срезово: какие поля слали, те срезы и ресидятся', () => {
    expect(
      PAGE,
      'saveContractFields обязан передавать отправленные поля в applyStrictContractRow',
    ).toContain('applyStrictContractRow(r.row, new Set(Object.keys(fields)))');
    expect(
      PAGE,
      'вернулся общий ресид секций из строки — он затирает несохранённую вкладку',
    ).not.toContain('setSections(parseContractSections(next.attributes))');
  });

  it('кнопка «Бухгалтерии» пишется без перезагрузки карточки', () => {
    expect(PAGE, 'сохранение реквизитов обязано идти с reload: false').toContain(
      'saveAccountingFields({ reload: false })',
    );
  });

  it('вложения перезагружают карточку с сохранением несохранённых правок', () => {
    const hits = PAGE.split('loadContract({ keepUnsavedEdits: true })').length - 1;
    expect(hits, 'оба обработчика вложений (attachments + файловые дефы) обязаны держать флаг').toBe(2);
  });

  it('loadContract умеет сохранять грязные срезы', () => {
    expect(PAGE).toContain('loadContract(opts?: { keepUnsavedEdits?: boolean })');
  });

  it('эффект-ресид бухформы не срабатывает поверх грязной карточки', () => {
    expect(PAGE).toContain('if (dirtyRef.current) return;');
  });

  it('«Сброс» гасит dirty и чистит черновик ДО перезагрузки', () => {
    const norm = PAGE.split('\n')
      .map((line) => line.trim())
      .join('\n');
    const snippet = 'dirtyRef.current = false;\nawait clearDraft();\nawait loadContract();';
    const hits = norm.split(snippet).length - 1;
    expect(hits, 'оба пути сброса (тулбар и close-actions) обязаны гасить dirty до ресида').toBe(2);
  });
});

/**
 * Промт КАРМАНА #877: в карточке контракта ОДНА кнопка добавления позиции, из которой
 * добавляются двигатель, деталь и изделие; двигатель из чужого контракта не добавляется
 * молча; по контракту виден обратный след — складские документы.
 */
describe('карточка контракта — одна кнопка добавления позиции', () => {
  it('кнопка одна и называется без слова «деталь»', () => {
    expect(PAGE, 'в карточке обязана быть кнопка «Добавить позицию»').toContain('Добавить позицию');
    // Проверяем подпись КНОПКИ (текст в JSX, он стоит строкой), а не упоминание в комментарии.
    expect(PAGE, 'отдельная кнопка «Добавить деталь» больше не нужна — виды выбираются в диалоге').not.toContain(
      'Добавить деталь\n',
    );
    expect(PAGE, 'отдельная кнопка «Добавить двигатель» больше не нужна — виды выбираются в диалоге').not.toContain(
      'Добавить двигатель\n',
    );
    // Кнопки ПЛАНА в разделе договора остаются (промт: «+ Строка» и марки — про другое),
    // но называются про план, чтобы их не путали с добавлением позиции.
    expect(PAGE, 'кнопка строки плана деталей в разделе остаётся').toContain('➕ Строка детали');
    expect(PAGE, 'привязка двигателя к секции остаётся').toContain('➕ Привязать двигатель');
  });

  it('в диалоге три вида позиции: двигатель, деталь, изделие', () => {
    expect(PAGE).toContain("type ContractPositionKind = 'engine' | 'part' | 'assembly'");
    expect(PAGE).toContain("engine: 'Двигатель'");
    expect(PAGE).toContain("part: 'Деталь'");
    expect(PAGE).toContain("assembly: 'Изделие'");
  });

  it('двигатель добавляется прежним путём — привязкой к договору, секции и слоту', () => {
    expect(PAGE, 'привязка двигателя обязана остаться прежней').toContain('attachEngineToSection(normalizedId');
    expect(PAGE, 'двигатель садится в слот своей марки').toContain('placeEngineIntoSlot');
  });

  it('гейт «двигатель уже в другом контракте» поставлен', () => {
    expect(PAGE, 'проверка чужого контракта обязана быть — иначе двигатель молча уезжает из чужого договора').toContain(
      'уже заведён в другом договоре',
    );
    expect(PAGE, 'перенос двигателя не должен забирать его из чужого договора').toContain(
      'перенос между договорами отдельной командой',
    );
  });

  it('деталь и изделие добавляются приходом на склад по контракту', () => {
    expect(PAGE, 'деталь и изделие обязаны приходить приходом по договору').toContain(
      'warehouse.contractReceiptCreate',
    );
    expect(PAGE, 'позиция прихода берётся из складской номенклатуры').toContain(
      'warehouse.contractPositionResolve',
    );
  });

  it('обратный след: складские документы по контракту видны в карточке', () => {
    expect(PAGE).toContain('warehouse.contractDocumentsList');
    expect(PAGE, 'список складских документов по договору обязателен').toContain(
      'Складские документы по контракту',
    );
  });
});

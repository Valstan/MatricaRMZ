import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Промт КАРМАНА #1062: двигатель в договоре — привязка в одном месте и отвязка,
 * которая не уносит деньги.
 *
 * Сторож держит ПЯТЬ правил, которые иначе разъезжаются молча:
 * 1. отвязка существует и зовётся одним обработчиком из обоих списков;
 * 2. отвязка чужого двигателя запрещена (карточка одного договора не снимает
 *    привязку двигателя, заведённого в другом);
 * 3. место освобождается, деньги остаются — правило живёт в домене, а не в карточке;
 * 4. удаление места (если оператор его выбрал) требует подтверждения;
 * 5. привязка живёт в ОДНОМ месте: вкладка «Двигатели» ведёт в «Контракт и ДС»,
 *    а не привязывает сама.
 *
 * Плюс правило про комментарий: он обещал вкладке «Двигатели» одно, а код делал
 * другое (двигателей без раздела vs всех) — с реконструкции модуля 13.11.2026.
 */
const PAGE = readFileSync(fileURLToPath(new URL('./ContractDetailsPage.tsx', import.meta.url)), 'utf8').replace(
  /\r\n/g,
  '\n',
);

/** Блок вкладки «Двигатели» — между маркерами вкладок. */
function enginesTab(): string {
  const start = PAGE.indexOf('data-card-tab="engines"');
  const end = PAGE.indexOf('data-card-tab="finance"');
  expect(start, 'в карточке контракта нет вкладки «Двигатели»').toBeGreaterThan(-1);
  expect(end, 'в карточке контракта нет вкладки «Авансы и расчёт» после «Двигателей»').toBeGreaterThan(start);
  return PAGE.slice(start, end);
}

/** Блок вкладки «Контракт и ДС» — план секции, где двигатель живёт в месте. */
function contractTab(): string {
  const start = PAGE.indexOf('data-card-tab="contract"');
  const end = PAGE.indexOf('data-card-tab="engines"');
  expect(start, 'в карточке контракта нет вкладки «Контракт и ДС»').toBeGreaterThan(-1);
  return PAGE.slice(start, end);
}

/**
 * Блок компонента секции — он объявлен ОТДЕЛЬНО от страницы, поэтому кнопка
 * отвязки в плане секции живёт здесь, а не в разметке вкладки.
 */
function sectionBlock(): string {
  const start = PAGE.indexOf('function SectionBlock(props: {');
  const end = PAGE.indexOf('export function ContractDetailsPage(props: {');
  expect(start, 'в файле нет компонента секции').toBeGreaterThan(-1);
  expect(end, 'в файле нет страницы карточки контракта').toBeGreaterThan(start);
  return PAGE.slice(start, end);
}

describe('отвязка двигателя от договора (промт КАРМАНА #1062)', () => {
  it('действие «отвязать двигатель» есть и зовётся одним обработчиком', () => {
    expect(PAGE, 'в карточке обязано быть действие «Отвязать»').toContain('Отвязать');
    expect(PAGE, 'отвязка обязана иметь один обработчик').toContain('detachEngineFromContract');
    // Обе точки (план секции и сводка) ведут к ОДНОЙ функции: правило одно — и
    // последствия (место, деньги, след) одинаковые в обоих.
    expect(sectionBlock(), 'план секции зовёт отвязку через обработчик секции').toContain(
      'void onDetachEngine(engine.id)',
    );
    expect(enginesTab(), 'сводка зовёт тот же обработчик страницы').toContain(
      'void detachEngineFromContract(engine.id)',
    );
  });

  it('отвязка доступна только тем, кто может править договор', () => {
    // Кнопка в плане секции — под правом правки договора.
    expect(sectionBlock()).toContain('canEdit && onDetachEngine');
    // Кнопка в сводке — под тем же правом.
    expect(enginesTab()).toContain('{props.canEdit && (');
    expect(enginesTab(), 'кнопка отвязки в сводке обязана быть под правом правки договора').toContain(
      'onClick={() => void detachEngineFromContract(engine.id)}',
    );
  });

  it('чужой двигатель отвязать нельзя: гейт на месте, а не в подсказке', () => {
    expect(PAGE, 'гейт на чужой двигатель обязателен').toContain('заведён в другом договоре');
    expect(
      PAGE,
      'отвязка обязана сверять договор двигателя с договором карточки',
    ).toContain("String(engine.contractId ?? '') !== String(props.contractId)");
  });

  it('место освобождается, а деньги остаются — правило живёт в домене', () => {
    expect(PAGE, 'отвязка обязана звать доменное правило').toContain('detachEngineFromSlot');
    // Деньги не уносятся молча: в подтверждении сказано словами.
    expect(PAGE, 'последствие отвязки обязано быть сказано словами').toContain('деньги без двигателя');
    // «Добавить позицию» и прочие пути платежей не трогаем.
    expect(PAGE, 'привязка двигателя обязана остаться прежней').toContain('attachEngineToSection(normalizedId');
  });

  it('удаление места требует подтверждения', () => {
    expect(PAGE, 'удаление места обязано спрашивать подтверждения').toContain(
      "confirmLabel: 'Удалить место и деньги'",
    );
    expect(PAGE, 'удаление места — опасная кнопка, тон должен быть опасным').toContain(
      "confirmTone: 'danger'",
    );
  });

  it('привязка в карточке двигателя снимается явным «нет значения»', () => {
    // Пустая строка здесь — невалидный uuid на сервере (contract_id — uuid-колонка),
    // снять привязку можно только явным null.
    expect(PAGE).toContain('contract_id: null');
    expect(PAGE).toContain('contract_section_number: null');
  });

  it('след отвязки остаётся: примечание в карточке и строка в журнале действий', () => {
    expect(PAGE, 'след обязан остаться в примечании карточки двигателя').toContain('engine_note');
    expect(PAGE, 'след обязан остаться в журнале действий').toContain("action: 'ui.contract.engine_detach'");
  });
});

describe('вкладка «Двигатели» — сводка, а не второе место привязки (промт КАРМАНА #1062)', () => {
  it('второго места привязки в сводке нет — она ведёт в первую вкладку', () => {
    const tab = enginesTab();
    // Первая вкладка — и есть место привязки: и привязка, и отвязка живут в плане секции.
    expect(contractTab(), 'привязка двигателя обязана быть в первой вкладке').toContain(
      'onAttachEngineToSection={attachEngineToSection}',
    );
    expect(contractTab(), 'отвязка двигателя обязана быть в первой вкладке').toContain(
      'onDetachEngine={detachEngineFromContract}',
    );
    expect(tab, 'сводка не должна привязывать двигатель сама').not.toContain('attachEngineToSection');
    expect(tab, 'сводка не должна сажать двигатель в слот — это делает «Разложить по слотам»').not.toContain(
      'placeEngineIntoSlot',
    );
    expect(tab, 'сводка обязана вести в первую вкладку — кнопкой привязки').toContain(
      "setActiveTab('contract')",
    );
    expect(tab, 'и подсказывать, где привязка').toContain('Привязка двигателя — в первой вкладке');
  });

  it('комментарий и код совпадают: сводка показывает всех двигателей договора', () => {
    const tab = enginesTab();
    // Прежнее обещание комментария («только двигателей без раздела») в коде не выполнено.
    expect(tab, 'комментарий не должен обещать «только двигателей без раздела»').not.toContain(
      'Здесь остаётся только то, чего в',
    );
    // Подпись — про всех двигателей договора, и код показывает всех.
    expect(tab).toContain('Всего двигателей контракта:');
    expect(tab).toContain('без раздела:');
  });

  it('сводка осталась сводкой: раскладка по слотам и перенос в раздел на месте', () => {
    const tab = enginesTab();
    expect(tab, 'раскладка по слотам обязана остаться').toContain('Разложить по слотам');
    expect(tab, 'перенос в раздел обязан остаться').toContain('Перенести в раздел…');
  });
});

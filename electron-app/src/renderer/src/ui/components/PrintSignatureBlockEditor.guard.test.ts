import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Подписи печатных форм (заказ владельца 23.11.2026): «в печатной форме блок подписей
// нужно сделать редактируемым… добавлять и удалять подписи».
//
// Сторож держит три вещи:
//  1. правило подписей — **общее** (домен + общий редактор), а не копия в ПП;
//  2. ПП этим правилом пользуется: превью правит состав, а правка уходит в документ;
//  3. корень не возвращается: сохранённые слоты не отбрасываются в пользу ролей
//     по умолчанию (иначе добавленная подпись снова исчезнет).

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DOMAIN = src('../../../../../../shared/src/domain/printSignatures.ts');
const PP_DOMAIN = src('../../../../../../shared/src/domain/productionProgram.ts');
const EDITOR = src('./PrintSignatureBlockEditor.tsx');
const PREVIEW = src('./ProductionProgramPrintPreview.tsx');
const PAGE = src('../pages/ProductionProgramPage.tsx');

describe('подписи печатных форм — общий слой', () => {
  it('правило слотов — одно на программу, а не копия в каждой форме', () => {
    expect(DOMAIN, 'общий домен подписей').toContain('export function resolvePrintSignatureSlots(');
    expect(DOMAIN).toContain('export function addPrintSignatureSlot(');
    expect(DOMAIN).toContain('export function updatePrintSignatureSlot(');
    expect(DOMAIN).toContain('export function removePrintSignatureSlot(');
    // ПП берёт общее правило, а не свою копию.
    expect(PP_DOMAIN).toContain('resolvePrintSignatureSlots');
    expect(PP_DOMAIN, 'у ПП не должно быть своей копии правила').not.toContain(
      'PRODUCTION_PROGRAM_SIGNATURE_SLOTS.map((def) => {\n    const stored',
    );
  });

  it('сохранённые слоты не отбрасываются в пользу ролей по умолчанию', () => {
    // Прежде здесь возвращались ТОЛЬКО роли по умолчанию — добавленная подпись исчезала.
    expect(DOMAIN).toContain('if (saved == null)');
    expect(PP_DOMAIN).toContain('return resolvePrintSignatureSlots(saved, defaults);');
  });

  it('общий редактор умеет добавить, изменить и удалить подпись', () => {
    expect(EDITOR).toContain('+ Добавить подпись');
    expect(EDITOR).toContain('Удалить');
    expect(EDITOR).toContain('EntityReferenceField');
    expect(EDITOR, 'ФИО можно вписать от руки').toContain('ФИО');
  });

  it('состав подписей задаётся в ПРОГРАММЕ, а печать только показывает его', () => {
    // Заказ владельца 07.12.2026: «перенос выбора подписантов в саму производственную
    // программу». Значит: редактор состава — в разделе «Подписи» программы, а окно
    // печати состава НЕ правит (иначе на бумаге окажется не то, что выбрал оператор).
    expect(PAGE, 'в программе есть раздел «Подписи»').toContain('title="Подписи"');
    expect(PAGE, 'программа правит состав подписей').toContain('PrintSignatureBlockEditor');
    expect(PAGE, 'состав подписей — данные программы').toContain('serializePrintSignatureSlots');
    expect(PREVIEW, 'окно печати только показывает состав').toContain('mode="list"');
    expect(PREVIEW, 'окно печати не правит состав').not.toContain('onSignatureSlotsChange');
    // Слоты программы достаются в печатный вход — иначе правка не дошла бы до печати.
    expect(PAGE).toContain('parseProductionProgramSignatureSlots(selected.signatureSlots)');
  });

  it('строка блока не пересоздаётся при правке — ввод должности не рассыпается', () => {
    // Ключ строки с редактируемой должностью менялся на каждом нажатии клавиши:
    // React пересоздавал строку, и поле теряло фокус после первого символа.
    expect(EDITOR, 'ключ строки не должен зависеть от редактируемой должности').not.toContain(
      'key={`${slot.caption}-${index}`}',
    );
    expect(EDITOR).toContain('key={`pp-signature-slot-${index}`}');
  });

  it('блок подписей ПП на том же ките, что и блок подписей наряда', () => {
    // Правило «везде одинаково» (D-248): перестановка строк — общий кит, ручка «⠿».
    expect(EDITOR).toContain('useListReorder');
    expect(EDITOR).toContain('ListReorderHandle');
    expect(EDITOR, 'строки блока не помечены для кита').toContain('data-list-row-key');
    expect(EDITOR, 'у списка нет границы — перетаскивание целилось бы в соседний список').toContain(
      'reorder.scopeRef',
    );
  });

  it('снятая подпись переживает правку блока', () => {
    // По индексу снятая подпись возвращалась при любой правке состава (индексы
    // сдвигались), а сброс всего списка отменял выбор оператора.
    expect(PREVIEW).toContain('printSlotKey');
    expect(PREVIEW, 'список снятых не должен сбрасываться целиком').not.toContain('setSkipped([])');
  });
});

/**
 * Подписи программы (промт КАРМАНА #876, п.1–3): имя шаблона спрашивается
 * СВОИМ диалогом, выбор сотрудника подставляет должность и ФИО, а введённая
 * руками должность не затирается.
 */
describe('подписи производственной программы — промт #876', () => {
  it('имя шаблона спрашивается диалогом программы, а не системным prompt', () => {
    // В окне Electron системный `window.prompt` не работает: обработчик выходил
    // по «пустое имя — и всё», и кнопка «Сохранить как шаблон по умолчанию»
    // молча ничего не делала. Общий механизм подтверждений работает везде.
    // Проверяем ВЫЗОВ, а не слово в комментарии.
    // Шаблон подписей — это тоже состав подписантов, поэтому он живёт в разделе
    // «Подписи» программы (заказ владельца 07.12.2026).
    expect(PAGE, 'системный prompt в окне Electron не работает').not.toContain('window.prompt(');
    expect(PAGE).toContain('useConfirm');
    expect(PAGE).toContain('promptText');
    expect(PAGE).toContain('Название шаблона подписей');
  });

  it('выбор сотрудника подставляет должность и ФИО из его карточки', () => {
    expect(EDITOR).toContain('applyEmployee');
    expect(EDITOR).toContain('productionProgramSignatureEmployeeName');
    // Должность — из карточки сотрудника.
    expect(EDITOR).toContain('const position = String(employee.position ?? \'\').trim();');
    // ФИО — тем же порядком, что на печати («И.О. Фамилия»).
    expect(PP_DOMAIN).toContain('export function productionProgramSignatureEmployeeName');
  });

  it('введённая руками должность не затирается подстановкой', () => {
    // Должность подставляется, только если её не вводили руками: пусто, шаблонная
    // роль по умолчанию или должность ПРЕДЫДУЩЕГО сотрудника.
    expect(EDITOR).toContain('const isTemplate =');
    expect(EDITOR).toContain('if (position && isTemplate) patch.caption = position;');
  });

  it('расшифровка подписи печатается как «И.О. Фамилия»', () => {
    // Порядок «инициалы, потом фамилия» — по ГОСТ Р 7.0.97-2016. Нарядные
    // «Фамилия И.И.» не трогаем: их печатает другой слой.
    expect(PP_DOMAIN).toContain('formatEmployeeInitialsSurname');
    expect(PP_DOMAIN).toContain('const formatted = employee ? formatEmployeeInitialsSurname(employee) : \'\';');
  });
});

/**
 * Подписи программы — из базы сотрудников (заказ владельца 07.12.2026):
 * у черновика они живые, у утверждённой — зафиксированы снимком.
 */
describe('подписи программы — из базы сотрудников (заказ 07.12.2026)', () => {
  it('редактор показывает ту должность, что уйдёт на бумагу', () => {
    // Иначе оператор сверяет одно, а подписывает другое: карточка дала новую
    // должность — значит, печататься будет она.
    expect(EDITOR).toContain('const effectiveCaption =');
    expect(EDITOR).toContain('livePosition');
    expect(EDITOR, 'должность, вписанная руками, печатается как введена').toContain('slot.captionManual === true');
  });

  it('должность, вписанная руками, помечается — её не переобновляет карточка', () => {
    expect(EDITOR).toContain('captionManual: true');
    expect(EDITOR).toContain('patch.captionManual = !isTemplate;');
  });

  it('утверждённая программа — подписи зафиксированы, блок не правится', () => {
    expect(EDITOR).toContain('frozen?: boolean;');
    expect(PREVIEW).toContain('productionProgramSignaturesFrozen');
    // Раздел «Подписи» программы при утверждённой программе — тоже только показать.
    expect(PAGE).toContain('productionProgramSignaturesFrozen');
    expect(PAGE).toContain('frozen={signatureFrozen}');
  });

  it('страница замораживает подписи в момент утверждения программы', () => {
    // Без снимка утверждённая программа поехала бы задним числом: смена
    // должности сотрудника переписала бы подпись уже утверждённого документа.
    expect(PAGE).toContain('productionProgramSignatureSnapshot');
    expect(PAGE).toContain('applyProgramStatus');
    expect(PAGE).toContain('setHeader({ status, signatureSlots: serializePrintSignatureSlots(snapshot) });');
  });

  it('печатный вход программы несёт статус — по нему решается, живые подписи или снимок', () => {
    expect(PAGE).toContain('status: selected.status');
    expect(PP_DOMAIN).toContain('export function productionProgramSignaturesFrozen');
    expect(PP_DOMAIN).toContain('export function productionProgramSignatureEffectiveSlots');
  });
});

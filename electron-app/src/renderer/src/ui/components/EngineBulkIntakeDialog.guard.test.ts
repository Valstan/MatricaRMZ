import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIALOG = readFileSync(resolve(__dirname, './EngineBulkIntakeDialog.tsx'), 'utf-8');
const PAGE = readFileSync(resolve(__dirname, '../pages/EnginesPage.tsx'), 'utf-8');
const SERVICE = readFileSync(resolve(__dirname, '../../../../main/services/engineBulkIntakeService.ts'), 'utf-8');
const SLOT = readFileSync(resolve(__dirname, '../utils/engineContractSlot.ts'), 'utf-8');
const CARD = readFileSync(resolve(__dirname, '../pages/EngineDetailsPage.tsx'), 'utf-8');

describe('EngineBulkIntakeDialog — приём двигателей списком', () => {
  it('над списком двигателей есть кнопка приёма пачки', () => {
    // Владелец 26.10.2026: надпись короткая («+Списком»), полное имя — в подсказке.
    expect(PAGE).toContain('+Списком');
    expect(PAGE).toContain('Принять двигатели списком');
    expect(PAGE).toContain('EngineBulkIntakeDialog');
    expect(PAGE).toContain('canViewMasterData={props.canViewMasterData === true}');
    expect(PAGE).toContain('canEditMasterData={props.canEditMasterData === true}');
  });

  it('тулбар списка: короткие «+Двигатель» / «+Списком», полный смысл — в подсказках', () => {
    expect(PAGE).toContain('+Двигатель');
    expect(PAGE).toContain('title="Добавить двигатель"');
    expect(PAGE).not.toContain('>Добавить двигатель<');
    expect(PAGE).not.toContain('>Принять двигатели списком<');
  });

  it('в форме — марка, дата прихода, контрагент, договор, номер накладной, дата дефектовки и список номеров', () => {
    expect(DIALOG).toContain('target="engine_brand"');
    expect(DIALOG).toContain('target="customer"');
    expect(DIALOG).toContain('target="contract"');
    expect(DIALOG).toContain('data-bulk-intake-arrival="true"');
    expect(DIALOG).toContain('data-bulk-intake-waybill="true"');
    expect(DIALOG).toContain('data-bulk-intake-defect="true"');
    expect(DIALOG).toContain("'data-bulk-intake-numbers': 'true'");
    expect(DIALOG).toContain('data-bulk-intake-group-numbers="true"');
  });

  it('все поля необязательны: обязательных подписей и отказов «некуда добавить» нет', () => {
    expect(DIALOG).not.toContain('Марка двигателя *');
    expect(DIALOG).not.toContain('Дата прихода *');
    expect(DIALOG).not.toContain('Контрагент *');
    expect(DIALOG).not.toContain('Номер договора *');
    expect(DIALOG).not.toContain('Номера двигателей *');
    expect(DIALOG).not.toContain('двигатели некуда добавить');
    expect(DIALOG).toContain('Все поля ниже — по желанию');
    // Пустые справочники больше не блокируют приём — предупреждаем, что свяжется позже.
    expect(DIALOG).toContain('В базе нет контрагентов');
    expect(DIALOG).toContain('В базе нет договоров');
  });

  it('внутренний номер вводится построчно — один на пачку не бывает (пара номер+год уникальна)', () => {
    expect(DIALOG).toContain('data-bulk-intake-internal="true"');
    expect(DIALOG).toContain('internalNumber: item.rawInternal.trim()');
  });

  it('превью и запись идут через main — гейты дублей одни на все входы', () => {
    expect(DIALOG).toContain('window.matrica.engines.bulkIntake');
    expect(DIALOG).toContain('.preview({ text })');
    expect(DIALOG).toContain('bulkIntake.apply({');
    expect(SERVICE).toContain('saveEngineCardGated');
    expect(SERVICE).not.toContain('db.insert(erpEngineCards)');
  });

  it('дублю предлагаются «пропустить», «обновить» и «повторный заезд»', () => {
    expect(DIALOG).toContain('Пропустить');
    expect(DIALOG).toContain('Обновить');
    expect(DIALOG).toContain('Повторный заезд');
    expect(DIALOG).toContain("action: 'update'");
    expect(DIALOG).toContain('previousEngineId: item.existing.id');
    expect(DIALOG).not.toContain('number_collision_flag');
  });

  it('«обновить» дописывает только недостающее — и main, и форма считают одно и то же', () => {
    expect(SERVICE).toContain('engineBulkIntakeMissingFields');
    expect(DIALOG).toContain('engineBulkIntakeMissingFields');
    expect(DIALOG).toContain('engineBulkIntakeConflictingFields');
    expect(DIALOG).toContain('не хватает:');
    expect(DIALOG).toContain('всё уже есть');
    // Дописываем только пустое: заполненное в карточке не перезаписываем.
    expect(DIALOG).toContain('не перезаписываю');
  });

  it('дата дефектовки ставится этапом «Разборка/Дефектовка», а не полем карточки', () => {
    expect(SERVICE).toContain('disassembly_defect');
    expect(SERVICE).toContain('ensureRepairStageRow');
    expect(SERVICE).toContain('defectStageMissed');
    expect(SERVICE).not.toContain("fields.defect_date");
    expect(DIALOG).toContain('Разборка/Дефектовка');
  });

  it('повторный заезд ставит флаг и ссылку на прежний заезд', () => {
    expect(SERVICE).toContain('repeat_arrival_flag');
    expect(SERVICE).toContain('previous_arrival_id');
  });

  it('каждый заведённый двигатель занимает плановое место в договоре', () => {
    expect(DIALOG).toContain('placeEngineIntoContractSlot');
    expect(DIALOG).toContain('contract_section_number');
    expect(DIALOG).toContain('contractedIds');
    expect(SLOT).toContain('mutateContractPayments');
    // Карточка двигателя ходит тем же путём — две копии логики разошлись бы.
    expect(CARD).toContain('placeEngineIntoContractSlotShared');
    expect(CARD).not.toContain('const r = await mutateContractPayments(targetContractId');
  });

  it('«входной контроль ОТК» — одна дата на приход, акт комплектности и этап (владелец 21.10.2026)', () => {
    expect(DIALOG).toContain('Входной контроль ОТК');
    expect(DIALOG).toContain('Одна дата на три действия');
    // Акт идёт штатным путём актов, а не прямой записью в operations.
    const IPC = readFileSync(resolve(__dirname, '../../../../main/ipc/register/engineBulkIntake.ts'), 'utf-8');
    expect(IPC).toContain('saveRepairChecklistForEngine');
    expect(IPC).toContain('completeness_inspection_date');
    expect(IPC).toContain('incoming_otk');
    expect(SERVICE).toContain('otkMissed');
    expect(PAGE).toContain('входной контроль ОТК не создан');
  });

  it('блок «индивидуально по каждому»: марка, ОТК, накладная и дата дефектовки построчно', () => {
    expect(DIALOG).toContain('data-bulk-intake-individual="true"');
    expect(DIALOG).toContain('Индивидуально по каждому');
    expect(DIALOG).toContain('data-bulk-intake-row-otk="true"');
    expect(DIALOG).toContain('data-bulk-intake-row-waybill="true"');
    expect(DIALOG).toContain('data-bulk-intake-row-defect="true"');
    expect(DIALOG).toContain('incomingOtkDate');
    expect(DIALOG).toContain('waybillNumber');
    expect(SERVICE).toContain('arrival_invoice');
  });

  it('номер накладной можно задать один на пачку; строка перекрывает его своим', () => {
    expect(DIALOG).toContain('waybillNumber: waybillNumber.trim() || null');
    expect(DIALOG).toContain("(group?.waybillNumber ?? '').trim()");
    expect(DIALOG).toContain('effectiveWaybillNumber');
    expect(SERVICE).toContain('waybillNumber: trimOrNull(row?.waybillNumber) ?? waybillNumber');
    expect(SERVICE).toContain('fields.arrival_invoice = offer.waybillNumber');
  });

  it('по умолчанию у заведённого двигателя «Обновить», а не «Пропустить»', () => {
    expect(DIALOG).toContain('effectiveEngineBulkIntakeAction');
    // Порядок кнопок в строке: Обновить → Повторный заезд → Пропустить.
    const updateAt = DIALOG.search(/>\s*Обновить\s*</);
    const repeatAt = DIALOG.search(/>\s*Повторный заезд\s*</);
    const skipAt = DIALOG.search(/>\s*Пропустить\s*</);
    expect(updateAt).toBeGreaterThan(0);
    expect(repeatAt).toBeGreaterThan(updateAt);
    expect(skipAt).toBeGreaterThan(repeatAt);
  });

  it('похожие номера подсказываются и дают привязать строку вместо двойника', () => {
    expect(DIALOG).toContain('возможно, опечатка');
    expect(DIALOG).toContain('setBindings');
    expect(DIALOG).toContain('item.binding?.engineNumber');
    expect(SERVICE).toContain('engineBulkIntakeSimilarNumbers');
  });

  it('утиль верхнего картера — галочка строки, а строка берётся из марки тем же построителем', () => {
    expect(DIALOG).toContain('data-bulk-intake-row-scrap="true"');
    expect(DIALOG).toContain('markUpperCarterScrap');
    expect(DIALOG).toContain('buildBrandRowsForStage');
    expect(DIALOG).toContain('markScrapRow');
    expect(DIALOG).toContain('scrapMissing');
    expect(PAGE).toContain('утиль верхнего картера не поставлен');
  });
});

// Владелец 02.11.2026: в пачке бывают двигатели с разными свойствами. Общие поля
// пачки — это шаблон: галочка у поля означает «раскладывать его», а галочки в строках
// отмечают двигатели, к которым раскладку применяют.
describe('массовое изменение в приёме списком', () => {
  it('у общих полей есть галочка «раскладывать по списку»', () => {
    for (const field of ['engineBrand', 'customer', 'contract', 'arrivalDate', 'defectDate', 'waybillNumber']) {
      expect(DIALOG, `у поля ${field} нет галочки раскладки`).toContain(`data-bulk-intake-mass="${field}"`);
    }
  });

  it('в строках списка есть галочка отметки двигателя', () => {
    expect(DIALOG).toContain('data-bulk-intake-row-select="true"');
    expect(DIALOG).toContain('setSelectedRows');
  });

  it('раскладка идёт по всем или по отмеченным', () => {
    expect(DIALOG).toContain('Разложить по всем');
    expect(DIALOG).toContain('data-bulk-intake-mass-apply-selected="true"');
    expect(DIALOG).toContain("applyMassTemplate('all')");
    expect(DIALOG).toContain("applyMassTemplate('selected')");
  });

  it('свойства строки перекрывают общие — в том числе контрагент и договор', () => {
    expect(DIALOG).toContain('rowCustomers');
    expect(DIALOG).toContain('rowContracts');
    expect(DIALOG).toContain('rowCustomers[row.key] || group?.customerId || base.customerId');
    expect(DIALOG).toContain('rowContracts[row.key] || group?.contractId || base.contractId');
    expect(DIALOG).toContain('effectiveCustomerId');
    expect(DIALOG).toContain('effectiveContractId');
    expect(DIALOG).toContain('customerId: item.effectiveCustomerId');
    expect(DIALOG).toContain('contractId: item.effectiveContractId');
    expect(SERVICE).toContain('customerId: trimOrNull(row?.customerId) ?? customerId');
    expect(SERVICE).toContain('contractId: trimOrNull(row?.contractId) ?? contractId');
  });
});

// Владелец 24.12.2026: в одной накладной бывают разные марки, у каждой — свой список
// номеров; марку нужно уметь создать тут же, а договор выбирать по контрагенту.
describe('списки по маркам, создание марки и привязка к договору', () => {
  it('несколько списков по маркам со своими полями', () => {
    expect(DIALOG).toContain('data-bulk-intake-groups="true"');
    expect(DIALOG).toContain('Списки по маркам');
    expect(DIALOG).toContain('+ Добавить марку');
    expect(DIALOG).toContain('data-bulk-intake-group="true"');
    expect(DIALOG).toContain('updateGroup(group.id');
    expect(DIALOG).toContain('addGroup');
    expect(DIALOG).toContain('removeGroup');
  });

  it('марку можно создать из поля выбора', () => {
    expect(DIALOG).toContain('onCreate={createBrand}');
    expect(DIALOG).toContain('canCreate={canCreateBrand}');
    expect(DIALOG).toContain('window.matrica.admin.entities.create(brandTypeId)');
    expect(DIALOG).toContain("setAttr(created.id, 'name', name)");
  });

  it('договор фильтруется по контрагенту и сам подставляет контрагента', () => {
    expect(DIALOG).toContain('contractCustomers');
    expect(DIALOG).toContain('contractOptionsFor');
    expect(DIALOG).toContain('contractCustomers[o.id] === customer');
    expect(DIALOG).toContain('contractCustomer && !customerId');
  });

  it('место в договоре ищется по договору самой карточки', () => {
    expect(DIALOG).toContain('cardContractId');
    expect(DIALOG).toContain('contractId: cardContractId');
  });

  it('в превью видно марку, договор и накладную каждой строки', () => {
    expect(DIALOG).toContain('brandLabelById.get(item.effectiveBrandId)');
    expect(DIALOG).toContain('contractLabelById.get(item.effectiveContractId)');
    expect(DIALOG).toContain("item.effectiveWaybillNumber || '—'");
  });
});

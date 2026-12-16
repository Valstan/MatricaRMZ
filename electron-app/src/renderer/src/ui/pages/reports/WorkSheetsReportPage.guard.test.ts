import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CUSTOM_REPORT_SOURCE_PRESET_IDS, REPORT_PRESET_DEFINITIONS, REPORT_PRESET_THEMES } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { LIST_REPORT_PAGES } from './listReportPages.js';

// Отчёт «Этапы работ» переведён в уклад списка (B5 программы осень-2026). Особенность: его
// builder в main-процессе ЖИВ — он источник конструктора отчётов, — поэтому сторож держит обе
// стороны: каталог открывает список, конструктор по-прежнему получает строки от сервиса.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./WorkSheetsReportPage.tsx');
const DISPATCH = src('../../../../../main/services/reports/dispatch.ts');
const BUILDER = src('../../../../../main/services/reports/presets/workSheets.ts');

describe('отчёт-список «Этапы работ»', () => {
  it('пресет объявлен списком, приписан к теме и зарегистрирован страницей', () => {
    const preset = REPORT_PRESET_DEFINITIONS.find((p) => p.id === 'work_sheets');
    expect(preset?.presentation).toBe('list');
    expect(preset?.filters).toEqual([]);
    expect(preset?.columns).toEqual([]);
    expect(REPORT_PRESET_THEMES.work_sheets?.length).toBeGreaterThan(0);
    expect(LIST_REPORT_PAGES.work_sheets).toBeDefined();
  });

  it('конструктор отчётов по-прежнему берёт строки у сервиса: builder жив и несёт свои колонки', () => {
    expect(CUSTOM_REPORT_SOURCE_PRESET_IDS).toContain('work_sheets');
    expect(DISPATCH).toContain("case 'work_sheets':\n        return buildWorkSheetsReport(db, args.filters, ctx);");
    expect(BUILDER, 'колонки пресета пусты — базовые колонки источника живут в builder').toContain('const WORK_SHEETS_SOURCE_COLUMNS: ReportColumn[]');
    expect(BUILDER).not.toContain('preset.columns');
  });

  it('строки читаются тем же мостом, что и экран, за всё время, и подхватывают живые изменения', () => {
    expect(PAGE).toContain('window.matrica.workSheets.rows.list({ sinceMs: null })');
    expect(PAGE).toContain("useLiveDataRefresh(refreshRows, { domains: ['workSheets'] })");
    expect(PAGE, 'поля видов работ — по справочнику, объединением').toContain('unionWorkSheetColumns(res.rows)');
    // С 26.11.2026 (промт КАРМАНА #163) к ступеням добавлена ступень «Вид»: вид двигателя
    // берётся из каталога (второй счёт вида не заводим), ступень строит общий конструктор.
    expect(PAGE).toContain('workSheetFacets(fieldColumns, { kindOf: kindOfRow })');
    // Движковой ступени «проходил этап» здесь нет с 12.10.2026 (дубль «Вид работ»):
    // страница больше не тянет справочники этапов ради фильтров.
    expect(PAGE).not.toContain('const stageTemplates = useRepairStageTemplateRefs();');
  });

  it('страница — на общей обвязке списка: колонки, счётчик, «№», группировка с итогами, печать с заголовками', () => {
    expect(PAGE).toContain('<FacetFilter<WorkSheetRow>');
    expect(PAGE).toContain("useColumnLayout(\n    'report:workSheets:columns'");
    // Счётчик — в панели фильтров (владелец 10.12.2026), вместе с хвостом «двигателей: N».
    expect(PAGE).toContain('count={{');
    expect(PAGE).toContain('total: rows.length,');
    expect(PAGE).toContain('shown: sorted.length,');
    expect(PAGE, 'счётчик остался отдельной строкой под панелью').not.toContain('<ListCount');
    expect(PAGE).toContain('<RowNumberHeaderCell');
    expect(PAGE).toContain('flattenGrouped(sorted, levels)');
    expect(PAGE, 'заголовок группы без номера').toContain("it.kind === 'group' ? null : it.number");
    expect(PAGE, 'итог группы — в её заголовке').toContain('· {it.count}');
    expect(PAGE).toContain('data-report-group-by');
    expect(PAGE).toContain('rowGroupLabel={(r) => groupLabelByRow.get(r.id) || null}');
    expect(PAGE, 'щелчок по строке — карточка двигателя').toContain('onClick: () => props.onOpenEngine(it.row.engineId)');
    for (const g of ["case 'type':", "case 'contract':", "case 'workshop':", "case 'customer':", "case 'customer_type':", "case 'repeat':", "case 'repeatReason':"]) expect(PAGE).toContain(g);
  });

  it('видит рекламационные двигатели: метка-колонка и признак строки', () => {
    expect(PAGE).toContain("id: 'reclamation'");
    expect(PAGE).toContain("label: 'Рекламация'");
    expect(PAGE).toContain('r.engineIsReclamation');
  });

  // P8 (19.10.2026): статистика возвратов — без отдельного отчёта: колонка с номером
  // прохода, ступень «Причина возврата» и группировки «По возвратам» / «По причине».
  it('возвраты: колонка, причина и счётчик группировкой', () => {
    expect(PAGE).toContain("id: 'repeat'");
    expect(PAGE).toContain("label: 'Возврат'");
    expect(PAGE, 'причина не читается').toContain('r.repeatReason');
    expect(PAGE, 'нет группировки по возвратам').toContain("repeat: 'По возвратам'");
    expect(PAGE, 'нет группировки по причине').toContain("repeatReason: 'По причине возврата'");
    expect(PAGE, 'не возврат смешан с «Без причины»').toContain("label: 'Не возврат'");
  });
});

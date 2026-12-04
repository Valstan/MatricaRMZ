import {
  PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT,
  resolvePrintTypographySizes,
  type PrintTypography,
} from '@matricarmz/shared';

/**
 * Опции печати производственной программы — ОДНО место на всех потребителей.
 *
 * Кегли и поля листа нужны трём: подсчёту листов в списке программ, живому листу
 * на вкладке «Как на печати» и окну предпросмотра печати. Раньше они собирались
 * в трёх местах по разному (в окне печати — своим запасным размером роли), и
 * вкладка с листом могла разойтись с бумагой: на экране «листов: 1», на
 * принтере — два.
 *
 * Правило одно: базовый кегль строк программы — 10 pt (`PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT`),
 * шапка и подвал — из общей типографики печати. Ручные правки кегля в окне
 * предпросмотра ложатся ПОВЕРХ этих чисел (см. `ProductionProgramPrintPreview`),
 * поэтому «общий помощник» отвечает только за базу.
 */
export type ProductionProgramPrintBase = {
  /** Кегль шапки документа (роль `docHeader`). */
  headerFontSize: number;
  /** Кегль строк таблицы (роль `row`). */
  tableFontSize: number;
  /** Кегль подвалов с подписями (роль `footer`). */
  signatureFontSize: number;
  /** Поля листа, мм. */
  marginMm: number;
};

/**
 * Базовые опции печати программы по общей типографике печати.
 *
 * Единственное место, где решается, каким кеглем печатается программа: список
 * программ, живой лист и окно предпросмотра берут числа отсюда, поэтому
 * «листов: N» на экране всегда совпадает с числом листов на бумаге.
 */
export function productionProgramPrintBase(typography: PrintTypography): ProductionProgramPrintBase {
  const sizes = resolvePrintTypographySizes(typography, PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT);
  return {
    headerFontSize: sizes.roles.docHeader.fontSizePt,
    tableFontSize: sizes.roles.row.fontSizePt,
    signatureFontSize: sizes.roles.footer.fontSizePt,
    marginMm: sizes.marginMm,
  };
}

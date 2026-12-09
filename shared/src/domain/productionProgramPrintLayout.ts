/**
 * Раскладка печатной формы производственной программы — общий слой для домена и рендера.
 *
 * Зачем файл: две вещи должны знать ОДНО и то же.
 *
 *  1. **Ширины колонок.** Рендер печатного HTML (`productionProgramPrintHtml.ts`) рисует
 *     таблицу по ширинам в миллиметрах, и сумма этих ширин обязана равняться печатной
 *     полосе (271 мм при полях 12,7 мм) — иначе таблица уезжает на второй лист.
 *  2. **Высота строки.** Модель разбивки (`productionProgramPagination.ts`) считает,
 *     сколько строк влезает на лист. Если она считает по формуле «кегль + поля ячейки»,
 *     а в колонке «Примечание» текст ПЕРЕНОСИТСЯ (причина ошибки строки едет в печать —
 *     D-246, обрезать её нельзя), то реальная строка выше расчётной ⇒ лист переполняется
 *     ⇒ браузер добавляет страницу ⇒ «предпросмотр показывает два листа, а печать идёт
 *     на три». Модель и рендер обязаны считать перенос ОДИНАКОВО.
 *
 * Правило: **модель разбивки считает ВЕРХНЮЮ границу высоты.** Занижение = лишний
 * лист на бумаге (дефект). Завышение = пустое поле внизу листа (не дефект, лишь
 * недобор места). Поэтому коэффициент ширины знака взят с запасом, а не «впритык».
 *
 * Ширина знака — из живого замера в Chromium (canvas.measureText, Times New Roman 10 pt):
 * 94 знака → 149,9 мм, то есть ≈0,45 кегля на знак. Здесь взят 0,55 — с запасом на
 * широкие знаки («Ж», «Ш», «Щ», прописные) и на перенос по словам.
 */

/**
 * Ширины колонок печатной формы ПП, мм.
 *
 * Схема (заказ владельца 07.12.2026, 17:06) — СЕМЬ колонок:
 *
 * | № | Колонка | Ширина | Откуда взялась |
 * |---|---|---|---|
 * | 0 | № п/п (сквозной) | 16,0 | отдельная колонка: сквозной номер программы |
 * | 1 | № в договоре | 16,0 | отдельная колонка: номер внутри контракта |
 * | 2 | Марка и номер / наименование | 68,0 | было 84 — часть ушла на № п/п и «Дату этапа» |
 * | 3 | Состояние | 42,0 | было 46 |
 * | 4 | Этап | 52,0 | было 54, но из неё ушла дата |
 * | 5 | Дата этапа | 24,0 | новая: когда этап произведён в последний раз |
 * | 6 | Примечание | 53,0 | было 66 |
 *
 * Сумма — ровно **271 мм** (полоса A4 landscape при полях 12,7 мм). Это не
 * «примерно»: лишний миллиметр — таблица уезжает на второй лист.
 *
 * Про «№ п/п»: раньше сквозной номер и номер внутри контракта печатались
 * одной ячейкой через дробь («34 / 10»). Теперь это ДВЕ колонки — по одному
 * числу в каждой.
 */
import { PRINT_MM_PER_PX, PRINT_MM_PER_PT } from './printSheet.js';

export const PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM = [16.0, 16.0, 68.0, 42.0, 52.0, 24.0, 53.0] as const;

/**
 * Индексы колонок-номеров: сквозной номер программы и номер внутри контракта.
 *
 * Их ширина — единственная, которая зависит от ДАННЫХ: номер может быть любым,
 * а колонка была зашита на 16 мм. Отсюда и жалоба владельца: цифры номера не
 * влезали в ячейку и превращались в многоточие.
 */
export const PRODUCTION_PROGRAM_PRINT_NUMBER_COLUMN_INDEXES = [0, 1] as const;

/** Индекс колонки, из которой берётся место под ширину колонок-номеров. */
export const PRODUCTION_PROGRAM_PRINT_WIDTH_DONOR_COLUMN_INDEX = 2;

/**
 * Запас ширины колонки-номера, мм → доля.
 *
 * Колонка считается под СВОЮ полосу набора, но принтер может сузить лист
 * (другой формат бумаги, «вписать в печатную область», масштаб не 100 %).
 * Запас — на 15 %: столько теряет колонка, если полоса сжалась на шестую часть.
 */
export const PRODUCTION_PROGRAM_PRINT_NUMBER_WIDTH_SAFETY = 1.15;

/**
 * Ширина колонки-номера под САМЫЙ ДЛИННЫЙ номер, мм.
 *
 * Считается по той же формуле ширины знака, что и остальной текст
 * (`PRINT_TEXT_WIDTH_FACTOR`), плюс поля ячейки, рамка и запас на сжатие листа.
 */
export function productionProgramNumberColumnWidthMm(digits: number, fontSizePt: number): number {
  const chars = Math.max(1, Math.min(8, Math.floor(digits) || 1));
  const textMm = chars * PRINT_TEXT_WIDTH_FACTOR * fontSizePt * PRINT_MM_PER_PT;
  const cellMm = 2 * 4 * PRINT_MM_PER_PX + PRODUCTION_PROGRAM_PRINT_BORDER_PX * PRINT_MM_PER_PX;
  return textMm * PRODUCTION_PROGRAM_PRINT_NUMBER_WIDTH_SAFETY + cellMm;
}

/**
 * Ширины колонок ПП под КОНКРЕТНУЮ полосу набора и конкретные номера.
 *
 * Зачем это вместо константы `PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM`:
 *
 *  1. **Поля листа меняет оператор** (типографика печати: 5…25 мм). Полоса
 *     набора меняется — а ширины колонок были зашиты под 271 мм (поля 12,7 мм).
 *     При бо́льших полях колонки сжимаются, и «Примечание» (единственная с
 *     переносом) начинает занимать больше строк, чем считает модель разбивки,
 *     ⇒ предпросмотр и бумага расходятся по числу листов.
 *  2. **Номер бывает любым.** Колонка 16 мм — это константа, а кегль оператор
 *     меняет в окне печати (8…24 pt). При 14 pt цифра шире, и номер не влезал
 *     ⇒ `text-overflow: ellipsis` превращал цифры в многоточие.
 *
 * Правило: ширины колонок считаются ОДИН раз и из одного места — и рендер, и
 * модель разбивки берут их отсюда. Иначе расхождение вернётся на другой машине.
 *
 * Сумма ширин всегда равна полосе набора: лишнее место колонок-номеров берётся
 * из самой широкой ОДНОСТРОЧНОЙ колонки («Марка и номер») — на высоту строк
 * она не влияет, поэтому разбивка по листам не меняется.
 */
export function productionProgramPrintColumnWidthsMm(opts: {
  /** Полоса набора листа, мм (бумага минус поля). */
  stripWidthMm: number;
  /** Кегль строк таблицы, pt. */
  fontSizePt: number;
  /** Сколько знаков в самом длинном сквозном номере. */
  orderNoDigits: number;
  /** Сколько знаков в самом длинном номере внутри контракта. */
  inContractNoDigits: number;
}): number[] {
  const strip = opts.stripWidthMm > 0 ? opts.stripWidthMm : PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM;
  const scale = strip / PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM;
  const widths = PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM.map((w) => w * scale);

  // Колонки-номеров: столько, сколько нужно самому длинному номеру, но не меньше базовой.
  const numberWidths = [
    Math.max(widths[0]!, productionProgramNumberColumnWidthMm(opts.orderNoDigits, opts.fontSizePt)),
    Math.max(widths[1]!, productionProgramNumberColumnWidthMm(opts.inContractNoDigits, opts.fontSizePt)),
  ];
  const numberDelta = numberWidths[0]! + numberWidths[1]! - (widths[0]! + widths[1]!);
  widths[0] = numberWidths[0]!;
  widths[1] = numberWidths[1]!;

  // Место подросших номеров берём из широкой однострочной колонки.
  const donor = PRODUCTION_PROGRAM_PRINT_WIDTH_DONOR_COLUMN_INDEX;
  widths[donor] = Math.max(12, widths[donor]! - numberDelta);

  // Сумма должна равняться полосе набора — лишнее добираем самой узкой колонкой.
  const total = widths.reduce((sum, w) => sum + w, 0);
  const diff = strip - total;
  if (Math.abs(diff) > 0.001 && widths.length > 0) {
    let index = 0;
    for (let i = 1; i < widths.length; i += 1) if (widths[i]! < widths[index]!) index = i;
    widths[index] = Math.max(6, widths[index]! + diff);
  }
  return widths;
}

/**
 * Номер колонки «Примечание» — единственная, которой перенос РАЗРЕШЁН.
 *
 * Остальные шесть структурные: одна строка + многоточие (обрезать причину ошибки
 * строки нельзя — D-246 ⇒ перенос нужен именно здесь).
 */
export const PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX = 6;

/**
 * Ширина печатной полосы, мм.
 *
 * A4 альбомной ориентации (297 мм) минус поля 12,7 мм с двух сторон — полоса
 * 271,6 мм; таблица занимает 271 мм (сумма ширин колонок). Число одно и то же
 * для модели разбивки и рендера — иначе таблица уедет или расчёт ошибётся.
 */
export const PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM = 271;

/** Сколько подписей в ряд в блоке подписей (владелец 10.11.2026: вертикально, в два столбца). */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_COLUMNS = 2;

/** Поля ячейки таблицы ПП, px (из стилей печатной формы). */
export const PRODUCTION_PROGRAM_PRINT_CELL_PADDING_PX = 3;
/** Поля ячейки шапки колонок, px. */
export const PRODUCTION_PROGRAM_PRINT_COLUMN_HEADER_PADDING_PX = 4;
/** Толщина рамки таблицы, px. */
export const PRODUCTION_PROGRAM_PRINT_BORDER_PX = 1;

/**
 * Пиксель (CSS) в миллиметрах — 96 dpi.
 *
 * Константа живёт в общем слое геометрии листа (`printSheet.ts`): переводы мм ⇄ px
 * должны быть одни и те же у всех печатных форм, иначе ширины перестают совпадать.
 */
export { PRINT_MM_PER_PX, PRINT_MM_PER_PT } from './printSheet.js';

/**
 * Ширина знака в долях кегля — с запасом (см. шапку файла).
 *
 * 0,45 — средний замер; 0,55 — верхняя граница, при которой расчётная высота строки
 * не меньше настоящей.
 */
export const PRINT_TEXT_WIDTH_FACTOR = 0.55;

/** Ширина текста в миллиметрах (кегль в пунктах). */
export function productionProgramTextWidthMm(text: string, fontSizePt: number): number {
  const chars = [...String(text ?? '')].length;
  return (chars * PRINT_TEXT_WIDTH_FACTOR * fontSizePt * PRINT_MM_PER_PT);
}

/**
 * Сколько строк займёт текст в колонке заданной ширины.
 *
 * Перенос — по словам (как в браузере): слово не рвётся, лишнее место от строки
 * переносится на следующую. Одно длинное слово шире колонки — считаем, сколько строк
 * оно займёт само по себе.
 */
export function productionProgramWrappedLines(
  text: string,
  fontSizePt: number,
  usableWidthMm: number,
): number {
  const value = String(text ?? '').trim();
  if (!value) return 1;
  if (usableWidthMm <= 0) return 1;
  const words = value.split(/\s+/).filter(Boolean);
  let lines = 1;
  let current = 0;
  for (const word of words) {
    const wordMm = productionProgramTextWidthMm(word, fontSizePt);
    const spaceMm = productionProgramTextWidthMm(' ', fontSizePt);
    if (wordMm > usableWidthMm) {
      // Слово шире колонки: занимает столько строк, сколько нужно, плюс новая строка.
      lines += Math.ceil(wordMm / usableWidthMm);
      current = 0;
      continue;
    }
    const candidate = current === 0 ? wordMm : current + spaceMm + wordMm;
    if (candidate > usableWidthMm) {
      lines += 1;
      current = wordMm;
    } else {
      current = candidate;
    }
  }
  return Math.max(1, lines);
}

/**
 * Полезная ширина ячейки «Примечание» — колонка минус поля ячейки и рамка.
 *
 * Поля ячейки: `padding: 3px 4px` ⇒ по 4 px слева и справа; рамка 1 px.
 *
 * `widthsMm` — ширины колонок под КОНКРЕТНУЮ полосу набора (её считает
 * `productionProgramPrintColumnWidthsMm`). Без них берётся базовая ширина —
 * так ведут себя старые вызовы и тесты.
 */
export function productionProgramNoteCellUsableMm(widthsMm?: readonly number[]): number {
  const columnMm =
    widthsMm?.[PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX] ??
    PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM[PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX] ??
    66;
  return (
    columnMm -
    2 * 4 * PRINT_MM_PER_PX -
    PRODUCTION_PROGRAM_PRINT_BORDER_PX * PRINT_MM_PER_PX
  );
}

/**
 * Сколько знаков в самых длинных номерах программы.
 *
 * Нужно, чтобы колонка «№» была шириной под СВОЙ номер, а не под зашитые
 * 16 мм. Модель печати — структурный тип: домен не тянет сюда ничего лишнего.
 */
export function productionProgramPrintNumberDigits(model: {
  groups?: ReadonlyArray<{ rows?: ReadonlyArray<{ orderNo?: unknown; inContractNo?: unknown }> }>;
}): { orderNoDigits: number; inContractNoDigits: number } {
  let orderNo = 1;
  let inContractNo = 1;
  for (const group of model.groups ?? []) {
    for (const row of group.rows ?? []) {
      const a = String(row.orderNo ?? '').trim();
      const b = String(row.inContractNo ?? '').trim();
      if (a.length > orderNo) orderNo = a.length;
      if (b.length > inContractNo) inContractNo = b.length;
    }
  }
  return { orderNoDigits: orderNo, inContractNoDigits: inContractNo };
}

/**
 * Сколько строк займёт «Примечание» строки плана.
 *
 * Одна строка — обычное дело; перенос — когда примечание длинное (причина ошибки
 * строки едет в печать, обрезать нельзя ⇒ перенос разрешён).
 */
export function productionProgramNoteLines(
  note: string | null | undefined,
  fontSizePt: number,
  widthsMm?: readonly number[],
): number {
  const text = String(note ?? '').trim();
  if (!text) return 1;
  return productionProgramWrappedLines(text, fontSizePt, productionProgramNoteCellUsableMm(widthsMm));
}

/**
 * Полезная ширина ячейки подписи — половина полосы минус поля ячейки.
 *
 * Блок подписей: две подписи в ряд, каждая в своей половине.
 */
export function productionProgramSignatureCellUsableMm(): number {
  const halfMm = PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM / PRODUCTION_PROGRAM_PRINT_SIGNATURE_COLUMNS;
  return halfMm - 14 * PRINT_MM_PER_PX;
}

/**
 * Компоновка блока подписи (заказ владельца 07.12.2026, 17:06):
 *
 *   Должность сотрудника  ____________________  И.О. Фамилия
 *
 * То есть: сначала ДОЛЖНОСТЬ, потом черта (место для подписи), в конце
 * расшифровка. Раньше было наоборот (расшифровка + черта справа, должность
 * под ней) — владелец переставил.
 *
 * Три части стоят В ОДНОЙ строке (flex), поэтому её высота = высота текста;
 * черта — пустой блок с нижней рамкой, она высоты не добавляет.
 */

/** Отступы внутри строки подписи (px): между частями и справа от ячейки. */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_GAP_PX = 10;
/** Минимальная ширина черты подписи (мм) — место, куда вписывают подпись рукой. */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_MIN_MM = 30;
/** Нижний предел ширины черты (мм): если места мало, черта сжимается, но не исчезает. */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_FLOOR_MM = 12;
/** Нижний предел ширины части «должность» (мм). */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_CAPTION_MIN_MM = 20;

/** Отбивка между строками сетки подписей (px) — воздух между подписантами. */
export const PRODUCTION_PROGRAM_PRINT_SIGNATURE_ROW_GAP_PX = 18;

/**
 * Сколько строк займёт должность подписанта.
 *
 * Должность печатается ПЕРВОЙ частью строки подписи, а расшифровка — последней;
 * обе могут не поместиться в свою половину и переносятся.
 */
export function productionProgramSignatureCaptionLines(
  caption: string | null | undefined,
  fontSizePt: number,
): number {
  const text = String(caption ?? '').trim();
  if (!text) return 1;
  return productionProgramWrappedLines(text, fontSizePt, productionProgramSignatureCellUsableMm());
}

/**
 * Раскладка строки подписи: должность — черта — расшифровка.
 *
 * Ширины считаются ЗДЕСЬ, а не в рендере: и модель разбивки, и печатный HTML
 * берут одни и те же числа — иначе строка подписи в модели и на бумаге разойдутся
 * (ровно тот дефект, что чинился).
 */
export type ProductionProgramSignatureLayout = {
  /** Ширина части «должность», мм. */
  captionWidthMm: number;
  /** Ширина части «расшифровка», мм. */
  nameWidthMm: number;
  /** Ширина черты (места для подписи рукой), мм. */
  ruleWidthMm: number;
  /** Сколько строк займёт должность. */
  captionLines: number;
  /** Сколько строк займёт расшифровка (перенос запрещён — но считаем честно). */
  nameLines: number;
  /** Высота строки подписи целиком, мм. */
  heightMm: number;
};

/**
 * Раскладка строки подписи для конкретных должности и расшифровки.
 *
 * Строка: `должность | черта | расшифровка`.
 *
 * · расшифровка — без переноса (это «И.О. Фамилия»), поэтому её ширина = её
 *   собственная ширина текста;
 * · черта — фиксированной ширины (место под подпись рукой);
 * · должность — на остаток; если не влезает — переносится, и тогда строка выше.
 */
export function productionProgramSignatureLayout(
  caption: string | null | undefined,
  name: string | null | undefined,
  fontSizePt: number,
): ProductionProgramSignatureLayout {
  const cellMm = productionProgramSignatureCellUsableMm();
  const gapsMm = 2 * PRODUCTION_PROGRAM_PRINT_SIGNATURE_GAP_PX * PRINT_MM_PER_PX;
  const nameText = String(name ?? '').trim();
  const nameWidthMm = nameText ? productionProgramTextWidthMm(nameText, fontSizePt) : 0;
  // Место, которое делится между должностью и чертой.
  const availMm = Math.max(0, cellMm - gapsMm - nameWidthMm);
  // Черта — не меньше 30 мм (место под подпись), но если места мало — сжимается.
  const ruleWidthMm = Math.min(
    PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_MIN_MM,
    Math.max(
      PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_FLOOR_MM,
      availMm - PRODUCTION_PROGRAM_PRINT_SIGNATURE_CAPTION_MIN_MM,
    ),
  );
  const captionWidthMm = Math.max(0, availMm - ruleWidthMm);
  const captionText = String(caption ?? '').trim();
  const captionLines = captionText
    ? productionProgramWrappedLines(captionText, fontSizePt, captionWidthMm)
    : 1;
  // Расшифровка («И.О. Фамилия») переносом НЕ идёт: в рендере у неё
  // `white-space:nowrap`, а её блок шире текста (ширина текста посчитана с
  // запасом). Значит, строка всегда одна — считать перенос здесь нельзя, иначе
  // модель завысила бы высоту блока подписей на целую строку.
  const nameLines = 1;
  const lineHeightMm = Math.max(1, fontSizePt) * 1.2 * PRINT_MM_PER_PT;
  const heightMm =
    Math.max(captionLines, nameLines) * lineHeightMm +
    PRODUCTION_PROGRAM_PRINT_SIGNATURE_ROW_GAP_PX * PRINT_MM_PER_PX;
  return { captionWidthMm, nameWidthMm, ruleWidthMm, captionLines, nameLines, heightMm };
}

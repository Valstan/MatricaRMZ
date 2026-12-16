// Прогресс передачи файлов — общее правило для клиента.
//
// ЗАЧЕМ. Оператор не отличает «файл отправляется» от «всё зависло» от «оператор не
// дотащил файл до окна»: в чате отправка молчит, а скачивание выглядит как «щечкнул и
// ничего не происходит» (на самом деле файл качается). Одно и то же правило считается
// в main (где идёт передача) и в renderer (где рисуется полоса) — иначе половины разойдутся.
//
// ЧТО НЕ ТАК. Число байт знает только транспорт: у `fetch` прогресса загрузки нет
// вовсе, а скачивание отдаётся потоком (значит, процент честный). Поэтому у передачи
// есть ДВА состояния: определённое (bytesDone/bytesTotal известны) и неопределённое
// (объём неизвестен или счётчик недоступен) — второе показывается «крутилкой», а не
// выдуманными процентами. Имитация прогресса (таймер «+2%») вводит в заблуждение
// сильнее, чем честная неопределённость.

export type FileTransferDirection = 'upload' | 'download';

/**
 * Фаза передачи:
 * - `preparing` — читаем файл/считаем хэш, сети ещё нет;
 * - `transferring` — идёт передача байтов;
 * - `finalizing` — байты переданы, пишем файл на диск / досылаем сообщение;
 * - `done` — готово;
 * - `error` — оборвалось.
 */
export type FileTransferPhase = 'preparing' | 'transferring' | 'finalizing' | 'done' | 'error';

export type FileTransferProgress = {
  /** Идентификатор передачи. Кто инициировал (renderer) — тот и знает, к какой операции она относится. */
  id: string;
  /**
   * Вкладка, из которой передача пошла (идентификатор вкладки программы).
   *
   * ЗАЧЕМ. Полоса прогресса в углу мешала оператору: он работал в «Списке двигателей»,
   * а ему поверх экрана сыпались плашки загрузки, начатой в «Поиске по файлам»
   * (владелец 10.12.2026). Полоса должна жить в контексте вызвавшей вкладки, а не
   * поверх всего окна.
   *
   * `null` — привязки нет (передача началась не из окна программы): такую видно везде,
   * чтобы её не потерять.
   */
  scope?: string | null;
  direction: FileTransferDirection;
  phase: FileTransferPhase;
  /** Имя файла — оператор видит, ЧТО именно висит. */
  fileName: string;
  /** Человеческая подпись операции: «Отправка файла», «Скачивание файла». */
  label: string;
  /** Сколько байт всего (null — неизвестно). */
  bytesTotal: number | null;
  /** Сколько байт передано. */
  bytesDone: number;
  error: string | null;
  startedAt: number;
  updatedAt: number;
};

/** Процент передачи: null — процент неизвестен (показывать «крутилку», не выдумывать). */
export function fileTransferPercent(t: Pick<FileTransferProgress, 'bytesDone' | 'bytesTotal'>): number | null {
  const total = Number(t.bytesTotal ?? 0);
  const done = Number(t.bytesDone ?? 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  const pct = Math.floor((done / total) * 100);
  return Math.max(0, Math.min(100, pct));
}

/** Передача ещё идёт (полосу показываем, а не «готово»). */
export function isFileTransferActive(t: Pick<FileTransferProgress, 'phase'>): boolean {
  return t.phase === 'preparing' || t.phase === 'transferring' || t.phase === 'finalizing';
}

/** «12,4 МБ» — размер для оператора. */
export function formatFileSize(bytes: number | null | undefined): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} КБ`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} ГБ`;
}

/** Подпись фазы для оператора. */
export function fileTransferPhaseLabel(t: Pick<FileTransferProgress, 'phase' | 'direction'>): string {
  switch (t.phase) {
    case 'preparing':
      return t.direction === 'upload' ? 'Готовим файл…' : 'Готовим загрузку…';
    case 'transferring':
      return t.direction === 'upload' ? 'Отправляем…' : 'Скачиваем…';
    case 'finalizing':
      return t.direction === 'upload' ? 'Дописываем файл…' : 'Сохраняем на диск…';
    case 'done':
      return 'Готово';
    case 'error':
      return 'Ошибка';
    default:
      return '';
  }
}

/**
 * Раздел — дом РАЗВЁРНУТОГО окна прогресса передачи файлов.
 *
 * Владелец 15.12.2026: «окна прогресса должны появляться только во вкладке “Поиск
 * файлов”, но они появляются везде и в других вкладках, мешают работать». Дом
 * развёрнутого окна — один и постоянный, а не та вкладка, на которой оператор
 * оказался в момент старта передачи.
 */
export const FILE_TRANSFER_WINDOW_SECTION = 'file_search';

/**
 * Область передач фоновой автозакачки фотографий двигателей.
 *
 * Фоновая закачка начинается в главном процессе, а не по кнопке оператора: своей
 * вкладки у неё нет. Раньше она привязывалась к вкладке, активной в момент старта
 * (через `activeScope` в главном процессе), — и окно прогресса «гуляло» по программе
 * вслед за оператором: оператор уходил в другую вкладку, а плашки загрузки
 * появлялись там. Теперь у фоновой закачки постоянный дом: раздел «Поиск файлов».
 */
export const FILE_TRANSFER_SCOPE_FILE_SEARCH = 'section:file_search';

/**
 * Передачи, которые показывает развёрнутое окно прогресса в конкретной вкладке.
 *
 * Правило (владелец 15.12.2026, правило 10.12.2026 сохранено):
 * 1. развёрнутое окно живёт ТОЛЬКО в разделе «Поиск файлов» — в других вкладках его
 *    нет вовсе (и оно там не рендерится);
 * 2. в других вкладках окно показывает лишь те передачи, которые начаты в них самих;
 * 3. фоновая автозакачка фото и передачи без привязки видны в «Поиске по файлам» и
 *    больше нигде — иначе окно «появляется везде» (жалоба владельца).
 *
 * Прежнее правило («передача без привязки видна ВЕЗДЕ») — как раз и было причиной
 * жалобы: фоновая автозакачка не имела своей вкладки и потому светилась всюду.
 */
export function transfersForProgressWindow<T extends Pick<FileTransferProgress, 'scope'>>(
  transfers: readonly T[],
  opts: { tabScope?: string | null; section?: string | null },
): T[] {
  const tab = String(opts.tabScope ?? '').trim();
  const isHome = String(opts.section ?? '').trim() === FILE_TRANSFER_WINDOW_SECTION;
  return transfers.filter((t) => {
    const scope = t.scope == null ? null : String(t.scope).trim();
    // Фоновая автозакачка и передачи без привязки живут в разделе «Поиск файлов».
    if (!scope || scope === FILE_TRANSFER_SCOPE_FILE_SEARCH) return isHome;
    return scope === tab;
  });
}

/** Итог по всем передачам сразу — для узкой полосы внизу окна программы. */
export type FileTransferTotals = {
  /** Всего передач видно (включая только что завершённые). */
  total: number;
  /** Сейчас идут — их число оператор видит цифрой. */
  active: number;
  /** Передано байт по всем. */
  bytesDone: number;
  /** Всего байт (null — объём неизвестен). */
  bytesTotal: number | null;
  /** Общий процент (null — объём неизвестен: честная «крутилка», а не выдуманные нули). */
  percent: number | null;
};

/**
 * Общий прогресс по всем файлам и счётчик одновременных загрузок.
 *
 * ЧЕСТНОСТЬ ПРОЦЕНТА. Объём известен не у каждой передачи (маленький файл уходит в
 * base64-JSON, и байты никто не считает). Если хотя бы у одной передачи объём
 * неизвестен, общий процент НЕ выдумывается — показывается «крутилка». Враньё про
 * проценты хуже честного «не знаю».
 */
export function fileTransferTotals(transfers: readonly FileTransferProgress[]): FileTransferTotals {
  let active = 0;
  let bytesDone = 0;
  let bytesTotal = 0;
  let volumeKnown = true;
  for (const t of transfers) {
    if (isFileTransferActive(t)) active += 1;
    bytesDone += Math.max(0, Number(t.bytesDone) || 0);
    const total = Number(t.bytesTotal);
    if (!Number.isFinite(total) || total <= 0) {
      volumeKnown = false;
      continue;
    }
    bytesTotal += total;
  }
  const sum = volumeKnown && bytesTotal > 0 ? bytesTotal : null;
  return {
    total: transfers.length,
    active,
    bytesDone,
    bytesTotal: sum,
    percent: sum == null ? null : Math.max(0, Math.min(100, Math.floor((bytesDone / sum) * 100))),
  };
}

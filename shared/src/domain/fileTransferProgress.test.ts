import { describe, expect, it } from 'vitest';

import {
  FILE_TRANSFER_SCOPE_FILE_SEARCH,
  FILE_TRANSFER_WINDOW_SECTION,
  fileTransferPercent,
  fileTransferPhaseLabel,
  fileTransferTotals,
  formatFileSize,
  isFileTransferActive,
  transfersForProgressWindow,
} from './fileTransferProgress.js';

describe('прогресс передачи файла', () => {
  it('процент считается только когда объём известен', () => {
    expect(fileTransferPercent({ bytesDone: 50, bytesTotal: 200 })).toBe(25);
    expect(fileTransferPercent({ bytesDone: 200, bytesTotal: 200 })).toBe(100);
    // объём неизвестен → процент НЕ выдумываем (показываем «крутилку»)
    expect(fileTransferPercent({ bytesDone: 50, bytesTotal: null })).toBeNull();
    expect(fileTransferPercent({ bytesDone: 0, bytesTotal: 0 })).toBeNull();
  });

  it('процент не вылезает за 100 и не уходит в минус', () => {
    expect(fileTransferPercent({ bytesDone: 999, bytesTotal: 200 })).toBe(100);
    expect(fileTransferPercent({ bytesDone: -5, bytesTotal: 200 })).toBe(0);
  });

  it('идёт передача — показываем полосу, закончилась — не показываем', () => {
    expect(isFileTransferActive({ phase: 'preparing' })).toBe(true);
    expect(isFileTransferActive({ phase: 'transferring' })).toBe(true);
    expect(isFileTransferActive({ phase: 'finalizing' })).toBe(true);
    expect(isFileTransferActive({ phase: 'done' })).toBe(false);
    expect(isFileTransferActive({ phase: 'error' })).toBe(false);
  });

  it('размер файла — по-человечески', () => {
    expect(formatFileSize(512)).toBe('512 Б');
    expect(formatFileSize(2048)).toBe('2,0 КБ');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5,0 МБ');
    expect(formatFileSize(null)).toBe('—');
  });

  it('подпись фазы различает отправку и скачивание', () => {
    expect(fileTransferPhaseLabel({ phase: 'transferring', direction: 'upload' })).toBe('Отправляем…');
    expect(fileTransferPhaseLabel({ phase: 'transferring', direction: 'download' })).toBe('Скачиваем…');
    expect(fileTransferPhaseLabel({ phase: 'done', direction: 'upload' })).toBe('Готово');
  });

  // Владелец 15.12.2026: «окна прогресса должны появляться только во вкладке “Поиск
  // файлов”, но они появляются везде и в других вкладках, мешают работать».
  // Четыре правила, которые легко сломать правкой панели:
  // 1. развёрнутое окно — только в разделе «Поиск файлов»;
  // 2. фоновая автозакачка фото видна в «Поиске по файлам» и НИГДЕ больше;
  // 3. в других вкладках — только то, что начато в них самих (правило 10.12.2026);
  // 4. передача без привязки — тоже только в «Поиске по файлам» (прежде «везде»).
  const LIST = [
    { id: 'search', scope: 'tab-file-search' },
    { id: 'auto', scope: FILE_TRANSFER_SCOPE_FILE_SEARCH },
    { id: 'engines', scope: 'tab-engines' },
    { id: 'loose', scope: null },
  ];

  it('развёрнутое окно живёт только в разделе «Поиск файлов»', () => {
    expect(FILE_TRANSFER_WINDOW_SECTION).toBe('file_search');
    const inSearch = transfersForProgressWindow(LIST, {
      tabScope: 'tab-file-search',
      section: FILE_TRANSFER_WINDOW_SECTION,
    }).map((t) => t.id);
    // Своя передача + фоновая автозакачка + без привязки.
    expect(inSearch).toEqual(['search', 'auto', 'loose']);
  });

  it('фоновая автозакачка не светится в других вкладках', () => {
    const inEngines = transfersForProgressWindow(LIST, {
      tabScope: 'tab-engines',
      section: 'engines',
    }).map((t) => t.id);
    // Только своя передача: ни автозакачки, ни «без привязки», ни чужих.
    expect(inEngines).toEqual(['engines']);
    expect(inEngines).not.toContain('auto');
  });

  it('в чужой вкладке чужая передача тоже не видна', () => {
    const inChat = transfersForProgressWindow(LIST, { tabScope: 'tab-chat', section: 'chat' });
    expect(inChat).toEqual([]);
  });

  // Узкая полоса внизу окна: общий прогресс по всем файлам и цифра «сколько качается
  // сейчас». Процент честный — при неизвестном объёме его нет вовсе.
  const T = (patch: Partial<Parameters<typeof fileTransferTotals>[0][number]>) =>
    ({
      id: 'x',
      direction: 'upload',
      phase: 'transferring',
      fileName: 'f',
      label: 'l',
      bytesTotal: null,
      bytesDone: 0,
      error: null,
      startedAt: 0,
      updatedAt: 0,
      ...patch,
    }) as Parameters<typeof fileTransferTotals>[0][number];

  it('счётчик считает, сколько файлов качается одновременно', () => {
    const totals = fileTransferTotals([
      T({ id: '1', phase: 'transferring' }),
      T({ id: '2', phase: 'preparing' }),
      T({ id: '3', phase: 'done' }),
    ]);
    expect(totals.active).toBe(2);
    expect(totals.total).toBe(3);
  });

  it('общий процент по всем файлам считается по сумме байт', () => {
    const totals = fileTransferTotals([
      T({ id: '1', bytesDone: 50, bytesTotal: 100 }),
      T({ id: '2', bytesDone: 50, bytesTotal: 100 }),
    ]);
    expect(totals.percent).toBe(50);
    expect(totals.bytesDone).toBe(100);
    expect(totals.bytesTotal).toBe(200);
  });

  it('общий процент не выдумывается, если объём хотя бы одного файла неизвестен', () => {
    const totals = fileTransferTotals([
      T({ id: '1', bytesDone: 50, bytesTotal: 100 }),
      T({ id: '2', bytesDone: 10, bytesTotal: null }),
    ]);
    expect(totals.percent).toBeNull();
    expect(totals.bytesTotal).toBeNull();
    // Число одновременных загрузок при этом известно точно.
    expect(totals.active).toBe(2);
  });

  it('пустой список — ноль и никакого процента', () => {
    const totals = fileTransferTotals([]);
    expect(totals.total).toBe(0);
    expect(totals.active).toBe(0);
    expect(totals.percent).toBeNull();
  });
});

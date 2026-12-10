import { describe, expect, it } from 'vitest';

import {
  fileTransferPercent,
  fileTransferPhaseLabel,
  formatFileSize,
  isFileTransferActive,
  transfersForScope,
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

  // Владелец 10.12.2026: полоса загрузки видна в той вкладке, из которой её вызвали,
  // и НЕ мешает в других («Список двигателей»). Три правила:
  // 1. передача своей вкладки — видна;
  // 2. передача чужой вкладки — не видна;
  // 3. передача без привязки — видна везде (иначе её потеряли бы).
  it('полоса видна только в своей вкладке', () => {
    const list = [
      { id: '1', scope: 'file_search' },
      { id: '2', scope: 'engines' },
      { id: '3', scope: null },
    ];
    expect(transfersForScope(list, 'file_search').map((t) => t.id)).toEqual(['1', '3']);
    expect(transfersForScope(list, 'engines').map((t) => t.id)).toEqual(['2', '3']);
    // Вкладки без полосы (вне вкладки — например, веб) — видно всё.
    expect(transfersForScope(list, null).map((t) => t.id)).toEqual(['1', '2', '3']);
  });
});

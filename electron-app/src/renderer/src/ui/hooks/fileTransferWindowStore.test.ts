// Режим окна прогресса передачи файлов: развёрнутое окно ⇄ свёрнутая полоса.
//
// Окно и полоса живут в разных местах дерева (вкладка «Поиск по файлам» и низ окна
// программы), поэтому режим должен быть общим — иначе кнопка «Свернуть» в окне и
// кнопка «Развернуть» на полосе не видели бы друг друга.
import { describe, expect, it } from 'vitest';

import {
  collapseFileTransferWindow,
  expandFileTransferWindow,
  getFileTransferWindowMode,
  setFileTransferWindowMode,
  subscribeFileTransferWindowMode,
} from './fileTransferWindowStore.js';

describe('режим окна прогресса передачи файлов', () => {
  it('изначально окно развёрнуто', () => {
    expect(getFileTransferWindowMode()).toBe('expanded');
  });

  it('кнопка «Свернуть» уводит окно в полосу, кнопка «Развернуть» возвращает окно', () => {
    collapseFileTransferWindow();
    expect(getFileTransferWindowMode()).toBe('collapsed');
    expandFileTransferWindow();
    expect(getFileTransferWindowMode()).toBe('expanded');
  });

  it('подписчики узнают о смене режима — окно и полоса перерисовываются вместе', () => {
    const seen: string[] = [];
    const off = subscribeFileTransferWindowMode(() => seen.push(getFileTransferWindowMode()));
    collapseFileTransferWindow();
    expandFileTransferWindow();
    off();
    // Повторная установка того же режима — не событие: перерисовки не нужно.
    setFileTransferWindowMode('expanded');
    expect(seen).toEqual(['collapsed', 'expanded']);
  });

  it('отписка работает: после неё смены режима не приходят', () => {
    const seen: string[] = [];
    const off = subscribeFileTransferWindowMode(() => seen.push(getFileTransferWindowMode()));
    off();
    collapseFileTransferWindow();
    expect(seen).toEqual([]);
    setFileTransferWindowMode('expanded');
  });
});

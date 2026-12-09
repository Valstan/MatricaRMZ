// Гейт окна печати веба: печать отчёта в браузере — диалог печати браузера.
//
// ЧТО ПРОВЕРЯЕМ. На десктопе печать отчётов устроена так: скрытое окно
// Electron, в него кладут HTML и вызывают `webContents.print()`
// (`electron-app/src/main/services/reportService.ts:104`). В браузере такого
// окна нет — но есть диалог печати браузера (решение владельца 03.12.2026).
// Значит, шим обязан уметь напечатать HTML через браузер, а там, где печати
// нет вовсе (PDF без диалога, печать картинок), — отказать С ПРИЧИНОЙ, а не
// упасть с «TypeError».
//
// Молчаливый отказ здесь опаснее обычного: оператор увидит «ошибка печати» и
// решит, что сломался принтер.

import { describe, expect, it, vi } from 'vitest';

import { BrowserWindow } from './electron.js';

const HTML = '<!doctype html><html><body><h1>Отчёт</h1></body></html>';

function dataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Подменить `window.open` — им шим открывает вкладку печати.
 *
 * В node-окружении `open` нет вовсе, поэтому не `spyOn` (он требует, чтобы
 * свойство существовало), а подмена с возвратом прежнего значения.
 */
function stubOpen(result: unknown): () => void {
  const holder = globalThis as { open?: unknown };
  const previous = holder.open;
  holder.open = () => result;
  return () => {
    if (previous === undefined) delete holder.open;
    else holder.open = previous;
  };
}

/** Окно браузера-заглушка: пишем HTML и «печатаем». */
function fakeTab() {
  const calls = { open: 0, write: 0, close: 0, focus: 0, print: 0, html: '' };
  const doc = {
    open: () => {
      calls.open += 1;
    },
    write: (html: string) => {
      calls.write += 1;
      calls.html = html;
    },
    close: () => {
      calls.close += 1;
    },
  };
  const win = {
    document: doc,
    focus: () => {
      calls.focus += 1;
    },
    print: () => {
      calls.print += 1;
    },
  };
  return { win, calls };
}

describe('окно печати в вебе', () => {
  it('окно создаётся — new BrowserWindow, а не только getAllWindows', () => {
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    expect(typeof win.loadURL).toBe('function');
    expect(typeof win.webContents.print).toBe('function');
    expect(win.isDestroyed()).toBe(false);
  });

  it('печать HTML уходит в диалог печати браузера', async () => {
    const { win: tab, calls } = fakeTab();
    const restore = stubOpen(tab);
    try {
      const win = new BrowserWindow({ show: false });
      await win.loadURL(dataUrl(HTML));
      const cb = vi.fn();
      win.webContents.print({ printBackground: true }, cb);
      expect(calls.print, 'диалог печати браузера не вызван').toBe(1);
      expect(calls.html).toContain('Отчёт');
      expect(cb).toHaveBeenCalledWith(true, undefined);
    } finally {
      restore();
    }
  });

  it('если браузер не открыл окно — отказ назван, а не молчание', async () => {
    const restore = stubOpen(null);
    try {
      const win = new BrowserWindow({ show: false });
      await win.loadURL(dataUrl(HTML));
      const cb = vi.fn();
      win.webContents.print({}, cb);
      expect(cb).toHaveBeenCalled();
      const [, reason] = cb.mock.calls[0] as [boolean, string | undefined];
      expect(reason).toContain('окно печати');
    } finally {
      restore();
    }
  });

  it('PDF без диалога в браузере недоступен — и сказано почему', async () => {
    const win = new BrowserWindow({ show: false });
    await expect(win.webContents.printToPDF({})).rejects.toThrow(/PDF без диалога/);
  });

  it('печать картинок (файл с диска) в браузере недоступна — и сказано почему', async () => {
    const win = new BrowserWindow({ show: false });
    await expect(win.loadFile('C:\\photos\\a.jpg')).rejects.toThrow(/нет файловой системы/);
  });

  it('список принтеров в браузере недоступен — и сказано почему', async () => {
    const win = new BrowserWindow({ show: false });
    await expect(win.webContents.getPrintersAsync()).rejects.toThrow(/принтеров/);
  });

  it('окно печати принимает только HTML-отчёт (data:-адрес)', async () => {
    const win = new BrowserWindow({ show: false });
    await expect(win.loadURL('https://example.com/report')).rejects.toThrow(/HTML-отчёт/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Раскладки переставляемых рядов: user-scope ключа (общая рабочая станция),
// LWW-гидрация серверных копий, пустой ключ — не пишем вовсе.

const store = new Map<string, string>();
const listeners: Array<(ev: Event) => void> = [];

vi.stubGlobal('window', {
  localStorage: {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  dispatchEvent: (ev: Event) => {
    for (const l of listeners) l(ev);
    return true;
  },
  addEventListener: (_t: string, l: (ev: Event) => void) => listeners.push(l),
  removeEventListener: () => {},
  CustomEvent: class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  },
});
vi.stubGlobal('CustomEvent', (window as unknown as { CustomEvent: unknown }).CustomEvent);

const {
  clearPanelLayout,
  hydratePanelLayouts,
  readAllPanelLayouts,
  readPanelLayout,
  setPanelLayoutUser,
  writePanelLayout,
} = await import('./panelLayoutStore.js');

const U1 = 'user-1';
const U2 = 'user-2';

beforeEach(() => {
  store.clear();
  listeners.length = 0;
  setPanelLayoutUser(U1);
});

describe('panelLayoutStore', () => {
  it('ключ привязан к пользователю — раскладка одного оператора не видна другому', () => {
    writePanelLayout('toolbar:list:engines', { order: ['a', 'b'], hidden: ['b'] });
    setPanelLayoutUser(U2);
    expect(readPanelLayout('toolbar:list:engines')).toBeNull();
    setPanelLayoutUser(U1);
    expect(readPanelLayout('toolbar:list:engines')?.order).toEqual(['a', 'b']);
  });

  it('запись хранит порядок, состав и штамп', () => {
    writePanelLayout('facetchips:list:engines', { order: ['x'], hidden: ['y'] }, { updatedAt: 123 });
    expect(readPanelLayout('facetchips:list:engines')).toEqual({ order: ['x'], hidden: ['y'], updatedAt: 123 });
  });

  it('пустой ключ раскладки не пишется вовсе', () => {
    writePanelLayout('', { order: ['a'], hidden: [] });
    clearPanelLayout('');
    expect(store.size).toBe(0);
  });

  it('сброс убирает запись оператора', () => {
    writePanelLayout('toolbar:list:engines', { order: ['a'], hidden: [] });
    clearPanelLayout('toolbar:list:engines');
    expect(readPanelLayout('toolbar:list:engines')).toBeNull();
  });

  it('все раскладки оператора идут в профиль', () => {
    writePanelLayout('toolbar:list:engines', { order: ['a'], hidden: [] });
    writePanelLayout('facetchips:list:engines', { order: ['b'], hidden: [] });
    expect(Object.keys(readAllPanelLayouts()).sort()).toEqual(['facetchips:list:engines', 'toolbar:list:engines']);
  });

  it('серверная копия применяется, только если она свежее местной', () => {
    writePanelLayout('toolbar:list:engines', { order: ['local'], hidden: [] }, { updatedAt: 2000 });
    expect(hydratePanelLayouts({ 'toolbar:list:engines': { order: ['server'], hidden: [], updatedAt: 1000 } })).toBe(0);
    expect(readPanelLayout('toolbar:list:engines')?.order).toEqual(['local']);
    expect(hydratePanelLayouts({ 'toolbar:list:engines': { order: ['server'], hidden: [], updatedAt: 3000 } })).toBe(1);
    expect(readPanelLayout('toolbar:list:engines')?.order).toEqual(['server']);
  });

  it('гидрация битой записи не ломает ряд', () => {
    expect(hydratePanelLayouts(null)).toBe(0);
    expect(hydratePanelLayouts({ 'toolbar:list:bad': 'не объект' as never })).toBe(0);
    expect(readPanelLayout('toolbar:list:bad')).toBeNull();
  });
});

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * «Поиск по файлам»: renderer не должен уметь попросить программу прочитать ЛЮБОЙ файл.
 *
 * Канал принимал путь от renderer и читал файл главным процессом — скомпрометированный
 * renderer (XSS или подмена бандла) тянул содержимое чужих файлов вплоть до ключей SSH.
 * Теперь программа читает только те пути, которые она сама выдала: выбрал оператор через
 * диалог MAIN, положил в свой машинно-локальный список или нашла в поиске.
 * (аудит 2026-11-29, F-D02)
 */

const handlers = new Map<unknown, (...args: any[]) => unknown>();

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  app: { getPath: () => tmpdir() },
  clipboard: {},
  dialog: {},
  ipcMain: {
    handle: (name: string, fn: (...args: any[]) => unknown) => {
      handlers.set(name, fn);
    },
  },
  shell: {},
}));

let storedSources = '{}';
let storedFolders = '{}';

vi.mock('../../services/settingsStore.js', () => ({
  SettingsKey: {
    FileSearchSources: 'file_search_sources',
    FileSearchFolders: 'file_search_folders',
    EnginePhotoCollectIdleMinutes: 'engine_photo_collect_idle_minutes',
    EngineDataImportIntervalMinutes: 'engine_data_import_interval_minutes',
  },
  settingsGetString: vi.fn(async (db: unknown, key: string) =>
    key === 'file_search_sources' ? storedSources : storedFolders,
  ),
  settingsGetNumber: vi.fn(async () => Number.NaN),
  settingsSetString: vi.fn(async () => {}),
}));

const { registerFileSearchIpc } = await import('./fileSearch.js');
const { rememberPickedSearchPath } = await import('../fileSearchPathRegistry.js');

const ctx = {
  currentActor: async () => 'operator1',
  sysDb: {},
  dataDb: () => ({}),
} as any;

async function tempFile(name: string, content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'file-search-guard-'));
  const path = join(dir, name);
  await writeFile(path, content, 'utf8');
  return path;
}

beforeEach(() => {
  handlers.clear();
  storedSources = '{}';
  storedFolders = '{}';
  registerFileSearchIpc(ctx);
});

describe('поиск по файлам: путь должен быть выдан программой', () => {
  it('чужой путь не читается — отказ', async () => {
    const handler = handlers.get('fileSearch:context') as (e: unknown, args: unknown) => Promise<any>;
    const res = await handler({}, { source: { path: 'C:\\Users\\operator1\\.ssh\\id_rsa', kind: 'text' } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('не выдан программой');
  });

  it('сохранённый источник читается — это штатная работа модуля', async () => {
    const path = await tempFile('заметка.txt', 'первая строка\nвторая строка\nтретья строка');
    storedSources = JSON.stringify({
      operator1: [{ id: 's1', path, name: 'заметка.txt', kind: 'text', addedAt: 1 }],
    });
    const handler = handlers.get('fileSearch:context') as (e: unknown, args: unknown) => Promise<any>;
    const res = await handler({}, { source: { id: 's1', path, kind: 'text' }, paragraphIndex: 0, count: 2 });
    expect(res.ok).toBe(true);
    expect(res.paragraphs.length).toBeGreaterThan(0);
  });

  it('путь, выбранный оператором через диалог MAIN, принимается сразу', async () => {
    const path = await tempFile('выбран.txt', 'строка выбранного файла');
    rememberPickedSearchPath(path);
    const handler = handlers.get('fileSearch:context') as (e: unknown, args: unknown) => Promise<any>;
    const res = await handler({}, { source: { path, kind: 'text' }, paragraphIndex: 0, count: 5 });
    expect(res.ok).toBe(true);
  });

  it('в список источников нельзя подсунуть чужой путь', async () => {
    const handler = handlers.get('fileSearch:sources:set') as (e: unknown, args: unknown) => Promise<any>;
    const res = await handler(
      {},
      { sources: [{ id: 'x', path: 'C:\\Windows\\System32\\config\\SAM', name: 'SAM', kind: 'text' }] },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('не выдан программой');
  });

  it('в список папок нельзя подсунуть чужой путь', async () => {
    const handler = handlers.get('fileSearch:folders:set') as (e: unknown, args: unknown) => Promise<any>;
    const res = await handler(
      {},
      { folders: [{ id: 'f1', path: 'C:\\Users\\operator1\\Documents', name: 'Документы' }] },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('не выдана программой');
  });
});

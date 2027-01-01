// СТОРОЖ: автодобор фото двигателей (промт КАРМАНА #279).
//
// Четыре правила, которые легко сломать правкой и которые потом стоят оператору
// дорого:
//   1. сбор идёт ПО КАРТЕ ИНДЕКСА, а не обходом диска: своего обхода с нуля у
//      модуля не появилось;
//   2. сбор ТИХИЙ: ни окон, ни диалогов — оператора он не дёргает;
//   3. запись в карточку идёт дверью карточки (`saveEngineCardGated` — тем же
//      путём, что и кнопка «Прикрепить»), а не сырой записью в базу;
//   4. renderer отчёта не читает диск и ничего не пишет.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const { readdirCalls } = vi.hoisted(() => ({ readdirCalls: [] as string[] }));

// Считаем чтения папок: «обход диска» — это и есть их чтение.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    default: actual,
    readdir: (path: string, options?: unknown) => {
      readdirCalls.push(String(path));
      return (actual.readdir as (p: string, o?: unknown) => Promise<unknown>)(path, options);
    },
  };
});

import type { FileRef, FileSearchFolderIndex, FileSearchFolderSource } from '@matricarmz/shared';

import { collectEnginePhotos, type EnginePhotoCollectPorts } from './enginePhotoCollectService.js';

const REPO = resolve(__dirname, '../../../..');

function src(rel: string): string {
  return readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
}

const SERVICE = src('electron-app/src/main/services/enginePhotoCollectService.ts');
const IPC = src('electron-app/src/main/ipc/register/fileSearch.ts');
const PANEL = src('electron-app/src/renderer/src/ui/components/EnginePhotoCollectPanel.tsx');

/** Порты-заглушки: сбор ничего не грузит и не пишет. */
const PORTS: EnginePhotoCollectPorts = {
  suggestEngines: async () => ({ suggestions: [] }),
  uploadFile: async () => ({ ok: false as const, error: 'тест' }),
  readAttachments: async () => [] as FileRef[],
  writeAttachments: async () => {},
  askAi: async () => null,
};

function source(path: string): FileSearchFolderSource {
  return { id: 'src', path, name: 'photos', addedAt: 0 };
}

describe('автодобор: сбор идёт по карте индекса, а не обходом диска', () => {
  it('во время сбора папки на диске не читаются', async () => {
    readdirCalls.length = 0;
    const index = {
      sourceId: 'src',
      rootPath: 'Z:\\photos',
      builtAt: Date.now(),
      rootModifiedAt: Date.now(),
      folderCount: 1,
      fileCount: 0,
      entries: [],
      unreadable: [],
      notes: [],
    } as unknown as FileSearchFolderIndex;

    await collectEnginePhotos({
      ports: PORTS,
      folders: [source('Z:\\photos')],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(readdirCalls.filter((path) => path.includes('Z:\\photos'))).toEqual([]);
  });

  it('сервис не обходит диск сам: чтений папок в нём нет', () => {
    // `readdir` в сервисе есть только для истории отчётов (каталог рядом с
    // программой) — и он зовётся как `readdir(storageDir)`, а не как обход
    // дерева оператора. Проверяем, что в сервисе нет чтения содержимого папок
    // оператора: карту индекса он только запрашивает.
    expect(SERVICE).toContain('options.index.load(source)');
    expect(SERVICE).not.toMatch(/readdir\([^)]*source\.path/);
    expect(SERVICE).not.toMatch(/readdir\([^)]*folderPath/);
  });
});

describe('автодобор: сбор тихий', () => {
  it('ни окон, ни диалогов: оператора сбор не дёргает', () => {
    expect(SERVICE).not.toMatch(/BrowserWindow|showOpenDialog|showSaveDialog|dialog\./);
  });

  it('о ходе сбора есть запись в журнал', () => {
    expect(SERVICE).toContain('engine-photo-collect:');
    expect(IPC).toContain("appendMainLogLine(app, `engine-photo-collect:");
  });
});

describe('автодобор: запись в карточку идёт существующей дверью', () => {
  it('вложения пишутся тем же сервисом, что и кнопка «Прикрепить»', () => {
    expect(IPC).toContain('saveEngineCardGated(');
    expect(IPC).toContain('{ attachments: files }');
    expect(IPC).not.toContain("setEngineAttribute(db, engineId, 'attachments'");
  });

  it('сервис не пишет в базу напрямую', () => {
    expect(SERVICE).not.toMatch(/attributeValues|db\.insert|db\.update/);
  });
});

describe('автодобор: renderer только показывает отчёт', () => {
  it('экран отчёта не читает диск и ничего не пишет', () => {
    expect(PANEL).not.toMatch(/node:fs|readFileSync|writeFileSync|readdir|createWriteStream/);
  });

  it('экран отчёта зовёт только каналы сбора', () => {
    expect(PANEL).toContain('fileSearch.photoCollect.report');
    expect(PANEL).toContain('fileSearch.photoCollect.run');
  });
});

// Автосбор фотографий двигателей (промт КАРМАНА #279).
//
// Проверяем то, на чём держится приёмка:
//   1. фотографии из папки двигателя сами попадают в карточку;
//   2. на исходных папках ничего не меняется (файл на месте, байт в байт);
//   3. два прохода подряд — ноль дублей;
//   4. спорное НЕ угадывается: номер подходит нескольким → спрашиваем нейросеть
//      и в карточку не кладём;
//   5. не-фото и «в папке несколько двигателей» — разбор, а не догадка;
//   6. без карты индекса сбор не лезет на диск, а просит карту построить.
//
// Дерево папок — настоящее (временный каталог), карта — настоящая
// (`buildFolderIndex`): формат индекса должен совпадать с тем, что читает сбор.

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { enginePhotoNumberTokens } from '@matricarmz/shared';

import type {
  EnginePhotoAiRequest,
  EnginePhotoCollectAdvice,
  FileRef,
  FileSearchFolderIndex,
  FileSearchFolderSource,
} from '@matricarmz/shared';

import { buildFolderIndex } from './folderIndexBuilder.js';
import { collectEnginePhotos, type EnginePhotoCollectPorts } from './enginePhotoCollectService.js';

let dir = '';
let tmpRoot = '';

beforeEach(() => {
  // Корень источника — папка БЕЗ цифр в имени, и это не украшение: имя с цифровой
  // серией из четырёх цифр делает корень «папкой двигателя» (`enginePhotoNumberTokens`
  // считает серию от 4 цифр), и первая же причина пропуска становится
  // «multiple_engines» вместо «not_engine_photo». Случайный суффикс `mkdtemp`
  // (6 символов) даёт четыре цифры подряд примерно в одном прогоне из пятисот —
  // тест краснел в CI случайно и без всякой связи с правкой (инцидент 02.12.2026,
  // PR #2280). Имя корня задаём сами, поэтому оно одинаково всегда.
  tmpRoot = mkdtempSync(join(tmpdir(), 'matrica-photo-collect-'));
  dir = join(tmpRoot, 'photos');
  mkdirSync(dir);
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

/** Папка двигателя с фотографиями — как у клиента в сетевой папке. */
function makeEngineFolder(name: string, files: string[] = ['1.jpg', '2.jpg']): void {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  for (const file of files) writeFileSync(join(folder, file), `содержимое ${file}`, 'utf8');
}

type FakePorts = {
  ports: EnginePhotoCollectPorts;
  uploads: { path: string; fileName: string; scope: { ownerType: string; ownerId: string } }[];
  writes: { engineId: string; files: FileRef[] }[];
  cards: Map<string, FileRef[]>;
  aiCalls: EnginePhotoAiRequest[];
};

/** Порты-заглушки: считают загрузки, записи в карточки и вопросы нейросети. */
function makePorts(opts?: {
  suggestions?: Record<string, { id: string; engineNumber: string }[]>;
  advice?: EnginePhotoCollectAdvice | null;
}): FakePorts {
  const uploads: FakePorts['uploads'] = [];
  const writes: FakePorts['writes'] = [];
  const cards = new Map<string, FileRef[]>();
  const aiCalls: EnginePhotoAiRequest[] = [];
  const ports: EnginePhotoCollectPorts = {
    suggestEngines: async (q: string) => ({ suggestions: opts?.suggestions?.[q] ?? [] }),
    uploadFile: async (args) => {
      uploads.push({ path: args.path, fileName: args.fileName, scope: args.scope });
      const file: FileRef = {
        id: `file-${uploads.length}`,
        name: args.fileName,
        sha256: `sha-${uploads.length}`,
        // Размер — настоящий: так же, как отдаёт сервер после загрузки.
        size: statSync(args.path).size,
        mime: 'image/jpeg',
        createdAt: 0,
      };
      return { ok: true, file };
    },
    readAttachments: async (engineId: string) => cards.get(engineId) ?? [],
    writeAttachments: async (engineId: string, files: FileRef[]) => {
      writes.push({ engineId, files });
      cards.set(engineId, files);
    },
    askAi: async (request: EnginePhotoAiRequest) => {
      aiCalls.push(request);
      return opts?.advice ?? null;
    },
  };
  return { ports, uploads, writes, cards, aiCalls };
}

/** Карта дерева папки — настоящая, тем же сборщиком, что и у поиска. */
async function buildIndex(sourceId: string): Promise<FileSearchFolderIndex> {
  return await buildFolderIndex({
    sourceId,
    rootPath: dir,
    maxDepth: 3,
    maxFolders: 5000,
    maxFiles: 20000,
    rateLimitMs: 0,
  });
}

function source(): FileSearchFolderSource {
  return { id: 'src-1', path: dir, name: dir.split(/[\\/]/).pop() ?? 'photos', addedAt: 0 };
}

describe('автосбор фотографий двигателей', () => {
  it('имя корня источника без цифровой серии — иначе корень сам станет «папкой двигателя»', () => {
    expect(enginePhotoNumberTokens(basename(dir))).toEqual([]);
  });

  it('фотографии из папки двигателя сами попадают в карточку', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex('src-1');
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(2);
    expect(report.enginesTouched).toBe(1);
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.engineId).toBe('e1');
    expect(fake.writes[0]?.files).toHaveLength(2);
    expect(report.skipped).toHaveLength(0);
  });

  it('на исходных папках ничего не меняется: файлы на месте, байт в байт', async () => {
    makeEngineFolder('Э06АТ0889', ['1.jpg']);
    const before = readFileSync(join(dir, 'Э06АТ0889', '1.jpg'), 'utf8');
    const index = await buildIndex('src-1');
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });

    await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(readdirSync(join(dir, 'Э06АТ0889'))).toEqual(['1.jpg']);
    expect(readFileSync(join(dir, 'Э06АТ0889', '1.jpg'), 'utf8')).toBe(before);
    expect(statSync(join(dir, 'Э06АТ0889', '1.jpg')).isFile()).toBe(true);
  });

  it('два прохода подряд — ноль дублей', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex('src-1');
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });
    const lookup = { load: async () => index, requestBuild: () => {} };

    const first = await collectEnginePhotos({ ports: fake.ports, folders: [source()], index: lookup, log: () => {} });
    const second = await collectEnginePhotos({ ports: fake.ports, folders: [source()], index: lookup, log: () => {} });

    expect(first.photosAdded).toBe(2);
    expect(second.photosAdded).toBe(0);
    expect(second.photosSkipped).toBe(2);
    // Загрузок по-прежнему две: второй проход ничего не копировал.
    expect(fake.uploads).toHaveLength(2);
    // И в карточке по-прежнему два файла, а не четыре.
    expect(fake.cards.get('e1')).toHaveLength(2);
    expect(second.skipped.some((item) => item.reason === 'duplicate')).toBe(true);
  });

  it('спорный номер не угадывается: спрашиваем нейросеть и никуда не кладём', async () => {
    makeEngineFolder('Э06АТ0889-Э06АТ0890');
    const index = await buildIndex('src-1');
    const fake = makePorts({
      suggestions: {
        '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }],
        '0890': [{ id: 'e2', engineNumber: 'Э06АТ0890' }],
      },
    });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(0);
    expect(fake.writes).toHaveLength(0);
    expect(fake.aiCalls).toHaveLength(1);
    expect(report.aiConsulted).toBe(1);
    expect(report.skipped[0]?.reason).toBe('multiple_engines');
    expect(report.skipped[0]?.candidates).toHaveLength(2);
  });

  it('совет нейросети «в карточку» — находка идёт в названную карточку, и это видно', async () => {
    makeEngineFolder('Э06АТ0889-Э06АТ0890');
    const index = await buildIndex('src-1');
    const fake = makePorts({
      suggestions: {
        '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }],
        '0890': [{ id: 'e2', engineNumber: 'Э06АТ0890' }],
      },
      advice: {
        disposition: 'engine_card',
        targetEngineId: 'e2',
        duplicatePolicy: 'keep_existing',
        reason: 'фото по виду — двигатель Э06АТ0890',
        confidence: 0.7,
        source: 'ai',
        askedAt: Date.now(),
      },
    });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(fake.writes[0]?.engineId).toBe('e2');
    expect(report.photosAdded).toBe(2);
    expect(report.advised).toHaveLength(1);
    expect(report.advised[0]?.advice?.reason).toContain('Э06АТ0890');
  });

  it('двигатель не найден — разбор, а не догадка', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex('src-1');
    const fake = makePorts();

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(0);
    expect(fake.writes).toHaveLength(0);
    expect(report.skipped[0]?.reason).toBe('engine_not_found');
    expect(fake.aiCalls).toHaveLength(1);
  });

  it('в папке нет фотографий — мимо', async () => {
    const folder = join(dir, 'Э06АТ0889');
    mkdirSync(folder);
    writeFileSync(join(folder, 'акт.txt'), 'документ', 'utf8');
    const index = await buildIndex('src-1');
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(0);
    expect(report.skipped[0]?.reason).toBe('not_engine_photo');
  });

  it('в папке видно чужой номер (подпапка другого двигателя) — разбор', async () => {
    makeEngineFolder('Э06АТ0889', ['1.jpg']);
    const other = join(dir, 'Э06АТ0889', 'Э06АТ0890');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, '2.jpg'), 'чужой', 'utf8');
    const index = await buildIndex('src-1');
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(0);
    expect(report.skipped.some((item) => item.reason === 'multiple_engines')).toBe(true);
  });

  it('без карты индекса сбор не лезет на диск, а просит карту построить', async () => {
    makeEngineFolder('Э06АТ0889');
    let requested = 0;
    const fake = makePorts({ suggestions: { '0889': [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } });

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: {
        load: async () => null,
        requestBuild: () => {
          requested += 1;
        },
      },
      log: () => {},
    });

    expect(requested).toBe(1);
    expect(report.photosAdded).toBe(0);
    expect(report.notes.join(' ')).toContain('карта дерева ещё строится');
  });
});

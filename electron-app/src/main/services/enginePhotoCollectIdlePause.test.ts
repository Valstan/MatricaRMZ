// ПРИЁМКА: автозакачка фотографий двигателей встаёт, пока оператор работает
// в программе, и идёт сама после пяти минут тишины.
//
// Это тот самый цикл, который просил владелец:
//   «оператор активен → закачка стоит → 5 минут бездействия → закачка пошла».
//
// ДАННЫЕ — ТЕСТОВЫЕ. Настоящая папка с фотографиями двигателя во временном
// каталоге, настоящая карта дерева (тем же сборщиком, что у поиска по папкам),
// и ЗАГЛУШКА загрузки: ни байта на сервер не уходит, боевой сервер не трогаем.
// Порт `uploadFile` — заглушка, которая считает загрузки.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  EnginePhotoOperatorActivity,
  FileRef,
  FileSearchFolderIndex,
  FileSearchFolderSource,
} from '@matricarmz/shared';

import { buildFolderIndex } from './folderIndexBuilder.js';
import { collectEnginePhotos, type EnginePhotoCollectPorts } from './enginePhotoCollectService.js';

/** Порог простоя: как у владельца — пять минут. */
const IDLE_MS = 5 * 60_000;

let tmpRoot = '';
let dir = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'matrica-photo-idle-'));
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

function source(): FileSearchFolderSource {
  return { id: 'src-1', path: dir, name: 'photos', addedAt: 0 };
}

/** Порты-заглушки: загрузка никуда не уходит — только считается. */
function makePorts(): {
  ports: EnginePhotoCollectPorts;
  uploads: { path: string; fileName: string }[];
  writes: { engineId: string; files: FileRef[] }[];
} {
  const uploads: { path: string; fileName: string }[] = [];
  const writes: { engineId: string; files: FileRef[] }[] = [];
  const cards = new Map<string, FileRef[]>();
  const ports: EnginePhotoCollectPorts = {
    suggestEngines: async (q: string) =>
      q === '0889' ? { suggestions: [{ id: 'e1', engineNumber: 'Э06АТ0889' }] } : { suggestions: [] },
    uploadFile: async (args) => {
      uploads.push({ path: args.path, fileName: args.fileName });
      const file: FileRef = {
        id: `file-${uploads.length}`,
        name: args.fileName,
        sha256: `sha-${uploads.length}`,
        size: 100,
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
    askAi: async () => null,
  };
  return { ports, uploads, writes };
}

/** Часы приёмки: оператор уходит, время идёт. */
function makeClock(start = 1_700_000_000_000): { now: number } {
  return { now: start };
}

/**
 * Активность оператора под контролем: пока оператор «в программе», ожидание
 * простоя держится наготове и отпускается только когда приёмка решит, что
 * оператор отошёл.
 */
function makeActivity(clock: { now: number }): {
  port: EnginePhotoOperatorActivity;
  waitCalls: () => number;
  release: () => void;
  operatorLeaves: () => void;
  operatorWorks: () => void;
} {
  let lastActivityAt = clock.now;
  let waits = 0;
  let release: (() => void) | null = null;

  return {
    port: {
      lastActivityAt: () => lastActivityAt,
      lastActivityKind: () => 'keyboard',
      idleMs: () => IDLE_MS,
      waitUntilIdle: () =>
        new Promise((resolve) => {
          waits += 1;
          release = () => resolve({ idleMs: IDLE_MS + 1_000, at: clock.now });
        }),
    },
    waitCalls: () => waits,
    release: () => release?.(),
    operatorLeaves: () => {
      // Тишина длиннее порога: последняя активность была IDLE_MS + 1 с назад.
      clock.now += IDLE_MS + 1_000;
      lastActivityAt = clock.now - (IDLE_MS + 1_000);
    },
    operatorWorks: () => {
      lastActivityAt = clock.now;
    },
  };
}

/** Дождаться условия (не «прогнать время», а именно дождаться). */
async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('не дождались нужного состояния');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function buildIndex(): Promise<FileSearchFolderIndex> {
  return await buildFolderIndex({
    sourceId: 'src-1',
    rootPath: dir,
    maxDepth: 3,
    maxFolders: 5000,
    maxFiles: 20000,
    rateLimitMs: 0,
  });
}

describe('приёмка: закачка стоит, пока оператор в программе, и идёт сама после простоя', () => {
  it('цикл: активен → пауза → 5 минут простоя → возобновление', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex();
    const fake = makePorts();
    const clock = makeClock();
    const activity = makeActivity(clock);
    const logs: string[] = [];

    const run = collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      activity: activity.port,
      now: () => clock.now,
      log: (line) => logs.push(line),
    });

    // 1. Оператор работает в программе — закачка должна стоять.
    await waitFor(() => activity.waitCalls() === 1);
    expect(fake.uploads).toHaveLength(0);
    expect(logs.join('\n')).toContain('пауза');
    expect(logs.join('\n')).toContain('оператор работает в программе');

    // 2. Оператор отошёл: тишина 5 минут — закачка идёт сама.
    activity.operatorLeaves();
    activity.release();
    const report = await run;

    expect(fake.uploads.map((item) => item.fileName).sort()).toEqual(['1.jpg', '2.jpg']);
    expect(report.photosAdded).toBe(2);
    expect(report.enginesTouched).toBe(1);
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.engineId).toBe('e1');

    // 3. В журнале — и когда приостановили, и когда возобновили, и сколько простоя.
    const text = logs.join('\n');
    expect(text).toContain('engine-photo-collect: пауза');
    expect(text).toContain('engine-photo-collect: возобновление');
    expect(text).toContain('простой');

    // 4. В отчёте — хронология пауз.
    const paused = report.pauses.filter((item) => item.kind === 'paused');
    const resumed = report.pauses.filter((item) => item.kind === 'resumed');
    expect(paused).toHaveLength(1);
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.idleMs).toBeGreaterThanOrEqual(IDLE_MS);
  });

  it('пока оператор работает — ни одного файла не загружено', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex();
    const fake = makePorts();
    const clock = makeClock();
    const activity = makeActivity(clock);

    const run = collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      activity: activity.port,
      now: () => clock.now,
      log: () => {},
    });

    await waitFor(() => activity.waitCalls() === 1);
    // Оператор работает: ждём простоя — и тишины нет.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fake.uploads).toHaveLength(0);
    expect(activity.waitCalls()).toBe(1);

    // Отпускаем: тишина наступила.
    activity.operatorLeaves();
    activity.release();
    await run;
    expect(fake.uploads).toHaveLength(2);
  });

  it('оператор вернулся к работе посреди простоя — закачка снова ждёт', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex();
    const fake = makePorts();
    const clock = makeClock();
    const activity = makeActivity(clock);

    const run = collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      activity: activity.port,
      now: () => clock.now,
      log: () => {},
    });

    await waitFor(() => activity.waitCalls() === 1);
    // Оператор вернулся до того, как простоя набралось.
    activity.operatorWorks();
    activity.operatorLeaves();
    activity.release();
    const report = await run;

    // Пауза была, и возобновление тоже: оператор ушёл, потом тишина набралась.
    expect(report.pauses.some((item) => item.kind === 'paused')).toBe(true);
    expect(report.pauses.some((item) => item.kind === 'resumed')).toBe(true);
    expect(fake.uploads).toHaveLength(2);
  });

  it('без сигналов активности закачка идёт как раньше — ничьей активности не требуется', async () => {
    makeEngineFolder('Э06АТ0889');
    const index = await buildIndex();
    const fake = makePorts();

    const report = await collectEnginePhotos({
      ports: fake.ports,
      folders: [source()],
      index: { load: async () => index, requestBuild: () => {} },
      log: () => {},
    });

    expect(report.photosAdded).toBe(2);
    expect(report.pauses).toHaveLength(0);
    expect(fake.uploads).toHaveLength(2);
  });
});

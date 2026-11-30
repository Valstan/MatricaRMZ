import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Физическая уборка файла (промт КАРМАНА #287).
 *
 * Проверяем ровно то, что было дефектом: снятие записи файла обязано снимать и
 * его байты — превью на боксе, копию на боксе и объект на Яндекс.Диске. Раньше
 * сносилась только строка БД, а копии жили вечно.
 */

const state = vi.hoisted(() => ({ deletedPaths: [] as string[], failNext: false }));

vi.mock('./yandexDisk.js', () => ({
  deletePath: vi.fn(async (diskPath: string) => {
    if (state.failNext) throw new Error('диск недоступен');
    state.deletedPaths.push(diskPath);
  }),
}));

import { purgeFileCopies } from './filePurgeService.js';

const uploads = mkdtempSync(path.join(tmpdir(), 'file-purge-test-'));

beforeEach(() => {
  state.deletedPaths = [];
  state.failNext = false;
  process.env.MATRICA_UPLOADS_DIR = uploads;
});

afterEach(() => {
  rmSync(uploads, { recursive: true, force: true });
  mkdirSync(uploads, { recursive: true });
});

function writeOnBox(rel: string): string {
  const abs = path.join(uploads, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, 'bytes');
  return abs;
}

describe('снятие записи файла снимает и его байты', () => {
  it('превью и копия на боксе сняты, объект на Яндекс.Диске удалён', async () => {
    const preview = writeOnBox(path.join('previews', 'file-1.jpg'));
    const local = writeOnBox(path.join('yandex', 'file-2.jpg'));

    const out = await purgeFileCopies({
      id: 'file-1',
      storageKind: 'yandex',
      localRelPath: path.join('yandex', 'file-2.jpg'),
      yandexDiskPath: '/MatricaRMZ/files/file-1.jpg',
      previewLocalRelPath: path.join('previews', 'file-1.jpg'),
    });

    expect(existsSync(preview)).toBe(false);
    expect(existsSync(local)).toBe(false);
    expect(state.deletedPaths).toEqual(['/MatricaRMZ/files/file-1.jpg']);
    expect(out.failed).toHaveLength(0);
    expect(out.removed).toContain('превью');
    expect(out.removed).toContain('копия на боксе');
    expect(out.removed).toContain('объект на Яндекс.Диске');
  });

  it('не снятое не считается снятым — в отчёте видна причина', async () => {
    state.failNext = true;
    const out = await purgeFileCopies({
      id: 'file-3',
      storageKind: 'yandex',
      localRelPath: null,
      yandexDiskPath: '/MatricaRMZ/files/file-3.jpg',
      previewLocalRelPath: null,
    });

    expect(out.removed).toHaveLength(0);
    expect(out.failed).toHaveLength(1);
    expect(out.failed[0]?.what).toBe('объект на Яндекс.Диске');
    expect(out.failed[0]?.reason).toContain('диск недоступен');
  });

  it('файла на боксе уже нет — это не ошибка, а «снято»', async () => {
    const out = await purgeFileCopies({
      id: 'file-4',
      storageKind: 'local',
      localRelPath: path.join('local', 'file-4.jpg'),
      yandexDiskPath: null,
      previewLocalRelPath: null,
    });
    expect(out.failed).toHaveLength(0);
    expect(out.removed).toContain('копия на боксе');
  });
});

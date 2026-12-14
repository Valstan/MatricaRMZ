import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  const settings = new Map<string, string>();
  return { settings };
});

// Приложения в тесте нет — путь программы нужен только для кандидата файла.
vi.mock('electron', () => ({
  app: { getAppPath: () => '/nonexistent-app-path' },
}));

vi.mock('./settingsStore.js', () => ({
  SettingsKey: {
    FeatureMapOwnerRenames: 'featureMap.ownerRenames',
  },
  settingsGetString: async (_db: unknown, key: string) => hoisted.settings.get(String(key)) ?? null,
  settingsSetString: async (_db: unknown, key: string, value: string) => {
    hoisted.settings.set(String(key), String(value));
  },
}));

import {
  featureMapFileCandidates,
  loadFeatureMap,
  readFeatureMapFile,
  readFeatureMapOwnerRenames,
  writeFeatureMapOwnerTitle,
} from './featureMapService.js';

const SAMPLE = [
  {
    id: 'screen-engines',
    title: 'Двигатели',
    aliases: ['Список двигателей'],
    kind: 'screen',
    code: { component: 'EnginesPage' },
    links: ['list-engines'],
  },
  {
    id: 'list-engines',
    title: 'Список двигателей',
    kind: 'list',
    links: [],
    ownerRenameable: false,
  },
];

let dir = '';
let file = '';

beforeEach(() => {
  hoisted.settings.clear();
  dir = mkdtempSync(join(tmpdir(), 'feature-map-'));
  file = join(dir, 'modules.json');
  process.env.MATRICA_FEATURE_MAP_PATH = file;
});

afterEach(() => {
  delete process.env.MATRICA_FEATURE_MAP_PATH;
  rmSync(dir, { recursive: true, force: true });
});

describe('карта функций — чтение данных', () => {
  it('файла нет — пустое состояние с текстом, а не падение', () => {
    const read = readFeatureMapFile();
    expect(read.nodes).toEqual([]);
    expect(read.source).toBeNull();
    expect(read.emptyReason).toContain('docs/feature-map/modules.json');
  });

  it('читает узлы из файла', () => {
    writeFileSync(file, JSON.stringify(SAMPLE), 'utf8');
    const read = readFeatureMapFile();
    expect(read.nodes).toHaveLength(2);
    expect(read.source).toBe(file);
    expect(read.emptyReason).toBeNull();
  });

  it('битый JSON — читаемое объяснение, а не исключение', () => {
    writeFileSync(file, '{ это не json', 'utf8');
    const read = readFeatureMapFile();
    expect(read.nodes).toEqual([]);
    expect(read.emptyReason).toContain('не читается');
  });

  it('пустой массив — карта есть, узлов нет', () => {
    writeFileSync(file, '[]', 'utf8');
    const read = readFeatureMapFile();
    expect(read.nodes).toEqual([]);
    expect(read.emptyReason).toContain('нет ни одного узла');
  });

  it('путь файла берётся из окружения первым', () => {
    expect(featureMapFileCandidates()[0]).toBe(file);
  });
});

describe('карта функций — правки владельца', () => {
  beforeEach(() => {
    writeFileSync(file, JSON.stringify(SAMPLE), 'utf8');
  });

  it('правка показывается вместо канона, канон остаётся рядом', async () => {
    await writeFeatureMapOwnerTitle({}, 'user-1', 'screen-engines', 'Моторы', true);
    const map = await loadFeatureMap({}, 'user-1');
    const node = map.nodes.find((n) => n.id === 'screen-engines')!;
    expect(node.displayTitle).toBe('Моторы');
    expect(node.canonicalTitle).toBe('Двигатели');
    expect(node.renamed).toBe(true);
  });

  it('правка одного пользователя не видна другому', async () => {
    await writeFeatureMapOwnerTitle({}, 'user-1', 'screen-engines', 'Моторы', true);
    const map = await loadFeatureMap({}, 'user-2');
    const node = map.nodes.find((n) => n.id === 'screen-engines')!;
    expect(node.displayTitle).toBe('Двигатели');
    expect(node.renamed).toBe(false);
  });

  it('пустое название — правка снята, канон вернулся', async () => {
    await writeFeatureMapOwnerTitle({}, 'user-1', 'screen-engines', 'Моторы', true);
    await writeFeatureMapOwnerTitle({}, 'user-1', 'screen-engines', '', true);
    const map = await loadFeatureMap({}, 'user-1');
    const node = map.nodes.find((n) => n.id === 'screen-engines')!;
    expect(node.displayTitle).toBe('Двигатели');
    expect(node.renamed).toBe(false);
  });

  it('узел с запретом правки править нельзя', async () => {
    await expect(writeFeatureMapOwnerTitle({}, 'user-1', 'list-engines', 'Списки', false)).rejects.toThrow(
      'нельзя переименовать',
    );
  });

  it('правка переживает «перезапуск»: читается из хранилища, а не из памяти', async () => {
    await writeFeatureMapOwnerTitle({}, 'user-1', 'screen-engines', 'Моторы', true);
    // «Перезапуск» — новый вызов сервиса, состояние читается из хранилища заново.
    const renames = await readFeatureMapOwnerRenames({}, 'user-1');
    expect(renames['screen-engines']).toBe('Моторы');
    const map = await loadFeatureMap({}, 'user-1');
    expect(map.nodes.find((n) => n.id === 'screen-engines')!.displayTitle).toBe('Моторы');
  });

  it('битое хранилище правок не роняет карту', async () => {
    hoisted.settings.set('featureMap.ownerRenames', '{ не json');
    const renames = await readFeatureMapOwnerRenames({}, 'user-1');
    expect(renames).toEqual({});
  });
});

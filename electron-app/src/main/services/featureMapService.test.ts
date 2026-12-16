import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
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
    FeatureMapTitleOverrides: 'featureMap.titleOverrides',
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
  readFeatureMapTitleOverrides,
  writeFeatureMapTitleOverride,
} from './featureMapService.js';

const SAMPLE = [
  {
    id: 'tab.engines',
    title: 'Двигатели',
    aliases: ['Карточки двигателей'],
    kind: 'screen',
    code: { route: 'engines', component: 'EnginesPage' },
    links: ['menu.production'],
    ownerRenameable: true,
  },
  {
    id: 'tab.admin',
    title: 'Админ',
    kind: 'screen',
    links: [],
    ownerRenameable: false,
  },
];

let dir = '';
let file = '';

/** Настройки клиента в тесте подменены моком — база нужна только как заглушка. */
const DB = {} as unknown as BetterSQLite3Database;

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
  it('файла нет — пустое состояние с текстом, а не падение', async () => {
    const read = await readFeatureMapFile();
    expect(read.nodes).toEqual([]);
    expect(read.source).toBeNull();
    expect(read.emptyReason).toContain('docs/feature-map/modules.json');
  });

  it('читает узлы из файла', async () => {
    writeFileSync(file, JSON.stringify(SAMPLE), 'utf8');
    const read = await readFeatureMapFile();
    expect(read.nodes).toHaveLength(2);
    expect(read.source).toBe(file);
    expect(read.emptyReason).toBeNull();
  });

  it('битый JSON — читаемое объяснение, а не исключение', async () => {
    writeFileSync(file, '{ это не json', 'utf8');
    const read = await readFeatureMapFile();
    expect(read.nodes).toEqual([]);
    expect(read.emptyReason).toContain('не читается');
  });

  it('пустой массив — карта есть, узлов нет', async () => {
    writeFileSync(file, '[]', 'utf8');
    const read = await readFeatureMapFile();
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
    await writeFeatureMapTitleOverride(DB, 'tab.engines', 'Моторы', true);
    const map = await loadFeatureMap(DB);
    const node = map.nodes.find((n) => n.id === 'tab.engines')!;
    expect(node.displayTitle).toBe('Моторы');
    expect(node.canonicalTitle).toBe('Двигатели');
    expect(node.renamed).toBe(true);
  });

  it('форма хранения — как в согласованном образце: { id узла: название }', async () => {
    await writeFeatureMapTitleOverride(DB, 'tab.engines', 'Моторы', true);
    const raw = hoisted.settings.get('featureMap.titleOverrides');
    expect(JSON.parse(raw ?? '{}')).toEqual({ 'tab.engines': 'Моторы' });
  });

  it('пустое название — правка снята, канон вернулся', async () => {
    await writeFeatureMapTitleOverride(DB, 'tab.engines', 'Моторы', true);
    await writeFeatureMapTitleOverride(DB, 'tab.engines', '', true);
    const map = await loadFeatureMap(DB);
    const node = map.nodes.find((n) => n.id === 'tab.engines')!;
    expect(node.displayTitle).toBe('Двигатели');
    expect(node.renamed).toBe(false);
  });

  it('узел с запретом правки править нельзя', async () => {
    await expect(writeFeatureMapTitleOverride(DB, 'tab.admin', 'Списки', false)).rejects.toThrow(
      'нельзя переименовать',
    );
  });

  it('правка переживает «перезапуск»: читается из хранилища, а не из памяти', async () => {
    await writeFeatureMapTitleOverride(DB, 'tab.engines', 'Моторы', true);
    // «Перезапуск» — новый вызов сервиса, состояние читается из хранилища заново.
    const overrides = await readFeatureMapTitleOverrides(DB);
    expect(overrides['tab.engines']).toBe('Моторы');
    const map = await loadFeatureMap(DB);
    expect(map.nodes.find((n) => n.id === 'tab.engines')!.displayTitle).toBe('Моторы');
  });

  it('битое хранилище правок не роняет карту', async () => {
    hoisted.settings.set('featureMap.titleOverrides', '{ не json');
    const overrides = await readFeatureMapTitleOverrides(DB);
    expect(overrides).toEqual({});
  });
});

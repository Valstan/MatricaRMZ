import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { CLIENT_REMOVAL_MARKER_FILE_NAME } from '@matricarmz/shared';

import {
  clientTraceDir,
  clientUserDataDir,
  finishPendingClientRemoval,
  removeClientMaterials,
} from './clientRemovalService.js';

/**
 * Уборка материалов клиента (промт КАРМАНА #287).
 *
 * Тест строит НАСТОЯЩИЙ макет машины: папку данных клиента (реплика базы, ключ,
 * журнал, собранные из сетевых папок фотографии, индекс папок, неотправленные
 * правки) и папку следа (сторож + личность). Потом «снимает клиента» и проверяет
 * главное: по его материалам не осталось НИ ФАЙЛА, НИ ЗАПИСИ, НИ ССЫЛКИ — кроме
 * тех двух, что беречь намеренно и С НАЗВАННОЙ причиной.
 */
const stage = mkdtempSync(path.join(tmpdir(), 'client-removal-test-'));
afterEach(() => {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
});

type Machine = { appData: string; userData: string; trace: string };

/** Машина парка: раскладка клиента с материалами. */
function makeMachine(): Machine {
  const appData = path.join(stage, 'AppData', 'Roaming');
  const userData = clientUserDataDir(appData);
  const trace = clientTraceDir(appData);
  mkdirSync(path.join(userData, 'engine-photo-collect'), { recursive: true });
  mkdirSync(path.join(userData, 'folder-index'), { recursive: true });
  mkdirSync(trace, { recursive: true });

  // Живая база и её ключ — их держит процесс.
  writeFileSync(path.join(userData, 'matricarmz.sqlite'), 'db');
  writeFileSync(path.join(userData, 'db-key.json'), '{}');
  // Материалы: фотографии из сетевых папок, журнал, индекс, локальный движок.
  writeFileSync(path.join(userData, 'engine-photo-collect', '0889.jpg'), 'photo');
  writeFileSync(path.join(userData, 'matricarmz.log'), 'log');
  writeFileSync(path.join(userData, 'folder-index', 'index.json'), '{}');
  writeFileSync(path.join(userData, 'ledger-client-key.json'), '{}');
  writeFileSync(path.join(userData, 'pending-export-2026-11-30.json'), '[]');
  // След клиента: сторож и личность.
  writeFileSync(path.join(trace, 'watchdog.json'), '{}');
  writeFileSync(path.join(trace, 'watchdog-state.json'), '{}');
  writeFileSync(path.join(trace, 'client-id.json'), '{}');
  return { appData, userData, trace };
}

describe('снятие клиента убирает его материалы', () => {
  it('после снятия по материалам не остаётся ни файла, ни записи', async () => {
    const m = makeMachine();
    const report = await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });

    // Снято: фотографии, журнал, индекс, следы сторожа.
    expect(existsSync(path.join(m.userData, 'engine-photo-collect'))).toBe(false);
    expect(existsSync(path.join(m.userData, 'matricarmz.log'))).toBe(false);
    expect(existsSync(path.join(m.userData, 'folder-index'))).toBe(false);
    expect(existsSync(path.join(m.trace, 'watchdog.json'))).toBe(false);
    expect(existsSync(path.join(m.trace, 'watchdog-state.json'))).toBe(false);

    expect(report.removed.map((r) => r.name).sort()).toEqual(
      ['engine-photo-collect', 'folder-index', 'matricarmz.log', 'watchdog-state.json', 'watchdog.json'].sort(),
    );
    expect(report.failed).toHaveLength(0);
  });

  it('оставленное названо и объяснено — молчаливого «осталось» быть не должно', async () => {
    const m = makeMachine();
    const report = await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });

    const keptNames = report.kept.map((k) => k.name).sort();
    expect(keptNames).toEqual(
      ['client-id.json', 'db-key.json', 'ledger-client-key.json', 'matricarmz.sqlite', 'pending-export-2026-11-30.json'].sort(),
    );
    for (const item of report.kept) {
      expect(item.reason && item.reason.length).toBeTruthy();
    }
    // Живая база ждёт следующего старта — это видно в отчёте, а не спрятано.
    expect(report.pending.sort()).toEqual(['db-key.json', 'matricarmz.sqlite']);
    expect(report.summary).toContain('снято');
  });

  it('остаток добирается при следующем старте: база и её ключ тоже уходят', async () => {
    const m = makeMachine();
    await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });
    expect(existsSync(path.join(m.userData, CLIENT_REMOVAL_MARKER_FILE_NAME))).toBe(true);

    const finished = await finishPendingClientRemoval({ userDataDir: m.userData });
    expect(finished?.removed.sort()).toEqual(['db-key.json', 'matricarmz.sqlite']);
    expect(existsSync(path.join(m.userData, 'matricarmz.sqlite'))).toBe(false);
    expect(existsSync(path.join(m.userData, 'db-key.json'))).toBe(false);
    expect(existsSync(path.join(m.userData, CLIENT_REMOVAL_MARKER_FILE_NAME))).toBe(false);
    // Личность и неотправленные правки — не трогаем.
    expect(existsSync(path.join(m.trace, 'client-id.json'))).toBe(true);
    expect(existsSync(path.join(m.userData, 'pending-export-2026-11-30.json'))).toBe(true);
  });

  it('не снятое не считается снятым: причина попадает и в отчёт, и в журнал', async () => {
    const m = makeMachine();
    const log: string[] = [];
    const report = await removeClientMaterials({
      userDataDir: m.userData,
      traceDir: m.trace,
      log: (line) => log.push(line),
      remove: (target) => {
        if (target.endsWith('matricarmz.log')) throw new Error('файл занят другим процессом');
        rmSync(target, { recursive: true, force: true });
      },
    });

    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.name).toBe('matricarmz.log');
    expect(report.failed[0]?.reason).toContain('занят');
    expect(report.removed.map((r) => r.name)).not.toContain('matricarmz.log');
    expect(report.summary).toContain('не снято 1');
    expect(log.some((line) => line.includes('НЕ СНЯТО') && line.includes('matricarmz.log'))).toBe(true);
    // Файл на месте — и это видно, а не спрятано.
    expect(existsSync(path.join(m.userData, 'matricarmz.log'))).toBe(true);
  });

  it('метка уборки переживает перезапуск и доводит остаток до конца', async () => {
    const m = makeMachine();
    await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });
    const marker = JSON.parse(readFileSync(path.join(m.userData, CLIENT_REMOVAL_MARKER_FILE_NAME), 'utf8')) as {
      pending: string[];
    };
    expect(marker.pending.sort()).toEqual(['db-key.json', 'matricarmz.sqlite']);

    // Второй проход подряд (как перезапуск) — идемпотентно и без ошибок.
    const again = await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });
    expect(again.failed).toHaveLength(0);
    const finished = await finishPendingClientRemoval({ userDataDir: m.userData });
    expect(finished?.failed).toHaveLength(0);
    expect(existsSync(path.join(m.userData, 'matricarmz.sqlite'))).toBe(false);
  });

  it('остаток, который не снялся, не забывается: метка остаётся с ним', async () => {
    const m = makeMachine();
    await removeClientMaterials({ userDataDir: m.userData, traceDir: m.trace });

    // Один файл «занят» — он остаётся в списке метки, чтобы добраться при следующем
    // старте (иначе остаток был бы забыт навсегда).
    const finished = await finishPendingClientRemoval({
      userDataDir: m.userData,
      remove: (target) => {
        if (target.endsWith('matricarmz.sqlite')) throw new Error('файл занят');
        rmSync(target, { recursive: true, force: true });
      },
    });
    expect(finished?.failed).toEqual(['matricarmz.sqlite']);
    expect(finished?.removed).toContain('db-key.json');
    expect(existsSync(path.join(m.userData, 'matricarmz.sqlite'))).toBe(true);

    const marker = JSON.parse(readFileSync(path.join(m.userData, CLIENT_REMOVAL_MARKER_FILE_NAME), 'utf8')) as {
      pending: string[];
    };
    expect(marker.pending).toEqual(['matricarmz.sqlite']);

    // Следующий заход — файл свободен: остаток снимается, метка уходит.
    const second = await finishPendingClientRemoval({ userDataDir: m.userData });
    expect(second?.removed).toEqual(['matricarmz.sqlite']);
    expect(existsSync(path.join(m.userData, CLIENT_REMOVAL_MARKER_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(m.userData, 'matricarmz.sqlite'))).toBe(false);
  });
});

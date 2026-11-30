import { describe, expect, it } from 'vitest';

import {
  CLIENT_IDENTITY_FILE_NAME,
  CLIENT_LIVE_DB_FILE_NAMES,
  CLIENT_TRACE_RELATIVE_PATH,
  CLIENT_USER_DATA_RELATIVE_PATH,
  clientMaterialKeepReasonText,
  planClientMaterials,
} from './clientMaterials.js';

/**
 * Контракт «материалы клиента» (промт КАРМАНА #287).
 *
 * Правило, которое держит тест: снятие клиента снимает ВСЁ, что клиент оставил на
 * машине, кроме двух защищённых вещей — живой базы (её держит запущенный процесс) и
 * личности клиента (её снос родил бы призрака в админке). Обе защищённые вещи должны
 * быть названы явно: молчаливое «осталось на месте» — это ровно тот дефект, который
 * чинится.
 */
describe('материалы клиента — что снимаем, что бережём', () => {
  it('в папке данных клиента снимается всё, кроме живой базы', () => {
    const plan = planClientMaterials({
      userDataEntries: [
        'matricarmz.sqlite',
        'matricarmz.sqlite-wal',
        'matricarmz.sqlite-shm',
        'db-key.json',
        'matricarmz.log',
        'folder-index',
        'engine-photo-collect',
      ],
    });
    const kept = plan.filter((i) => i.decision === 'keep').map((i) => i.name);
    const removed = plan.filter((i) => i.decision === 'remove').map((i) => i.name);
    expect(kept).toEqual([...CLIENT_LIVE_DB_FILE_NAMES]);
    expect(removed).toContain('matricarmz.log');
    expect(removed).toContain('folder-index');
    expect(removed).toContain('engine-photo-collect');
  });

  it('живая база защищена с явной причиной, а не молча', () => {
    const plan = planClientMaterials({ userDataEntries: ['matricarmz.sqlite'] });
    const item = plan.find((i) => i.name === 'matricarmz.sqlite');
    expect(item?.decision).toBe('keep');
    expect(item?.reason).toBe('live_db');
    expect(clientMaterialKeepReasonText(item!.reason!).length).toBeGreaterThan(10);
  });

  it('когда процесс уже не держит базу — снимается и она', () => {
    const plan = planClientMaterials({ userDataEntries: ['matricarmz.sqlite', 'matricarmz.log'], keepLiveDb: false });
    expect(plan.every((i) => i.decision === 'remove')).toBe(true);
  });

  it('в следе клиента снимается всё, кроме личности', () => {
    const plan = planClientMaterials({
      userDataEntries: [],
      traceEntries: ['watchdog.json', 'watchdog-state.json', 'watchdog.log', CLIENT_IDENTITY_FILE_NAME],
    });
    const identity = plan.find((i) => i.name === CLIENT_IDENTITY_FILE_NAME);
    expect(identity?.decision).toBe('keep');
    expect(identity?.reason).toBe('identity');
    expect(plan.filter((i) => i.decision === 'remove').map((i) => i.name)).toEqual([
      'watchdog.json',
      'watchdog-state.json',
      'watchdog.log',
    ]);
  });

  it('пустые и лишние пробелы не превращаются в записи', () => {
    const plan = planClientMaterials({ userDataEntries: ['', '   ', 'matricarmz.log'] });
    expect(plan).toHaveLength(1);
    expect(plan[0].name).toBe('matricarmz.log');
  });

  it('пути клиента названы явно: их знает и деинсталлятор, и главный процесс', () => {
    expect(CLIENT_USER_DATA_RELATIVE_PATH).toBe('@matricarmz/electron-app');
    expect(CLIENT_TRACE_RELATIVE_PATH).toBe('MatricaRMZ');
  });

  it('неотправленные правки оператора и служебная метка не сносятся молча', () => {
    const plan = planClientMaterials({
      userDataEntries: ['pending-export-2026-11-30.json', 'client-removal-pending.json', 'matricarmz.log'],
    });
    const kept = plan.filter((i) => i.decision === 'keep');
    expect(kept.map((i) => i.reason).sort()).toEqual(['marker', 'pending_export']);
    expect(plan.find((i) => i.name === 'matricarmz.log')?.decision).toBe('remove');
  });
});

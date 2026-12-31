import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож версионного барьера и плашки «требуется обновление» (решение владельца 31.12.2026).
 *
 * Держит четыре свойства, каждое из которых стоило бы молчаливой регрессии:
 *  1. клиент называет свою версию на двери записи — без неё включённый порог откажет всем;
 *  2. отказ 426 на push НЕ уводит строки в карантин и не помечает их ошибкой — они
 *     остаются `pending` и уедут после обновления;
 *  3. состояние ставится и на push, и на pull;
 *  4. плашка не гаснет: мост в preload, канал в main и баннер в App на месте.
 */

const here = dirname(fileURLToPath(import.meta.url));
/** Корень `src` клиента: `main/services/sync` → `src`. */
const srcRoot = resolve(here, '..', '..', '..');
const readSource = (rel: string) => readFileSync(resolve(srcRoot, rel), 'utf8');

describe('версионный барьер двери записи: клиент', () => {
  const sync = readSource('main/services/syncService.ts');

  it('push называет версию сборки', () => {
    expect(sync).toContain('client_version: getSyncHost().appVersion()');
  });

  it('отказ 426 на push ставит состояние и не трогает строки', () => {
    const start = sync.indexOf('if (r.status === 426) {');
    expect(start, 'ветка 426 на push не найдена').toBeGreaterThan(-1);
    const branch = sync.slice(start, start + 1200);
    expect(branch).toContain('markUpgradeRequired(db,');
    expect(branch).toContain("surface: 'push'");
    expect(branch, 'отказ по версии не должен помечать строки ошибкой').not.toContain('await markPendingError(');
    expect(branch, 'отказ по версии не должен уводить строки в карантин').not.toContain('quarantineRows(');
  });

  it('отказ 426 на pull тоже ставит состояние', () => {
    const start = sync.indexOf('if (pull.status === 426) {');
    expect(start, 'ветка 426 на pull не найдена').toBeGreaterThan(-1);
    const branch = sync.slice(start, start + 1200);
    expect(branch).toContain('markUpgradeRequired(db,');
    expect(branch).toContain("surface: 'pull'");
  });

  it('состояние переживает перезапуск: канал читает его из базы', () => {
    const ipc = readSource('main/ipc/register/authAndSync.ts');
    expect(ipc).toContain("ipcMain.handle('sync:upgradeRequired'");
    expect(ipc).toContain('readUpgradeRequired(ctx.dataDb(), app.getVersion())');
  });

  it('мост и плашка на месте', () => {
    const preload = readSource('preload/index.ts');
    expect(preload).toContain("ipcRenderer.invoke('sync:upgradeRequired')");
    const app = readSource('renderer/src/ui/App.tsx');
    expect(app).toContain('data-upgrade-required-banner');
    expect(app).toContain('data-upgrade-required-install');
    expect(app).toContain('window.matrica.sync.upgradeRequired()');
  });
});

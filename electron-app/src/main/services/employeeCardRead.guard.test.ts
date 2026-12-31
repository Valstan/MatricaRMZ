import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * B6.1c-0 (совет 31.12.2026, `docs/council/2026-12-31-b6-1c-employee-writers/99-verdict.md`):
 * обратимая подготовка к флипу писателей. Три вещи, которые тихо ломаются:
 *  1. приватность pull строгой `employees` — HR-чувствительные колонки чужой строки
 *     гасятся на ВСЕХ pull-поверхностях (грабля M283);
 *  2. чтение карточки — один путь (EAV + overlay), иначе `login`/`system_role`/custom
 *     пропадают с карточки, а сохранение затирает custom;
 *  3. `employees:card:save` закрыт секционным гейтом, как остальные каналы «Персонала».
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

const PULL_FILTER = read('backend-api/src/services/sync/pullReadFilter.ts');
const LEDGER = read('backend-api/src/routes/ledger.ts');
const VISIBILITY = read('shared/src/domain/employeeAttrVisibility.ts');
const EMPLOYEE_IPC = read('electron-app/src/main/ipc/register/employees.ts');
const SECTION_GATE = read('electron-app/src/main/ipc/sectionGate.ts');

describe('B6.1c-0 — приватность pull строгой employees', () => {
  it('правило колонок живёт в общем модуле видимости, а не копией в фильтре', () => {
    expect(VISIBILITY).toContain('HR_SENSITIVE_EMPLOYEE_COLUMNS');
    expect(VISIBILITY).toContain('redactHrSensitiveEmployeeColumns');
    expect(PULL_FILTER).toContain('redactHrSensitiveEmployeeColumns');
    expect(PULL_FILTER).toContain('export async function makePullRowRedactor');
  });

  it('редактор применён на всех четырёх pull-поверхностях', () => {
    // /state/query, /state/snapshot, /state/changes, /row-history — по вызову на поверхность
    const uses = LEDGER.match(/await makePullRowRedactor\(/g) ?? [];
    expect(uses.length, 'поверхность без редактора строки').toBe(4);
    expect(LEDGER).toContain('redactRow(queryTable, r)');
    expect(LEDGER).toContain('redactRow(tableName, r as Record<string, unknown>)');
    expect(LEDGER).toContain("if (String(ch.table) !== SyncTableName.Employees) return ch;");
    expect(LEDGER).toContain('const row = redactRow(entry.syncName, raw);');
  });
});

describe('B6.1c-0 — чтение карточки сотрудника', () => {
  it('employees:get читает EAV + overlay строгой реплики, реплика — только фолбэк', () => {
    const handler = EMPLOYEE_IPC.slice(
      EMPLOYEE_IPC.indexOf("ipcMain.handle('employees:get'"),
      EMPLOYEE_IPC.indexOf("ipcMain.handle('employees:create'"),
    );
    expect(handler).toContain('getEntityDetails(ctx.dataDb(), id, typeId ?? undefined)');
    expect(handler).toContain('getEmployeeDetailsReplica');
    // реплика не должна отдаваться раньше EAV+overlay
    expect(handler.indexOf('getEntityDetails')).toBeLessThan(handler.indexOf('getEmployeeDetailsReplica'));
  });
});

describe('B6.1c-0 — employees:card:save под гейтом раздела', () => {
  it('канал есть и в правилах префиксов, и в списке пишущих', () => {
    expect(SECTION_GATE).toContain("['employees:card:save', 'people']");
    expect(SECTION_GATE).toMatch(/WRITE_CHANNELS[\s\S]*'employees:card:save'/);
  });
});

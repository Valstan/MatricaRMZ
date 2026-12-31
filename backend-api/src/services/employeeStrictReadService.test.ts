import { describe, expect, it, vi } from 'vitest';

type QueryResult = unknown[] | Error;

function makeDb(result: QueryResult) {
  const settle = () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
  const query: any = {
    select: () => query,
    from: () => query,
    where: () => query,
    limit: () => settle(),
    then: (onOk: (v: unknown[]) => unknown, onErr?: (e: unknown) => unknown) => settle().then(onOk, onErr),
  };
  return { db: { select: () => query } };
}

function withDb<T>(result: QueryResult, run: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.doMock('../database/db.js', () => makeDb(result));
  return run();
}

async function loadModule() {
  return import('./employeeStrictReadService.js');
}

const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, deletedAt: null, fullName: 'Тест', ...extra });

describe('employeeStrictReadService — чтение HR-карточки из строгой employees', () => {
  it('getStrictEmployee отдаёт строку', async () => {
    const res = await withDb([row('e1')], async () => {
      const m = await loadModule();
      return m.getStrictEmployee('e1');
    });
    expect(res?.id).toBe('e1');
  });

  it('getStrictEmployee возвращает null, когда строгой таблицы нет', async () => {
    const res = await withDb(new Error('relation "employees" does not exist'), async () => {
      const m = await loadModule();
      return m.getStrictEmployee('e1');
    });
    expect(res).toBeNull();
  });

  it('getStrictEmployee возвращает null на пустой результат и пустой id', async () => {
    const res = await withDb([], async () => {
      const m = await loadModule();
      return [await m.getStrictEmployee('e1'), await m.getStrictEmployee('  ')];
    });
    expect(res).toEqual([null, null]);
  });

  it('getStrictEmployeesByIds: карта по id, пустой список — пустая карта, ошибка — null', async () => {
    const [map, empty, failed] = await withDb([row('e1'), row('e2')], async () => {
      const m = await loadModule();
      return [await m.getStrictEmployeesByIds(['e1', 'e2', 'e1']), await m.getStrictEmployeesByIds([]), null];
    });
    expect(map?.size).toBe(2);
    expect(empty?.size).toBe(0);
    expect(failed).toBeNull();

    const onError = await withDb(new Error('boom'), async () => {
      const m = await loadModule();
      return m.getStrictEmployeesByIds(['e1']);
    });
    expect(onError).toBeNull();
  });

  it('listLiveStrictEmployees: пустая таблица — null (читатель обязан упасть на EAV)', async () => {
    const res = await withDb([], async () => {
      const m = await loadModule();
      return m.listLiveStrictEmployees();
    });
    expect(res).toBeNull();
  });

  it('listLiveStrictEmployees отдаёт строки и null при ошибке', async () => {
    const rows = await withDb([row('e1')], async () => {
      const m = await loadModule();
      return m.listLiveStrictEmployees();
    });
    expect(rows?.length).toBe(1);

    const failed = await withDb(new Error('boom'), async () => {
      const m = await loadModule();
      return m.listLiveStrictEmployees();
    });
    expect(failed).toBeNull();
  });

  it('listDeletedStrictEmployeeIds отбирает только удалённые', async () => {
    const res = await withDb([row('e1'), row('e2', { deletedAt: 123 })], async () => {
      const m = await loadModule();
      return m.listDeletedStrictEmployeeIds();
    });
    expect(res).toEqual(['e2']);
  });

  it('strictText: null — пустая строка, значение обрезается', async () => {
    const res = await withDb([], async () => {
      const m = await loadModule();
      return [m.strictText(null), m.strictText('  Иванов  '), m.strictText(42)];
    });
    expect(res).toEqual(['', 'Иванов', '42']);
  });

  it('overlayStrictHrAttrs: HR-коды заменяются значениями строгой строки, пустые — удаляются', async () => {
    const res = await withDb([], async () => {
      const m = await loadModule();
      const attrs = new Map<string, string>([
        ['full_name', 'Старое ФИО'],
        ['login', 'oper'],
        ['system_role', 'employee'],
        ['custom_code', 'x'],
        ['role', 'Старая должность'],
      ]);
      m.overlayStrictHrAttrs(attrs, {
        id: 'e1',
        lastName: 'Иванов',
        firstName: 'Иван',
        middleName: null,
        fullName: 'Иванов Иван',
        role: null,
        employmentStatus: 'working',
        birthDate: 123,
        hireDate: null,
        terminationDate: null,
        personnelNumber: '00675',
        workshopId: null,
        departmentId: 'd1',
        categoryId: null,
        sectionId: null,
        ceh: 2,
        attachmentsJson: null,
        transfersJson: null,
        ppeSizeClothes: null,
        ppeHeight: null,
        ppeSizeShoes: null,
        telegramLogin: null,
        maxLogin: null,
        mergedInto: null,
        createdAt: 1,
        updatedAt: 2,
        deletedAt: null,
        syncStatus: 'synced',
        lastServerSeq: null,
      } as any);
      return [...attrs.entries()].sort();
    });
    expect(res).toEqual(
      [
        ['birth_date', '123'],
        ['ceh', '2'],
        ['custom_code', 'x'],
        ['department_id', 'd1'],
        ['employment_status', 'working'],
        ['first_name', 'Иван'],
        ['full_name', 'Иванов Иван'],
        ['last_name', 'Иванов'],
        ['login', 'oper'],
        ['personnel_number', '00675'],
        ['system_role', 'employee'],
      ].sort(),
    );
  });
});

import { describe, expect, it } from 'vitest';

import {
  assemblyLineStatusLabel,
  canCancelAssemblyLine,
  canInstallAssemblyLine,
  canReserveAssemblyInstance,
  canUninstallAssemblyLine,
  planAssemblyConsumeStock,
  planAssemblyInstallStock,
  planAssemblyReserveStock,
  planAssemblyReturnStock,
  planAssemblyUnreserveStock,
} from './assemblyLines.js';

describe('assemblyLines', () => {
  it('подписи статусов строки сборки — человеческие', () => {
    expect(assemblyLineStatusLabel('reserved')).toBe('зарезервирована');
    expect(assemblyLineStatusLabel('installed')).toBe('установлена');
    expect(assemblyLineStatusLabel('removed')).toBe('снята');
    expect(assemblyLineStatusLabel('unknown')).toBe('unknown');
  });

  it('переходы статусов: резерв → установка → снятие; двойная установка запрещена', () => {
    expect(canReserveAssemblyInstance('in_fund')).toBe(true);
    expect(canReserveAssemblyInstance('reserved')).toBe(false);
    expect(canReserveAssemblyInstance('installed')).toBe(false);
    expect(canInstallAssemblyLine('reserved')).toBe(true);
    expect(canInstallAssemblyLine('installed')).toBe(false);
    expect(canCancelAssemblyLine('reserved')).toBe(true);
    expect(canCancelAssemblyLine('installed')).toBe(false);
    expect(canUninstallAssemblyLine('installed')).toBe(true);
    expect(canUninstallAssemblyLine('reserved')).toBe(false);
  });

  it('резерв: доступный остаток уменьшается, второй резерв сверх остатка отклоняется', () => {
    const first = planAssemblyReserveStock({ qty: 2, reservedQty: 0 }, 1);
    expect(first.allowed).toBe(true);
    expect(first.nextQty).toBe(2);
    expect(first.nextReservedQty).toBe(1);

    const second = planAssemblyReserveStock({ qty: 2, reservedQty: 1 }, 2);
    expect(second.allowed).toBe(false);
    expect(second.reason).toContain('Недостаточно остатка');

    expect(planAssemblyReserveStock(null, 1).allowed).toBe(false);
  });

  it('установка: списывает остаток и закрывает резерв', () => {
    const ok = planAssemblyInstallStock({ qty: 3, reservedQty: 1 }, 1);
    expect(ok).toEqual({ allowed: true, nextQty: 2, nextReservedQty: 0 });

    const noReserve = planAssemblyInstallStock({ qty: 3, reservedQty: 0 }, 1);
    expect(noReserve.allowed).toBe(false);
    expect(noReserve.reason).toContain('Нет резерва');

    const insufficient = planAssemblyInstallStock({ qty: 0, reservedQty: 0 }, 1);
    expect(insufficient.allowed).toBe(false);
  });

  it('снятие резерва уменьшает reservedQty и не уводит его в минус', () => {
    expect(planAssemblyUnreserveStock({ qty: 5, reservedQty: 2 }, 1)).toEqual({ nextQty: 5, nextReservedQty: 1 });
    expect(planAssemblyUnreserveStock({ qty: 5, reservedQty: 1 }, 2)).toEqual({ nextQty: 5, nextReservedQty: 0 });
    expect(planAssemblyUnreserveStock(null, 2)).toEqual({ nextQty: 0, nextReservedQty: 0 });
  });

  it('расход из сборки и возврат на склад меняют qty, но не резерв', () => {
    const consumed = planAssemblyConsumeStock({ qty: 4, reservedQty: 0 }, 1);
    expect(consumed).toEqual({ allowed: true, nextQty: 3, nextReservedQty: 0 });
    expect(planAssemblyConsumeStock({ qty: 0, reservedQty: 0 }, 1).allowed).toBe(false);

    expect(planAssemblyReturnStock({ qty: 3, reservedQty: 0 }, 1)).toEqual({ nextQty: 4, nextReservedQty: 0 });
    expect(planAssemblyReturnStock(null, 2)).toEqual({ nextQty: 2, nextReservedQty: 0 });
  });
});

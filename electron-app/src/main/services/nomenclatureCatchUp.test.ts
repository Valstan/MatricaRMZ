import { describe, expect, it } from 'vitest';

import {
  NOMENCLATURE_CATCHUP_TIMEOUT_MS,
  afterNomenclatureWritePolicy,
  runNomenclatureCatchUp,
} from './nomenclatureCatchUp.js';

// Главный гейт промта КАРМАНА #494: ответ на запись номенклатуры не должен зависеть
// от прогона синка. Раньше `await ctx.mgr.runOnce()` ждал полный прогон (потолок 30 минут
// в SyncProxy), и на клиенте с зависшим синком создание позиции «крутило крутит».

describe('догоняющий синк после записи номенклатуры', () => {
  it('зависший прогон не держит ответ на запись дольше потолка', async () => {
    const started = Date.now();
    const result = await afterNomenclatureWritePolicy(
      { runOnce: () => new Promise(() => {}) },
      { ok: true, id: 'nom-1' },
      30,
    );
    expect(result).toEqual({ ok: true, id: 'nom-1' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('потолок ожидания задан явно и не равен «ждать вечно»', () => {
    expect(NOMENCLATURE_CATCHUP_TIMEOUT_MS).toBeGreaterThan(0);
    expect(NOMENCLATURE_CATCHUP_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('успешный прогон укладывается в потолок и запись возвращается', async () => {
    const outcome = await runNomenclatureCatchUp({ runOnce: async () => ({ ok: true }) }, 1000);
    expect(outcome).toBe('done');
  });

  it('ошибка синка не отменяет удавшуюся запись', async () => {
    const result = await afterNomenclatureWritePolicy(
      {
        runOnce: async () => {
          throw new Error('движок синка не поднялся');
        },
      },
      { ok: true, id: 'nom-1' },
      1000,
    );
    expect(result.ok).toBe(true);
  });

  it('отказавшая запись синка не запускается вовсе', async () => {
    let runs = 0;
    const result = await afterNomenclatureWritePolicy(
      {
        runOnce: async () => {
          runs += 1;
          return { ok: true };
        },
      },
      { ok: false, error: 'сервер отказал' },
      1000,
    );
    expect(result.ok).toBe(false);
    expect(runs).toBe(0);
  });

  it('неуспешный прогон отличается от таймаута — вызывающий может это различать', async () => {
    const failed = await runNomenclatureCatchUp(
      {
        runOnce: async () => {
          throw new Error('нет сети');
        },
      },
      1000,
    );
    expect(failed).toBe('failed');
    const timedOut = await runNomenclatureCatchUp({ runOnce: () => new Promise(() => {}) }, 20);
    expect(timedOut).toBe('timeout');
  });
});

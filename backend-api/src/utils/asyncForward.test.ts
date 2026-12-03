import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { forwardAsyncErrors } from './asyncForward.js';

// Express 4 не ловит отклонённый промис async-обработчика: упал обработчик — ответ
// клиенту не уходит никогда, запрос висит до клиентского таймаута. Именно так вела
// себя дверь рекламаций: падение на уникальном индексе выглядело как «не сохранилось».
// Обёртка forward'ит отказ в `next(err)` — ответ уходит, а не тишина.

type Layer = { handle?: unknown };

/** Мини-роутер: слой с обработчиком и заглушкой `next`. */
function fakeRouter(handle: unknown): { stack: Layer[] } {
  return { stack: [{ handle }] };
}

describe('forwardAsyncErrors — отказ async-обработчика уходит в next', () => {
  it('отклонённый промис вызывает next с ошибкой', async () => {
    const boom = new Error('база отказала');
    const inner = async () => {
      throw boom;
    };
    const layer: Layer = { handle: inner };
    const router = fakeRouter(layer.handle);
    const app = { _router: { stack: [{ handle: router }] } } as never;

    forwardAsyncErrors(app);

    const next = vi.fn();
    const wrapped = (router.stack[0]!.handle as (...args: unknown[]) => unknown);
    void wrapped({}, {}, next);
    await new Promise((r) => setTimeout(r, 0));
    expect(next).toHaveBeenCalledWith(boom);
  });

  it('успешный обработчик ничего не вызывает и отдаёт свой результат', async () => {
    const inner = async () => 'ok';
    const layer: Layer = { handle: inner };
    const router = fakeRouter(layer.handle);
    const app = { _router: { stack: [{ handle: router }] } } as never;

    forwardAsyncErrors(app);

    const next = vi.fn();
    const wrapped = (router.stack[0]!.handle as (...args: unknown[]) => unknown);
    const out = await wrapped({}, {}, next);
    expect(out).toBe('ok');
    expect(next).not.toHaveBeenCalled();
  });

  it('синхронный обработчик (не промис) не трогаем', () => {
    const inner = () => 'sync';
    const router = fakeRouter(inner);
    const app = { _router: { stack: [{ handle: router }] } } as never;

    forwardAsyncErrors(app);

    const wrapped = (router.stack[0]!.handle as (...args: unknown[]) => unknown);
    expect(wrapped({}, {}, vi.fn())).toBe('sync');
  });

  it('внутренности Express не те же — обёртка молча ничего не делает', () => {
    const app = {} as never;
    expect(() => forwardAsyncErrors(app)).not.toThrow();
  });
});

/**
 * Настоящий Express 4, а не подделка слоя: обёртка обязана доставать до
 * обработчика МАРШРУТА.
 *
 * Почему отдельный тест (инцидент 03.12.2026, промт КАРМАНА #1090): у
 * маршрута Express 4 в слое лежит не обработчик, а `route.dispatch.bind(route)` —
 * синхронная функция; обработчики лежат уровнем ниже, в `layer.route.stack`.
 * Обёртка, взявшая `layer.handle`, возвращала `undefined` и навешивала
 * `.catch` на не-промис ⇒ отказ уходил в `process.on('unhandledRejection')`
 * («backend unhandled rejection» в ленте владельца), а запрос клиента висел
 * до таймаута. На проде это дало 136 событий за 8 часов от одного
 * отсутствующего столбца в одной пропущенной миграции.
 */
describe('forwardAsyncErrors — настоящий Express 4: отказ обработчика маршрута', () => {
  /**
   * Обработчик ошибок в Express 4 обязан стоять ПОСЛЕ маршрутов — иначе
   * `next(err)` не найдёт его и ответ уйдёт дефолтным обработчиком (пустое
   * тело вместо JSON с причиной).
   */
  function appWithRoutes(setup: (app: express.Express) => void) {
    const app = express();
    setup(app);
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).json({ ok: false, error: (err as Error)?.message ?? 'unknown' });
    });
    return app;
  }

  it('отказ async-обработчика маршрута в смонтированном роутере уходит в next, а не в процесс', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      const router = express.Router();
      router.get('/boom', async () => {
        throw new Error('column "nomenclature_id" does not exist');
      });
      const app = appWithRoutes((a) => {
        a.use('/ledger', router);
      });
      forwardAsyncErrors(app);

      const res = await request(app).get('/ledger/boom');
      expect(res.status).toBe(500);
      expect(String(res.body?.error ?? '')).toContain('nomenclature_id');

      // Отказ не должен уйти на уровень процесса — иначе он станет
      // «критическим событием сервера» вместо ответа клиенту.
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('отказ async-обработчика маршрута на самом приложении — тоже в next', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      const app = appWithRoutes((a) => {
        a.get('/boom', async () => {
          throw new Error('база отказала');
        });
      });
      forwardAsyncErrors(app);

      const res = await request(app).get('/boom');
      expect(res.status).toBe(500);
      expect(String(res.body?.error ?? '')).toContain('база отказала');
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('успешный маршрут отвечает как обычно (обёртка не ломает happy path)', async () => {
    const router = express.Router();
    router.get('/ok', async (_req: Request, res: Response) => {
      res.json({ ok: true });
    });
    const app = appWithRoutes((a) => {
      a.use('/ledger', router);
    });
    forwardAsyncErrors(app);

    const res = await request(app).get('/ledger/ok');
    expect(res.status).toBe(200);
    expect(res.body?.ok).toBe(true);
  });
});

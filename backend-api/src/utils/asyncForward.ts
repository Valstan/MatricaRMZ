import type { Express } from 'express';

/**
 * Express 4 не ловит отклонённый промис async-обработчика.
 *
 * Что это значит на практике: если обработчик упал (например, база отказала на
 * уникальном индексе), Express 4 об этом НЕ УЗНАЁТ — ответ клиенту не уходит
 * никогда, запрос ВИСИТ до клиентского таймаута. Оператор видит «не сохранилось»
 * и жмёт кнопку ещё раз, а в базе тем временем ничего не изменилось.
 *
 * Наблюдение на стенде 11.11.2026 (двигатель Е02АТ5382): «Сохранить очередь»
 * уходила в серверную дверь, дверь падала на `erp_engine_reclamations_queue_uq`
 * (та же очередь, второй раз) — и запрос висел, а клиент отваливался по
 * таймауту. Ровно тот симптом, который видел владелец.
 *
 * Обёртка forward'ит отказ в `next(err)` — дальше срабатывает обычный обработчик
 * ошибок Express (500 с текстом), и клиент получает ответ, а не тишину.
 *
 * Слой достаётся из внутренности Express (`_router.stack`): обойти каждый
 * маршрут поимённо — сорок строк в app.ts, которые придётся править при каждом
 * новом маршруте; здесь же обёртка навешивается один раз на все слои всех
 * подключённых маршрутов. Если внутренности Express поменяются — обёртка молча
 * ничего не обернёт (проверка на `_router`/`stack`), и поведение останется
 * прежним, а не сломается.
 *
 * ⚠️ ГЛАВНОЕ (инцидент 03.12.2026, промт КАРМАНА #1090): обёртка **не
 * доставала до обработчиков маршрутов**. У маршрута Express 4 в слое лежит не
 * обработчик, а `route.dispatch.bind(route)` — синхронная функция; настоящие
 * обработчики лежат уровнем ниже, в `layer.route.stack`. Обёртка брала
 * `layer.handle`, получала `undefined` и навешивала `.catch` на не-промис ⇒
 * отказ async-обработчика уходил в `process.on('unhandledRejection')`, а
 * клиентский запрос висел до таймаута. На проде это дало 136 событий
 * «backend unhandled rejection» за 8 часов — все от одного отсутствующего
 * столбца в одной пропущенной миграции (`0143`), и все читались как
 * «сервер сыпется», хотя корень был один.
 */
export function forwardAsyncErrors(app: Express): void {
  const stack = (app as unknown as { _router?: { stack?: unknown[] } })._router?.stack;
  if (!Array.isArray(stack)) return;
  for (const layer of stack as LayerLike[]) {
    // Маршрут, объявленный прямо на приложении: обработчики — в layer.route.stack.
    wrapRouteHandlers(layer);
    const mounted = layer.handle as { stack?: unknown[] } | undefined;
    if (!mounted || !Array.isArray(mounted.stack)) continue;
    for (const sub of mounted.stack as LayerLike[]) {
      // Маршрут внутри смонтированного роутера.
      wrapRouteHandlers(sub);
      // Слой middleware (`router.use(fn)`): обработчик лежит прямо в слое.
      if (!sub.route) wrapLayer(sub);
    }
  }
}

type LayerLike = {
  handle?: unknown;
  route?: { stack?: unknown[] };
};

/**
 * Обработчики маршрута лежат в `layer.route.stack` — на уровень глубже, чем
 * `layer.handle` (там `route.dispatch.bind(route)`, и он синхронный).
 */
function wrapRouteHandlers(layer: LayerLike): void {
  const routeStack = layer.route?.stack;
  if (!Array.isArray(routeStack)) return;
  for (const sub of routeStack as LayerLike[]) wrapLayer(sub);
}

/** Оборачивает один слой: отклонённый промис → `next(err)`. */
function wrapLayer(layer: LayerLike): void {
  const handle = layer.handle;
  if (typeof handle !== 'function') return;
  if ((handle as { __asyncForwarded?: boolean }).__asyncForwarded === true) return;
  layer.handle = makeForwardingWrapper(handle as (...args: unknown[]) => unknown);
}

/** Обёртка: отказ промиса уходит в `next(err)` (третий аргумент обработчика). */
function makeForwardingWrapper(handle: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const result = handle.apply(this, args);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (result as Promise<unknown>).catch((err: unknown) => {
        const next = args[2] as ((err?: unknown) => void) | undefined;
        if (typeof next === 'function') next(err);
        else throw err;
      });
    }
    return result;
  };
  (wrapped as { __asyncForwarded?: boolean }).__asyncForwarded = true;
  return wrapped;
}

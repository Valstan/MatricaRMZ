// Минимальные типы браузерной поверхности, которой пользуется клиентское ядро.
//
// Зачем свой файл: в проект не включён DOM-lib (tsconfig.base.json —
// types: ["node"]), а @types/node не знает про `Worker` и OPFS. Подключать
// DOM-lib целиком нельзя: он тащит глобальные объявления `fetch`, `Storage`,
// `navigator` и т.п., которые конфликтуют с @types/node (конфликт типов в
// общем пакете — это молчаливый дрейф правил).
//
// Значит, объявляем РОВНО ту поверхность, которой пользуемся, и берём её из
// `globalThis` через приведение — тогда и node-сборка, и браузерная работают
// с одним и тем же типом.

/** Сообщение, приходящее воркеру: `event.data`. */
export type WorkerMessage = { data: unknown };

/** Обработчик сообщения воркера. */
export type WorkerMessageHandler = (event: WorkerMessage) => void;

/** Рабочий поток браузера — та часть API, которой пользуется адаптер БД. */
export type BrowserWorker = {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: WorkerMessageHandler | null;
};

/**
 * Конструктор воркера: (url, { type: 'module' }).
 *
 * Объявлен как КОНСТРУКТОР (`new`), а не как функция: DOM-объект `Worker`
 * в браузере требует `new Worker(...)`, и вызов без него падает с
 * «Please use the 'new' operator». Поэтому тип — конструкттор, и вызов
 * ниже — с `new`.
 */
export type BrowserWorkerFactory = new (url: string, options?: { type?: string }) => BrowserWorker;

/** Глобальное окружение воркера — та часть, которой пользуется Worker-модуль. */
export type WorkerScope = {
  postMessage(message: unknown): void;
  onmessage: ((event: WorkerMessage) => void) | null;
};

/** Создать воркер модульного типа (иначе ES-импорты в нём не работают). */
export function createModuleWorker(url: string): BrowserWorker {
  const g = globalThis as unknown as { Worker?: BrowserWorkerFactory };
  if (typeof g.Worker !== 'function') {
    throw new Error(
      'рабочий поток недоступен: браузерная реплика БД живёт в Worker (VFS opfs доступен только там)',
    );
  }
  return new g.Worker(url, { type: 'module' });
}

/** Окружение воркера (внутри самого Worker-модуля). */
export function workerScope(): WorkerScope {
  return globalThis as unknown as WorkerScope;
}

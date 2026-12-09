// Честный отказ для модулей, которых в браузере физически нет.
//
// ЗАЧЕМ ФАЙЛ. Часть main-сервисов Electron-клиента тянет node-модули, которых
// в браузере нет и быть не может: дочерние процессы (`node:child_process`),
// сокеты и HTTP-серверы (`node:net`, `node:http`), сжатие (`node:zlib`),
// потоки (`node:stream`), DNS, утилиты, таймеры производительности.
//
// Вместо «молчаливого» поведения — ОТКАЗ С ПРИЧИНОЙ. Молчащий отказ выглядит
// для оператора как «нет прав» (промт КАРМАНА #142) — это ровно тот неверный
// диагноз, который владелец ставил раньше.
//
// Файл отдаёт ПУСТЫЕ, но ПРАВИЛЬНО ТИПИЗИРОВАННЫЕ функции: сборка проходит, а
// вызов падает с внятным текстом в момент использования.
//
// ОБРАЗЕЦ: `android-app/src/shims/nodeChildProcess.ts` (планшет) — тот же
// приём для WebView.

/** Текст отказа: что именно недоступно и почему. */
export function refusalText(what: string, why: string): string {
  return `в браузере ${what} недоступно: ${why}`;
}

/**
 * Универсальная заглушка модуля: любой именованный экспорт — функция,
 * которая отказывает с причиной.
 */
export function createRefusalModule(what: string, why: string): Record<string, unknown> {
  const refuse = (): never => {
    throw new Error(refusalText(what, why));
  };
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'default') return refuse;
        return refuse;
      },
    },
  );
}

export const spawn = (): never => {
  throw new Error(refusalText('запуск дочернего процесса', 'в браузере процессов нет'));
};
export const spawnSync = (): never => {
  throw new Error(refusalText('запуск дочернего процесса', 'в браузере процессов нет'));
};
export const execFile = (): never => {
  throw new Error(refusalText('запуск дочернего процесса', 'в браузере процессов нет'));
};
export const exec = (): never => {
  throw new Error(refusalText('запуск дочернего процесса', 'в браузере процессов нет'));
};
export const fork = (): never => {
  throw new Error(refusalText('запуск дочернего процесса', 'в браузере процессов нет'));
};

export const createServer = (): never => {
  throw new Error(refusalText('локальный сервер', 'в браузере слушать порты нельзя'));
};
export const connect = (): never => {
  throw new Error(refusalText('TCP-сокет', 'в браузере исходящие сокеты запрещены'));
};

export const createServer$1 = createServer;

export const gzipSync = (): never => {
  throw new Error(refusalText('сжатие', 'в браузере zlib недоступен'));
};
export const gunzipSync = (): never => {
  throw new Error(refusalText('сжатие', 'в браузере zlib недоступен'));
};
export const deflateSync = (): never => {
  throw new Error(refusalText('сжатие', 'в браузере zlib недоступен'));
};
export const inflateSync = (): never => {
  throw new Error(refusalText('сжатие', 'в браузере zlib недоступен'));
};

export const promisify = (fn: unknown): unknown => fn;
export const performance = { now: (): number => Date.now() };

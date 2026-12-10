// Логгер main-процесса для БРАУЗЕРА.
//
// Десктоп пишет в файл журнала рядом с программой; в браузере файла нет —
// пишем в консоль. Формат строки сохраняем тот же (время + уровень + текст),
// чтобы разбор журналов остался единым.
//
// ОБРАЗЕЦ: `android-app/src/shims/logger.ts` (планшет) — там тот же приём.

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

function line(level: LogLevel, message: string): string {
  return `[${new Date().toISOString()}] [${level}] ${message}`;
}

/** Основной логгер main-процесса. */
export const appendMainLogLine = (_app: unknown, message: string): void => {
  console.info(line('info', message));
};

export const appendLogLine = (message: string): void => {
  console.info(line('info', message));
};

export const logError = (message: string): void => {
  console.error(line('error', message));
};

export const logWarn = (message: string): void => {
  console.warn(line('warn', message));
};

export const logDebug = (message: string): void => {
  console.debug(line('debug', message));
};

export default { appendMainLogLine, appendLogLine, logError, logWarn, logDebug };

// Шим сторожевого handshake для БРАУЗЕРА.
//
// ЗАЧЕМ. Сторож — ВНЕШНИЙ десктопный процесс: он следит за тем, чтобы клиент
// не завис, и поднимает его, если тот упал. В браузере такого процесса нет:
// «клиент» — это вкладка, а упавшая вкладка просто закрыта.
//
// ЧЕСТНОСТЬ. Функции watchdog НЕ бросают ошибку и НЕ делают вид, что watchdog
// установлен: они возвращают «не установлен» с причиной. Иначе отчёт о
// состоянии клиента врал бы оператору.
//
// ОБРАЗЕЦ: `android-app/src/shims/watchdogHandshake.ts` (планшет) — тот же приём
// для WebView; тексты здесь — про браузер.

export type WatchdogHandshake = {
  installed: boolean;
  path?: string;
  updatedAt?: number;
};

export type WatchdogHealResult = {
  ok: boolean;
  healed: boolean;
  reason?: string;
  log?: (line: string) => void;
};

/** Записать handshake: в браузере нечего записывать — сторожа нет. */
export async function writeWatchdogHandshake(_args: {
  path?: string;
  payload?: unknown;
  log?: (line: string) => void;
}): Promise<WatchdogHandshake> {
  return { installed: false };
}

/** Путь ярлыка сторожа — в браузере нет ни ярлыка, ни папки. */
export function watchdogLogonShortcutPath(): string {
  return '';
}

/**
 * Убедиться, что сторож установлен.
 *
 * Возвращает «не установлен» с причиной — watchdog в браузере отсутствует
 * принципиально (сторож — это отдельный процесс на машине оператора).
 */
export async function ensureWatchdogInstalled(log?: (line: string) => void): Promise<WatchdogHealResult> {
  const reason = 'в браузере сторожевого процесса нет: вкладка закрывается сама, поднимать её нечем';
  log?.(`watchdog: ${reason}`);
  return { ok: false, healed: false, reason };
}

/** Доложить об автозапуске сторожа — в браузере нечего докладывать. */
export async function reportWatchdogAutostartIfBroken(_args: {
  log?: (line: string) => void;
  [key: string]: unknown;
}): Promise<{ ok: boolean; reason?: string }> {
  return {
    ok: false,
    reason: 'в браузере сторожевого процесса нет — автозапуск сторожа неприменим',
  };
}

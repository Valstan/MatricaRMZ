// Заголовок, которым бэкенд сообщает воркеру бюджет ЭТОГО запроса (мс).
//
// Воркер по нему ограничивает `--timeout` агента: собственный MINIMAX_TIMEOUT
// (на проде 300 с) переживает вызывающего — проба баланса ждёт 15 с, лог-анализ
// 60–90 с, — и рабочий аккаунт тратится на ответ, которого уже никто не ждёт.
export const MINIMAX_REQUEST_TIMEOUT_HEADER = 'x-matrica-timeout-ms';

/** `null` — заголовка нет или он не положительное число: работаем по конфигу воркера. */
export function parseRequestTimeoutMs(raw: string | undefined | null): number | null {
  const value = Number(String(raw ?? '').trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** `--timeout` агента: остаток бюджета, но не больше настроенного потолка. */
export function clampTimeoutSec(configuredSec: number, remainingMs: number | null): number {
  const configured = Math.max(1, Math.floor(configuredSec));
  if (remainingMs == null) return configured;
  return Math.max(1, Math.min(configured, Math.ceil(remainingMs / 1000)));
}

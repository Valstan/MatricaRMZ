// Шим сетевого слоя клиента: fetch с повторами и честным отказом по офлайну.
//
// Перенос из android-app: реализация переносима (fetch есть и в WebView, и в
// браузере), а второй такой же шим в вебе был бы молчаливой копией, которая
// со временем разошлась бы с планшетной.
//
// Правило «устройство в сети» живёт в одном доме — `platform/online.ts`
// (GOTCHAS M56). Отказ называет причину прямо: «нужна сеть», а не «offline»,
// которого оператор не понимает (промт КАРМАНА #142).
import { isDeviceOnline } from '../platform/online.js';

/**
 * Параметры повторов.
 *
 * Объявлены здесь, а не импортом из electron-app: клиентское ядро не должно
 * тянуть десктопный пакет. Структура совпадает с `RetryOptions` в
 * `electron-app/src/main/services/netFetch.ts` — это контракт шва, а не копия
 * правила (значения по умолчанию — в одном месте, в потребителе).
 */
export type RetryOptions = {
  attempts: number;
  timeoutMs: number;
  backoffMs?: number;
  maxBackoffMs?: number;
  jitterMs?: number;
  retryOnStatuses?: number[];
  allowOffline?: boolean;
};

const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getBackoffMs(attempt: number, opts: RetryOptions): number {
  const base = Math.max(200, opts.backoffMs ?? 600);
  const max = Math.max(base, opts.maxBackoffMs ?? 5000);
  const exp = Math.min(max, base * 2 ** (attempt - 1));
  const jitter = Math.max(0, opts.jitterMs ?? 250);
  return exp + Math.floor(Math.random() * jitter);
}

/** Сетевой сбои временный (повтор имеет смысл) или нет. */
export function isTransientNetworkError(e: unknown): boolean {
  if (!e) return false;
  const anyE = e as { code?: unknown; name?: unknown; message?: unknown };
  const code = anyE?.code ? String(anyE.code) : '';
  const name = anyE?.name ? String(anyE.name) : '';
  const message = anyE?.message ? String(anyE.message) : String(e);
  const lower = message.toLowerCase();
  if (code && RETRYABLE_CODES.has(code)) return true;
  if (name === 'AbortError') return true;
  // Браузерный fetch кидает TypeError('Failed to fetch' / 'Load failed') на сетевые сбои.
  if (name === 'TypeError' && (lower.includes('failed to fetch') || lower.includes('load failed'))) return true;
  return (
    lower.includes('timeout') ||
    lower.includes('no-progress') ||
    lower.includes('socket hang up') ||
    lower.includes('network') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset')
  );
}

/** Забрать ответ с повторами; отказ называет причину прямо. */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: RetryOptions,
): Promise<Response> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    if (!opts.allowOffline && !isDeviceOnline()) {
      throw new Error('нужна сеть: устройство не в сети');
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('timeout')), opts.timeoutMs);
    try {
      const res = await globalThis.fetch(url, { ...init, signal: ac.signal });
      if (opts.retryOnStatuses && opts.retryOnStatuses.includes(res.status) && attempt < opts.attempts) {
        await sleep(getBackoffMs(attempt, opts));
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (!isTransientNetworkError(e) || attempt >= opts.attempts) break;
      await sleep(getBackoffMs(attempt, opts));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`нужна сеть: ${networkErrorText(lastErr)}`);
}

/** Причина сетевого сбоя — одной строкой, без технического мусора. */
function networkErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const text = raw.trim();
  if (!text) return 'сервер не ответил';
  if (/timeout|aborted/i.test(text)) return 'сервер не ответил вовремя';
  if (/failed to fetch|load failed|network/i.test(text)) return 'соединение с сервером не установлено';
  return text.slice(0, 200);
}

/**
 * Скачивание с докачкой — файловой системы в браузере нет.
 *
 * Отказ честный: сохранить файл некуда. Молчащий «ок» означал бы, что
 * оператор думает, будто файл скачан.
 */
export async function downloadWithResume(
  _url: string,
  _outPath: string,
  _opts: RetryOptions,
): Promise<{ ok: false; error: string }> {
  return { ok: false, error: 'в браузере нет файловой системы — сохранить файл некуда' };
}

/** Скачивание файла в файл с прогрессом — отказ по той же причине. */
export async function downloadToFileWithProgress(
  _url: string,
  _outPath: string,
  _opts: unknown,
): Promise<{ ok: false; error: string }> {
  return { ok: false, error: 'в браузере нет файловой системы — сохранить файл некуда' };
}

/**
 * Отправка файла (буфер) с прогрессом.
 *
 * Electron'овского `net.request` с `getUploadProgress()` в браузере нет, поэтому
 * отправка идёт обычным fetch: процент точный не будет, но операция не
 * срывается (тот же откат, что и на десктопе, когда `net.request` не сработал).
 */
export async function putBufferWithProgress(
  url: string,
  body: Uint8Array,
  opts: {
    headers?: Record<string, string>;
    onProgress?: (sent: number, total: number) => void;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  const total = body?.length ?? 0;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('timeout')), opts.timeoutMs ?? 300_000);
  try {
    const headers = new Headers(opts.headers ?? {});
    const res = await globalThis.fetch(url, {
      method: 'PUT',
      body: body as unknown as BodyInit,
      headers,
      signal: ac.signal,
    });
    const text = await res.text().catch(() => '');
    opts.onProgress?.(total, total);
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    throw new Error(`нужна сеть: ${networkErrorText(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

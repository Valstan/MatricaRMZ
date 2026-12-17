import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import releaseMeta from '../../../scripts/valentinki-release-meta.json';

/**
 * Релизы «Валентинок» — проверка, забор и внедрение (заказ владельца 07.12.2026).
 *
 * Что требуется: «при релизе программы Матрицы РМЗ, чтобы она проверяла релизы Валентинок,
 * если там обновления выходили, то она их забирала и внедряла в свою программу автоматически.
 * То есть обновление Валентинок не требует отдельного действия оператора».
 *
 * Как это устроено:
 *
 *  1. **На сборке** (`electron-app/scripts/build-valentinki-zip.mjs`) поставка берётся из
 *     опубликованных релизов соседнего агента «Компик» и едет в ресурсах клиента под
 *     паролем. Гейт `check-valentinki-supply.mjs` не даёт релизу уехать со старой сборкой.
 *  2. **На машине** клиент проверяет опубликованный манифест: если вышел релиз новее того,
 *     что стоит, — забирает установщик и внедряет его **в каталог установки «Матрицы РМЗ»**,
 *     туда же, где живёт сама программа.
 *
 * Почему забор идёт именно в каталог установки клиента: неподписанный `.exe`, скачанный на
 * машину парка, Касперский забирает в момент появления на диске (грабли M94), а файлы внутри
 * каталога установки продукта под его исключением не проверяются (план исключений
 * `Get-ExclusionPlan`: `AppDir`). Это ровно та причина, из-за которой «Валентинки» переехали
 * в тело «Матрицы РМЗ» (заказ владельца 07.12.2026).
 *
 * Обязательные условия забора (нарушать нельзя):
 *  * файл проверяется по **sha256 из манифеста** — иначе это не «Валентинки», а что угодно;
 *  * скачивание идёт **в каталог установки клиента**, а не во временную папку;
 *  * любая неудача ⇒ остаётся рабочая версия, а оператору говорится честно.
 */

/**
 * Манифест опубликованных релизов «Валентинок» — **один источник** на клиент и сборщик.
 *
 * Раньше адрес манифеста был написан в трёх местах (здесь, `build-valentinki-zip.mjs`,
 * `check-valentinki-supply.mjs`) — правка одного из них тихо расходила сборку с клиентом.
 * Теперь все трое читают `electron-app/scripts/valentinki-release-meta.json`.
 */
export const VALENTINKI_RELEASE_MANIFEST_URL = releaseMeta.manifestUrl;

/** Манифест опубликованного релиза. */
export type ValentinkiReleaseManifest = {
  version: string;
  file: string;
  url: string;
  sha256: string;
  size: number;
  notes: string;
};

/** Что известно о released «Валентинок» после проверки. */
export type ValentinkiReleaseStatus = {
  /** Опубликованная версия ('' — неизвестно: проверить не удалось). */
  publishedVersion: string;
  /** Версия, которая стоит на машине. */
  installedVersion: string;
  /** Версия, которая едет в клиенте (поставка). */
  supplyVersion: string;
  /** Вышел ли релиз новее установленного. */
  updateAvailable: boolean;
  /** Когда проверяли (ISO). */
  checkedAt: string;
  /** Почему проверить не удалось ('' — проверили). */
  error: string;
};

/** Ответ сети: манифест или причина, почему его нет. */
export type ValentinkiFetchResult =
  | { ok: true; manifest: ValentinkiReleaseManifest }
  | { ok: false; error: string };

/** Тип функции загрузки — в тестах подменяется, чтобы сеть не трогать. */
export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/**
 * Разобрать манифест релиза.
 *
 * Публикуемый манифест — чужой файл: проверяем только нужные поля, лишние игнорируем.
 */
export function parseValentinkiReleaseManifest(raw: string): ValentinkiReleaseManifest | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ValentinkiReleaseManifest>;
    if (!parsed || typeof parsed.version !== 'string' || !parsed.version) return null;
    if (typeof parsed.url !== 'string' || !parsed.url) return null;
    if (typeof parsed.sha256 !== 'string' || !parsed.sha256) return null;
    return {
      version: parsed.version,
      file: typeof parsed.file === 'string' && parsed.file ? parsed.file : 'Valentinki-Setup.exe',
      url: parsed.url,
      sha256: parsed.sha256.toLowerCase(),
      size: typeof parsed.size === 'number' ? parsed.size : 0,
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    };
  } catch {
    return null;
  }
}

/**
 * Взять манифест опубликованных релизов.
 *
 * Манифест — маленький JSON без бинарников: его чтение на машине парка безопасно (антивирус
 * не придрался бы к тексту), и по нему клиент узнаёт, что вышел новый релиз.
 */
export async function fetchValentinkiReleaseManifest(opts?: {
  url?: string | undefined;
  fetchImpl?: FetchLike | undefined;
  timeoutMs?: number | undefined;
}): Promise<ValentinkiFetchResult> {
  const url = opts?.url ?? VALENTINKI_RELEASE_MANIFEST_URL;
  const doFetch = (opts?.fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  if (typeof doFetch !== 'function') {
    return { ok: false, error: 'в этой сборке нет загрузчика файлов' };
  }
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(opts?.timeoutMs ?? 30_000) });
    if (!res.ok) return { ok: false, error: `манифест релизов «Валентинок» → HTTP ${res.status}` };
    const manifest = parseValentinkiReleaseManifest(await res.text());
    if (!manifest) return { ok: false, error: 'манифест релизов «Валентинок» нечитаем' };
    return { ok: true, manifest };
  } catch (e) {
    // Адрес — в тексте: на парковых машинах соединение рвётся по разным причинам (TUN,
    // прокси, TLS), и без адреса оператор и разработчик гадают, куда вообще ходили.
    return {
      ok: false,
      error: `не удалось взять манифест релизов «Валентинок» (${url}): ${String(e)}`,
    };
  }
}

/**
 * Новее ли опубликованная версия, чем стоящая.
 *
 * Сравнение по частям версии (как числа): «1.14.0» > «1.9.0». Если версии не разбираются —
 * считаем, что новее нельзя: ставить чужое непонятное нельзя, а молчаливый отказ честнее.
 */
export function isNewerValentinkiVersion(published: string, current: string): boolean {
  if (!published) return false;
  if (!current) return true;
  const parse = (v: string): number[] | null => {
    const parts = v.trim().replace(/^v/i, '').split('.');
    const nums: number[] = [];
    for (const part of parts) {
      const n = Number.parseInt(part, 10);
      if (!Number.isFinite(n)) return null;
      nums.push(n);
    }
    return nums.length > 0 ? nums : null;
  };
  const a = parse(published);
  const b = parse(current);
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Скачать установщик релиза и проверить его по манифесту.
 *
 * Куда: в `destDir` — а это **каталог установки «Матрицы РМЗ»** (см. вызывающий код).
 * Почему именно туда: неподписанный `.exe` во временной папке Касперский забирает сразу
 * (M94), а в каталоге установки продукта файлы под исключением антивируса.
 *
 * Проверка sha256 обязательна: без неё файл из сети нельзя запускать.
 */
export async function downloadValentinkiInstaller(
  manifest: ValentinkiReleaseManifest,
  destDir: string,
  opts?: { fetchImpl?: FetchLike | undefined; timeoutMs?: number | undefined },
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const doFetch = (opts?.fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  if (typeof doFetch !== 'function') {
    return { ok: false, error: 'в этой сборке нет загрузчика файлов' };
  }
  try {
    await mkdir(destDir, { recursive: true });
    const res = await doFetch(manifest.url, { signal: AbortSignal.timeout(opts?.timeoutMs ?? 180_000) });
    if (!res.ok) return { ok: false, error: `установщик «Валентинок» → HTTP ${res.status}` };
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== manifest.sha256) {
      return {
        ok: false,
        error: `установщик «Валентинок» не совпал с манифестом (sha256 ${got.slice(0, 12)}…, а ждали ${manifest.sha256.slice(0, 12)}…)`,
      };
    }
    if (manifest.size > 0 && bytes.length !== manifest.size) {
      return { ok: false, error: `размер установщика ${bytes.length} б, а в манифесте ${manifest.size} б` };
    }
    const target = join(destDir, manifest.file || 'Valentinki-Setup.exe');
    await writeFile(target, bytes);
    return { ok: true, path: target };
  } catch (e) {
    return { ok: false, error: `не удалось забрать установщик «Валентинок»: ${String(e)}` };
  }
}

/**
 * Есть ли на диске файл установщика (после проверки — чтобы не качать лишний раз).
 */
export function valentinkiInstallerExists(path: string): boolean {
  return existsSync(path);
}

/** Размер файла (для проверок и отчёта). */
export async function valentinkiFileSize(path: string): Promise<number> {
  try {
    const s = await stat(path);
    return s.size;
  } catch {
    return 0;
  }
}

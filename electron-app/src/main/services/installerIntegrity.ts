import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

/**
 * Целостность файла установщика — ОДНО правило для обоих путей обновления.
 *
 * Аварийный путь (`emergencyUpdate.ts`) раньше сверял ТОЛЬКО размер файла: sha256
 * сервер отдаёт, но клиент его не читал, и при отсутствии хэша файл всё равно
 * запускался. Правило «нет хэша ⇒ отказ» живёт здесь, чтобы основной и аварийный
 * пути не разошлись снова. (аудит 2026-11-29, F-F02)
 */

export type InstallerCheck = { ok: true } | { ok: false; error: string };

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  return await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (buf) => hash.update(buf));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Сверить скачанный файл с ожидаемым хэшем.
 *
 * - `expectedSha` пуст, а `requireSha` = true ⇒ **отказ**: файла без хэша запускать нельзя.
 * - `expectedSha` пуст, а `requireSha` не задан ⇒ пропуск (так работают источники,
 *   у которых хэша нет по построению — LAN-раздача, github-fallback).
 * - Хэш есть ⇒ сверяем; расхождение ⇒ отказ.
 */
export async function verifyInstallerHash(args: {
  path: string;
  expectedSha?: string | null | undefined;
  requireSha?: boolean;
}): Promise<InstallerCheck> {
  const expected = String(args.expectedSha ?? '').trim().toLowerCase();
  if (!expected) {
    if (args.requireSha) {
      return { ok: false, error: 'installer sha256 не получен — запуск запрещён' };
    }
    return { ok: true };
  }
  let actual: string;
  try {
    actual = (await computeFileSha256(args.path)).toLowerCase();
  } catch (e) {
    return { ok: false, error: `installer sha256 не посчитан: ${String(e)}` };
  }
  if (actual !== expected) {
    return { ok: false, error: 'installer sha256 mismatch' };
  }
  return { ok: true };
}

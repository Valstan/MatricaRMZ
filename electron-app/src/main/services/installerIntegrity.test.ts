import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { computeFileSha256, verifyInstallerHash } from './installerIntegrity.js';

/**
 * Целостность файла установщика — одно правило для обоих путей обновления.
 *
 * Аварийный путь (`emergencyUpdate.ts`) раньше сверял ТОЛЬКО размер: sha256 сервер
 * отдаёт, но клиент его не читал, и файл без проверки уходил в запуск. (аудит
 * 2026-11-29, F-F02)
 */

async function fixture(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'installer-integrity-'));
  const path = join(dir, 'MatricaRMZ-Setup.exe');
  await writeFile(path, content);
  return path;
}

describe('verifyInstallerHash', () => {
  it('совпадающий хэш — файл принят', async () => {
    const path = await fixture('installer-bytes');
    const sha = await computeFileSha256(path);
    expect(await verifyInstallerHash({ path, expectedSha: sha })).toEqual({ ok: true });
  });

  it('хэш не совпал — файл отклонён', async () => {
    const path = await fixture('installer-bytes');
    const res = await verifyInstallerHash({ path, expectedSha: 'a'.repeat(64) });
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain('sha256');
  });

  it('хэша нет, а он обязателен — отказ: запускать файл без сверки нельзя', async () => {
    const path = await fixture('installer-bytes');
    const res = await verifyInstallerHash({ path, expectedSha: '', requireSha: true });
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain('не получен');
  });

  it('хэша нет и он не обязателен — пропуск (источники без хэша по построению)', async () => {
    const path = await fixture('installer-bytes');
    expect(await verifyInstallerHash({ path, expectedSha: '' })).toEqual({ ok: true });
  });

  it('файла нет — отказ, а не исключение', async () => {
    const res = await verifyInstallerHash({
      path: join(tmpdir(), 'no-such-installer.exe'),
      expectedSha: 'b'.repeat(64),
    });
    expect(res.ok).toBe(false);
  });
});

// Сторож по исходнику: аварийный путь обязан требовать хэш. Правило держится в
// `installerIntegrity.ts`, а вызов — здесь; если кто-то уберёт requireSha, тест упадёт.
describe('аварийный путь обновления требует хэш', () => {
  const source = readFileSync(new URL('./emergencyUpdate.ts', import.meta.url), 'utf8');

  it('вызывает verifyInstallerHash с requireSha', () => {
    expect(source).toContain('verifyInstallerHash');
    expect(source).toMatch(/verifyInstallerHash\(\{[\s\S]{0,200}requireSha:\s*true/);
  });

  it('берёт sha256 из метаданных сервера', () => {
    expect(source).toContain('sha256');
  });

  it('удаляет скачанный файл, если хэш не сошёлся', () => {
    expect(source).toMatch(/unlink\(destPath\)/);
  });
});

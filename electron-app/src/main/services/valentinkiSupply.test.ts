import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import sevenBin from '7zip-bin';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prepareValentinkiSupply, type ValentinkiSupply } from './valentinkiService.js';

/**
 * Поставка «Валентинок» (промт КАРМАНА #285) проверяется НА НАСТОЯЩЕМ зашитом архиве,
 * собранном тем же 7za и теми же ключами, что и боевой (`scripts/build-valentinki-zip.mjs`).
 *
 * Готовый `build/valentinki/*.zip` для этого не годится: он в .gitignore, и на чистом клоне его
 * нет — тест бы «проходил», ничего не проверяя.
 */
const PASSWORD = '111';
const stage = mkdtempSync(path.join(tmpdir(), 'valentinki-supply-test-'));
afterAll(() => rmSync(stage, { recursive: true, force: true }));

/**
 * Бинарь `7za` из `7zip-bin` приезжает в хранилище pnpm без бита запуска, и на Linux-раннере
 * `execFileSync` падает `EACCES`. Ставим его сами: пропустить тест вместо этого нельзя —
 * сторож, который «зелёный, потому что не запустился», хуже отсутствующего.
 */
function seven(): string {
  chmodSync(sevenBin.path7za, 0o755);
  return sevenBin.path7za;
}

/** Установщик «Компик» — PE-файл; нам важен только хэш и то, что он не пустой. */
function fakeSetup(): Buffer {
  const buf = Buffer.alloc(20_000);
  buf.write('MZ', 0, 'latin1');
  return buf;
}

function buildArchive(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(path.join(stage, 'case-'));
  const inner = path.join(dir, 'valentinki');
  mkdirSync(inner);
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(inner, name), body);
  const zip = path.join(dir, 'valentinki.zip');
  execFileSync(seven(), ['a', '-tzip', '-mem=ZipCrypto', `-p${PASSWORD}`, '-bso0', '-bsp0', zip, 'valentinki'], {
    cwd: dir,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return zip;
}

function manifestFor(body: Buffer, sha256?: string): string {
  return JSON.stringify({
    version: '1.7.1',
    file: 'Valentinki-Setup.exe',
    sha256: sha256 ?? createHash('sha256').update(body).digest('hex'),
    size: body.length,
    source: 'https://example.invalid/Valentinki-Setup.exe',
  });
}

function supplyFor(archivePath: string, workDir: string): ValentinkiSupply {
  return { archivePath, manifestPath: '', workDir, password: PASSWORD };
}

describe('поставка «Валентинок» распаковывается и проверяется', () => {
  let archivePath = '';
  let workDir = '';
  let setup = fakeSetup();

  beforeAll(() => {
    setup = fakeSetup();
    archivePath = buildArchive({
      'Valentinki-Setup.exe': setup,
      'valentinki-supply.json': manifestFor(setup),
    });
    workDir = mkdtempSync(path.join(tmpdir(), 'valentinki-work-'));
  }, 180_000);

  it('достаёт установщик в папку данных клиента и сверяет хэш с манифестом', async () => {
    const res = await prepareValentinkiSupply(supplyFor(archivePath, workDir));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.setupPath).toBe(path.join(workDir, 'Valentinki-Setup.exe'));
    expect(existsSync(res.setupPath)).toBe(true);
    expect(res.manifest?.version).toBe('1.7.1');
    // На диске лежит ровно то, что было в архиве.
    expect(readFileSync(res.setupPath)).toEqual(setup);
  });

  it('установщик, не совпавший с манифестом, не едет на машину', async () => {
    const wrong = buildArchive({
      'Valentinki-Setup.exe': setup,
      'valentinki-supply.json': manifestFor(setup, '0'.repeat(64)),
    });
    const res = await prepareValentinkiSupply(supplyFor(wrong, mkdtempSync(path.join(tmpdir(), 'valentinki-work-'))));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('не совпал с манифестом');
  });

  it('архив без установщика — внятная причина', async () => {
    const empty = buildArchive({ 'valentinki-supply.json': manifestFor(setup) });
    const res = await prepareValentinkiSupply(supplyFor(empty, mkdtempSync(path.join(tmpdir(), 'valentinki-work-'))));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('нет установщика');
  });

  it('неверный пароль — внятная ошибка, а не мусор на диске', async () => {
    const supply = supplyFor(archivePath, mkdtempSync(path.join(tmpdir(), 'valentinki-work-')));
    const res = await prepareValentinkiSupply({ ...supply, password: '222' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('неверный пароль архива');
  });

  it('поставки в сборке нет — клиент говорит об этом прямо', async () => {
    const res = await prepareValentinkiSupply(supplyFor('', workDir));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('не входит в эту сборку клиента');
  });
});

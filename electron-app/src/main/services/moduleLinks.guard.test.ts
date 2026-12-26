import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Сторож связей модулей (`scripts/module-watchdog/watchdog.mjs`).
 *
 * Зачем: модули обмениваются данными через контракты (поля sync-таблиц,
 * экспорты shared-домена). Если поставщик добавил поле/функцию, а связанные
 * модули об этом не знают, данные молча теряются: сервер отдаёт, клиент не
 * читает, отчёт не показывает. Карта связей и подтверждения просмотра
 * заставляют заметить изменение в том же PR.
 *
 * Тест держит два входа:
 *  1. живой репозиторий — карта и контракты не разошлись с кодом;
 *  2. фикстура — добавленное поле/функция реально роняют проверку и называют
 *     связанный модуль; подтверждение просмотра возвращает зелёный.
 *
 * Отдельный шаг CI — `.github/workflows/test.yml` («Check module links»), по
 * правилу репозитория «новый гейт = свой шаг в CI».
 */

const repoRoot = resolve(__dirname, '../../../..');
const scriptPath = join(repoRoot, 'scripts', 'module-watchdog', 'watchdog.mjs');

type Result = { code: number; out: string };

function run(args: string[]): Result {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out: stdout };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

function write(root: string, rel: string, text: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text, 'utf8');
}

function makeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'module-links-'));
  write(
    root,
    'docs/module-links.json',
    JSON.stringify(
      {
        version: 1,
        modules: [
          {
            id: 'sample-contract',
            title: 'Образец: контракт',
            owns: ['shared/src/domain/sample.ts'],
            contracts: [{ kind: 'ts-exports', source: 'shared/src/domain/sample.ts' }],
          },
          {
            id: 'sample-consumer',
            title: 'Образец: потребитель',
            owns: ['electron-app/src/main/services/sampleConsumer.ts'],
          },
        ],
        links: [],
        acks: {},
      },
      null,
      2,
    ),
  );
  write(
    root,
    'shared/src/domain/sample.ts',
    [
      'export type Sample = { id: string };',
      'export function sampleFn(input: string): string {',
      '  return input;',
      '}',
      '',
    ].join('\n'),
  );
  write(
    root,
    'electron-app/src/main/services/sampleConsumer.ts',
    [
      "import { sampleFn } from '@matricarmz/shared';",
      'export const consumer = sampleFn;',
      '',
    ].join('\n'),
  );
  return root;
}

describe('сторож связей модулей: живой репозиторий', () => {
  it('карта связей и подтверждения не разошлись с контрактами', () => {
    const result = run(['--json']);
    expect(result.code, `сторож связей нашёл расхождения:\n${result.out}`).toBe(0);
  }, 60_000);
});

describe('сторож связей модулей: фикстура', () => {
  it('новое поле и новая функция роняют проверку и называют связанный модуль', () => {
    const root = makeFixture();
    try {
      const initialAck = run(['ack', '--all', '--root', root, '--note', 'фикстура']);
      expect(initialAck.code, initialAck.out).toBe(0);
      const initiallyGreen = run(['--root', root, '--json']);
      expect(initiallyGreen.code, initiallyGreen.out).toBe(0);

      write(
        root,
        'shared/src/domain/sample.ts',
        [
          'export type Sample = { id: string; title: string };',
          'export function sampleFn(input: string): string {',
          '  return input;',
          '}',
          'export function newFn(): void {}',
          '',
        ].join('\n'),
      );

      const changed = run(['--root', root, '--json']);
      expect(changed.code, 'сторож пропустил новое поле/функцию').toBe(1);
      expect(changed.out).toContain('contract-changed');
      expect(changed.out).toContain('type:Sample.title');
      expect(changed.out).toContain('fn:newFn');
      expect(changed.out).toContain('sample-consumer');

      const ack = run(['ack', '--from', 'sample-contract', '--root', root, '--note', 'проверено']);
      expect(ack.code, ack.out).toBe(0);
      const afterAck = run(['--root', root, '--json']);
      expect(afterAck.code, afterAck.out).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('битая карта (свидетель не существует) роняет проверку с понятной причиной', () => {
    const root = makeFixture();
    try {
      run(['ack', '--all', '--root', root, '--note', 'фикстура']);
      const map = JSON.parse(readFileSync(join(root, 'docs', 'module-links.json'), 'utf8')) as {
        links: Array<{ evidence: string[] }>;
      };
      map.links[0]!.evidence = ['electron-app/src/main/services/missing.ts'];
      writeFileSync(join(root, 'docs', 'module-links.json'), JSON.stringify(map, null, 2), 'utf8');

      const broken = run(['--root', root, '--json']);
      expect(broken.code).toBe(1);
      expect(broken.out).toContain('evidence-missing');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

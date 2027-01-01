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

// M246: прогон сторожа по живому репозиторию — подготовка, а не проверка.
// В теле теста под общей нагрузкой монорепо-прогона он не укладывался в 60 с.
const liveRepoCheck = run(['--json']);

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
            id: 'http-contract',
            title: 'Образец: HTTP-контракт',
            owns: ['backend-api/src/app.ts', 'backend-api/src/routes/'],
            contracts: [
              {
                kind: 'http-routes',
                source: 'backend-api/src/app.ts',
                routesDir: 'backend-api/src/routes',
              },
            ],
          },
          {
            id: 'ipc-contract',
            title: 'Образец: IPC-контракт',
            owns: ['electron-app/src/main/ipc/register/'],
            contracts: [{ kind: 'ipc-channels', source: 'electron-app/src/main/ipc/register' }],
          },
          {
            id: 'sample-consumer',
            title: 'Образец: потребитель',
            owns: ['electron-app/src/main/services/', 'electron-app/src/preload/'],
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
  write(
    root,
    'backend-api/src/app.ts',
    [
      "import { Router } from 'express';",
      "import { itemsRouter } from './routes/items.js';",
      'const app = Router();',
      "app.use('/api', itemsRouter);",
      'export default app;',
      '',
    ].join('\n'),
  );
  write(
    root,
    'backend-api/src/routes/items.ts',
    [
      "import { Router } from 'express';",
      'export const itemsRouter = Router();',
      "itemsRouter.get('/items', (_req, _res) => {});",
      '',
    ].join('\n'),
  );
  write(
    root,
    'electron-app/src/main/services/httpConsumer.ts',
    ["export const itemsPath = '/api/items';", ''].join('\n'),
  );
  write(
    root,
    'electron-app/src/main/ipc/register/sample.ts',
    [
      "import { ipcMain } from 'electron';",
      "ipcMain.handle('sample:list', () => []);",
      '',
    ].join('\n'),
  );
  write(
    root,
    'electron-app/src/preload/index.ts',
    [
      "import { ipcRenderer } from 'electron';",
      "export const list = () => ipcRenderer.invoke('sample:list');",
      '',
    ].join('\n'),
  );
  return root;
}

describe('сторож связей модулей: живой репозиторий', () => {
  it('карта связей и подтверждения не разошлись с контрактами', () => {
    expect(liveRepoCheck.code, `сторож связей нашёл расхождения:\n${liveRepoCheck.out}`).toBe(0);
  });
});

// M246: подготовка фикстур — на этапе импорта файла, не в измеряемой части теста.
// Под общей нагрузкой монорепо-прогона прогоны watchdog внутри тела теста не
// укладывались в 5-секундный бюджет.
function scenarioFieldChange() {
  const root = makeFixture();
  try {
    const initialAck = run(['ack', '--all', '--root', root, '--note', 'фикстура']);
    const initiallyGreen = run(['--root', root, '--json']);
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
    const ackAttempt = run(['ack', '--from', 'sample-contract', '--root', root, '--note', 'проверено']);
    const afterAck = run(['--root', root, '--json']);
    return { initialAck, initiallyGreen, changed, ackAttempt, afterAck };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function scenarioRouteAndIpc() {
  const root = makeFixture();
  try {
    const initialAck = run(['ack', '--all', '--root', root, '--note', 'фикстура']);
    const initiallyGreen = run(['--root', root, '--json']);
    const itemsPath = join(root, 'backend-api', 'src', 'routes', 'items.ts');
    writeFileSync(
      itemsPath,
      `${readFileSync(itemsPath, 'utf8')}itemsRouter.post('/items', (_req, _res) => {});\n`,
      'utf8',
    );
    const registerPath = join(root, 'electron-app', 'src', 'main', 'ipc', 'register', 'sample.ts');
    writeFileSync(
      registerPath,
      `${readFileSync(registerPath, 'utf8')}ipcMain.handle('sample:update', () => []);\n`,
      'utf8',
    );
    const changed = run(['--root', root, '--json']);
    const ackHttp = run(['ack', '--from', 'http-contract', '--root', root, '--note', 'проверено']);
    const ackIpc = run(['ack', '--from', 'ipc-contract', '--root', root, '--note', 'проверено']);
    const afterAck = run(['--root', root, '--json']);
    return { initialAck, initiallyGreen, changed, ackHttp, ackIpc, afterAck };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function scenarioSuggest() {
  const root = makeFixture();
  try {
    write(root, 'shared/src/domain/fresh.ts', 'export function fresh(): void {}\n');
    const suggested = run(['suggest', 'shared/src/domain/fresh.ts', '--root', root, '--json']);
    const written = run(['suggest', 'shared/src/domain/fresh.ts', '--root', root, '--write', '--json']);
    const map = JSON.parse(readFileSync(join(root, 'docs', 'module-links.json'), 'utf8')) as {
      modules: Array<{ id: string }>;
    };
    const freshInMap = map.modules.some((module) => module.id === 'fresh-contract');
    return { suggested, written, freshInMap };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function scenarioBrokenMap() {
  const root = makeFixture();
  try {
    run(['ack', '--all', '--root', root, '--note', 'фикстура']);
    const map = JSON.parse(readFileSync(join(root, 'docs', 'module-links.json'), 'utf8')) as {
      links: Array<{ evidence: string[] }>;
    };
    map.links[0]!.evidence = ['electron-app/src/main/services/missing.ts'];
    writeFileSync(join(root, 'docs', 'module-links.json'), JSON.stringify(map, null, 2), 'utf8');
    const broken = run(['--root', root, '--json']);
    return { broken };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const fieldChange = scenarioFieldChange();
const routeAndIpc = scenarioRouteAndIpc();
const suggest = scenarioSuggest();
const brokenMap = scenarioBrokenMap();

describe('сторож связей модулей: фикстура', () => {
  it('новое поле и новая функция роняют проверку и называют связанный модуль', () => {
    expect(fieldChange.initialAck.code, fieldChange.initialAck.out).toBe(0);
    expect(fieldChange.initiallyGreen.code, fieldChange.initiallyGreen.out).toBe(0);
    expect(fieldChange.changed.code, 'сторож пропустил новое поле/функцию').toBe(1);
    expect(fieldChange.changed.out).toContain('contract-changed');
    expect(fieldChange.changed.out).toContain('type:Sample.title');
    expect(fieldChange.changed.out).toContain('fn:newFn');
    expect(fieldChange.changed.out).toContain('sample-consumer');
    expect(fieldChange.ackAttempt.code, fieldChange.ackAttempt.out).toBe(0);
    expect(fieldChange.afterAck.code, fieldChange.afterAck.out).toBe(0);
  });

  it('новый HTTP-маршрут и новый IPC-канал роняют проверку и называют связанный модуль', () => {
    expect(routeAndIpc.initialAck.code, routeAndIpc.initialAck.out).toBe(0);
    expect(routeAndIpc.initiallyGreen.code, routeAndIpc.initiallyGreen.out).toBe(0);
    expect(routeAndIpc.changed.code, 'сторож пропустил новый маршрут/канал').toBe(1);
    expect(routeAndIpc.changed.out).toContain('contract-changed');
    expect(routeAndIpc.changed.out).toContain('http:POST /api/items');
    expect(routeAndIpc.changed.out).toContain('ipc:sample:update');
    expect(routeAndIpc.changed.out).toContain('http-contract');
    expect(routeAndIpc.changed.out).toContain('ipc-contract');
    expect(routeAndIpc.changed.out).toContain('sample-consumer');
    expect(routeAndIpc.ackHttp.code).toBe(0);
    expect(routeAndIpc.ackIpc.code).toBe(0);
    expect(routeAndIpc.afterAck.code, routeAndIpc.afterAck.out).toBe(0);
  });

  it('suggest генерирует строку карты для нового shared-файла и умеет дописать её', () => {
    expect(suggest.suggested.code, suggest.suggested.out).toBe(0);
    const parsed = JSON.parse(suggest.suggested.out) as {
      rows: Array<{ id: string; owns: string[]; contracts: Array<{ kind: string; source: string }> }>;
    };
    expect(parsed.rows[0]?.id).toBe('fresh-contract');
    expect(parsed.rows[0]?.owns).toEqual(['shared/src/domain/fresh.ts']);
    expect(parsed.rows[0]?.contracts[0]).toEqual({
      kind: 'ts-exports',
      source: 'shared/src/domain/fresh.ts',
    });
    expect(suggest.written.code, suggest.written.out).toBe(0);
    expect(suggest.freshInMap).toBe(true);
  });

  it('битая карта (свидетель не существует) роняет проверку с понятной причиной', () => {
    expect(brokenMap.broken.code).toBe(1);
    expect(brokenMap.broken.out).toContain('evidence-missing');
  });
});

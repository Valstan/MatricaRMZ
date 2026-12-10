// Гейт версии веб-оболочки: оператор должен видеть версию, а не заглушку.
//
// ЧТО БЫЛО. Сборщик подставляет версию через `define` — а `define` заменяет
// ГОЛЫЙ идентификатор (`__MATRICA_APP_VERSION__`), но не обращение к свойству
// (`globalThis.__MATRICA_APP_VERSION__`). Веб-оболочка читала версию именно
// свойством ⇒ получала заглушку «0.0.0-web» и показывала её в шапке. На
// проде это выглядело как «версия есть», а на самом деле версии не было —
// оператор не знал, какая версия открыта.
//
// ОБРАЗЕЦ. Планшет (`android-app/src/main.tsx`) читает версию голым
// идентификатором — там подстановка работает.
//
// ПОЧЕМУ ГЕЙТ. Поломка тихая: страница открывается, всё работает, а версия
// «0.0.0-web». Глазами на стенде это не видно (там тоже заглушка), и без
// гейта вернётся молча.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../../..');

const SHELL = readFileSync(resolve(REPO, 'web-admin/src/web/main.tsx'), 'utf8').replace(/\r\n/g, '\n');
const BUILD = readFileSync(resolve(REPO, 'web-admin/vite.shell.config.ts'), 'utf8').replace(/\r\n/g, '\n');

describe('версия веб-оболочки', () => {
  it('сборщик подставляет версию и адрес сервера', () => {
    expect(BUILD).toContain('__MATRICA_APP_VERSION__');
    expect(BUILD).toContain('__MATRICA_DEFAULT_API_BASE_URL__');
  });

  it('оболочка кладёт версию сборки в globalThis — её читает и ядро, и рендерер', () => {
    // Присваивание ГОЛЫМ идентификатором: только его `define` и заменяет.
    expect(
      SHELL,
      'веб-оболочка не кладёт версию сборки в globalThis — оператор увидит заглушку',
    ).toContain('__MATRICA_APP_VERSION__ = __MATRICA_APP_VERSION__');
    expect(SHELL).toContain('__MATRICA_DEFAULT_API_BASE_URL__ = __MATRICA_DEFAULT_API_BASE_URL__');
  });

  it('версия не читается через свойство globalThis в одиночку — это и есть поломка', () => {
    // Чтение свойства без присваивания = подстановка не сработала: и вернётся
    // заглушка «0.0.0-web» вместо версии релиза.
    const reads = SHELL.match(/\?\? '0\.0\.0-web'/g) ?? [];
    expect(reads, 'веб-оболочка всё ещё падает на заглушку версии').toEqual([]);
  });
});

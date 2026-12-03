/**
 * Сторож: строка, которую сервер разобрал, не возвращается в очередь.
 *
 * Промт КАРМАНА #1033 (машина PC76, 03.12.2026): очередь отправки не уменьшалась
 * никогда — строка, отвергнутая сервером как устаревшая, ходила по кругу
 * «pending → отвергнута → pending», и тревога «очередь застряла» поднималась снова
 * и снова.
 *
 * Проверка по исходнику: правило живёт в `sync/settledRows.ts` (его проверяет
 * `settledRows.test.ts`), а вот СПИЧКА в `syncService.ts` может отвалиться
 * незаметно — и тогда круг вернётся, а тесты модуля останутся зелёными.
 *
 * Три места, где нужна спичка:
 *  1. ветка «сервер отверг как устаревшее» — запоминает строку;
 *  2. самолечение «отправлено, но не подтверждено» — фильтрует запомненные;
 *  3. ветка «сервер принял» — отпускает запомненные.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SERVICE = readFileSync(fileURLToPath(new URL('../syncService.ts', import.meta.url)), 'utf8');

describe('сторож: разобранная сервером строка не ходит по кругу (промт КАРМАНА #1033)', () => {
  it('отказ «серверная копия новее» запоминается — иначе самолечение вернёт строку', () => {
    const idx = SERVICE.indexOf('push superseded rows cleared from pending');
    expect(idx, 'в syncService.ts нет ветки «сервер отверг как устаревшее»').toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 2000), idx + 200);
    expect(scope, 'отвергнутую строку надо запомнить (rememberSettledRows)').toContain('rememberSettledRows(');
  });

  it('самолечение фильтрует запомненные строки — иначе круг вернётся', () => {
    const idx = SERVICE.indexOf('push requeue unconfirmed rows');
    expect(idx, 'в syncService.ts нет самолечения «отправлено, но не подтверждено»').toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 2500), idx + 200);
    expect(scope, 'самолечение должно отбирать строки через pickRowsToRequeue').toContain('pickRowsToRequeue(');
    expect(scope, 'самолечение должно знать про разобранные строки').toContain('settledIdsForTable(');
  });

  it('принятая сервером строка отпускается — иначе её не вытащит самолечение', () => {
    const idx = SERVICE.indexOf('push settled rows forgotten');
    expect(idx, 'нет ветки «сервер принял строку — память отпускает»').toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 2000), idx + 200);
    expect(scope, 'принятая строка должна уходить из памяти (forgetSettledRows)').toContain('forgetSettledRows(');
  });

  it('память лежит в базе, а не в памяти процесса — перезапуск её не стирает', () => {
    expect(SERVICE, 'память разобранных строк должна быть в базе').toContain('SettingsKey.SyncSettledRows');
  });
});

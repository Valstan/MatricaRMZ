import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож: отказ на клиенте виден в `client-*.log`.
 *
 * Промт КАРМАНА #883, п.10: в клиентских логах (253 строки за 21.11–30.11) не
 * было НИ ОДНОЙ строки про синхронизацию — провал на машине не видел ни
 * оператор, ни дежурный, пока тот не зайдёт на серверные инструменты.
 *
 * Строка об отказе несёт: МАШИНУ, ТАБЛИЦУ, СТРОКУ и ПРИЧИНУ (словами). Проверка
 * по исходнику: лог-функция клиента тянет пол-приложения, а строкой в логе
 * интересует именно формат.
 *
 * Проверять поведением здесь нельзя: клиентский лог уходит на сервер отдельным
 * маршрутом, и подъём стенда ради проверки формата строки — дороже самой правки.
 */
const SERVICE = readFileSync(fileURLToPath(new URL('../syncService.ts', import.meta.url)), 'utf8');

describe('отказ на клиенте виден в client-*.log', () => {
  it('при отказе сервера пишется строка в лог клиента (logMessage, а не только в локальный лог)', () => {
    const idx = SERVICE.indexOf('push refused');
    expect(idx, 'в syncService.ts нет строки об отказе в push').toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 1200), idx + 1200);
    expect(scope, 'отказ должен уходить в logMessage — только он уезжает на сервер в client-*.log').toContain(
      'logMessage(',
    );
    expect(scope, 'в отказе должна быть машина').toContain('clientId');
  });

  it('строка об отказе называет таблицу, строку и причину', () => {
    const idx = SERVICE.indexOf('push refused');
    expect(idx).toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 1500), idx + 1500);
    // Причина — словами (`describeSyncSkipReason`), а не кодом.
    expect(scope, 'причина отказа должна читаться словами').toContain('describeSyncSkipReason');
    // Таблица и строка: формат `таблица:строка — причина`.
    expect(scope, 'строка отказа должна называть таблицу и строку').toMatch(/\$\{row\.table\}:\$\{row\.row_id\}/);
  });

  it('постоянный отказ в карантин уходит с причиной — оператор должен знать, что делать', () => {
    const idx = SERVICE.indexOf('sync permanent rejections');
    expect(idx, 'нет доклада о постоянных отказах').toBeGreaterThan(-1);
    const scope = SERVICE.slice(Math.max(0, idx - 800), idx + 1200);
    expect(scope, 'постоянный отказ должен нести причину').toContain('describeSyncSkipReason');
  });
});

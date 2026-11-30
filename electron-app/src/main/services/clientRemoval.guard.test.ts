import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CLIENT_TRACE_RELATIVE_PATH, CLIENT_USER_DATA_RELATIVE_PATH } from '@matricarmz/shared';

/**
 * Сторож: снятие установки и снятие клиента снимают ОДНУ И ТУ ЖЕ папку (промт
 * КАРМАНА #287).
 *
 * Деинсталлятор (NSIS) и главный процесс (сервис уборки) должны знать один путь
 * данных клиента. Разъедутся — снятие установки перестанет убирать материалы, а
 * сервис уборки станет снимать не то. Сторож держит их вместе.
 *
 * Здесь же — проверка на переименование пакета: путь `userData` выводится
 * Electron'ом из ИМЕНИ пакета (`@matricarmz/electron-app`), и его смена увела бы
 * каждую машину парка на пустой каталог (см. комментарий в `installer.nsh`).
 */
const ELECTRON_APP_ROOT = join(__dirname, '..', '..', '..');
const INSTALLER_PATH = join(ELECTRON_APP_ROOT, 'installer', 'installer.nsh');
const PACKAGE_PATH = join(ELECTRON_APP_ROOT, 'package.json');

function readInstaller(): string {
  return readFileSync(INSTALLER_PATH, 'utf8');
}

describe('снятие установки снимает ту же папку данных, что и сервис уборки', () => {
  it('имя пакета по-прежнему даёт путь данных клиента из контракта', () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8')) as { name?: string };
    expect(pkg.name).toBe(CLIENT_USER_DATA_RELATIVE_PATH);
  });

  it('деинсталлятор сносит папку данных клиента', () => {
    const installer = readInstaller();
    // Путь в NSIS — с обратными слэшами, контракт — со слэшем.
    const winPath = `\\${CLIENT_USER_DATA_RELATIVE_PATH.replaceAll('/', '\\')}`;
    expect(installer).toContain(`RMDir /r "$APPDATA${winPath}"`);
  });

  it('снос материалов — только при настоящем удалении, а не при обновлении', () => {
    const installer = readInstaller();
    const macroStart = installer.indexOf('!macro RemoveWatchdog');
    expect(macroStart).toBeGreaterThan(-1);
    const guarded = installer.indexOf('${ifNot} ${isUpdated}', macroStart);
    const materials = installer.indexOf('RMDir /r "$APPDATA\\@matricarmz\\electron-app"', macroStart);
    const guardEnd = installer.indexOf('${endIf}', macroStart);
    expect(guarded).toBeGreaterThan(-1);
    expect(materials).toBeGreaterThan(guarded);
    expect(materials).toBeLessThan(guardEnd);
  });

  it('ledger-ключ клиента переживает снятие установки', () => {
    const installer = readInstaller();
    expect(installer).toContain('ledger-client-key.json');
    // Ключ выносится ДО сноса папки и клиент возвращает его на месте.
    const copy = installer.indexOf('CopyFiles /SILENT "$APPDATA\\@matricarmz\\electron-app\\ledger-client-key.json"');
    const wipe = installer.indexOf('RMDir /r "$APPDATA\\@matricarmz\\electron-app"');
    expect(copy).toBeGreaterThan(-1);
    expect(copy).toBeLessThan(wipe);
  });

  it('без ledger-ключа папка сносится всё равно — иначе старые материалы остались бы навсегда', () => {
    const installer = readInstaller();
    const noKey = installer.indexOf('clientNoLedgerKey:');
    expect(noKey, 'ветки «ключа нет» в деинсталляторе нет').toBeGreaterThan(-1);
    // Ветка «ключа нет» тоже сносит папку данных.
    const afterNoKey = installer.slice(noKey, noKey + 400);
    expect(afterNoKey).toContain('RMDir /r "$APPDATA\\@matricarmz\\electron-app"');
  });

  it('папка следа клиента (сторож и личность) не сносится целиком', () => {
    const installer = readInstaller();
    // Личность клиента (client-id.json) переживает снятие: без неё переустановка
    // родила бы призрака в админке.
    expect(installer).not.toContain(`RMDir /r "$APPDATA\\${CLIENT_TRACE_RELATIVE_PATH}"`);
  });
});

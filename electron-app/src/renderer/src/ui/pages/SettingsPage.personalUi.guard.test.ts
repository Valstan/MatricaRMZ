import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Личные настройки интерфейса оператора (владелец 29.12.2026).
 *
 * Раньше сервер умел хранить настройки по пользователю (`/auth/ui-settings`), но
 * десктоп их не спрашивал: масштаб/шрифты/отступы видел только суперадмин.
 * Скрепы держат цепочку IPC → preload → типы → экран, чтобы она не оборвалась молча.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const SETTINGS_IPC = src('../../../../main/ipc/register/settings.ts');
const PRELOAD = src('../../../../preload/index.ts');
const TYPES = src('../../../../../../shared/src/ipc/types.ts');
const PAGE = src('./SettingsPage.tsx');

describe('личные настройки интерфейса оператора', () => {
  it('главный процесс читает и пишет личные настройки по /auth/ui-settings', () => {
    expect(SETTINGS_IPC).toContain("path: '/auth/ui-settings'");
    expect(SETTINGS_IPC).toContain("ipcMain.handle('ui:control:setUser'");
    expect(SETTINGS_IPC).toContain('userSettings');
    expect(SETTINGS_IPC).toContain('mergeUiControlSettings(globalDefaults, userSettings)');
  });

  it('IPC-канал есть в preload и в общих типах', () => {
    expect(PRELOAD).toContain("ipcRenderer.invoke('ui:control:setUser'");
    expect(TYPES).toContain('uiControlSetUser');
    expect(TYPES).toContain('userSettings: UiControlSettings | null');
  });

  it('экран настроек показывает личный масштаб, шрифты и отступы, не только суперадмину', () => {
    expect(PAGE).toContain('Мой масштаб интерфейса');
    expect(PAGE).toContain('Размер кнопок и полей');
    expect(PAGE).toContain('Шрифт списков');
    expect(PAGE).toContain('Шрифт карточек');
    expect(PAGE).toContain('Отступы строк списка (вверху/внизу)');
    expect(PAGE).toContain('rowPaddingY');
    expect(PAGE).toContain('uiControlSetUser');
    // Глобальный масштаб программы остаётся за суперадмином.
    expect(PAGE).toContain('{isSuperadmin && globalUiDefaults && (');
  });
});

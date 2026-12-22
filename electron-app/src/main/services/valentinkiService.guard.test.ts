import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож: контур отдельной программы «Валентинки» **вырезан** (переход на натив, 21.12.2026).
 *
 * Что держит сторож:
 *  * в сборке нет ни поставки, ни установщика, ни гейта поставки — оформление рисует
 *    нативный оверлей клиента;
 *  * в клиенте нет каналов «поставить» и «проверить обновления» — вместо них решение
 *    оператора по прежней программе;
 *  * чистка прежней программы при УДАЛЕНИИ клиента остаётся (на один релиз) и не трогает
 *    `settings.ini` — это выбор оператора, и его читает нативный оверлей.
 *
 * Проверки по строкам файлов — потому что поломка тут не в алгоритме, а в «проводка есть, а
 * кнопки нет» (или наоборот): такое разъезжается молча, пока не придёт оператор с парка.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

function exists(rel: string): boolean {
  return existsSync(fileURLToPath(new URL(rel, import.meta.url)));
}

const SERVICE = src('./valentinkiService.ts');
const LEGACY = src('./valentinkiLegacy.ts');
const DIALOG = src('../../renderer/src/ui/components/ClientOpsDialog.tsx');
const SETTINGS = src('../../renderer/src/ui/pages/SettingsPage.tsx');
const SHARED_STATE = src('../../../../shared/src/domain/valentinkiState.ts');
const IPC = src('../ipc/register/clientOps.ts');
const PRELOAD = src('../../preload/index.ts');
const TYPES = src('../../../../shared/src/ipc/types.ts');
const MAIN = src('../index.ts');
const BEFORE_PACK = src('../../../build/before-pack.cjs');
const INSTALLER = src('../../../installer/installer.nsh');
const AGENTS = src('../../../../AGENTS.md');
const RELEASE_WORKFLOW = src('../../../../.github/workflows/release-electron-windows.yml');
const PKG = JSON.parse(src('../../../package.json')) as {
  scripts: Record<string, string>;
  build: { win: { extraResources: Array<{ from: string; to: string }> } };
};

describe('сборка: поставки отдельной программы в ней нет', () => {
  it('сборщик поставки, гейт и манифест удалены из проекта', () => {
    expect(exists('../../../scripts/build-valentinki-zip.mjs'), 'сборщик поставки на месте').toBe(false);
    expect(exists('../../../scripts/check-valentinki-supply.mjs'), 'гейт поставки на месте').toBe(false);
    expect(exists('../../../scripts/valentinki-release-meta.json'), 'манифест поставки на месте').toBe(false);
    expect(exists('./valentinkiRelease.ts'), 'модуль проверки релизов на месте').toBe(false);
  });

  it('в релизной сборке нет ни архива поставки, ни манифеста', () => {
    const resources = PKG.build.win.extraResources.map((r) => r.to);
    expect(resources).not.toContain('valentinki.zip');
    expect(resources).not.toContain('valentinki-supply.json');
  });

  it('скрипта сборки поставки больше нет', () => {
    expect(PKG.scripts['build:valentinki']).toBeUndefined();
  });

  it('хук упаковки ничего не собирает про оформление', () => {
    // Проверяем вызовы, а не слово «valentinki»: в хуке есть комментарий о том, что оформление
    // рисует натив, и он правдив.
    expect(BEFORE_PACK).not.toContain('build-valentinki-zip.mjs');
    expect(BEFORE_PACK).not.toContain('check-valentinki-supply.mjs');
    expect(BEFORE_PACK).not.toContain('MATRICA_VALENTINKI');
  });

  it('в релизном workflow нет ни сборки, ни гейта поставки', () => {
    expect(RELEASE_WORKFLOW).not.toContain('Build Valentinki supply');
    expect(RELEASE_WORKFLOW).not.toContain('Verify Valentinki supply is current');
    expect(RELEASE_WORKFLOW).not.toContain('MATRICA_VALENTINKI');
    expect(RELEASE_WORKFLOW).not.toContain('check-valentinki-supply.mjs');
  });

  it('в правилах релиза шаг поставки заменён на честное описание', () => {
    expect(AGENTS).not.toContain('build-valentinki-zip.mjs');
    expect(AGENTS).not.toContain('check-valentinki-supply.mjs');
    expect(AGENTS).toContain('нативный оверлей');
  });
});

describe('клиент: прежнего контура в нём нет', () => {
  it('сервис не ставит и не запускает отдельную программу', () => {
    expect(SERVICE).not.toContain('installValentinki');
    expect(SERVICE).not.toContain('checkValentinkiRelease');
    expect(SERVICE).not.toContain('valentinkiSupply');
    expect(SERVICE).not.toContain('runSilentInstall');
    expect(SERVICE).not.toContain('startValentinki(');
    // Нативная часть — на месте.
    expect(SERVICE).toContain('prepareValentinkiNative');
    expect(SERVICE).toContain('chooseValentinkiLegacy');
    expect(SERVICE).toContain('launchValentinkiNative');
  });

  it('разовый переход живёт в отдельном модуле и сносит обе раскладки', () => {
    expect(LEGACY).toContain('findLegacyInstallDirs');
    expect(LEGACY).toContain('removeLegacyValentinki');
    expect(LEGACY).toContain('valentinkiAutostartShortcutPath');
    // Настройки прежней программы переживают переход.
    expect(LEGACY).toContain('settings.ini');
  });

  it('каналов «поставить» и «проверить обновления» больше нет', () => {
    expect(IPC).not.toContain('clientOps:valentinki:install');
    expect(IPC).not.toContain('clientOps:valentinki:check-release');
    expect(PRELOAD).not.toContain('clientOps:valentinki:install');
    expect(PRELOAD).not.toContain('clientOps:valentinki:check-release');
    expect(PRELOAD).not.toContain('checkRelease');
  });

  it('вместо них — решение оператора и нативные ручки', () => {
    expect(IPC).toContain('clientOps:valentinki:legacy-choice');
    expect(IPC).toContain('clientOps:valentinki:launch');
    expect(IPC).toContain('clientOps:valentinki:stop');
    expect(PRELOAD).toContain('legacyChoice');
    expect(PRELOAD).toContain('clientOps:valentinki:legacy-choice');
  });

  it('при старте клиента — только натив, без сверки релизов прежней программы', () => {
    expect(MAIN).not.toContain('ensureValentinkiOnBoot');
    expect(MAIN).not.toContain('checkValentinkiReleaseInBackground');
    expect(MAIN).not.toContain('VALENTINKI_RELEASE_CHECK_INTERVAL_MS');
    expect(MAIN).toContain('startValentinkiNativeOnBoot');
  });

  it('интерфейс не обещает то, чего больше нет', () => {
    expect(SETTINGS).not.toContain('clientOps.valentinki.install');
    expect(SETTINGS).not.toContain('clientOps.valentinki.checkRelease');
    expect(DIALOG).not.toContain('clientOps.valentinki.install');
    expect(DIALOG).not.toContain('clientOps.valentinki.checkRelease');
    // Решение оператора показано в обоих окнах.
    expect(SETTINGS).toContain('legacyChoice');
    expect(DIALOG).toContain('legacyChoice');
  });

  it('кнопка запуска оформления спрятана, пока решение по прежней программе не принято', () => {
    // Иначе кнопка обещала бы отказ: натив включать, пока прежняя программа стоит, нельзя.
    expect(SETTINGS).toContain('canStartOverlay');
    expect(DIALOG).toContain('canStartOverlay');
  });

  it('типы прежнего контура удалены из общего пакета', () => {
    expect(TYPES).not.toContain('ValentinkiInstallResult');
    expect(TYPES).not.toContain('ValentinkiEnsureResult');
    expect(TYPES).not.toContain('ValentinkiReleaseInfo');
    expect(TYPES).not.toContain('ValentinkiReleaseCheckResult');
    expect(TYPES).not.toContain('ValentinkiOverlayStatus');
    expect(TYPES).not.toContain('autoNeonSupported');
    // Новая форма состояния — на месте.
    expect(TYPES).toContain('ValentinkiLegacyChoice');
    expect(SHARED_STATE).not.toContain('EMPTY_VALENTINKI_RELEASE');
  });
});

describe('чистка прежней программы: остаётся, но настройки не трогает', () => {
  it('при удалении клиента прежняя программа и её ярлыки убираются', () => {
    expect(INSTALLER).toContain('RemoveValentinki');
    expect(INSTALLER).toContain('Delete "$SMSTARTUP\\Валентинки.lnk"');
    expect(INSTALLER).toContain('RMDir /r "$LOCALAPPDATA\\Programs\\Валентинки"');
  });

  it('файл настроек прежней программы не сносится — это выбор оператора', () => {
    expect(INSTALLER).not.toContain('RMDir /r "$LOCALAPPDATA\\Валентинки"');
  });

  it('чистка при ОБНОВЛЕНИИ не идёт: автозапуск прежней программы нужен её «оставить»', () => {
    // Деинсталлятор выполняется и при апдейте. Если бы он сносил ярлык автозапуска прежней
    // программы до решения оператора, то на ветке «Оставить отдельную программу» осталась бы
    // установленная, но не запускающаяся программа. Снос делает клиент — по явному выбору.
    const macro = INSTALLER.slice(INSTALLER.indexOf('!macro RemoveValentinki'));
    expect(macro).toContain('${ifNot} ${isUpdated}');
  });
});

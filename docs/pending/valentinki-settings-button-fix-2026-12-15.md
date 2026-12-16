# 🔴 «Валентинки»: кнопка «Открыть настройки «Валентинок»» не уводит в установщик; установка — только по явной кнопке 🗓 since:2026-12-15

**Статус:** код и живая приёмка сделаны; PR [#2464](https://github.com/Valstan/MatricaRMZ/pull/2464) открыт — ждёт выкатки и отключения Defender
**Заведено:** 15.12.2026 (жалоба владельца на боевой машине PC79)
**Где сделано:** `electron-app/src/main/services/valentinkiService.ts` (`resolveValentinkiInstall`, `openValentinkiSettings`, `installValentinki`, `readValentinkiRegistryInstallDir`), `electron-app/src/main/ipc/register/clientOps.ts` (каналы `clientOps:valentinki:launch` и новый `clientOps:valentinki:install`), `electron-app/src/preload/index.ts`, `shared/src/ipc/types.ts`, `electron-app/src/renderer/src/ui/pages/SettingsPage.tsx`, `electron-app/src/renderer/src/ui/components/ClientOpsDialog.tsx`, `electron-app/src/main/index.ts` (постановка на старте), `android-app/src/core/tabletDomains.ts` (отказ на планшете), сценарий `.claude/skills/verifier-electron/scripts/cdp-valentinki-settings.mjs`
**Отчёт нитки:** [`reports/valentinki-settings-button-fix-2026-12-15.md`](../reports/valentinki-settings-button-fix-2026-12-15.md)

## Что было

Клик по «Открыть настройки «Валентинок»» вместо окна с галочками уводил в **установщик новой
версии** и падал с «не удалось запустить установщик „Валентинок“: … — UNKNOWN: spawn UNKNOWN».
Причина была не в антивирусе: два разных действия оператора («показать окно» и «поставить
программу заново») были слиты в одну функцию `launchValentinki` — клик по кнопке настроек
молча уходил в `reinstallValentinki` (распаковать установщик → снести прежнюю копию → `spawn`).

## Что сделано

1. **Наличие программы — по факту:** запись самой программы в реестре
   (`HKCU\Software\Валентинки\InstallDir`) → каталог установки клиента → прежний каталог;
   проверяется файл менеджера `Валентинки.exe`, а не наличие установщика в поставке.
2. **Два действия вместо одного:** `openValentinkiSettings` (окно; установщик не запускается
   **ни в одной ветке**) и `installValentinki` (явная кнопка «Установить оформление» — только
   она запускает установщик). При отсутствии программы — честный отказ `needsInstall: true`.
3. **Проверка обновлений:** при актуальной версии печатает «Установлена актуальная версия
   (1.22.0)»; недостающее оформление **ставит из поставки клиента** (сеть не нужна) — как
   и просил владелец в PR #2462; в ответе теперь два разных признака: `installed` (факт:
   программа на месте) и `installedNow` (эта проверка поставила).
4. **Постановка на старте клиента больше не ставит:** в журнал пишется факт
   (`already-installed` / `not-installed`).
5. **Гейты:** `valentinkiService.test.ts` и `valentinkiService.guard.test.ts` (128 тестов на
   четыре файла — зелёные), `valentinkiService.guard.test.ts` — сторож по исходнику: на пути
   «открыть настройки» установщика быть не должно, а проверка обновлений при свежем релизе
   обязана только сообщать (забор установщика и установка — за пределами этого пути).
6. **Живая CDP-приёмка (15.12.2026, 15:47–15:50):** 13/13 PASS расширенным сценарием
   `cdp-valentinki-settings.mjs` — кнопка открыла окно, установщик не запускался (в списке задач
   нет `Valentinki-Setup`, отметки сбоя не появилось), проверка обновлений напечатала «Установлена
   актуальная версия (1.22.0)». Гейты: `typecheck`, `typecheck:test`, `lint` — зелёные.

## Что мешало приёмке (факты)

**Microsoft Defender** снимает файлы «Валентинок» прямо во время приёмки (ThreatID
`2147927549`, 13 срабатываний 15.12.2026):

| Время | Что |
|---|---|
| 09:02–14:29 (×10) | `%APPDATA%\@matricarmz\electron-app\Валентинки\Valentinki-Setup.exe` → `[MSILRES:payload.focus]` — **файла на диске нет** |
| 15:15:35, 15:16:03 | `%LOCALAPPDATA%\Temp\valentinki-zip-*\valentinki\Valentinki-Setup.exe` |
| 15:32:08, 15:32:24 | `TaskbarFocus.exe` в папке установки стенда — `ActionSuccess=False` (занят) |
| 15:32:39 | тот же `TaskbarFocus.exe` + `%LOCALAPPDATA%\Temp\ValentinkiUpdate\Valentinki-Setup.exe` — `ActionSuccess=True`, **файл снят** |

Состояние Defender (read-only, без прав администратора): `RealTimeProtectionEnabled=True`,
`AntivirusEnabled=True`, `IsTamperProtected=True` — на момент прогона **ещё не отключён**.

## Что осталось за владельцем

1. **Отключить Defender** — `C:\Users\valstan\bin\disable_defender.ps1` (с правами
   администратора; UAC от агента не проходит). Пока он не выполнен, установщик на машине снимается
   при появлении, а утилиты оформления (например `TaskbarFocus.exe`) исчезают из установленного
   набора ⇒ оформление ставится не полностью.
2. **Полевая приёмка на парке** — новая семантика (кнопка настроек не ставит; установка только
   по явной кнопке) глазами оператора; на боевой машине у владельца программа снята Defender'ом,
   поэтому «честный отказ + кнопка „Установить оформление“» надо увидеть своими глазами.
3. **Отдельная кнопка установки** запускает неподписанный `.exe` — без отключения Defender
   (или исключений) установка на боевой машине не завершится. Это ожидаемо: установка теперь
   только по явному действию оператора.

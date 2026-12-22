; NSIS customization for a one-click installer with progress only.

!include "MUI2.nsh"

; Show install progress page.
!insertmacro MUI_PAGE_INSTFILES

; Возвращает "1", если клиент запущен, иначе "0".
;
; ⚠️ Код возврата nsExec ОБЯЗАН лежать в регистре, отличном от outVar. Все вызовы
; передают сюда $R0, а макрос NSIS — текстовая подстановка: `StrCpy ${outVar} "1"`
; разворачивался в `StrCpy $R0 "1"` и затирал код возврата ДО сравнения, поэтому
; StrCmp никогда не совпадал и макрос всегда отвечал «не запущен». Следствие было
; хуже мёртвого taskkill: раз в файле объявлен customCheckAppRunning, electron-builder
; подменяет им СВОЙ рабочий _CHECK_APP_RUNNING — то есть штатное закрытие приложения
; тоже было выключено, и установка поверх живого клиента падала на занятом файле.
!macro CheckClientRunning outVar
  nsExec::ExecToStack '"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | find /I "${APP_EXECUTABLE_FILENAME}" >NUL'
  Pop $R8
  Pop $R9
  StrCpy ${outVar} "1"
  StrCmp $R8 "0" +2
  StrCpy ${outVar} "0"
!macroend

; Terminate any running client instances before install.
!macro KillClientProcesses
  StrCpy $R2 "0"
killRetry:
  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDone doSoftClose

doSoftClose:
  DetailPrint "Обнаружен ${APP_EXECUTABLE_FILENAME}. Пытаемся закрыть корректно..."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
  Sleep 3000

  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDone askUser

askUser:
  IntOp $R2 $R2 + 1
  StrCmp $R2 "4" cancelInstall
  ; /SD IDYES: the watchdog reinstalls silently (`/S`), where this box is never drawn —
  ; without a silent default the install would hang on an invisible dialog and abort by
  ; the retry counter, exactly when the app is already broken.
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "${APP_EXECUTABLE_FILENAME} все еще запущена и блокирует установку.$\r$\nЗавершить её принудительно?" /SD IDYES IDYES forceClose IDNO killRetry

forceClose:
  DetailPrint "Пользователь выбрал принудительное закрытие ${APP_EXECUTABLE_FILENAME}."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Sleep 2000
  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDone askUser

cancelInstall:
  Abort "Установка отменена: закройте MatricaRMZ и запустите установку снова."

killDone:
!macroend

; Terminate any running client instances before uninstall/update check in uninstall context.
!macro KillClientProcessesUninstall
  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDoneUninstall doSoftCloseUninstall

doSoftCloseUninstall:
  DetailPrint "Обнаружен ${APP_EXECUTABLE_FILENAME}. Пытаемся закрыть корректно..."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
  Sleep 3000

  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDoneUninstall forceCloseUninstall

forceCloseUninstall:
  DetailPrint "Пользователь выбрал принудительное закрытие ${APP_EXECUTABLE_FILENAME}."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Sleep 2000
  !insertmacro CheckClientRunning $R0
  StrCmp $R0 "0" killDoneUninstall cancelInstallUninstall

cancelInstallUninstall:
  Abort "Установка отменена: закройте MatricaRMZ и запустите установку снова."

killDoneUninstall:
!macroend

!macro CleanupMatricaFiles
  ; Historical/mistaken layouts only — never the CURRENT install dir.
  ;
  ; ⚠️ Здесь раньше стояло `RMDir /r "$LOCALAPPDATA\Programs\MatricaRMZ"` как чистка
  ; «ошибочной» папки, которой на реальных установках не бывает. С переездом каталога
  ; установки (см. preInit) это ровно тот путь, куда ставится клиент, а CleanupMatricaFiles
  ; вызывается из customInit — то есть строка снесла бы установку на каждом обновлении.
  ; Прежний каталог "@matricarmzelectron-app" отсюда тоже не трогаем: его штатно удаляет
  ; старый деинсталлятор, а хвост подбирает клиент (sweepLegacyInstallDir) — установщик
  ; в этот момент может быть запущен из процесса, который ещё держит те файлы.
  ;
  ; No $PROGRAMFILES* entries here on purpose: a recursive delete aimed at a protected
  ; system folder from a non-elevated installer is logged as suspicious by Kaspersky and
  ; Defender even when it fails, and those folders never existed on real installs.

  ; Update caches. The current default cache is "$LOCALAPPDATA\Programs\MatricaRMZ-Updates"
  ; and MUST NOT be listed here: the installer is normally launched FROM it, and wiping it
  ; on every install would delete the very file being run plus the delta-build cache.
  ; The Downloads entry stays — it clears the pre-2026-08 default on migrating clients.
  RMDir /r "$PROFILE\Downloads\MatricaRMZ-Updates"
  RMDir /r "$APPDATA\MatricaRMZ-Updates"
  RMDir /r "$APPDATA\matricarmz-updates"
  RMDir /r "$LOCALAPPDATA\MatricaRMZ-Updates"
  RMDir /r "$LOCALAPPDATA\matricarmz-updates"

  ; Хвост прежней раскладки — неподписанный сторож в Roaming. Штатно его убирает
  ; СТАРЫЙ деинсталлятор, но uninstallOldVersion молча возвращается, если в реестре
  ; нет UninstallString (а это ровно состояние «установка порвана» — то есть машины,
  ; где переустановку запускает сам сторож). Здесь удаление безусловное. Данные
  ; сторожа (watchdog.json/log/state) и client-id не трогаем — только .exe.
  Delete "$APPDATA\MatricaRMZ\matricarmz-watchdog.exe"
!macroend

; --- Каталог установки ------------------------------------------------------
; electron-builder при `oneClick` + `perMachine: false` берёт имя папки из `name`
; пакета, а не из productName: getWindowsInstallationDirName(appInfo, !oneClick ||
; isPerMachine) получает false и уходит на appInfo.sanitizedName — отсюда и брался
; "@matricarmzelectron-app". Переименовать `name` нельзя: он же задаёт userData
; ("$APPDATA\@matricarmz\electron-app"), где лежат локальная SQLite-реплика, ключ БД
; и ledger-ключ клиента — смена имени увела бы каждую машину парка на пустой каталог
; с полным ре-sync и потерей ledger-ключа.
;
; Поэтому путь задаётся здесь, через реестр: setInstallModePerUser читает
; InstallLocation ПЕРВЫМ и вычисляет дефолт, только если значения нет. preInit
; выполняется раньше check64BitAndSetRegView, поэтому вид реестра выставляем сами
; (сборка x64 → SetRegView 64, как это потом делает и сам установщик).
!macro preInit
  !ifndef BUILD_UNINSTALLER
    SetShellVarContext current
    SetRegView 64
    WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$LOCALAPPDATA\Programs\MatricaRMZ"
  !endif
!macroend

; Снять процессы праздничного оформления — и менеджера, и утилиты.
;
; Объявлено здесь, а не в разделе оформления: NSIS раскрывает !insertmacro на месте, и
; макрос обязан быть объявлен выше по файлу (см. customInit).
;
; Зачем при установке И при обновлении: программа оформления живёт теперь внутри каталога
; установки клиента ($INSTDIR\Валентинки), а каталог при обновлении переписывается — работающие
; утилиты держат файлы и остановили бы замену. Порядок тот же, что у клиента в
; valentinkiService.ts (`stopValentinkiProcesses`): у работающей утилиты заняты файлы.
; Фейерверки — отдельный виджет (30.11.2026): в списке их не было, а процесс на живой машине
; работает, папку установки держал, и RMDir её не сносил ⇒ на парке копились мусор и две копии.
!macro StopValentinkiProcesses
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "FestiveBorder.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "TreeWidget.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "WindowFrames.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "Blizzard.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "Fireworks.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "DateWidget.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "TaskbarFocus.exe" /F'
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "Валентинки.exe" /F'
  ; Прежнее имя менеджера — снять тоже, иначе новый упрётся в mutex.
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "WinTweaks.exe" /F'
!macroend

!macro customInit
  !insertmacro KillClientProcesses
  ; Оформление живёт внутри каталога установки клиента, а каталог при обновлении
  ; переписывается ⇒ работающие утилиты держат файлы и остановили бы замену.
  !insertmacro StopValentinkiProcesses
  DetailPrint "Режим установки: Автоматическая переустановка"
  !insertmacro CleanupMatricaFiles
  ; Чистка аварийной кнопки у существующих машин (C9): customInit выполняется
  ; и при обновлении, Delete отсутствующего файла — no-op для новых установок.
  ; (Инлайн, а не макросом: NSIS раскрывает !insertmacro на месте, и макрос обязан
  ; быть объявлен выше по файлу.)
  Delete "$DESKTOP\Восстановить Матрицу РМЗ.lnk"
!macroend

!macro customCheckAppRunning
  !insertmacro KillClientProcessesUninstall
!macroend

; --- Watchdog (external recovery agent) ------------------------------------
; The watchdog is a tiny external Go binary launched by a per-user Scheduled
; Task. It must live OUTSIDE the install dir ("$LOCALAPPDATA\Programs\MatricaRMZ")
; — the one-click installer replaces that dir on every update, and the watchdog's
; whole purpose is to recover when that replacement is left half-done.
;
; It lives in a SIBLING folder under "$LOCALAPPDATA\Programs" rather than in
; "$APPDATA\MatricaRMZ" (its pre-2026-08 home): running an unsigned exe out of
; Roaming AppData on a schedule is a top behavioural-analysis trigger, and with
; every executable of the product now under one parent, a single Kaspersky
; exclusion covers the whole set. Note "$APPDATA\MatricaRMZ" is NOT the app's
; userData dir (that is "$APPDATA\@matricarmz\electron-app") — it only holds the
; watchdog's data files: handshake, log and state. Those stay where they are; the
; Go binary reads them from %APPDATA% and is unaffected by this move.
!macro InstallWatchdog
  CreateDirectory "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog"
  ; Хвост прошлой замены (см. ниже) — подбираем, когда файл уже разблокирован.
  Delete "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe.old"
  ; Сторож сам мог запустить эту установку (восстановление сломанного клиента) и
  ; ждёт её завершения — тогда его образ ЗАБЛОКИРОВАН, и CopyFiles молча не
  ; перезапишет .exe: версия сторожа заморозилась бы навсегда именно на тех машинах,
  ; где он нужнее всего. Rename занятый образ разрешает — уводим в сторону и копируем
  ; на освободившееся имя. Ошибки игнорируются: сбой обновления сторожа не должен
  ; ронять установку клиента (best-effort, как и раньше).
  ClearErrors
  Rename "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe" "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe.old"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\resources\matricarmz-watchdog.exe" "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog"
  ClearErrors
  Delete "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe.old"
  ClearErrors
  ; Per-user Scheduled Task (no admin rights): steady 15-min cadence. /F overwrites
  ; so the path stays current across updates — including the one that moves the exe
  ; here. nsExec only logs; a schtasks failure never aborts the install.
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Create /F /RL LIMITED /SC MINUTE /MO 15 /TN "MatricaRMZ\Watchdog Periodic" /TR "\"$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe\""'
  ; Быстрая реакция при входе — ярлыком в автозагрузке, а НЕ задачей планировщика.
  ; `schtasks /SC ONLOGON` (и с `/RU <пользователь>` тоже) под обычным пользователем
  ; отвечает «Отказано в доступе»: logon-задача требует прав администратора, а мы
  ; ставимся per-user и UAC не поднимаем (ADR-0002). Прежняя строка создавала здесь
  ; «MatricaRMZ\Watchdog Logon» и молча падала на каждой машине парка — задачи не
  ; было ни у кого, проверено на rmz4val 2026-08-26. Папка автозагрузки прав не
  ; требует, а сторож собран GUI-подсистемой, поэтому окно консоли не мелькнёт.
  CreateShortCut "$SMSTARTUP\MatricaRMZ Watchdog.lnk" "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
!macroend

; --- Автозапуск клиента (C9) --------------------------------------------------
; Матрица стартует вместе с компьютером, свёрнуто в трей (`--minimized`). Та же
; папка автозагрузки, что у сторожа: per-user, без админа. CreateShortCut и так
; перезаписывает, поэтому отдельный /F не нужен. Клиент на каждом упакованном
; старте сам чинит отсутствующую/сломанную запись — здесь только первичное создание.
!macro InstallClientAutostart
  CreateShortCut "$SMSTARTUP\MatricaRMZ.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--minimized" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
!macroend

; --- Тихая установка поднимает программу --------------------------------------
; electron-builder в тихом режиме (/S) программу НЕ запускает: старт стоит за
; веткой «не тихо» (templates/nsis/installSection.nsh, ONE_CLICK + RUN_AFTER_FINISH).
; Тихо ставит именно сторож (watchdog/main.go) — в том числе по команде
; принудительного обновления (правило владельца 21.11.2026).
;
; Без этого после принудительного обновления машина оставалась бы с установленной
; программой, но БЕЗ запущенной: установщик в customInit закрывает работающий
; клиент, а поднять его в тихом режиме было уже некому — до следующего входа в
; систему (или до клиента 3.139+, где появилась кнопка «Перезапуск» в шапке)
; работать на такой машине было бы нечем.
;
; Запускаем тем же способом, каким electron-builder запускает программу после
; обычной установки: ${StdUtils.ExecShellAsUser} — старт от имени пользователя,
; даже если установщик поднят с правами администратора.
!macro StartClientAfterSilentInstall
  ${if} ${Silent}
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
  ${endIf}
!macroend

; --- Метка «установка с нуля» СНЯТА (19.11.2026) ------------------------------------
; Инструкция по настройке Касперского больше не показывается при первом запуске: окно
; лезло само (тем более после обновления, если метку не сняли) и закрывало экран.
; Решение владельца: инструкция открывается ТОЛЬКО по кнопке — «Инструкция для
; администратора» в справочном окне «Скрипты обслуживания». Установщик метку больше
; не пишет: она ничего не управляла бы, а оставленная — вводила бы в заблуждение.

; --- Аварийная кнопка «Восстановить Матрицу РМЗ» СНЯТА (C9) --------------------
; Ярлык на `watchdog --repair` больше не создаётся. У существующих машин его
; сносит Delete в customInit выше (он выполняется и при обновлении).
; Клиент его и сам не возвращает (restoreShortcutsHeadless этого больше не делает).

; ⚠️ Вызывается из customUnInstall, а он выполняется и при ОБНОВЛЕНИИ: одноклик-апдейт
; сперва гоняет старый деинсталлятор и только потом распаковывает новую версию. Снимать
; задачи при обновлении нельзя — между этими шагами лежит вся распаковка (~136 МБ), и
; обрыв внутри окна оставлял бы машину без клиента И без сторожа, то есть без всякой
; возможности починиться самой. Ещё коварнее штатная ветка: если деинсталлятор упрётся
; в занятый файл, он делает Abort ПОСЛЕ customUnInstall — приложение откатывается и
; работает как ни в чём не бывало, а сторож удалён молча и навсегда.
; Поэтому при обновлении не трогаем ничего: `schtasks /Create /F` в InstallWatchdog
; перерегистрирует задачи с актуальным путём сам.
!macro RemoveWatchdog
  ${ifNot} ${isUpdated}
    ; «Watchdog Logon» снимаем на случай машины, где установку когда-то запустили с
    ; правами администратора и задача всё же завелась: с этого релиза за вход
    ; отвечает ярлык автозагрузки, и две точки автозапуска подряд не нужны.
    nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /F /TN "MatricaRMZ\Watchdog Logon"'
    nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /F /TN "MatricaRMZ\Watchdog Periodic"'
    Delete "$SMSTARTUP\MatricaRMZ Watchdog.lnk"
    ; Автозапуск клиента (C9): при настоящем удалении снимаем и его.
    Delete "$SMSTARTUP\MatricaRMZ.lnk"
    ; Only the watchdog binary — never its data dir (handshake/log/state) and never
    ; the app's userData. The Roaming path is the pre-2026-08 home.
    Delete "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe"
    Delete "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog\matricarmz-watchdog.exe.old"
    RMDir "$LOCALAPPDATA\Programs\MatricaRMZ-Watchdog"
    Delete "$APPDATA\MatricaRMZ\matricarmz-watchdog.exe"
    Delete "$DESKTOP\Восстановить Матрицу РМЗ.lnk"
    ; Помощник по Касперскому и его памятка — только при настоящем удалении, не при
    ; обновлении (та же ветка ${ifNot} ${isUpdated}, что и остальное здесь).
    Delete "$DESKTOP\Настройка Касперского.zip"
    Delete "$DESKTOP\Настройка Касперского — ПРОЧТИ.txt"
    ; Кэш обновлений живёт вне $INSTDIR, поэтому штатный деинсталлятор его не видит:
    ; без этой строки после честного удаления продукта на диске остаются 130+ МБ
    ; установщиков — ровно в той папке, на которую заведено исключение антивируса.
    RMDir /r "$LOCALAPPDATA\Programs\MatricaRMZ-Updates"
    ; Папка бинаря вырезанного OpenCode-узла (per-user): прежние версии ставили её
    ; сюда сами, штатный деинсталлятор про неё не знает. Best-effort, как остальное
    ; здесь: неудача не должна ронять удаление продукта.
    RMDir /r "$LOCALAPPDATA\Programs\MatricaRMZ-OpenCode"
    ; Локальный движок Ииваныча (opencode на ПК) снят с клиентов 23.10.2026: считает
    ; только сервер. Каталог с версиями лежит вне $INSTDIR — снимаем при удалении;
    ; при обновлении его убирает сам клиент на старте (там же гасится живой процесс).
    RMDir /r "$LOCALAPPDATA\Programs\MatricaRMZ\engine"
    ; Материалы снятого клиента (промт КАРМАНА #287). Пока установка жива, её папка
    ; данных — это реплика данных (в ней ссылки на фото и вложения карточек),
    ; собранные из сетевых папок фотографии, индекс папок, журналы и копии движка.
    ; Снятие установки их не убирало — на парке копился мусор: программы нет, а папка
    ; есть. Момент подходящий: программа к этому моменту закрыта (проверка «приложение
    ; запущено» выше), поэтому файлы не заняты и снимаются целиком.
    ;
    ; ОДНО ИСКЛЮЧЕНИЕ — ledger-ключ клиента (`ledger-client-key.json`): он шифрует
    ; строки журнала, и его потеря осиротила бы их. Ключ выносим в папку следа
    ; клиента, а клиент при следующем старте вернёт его на место (`e2eKeyService.ts`).
    ; Если вынести не удалось — материалы клиента оставляем как есть и говорим об
    ; этом вслух: ключ дороже мусора.
    ;
    ; Если ключа НЕТ (установку ни разу не запускали или она старше ключа) — беречь
    ; нечего, и папка сносится целиком: иначе старые материалы остались бы на
    ; машине навсегда.
    ClearErrors
    CreateDirectory "$APPDATA\MatricaRMZ"
    IfFileExists "$APPDATA\@matricarmz\electron-app\ledger-client-key.json" 0 clientNoLedgerKey
    CopyFiles /SILENT "$APPDATA\@matricarmz\electron-app\ledger-client-key.json" "$APPDATA\MatricaRMZ\ledger-client-key.json"
    IfFileExists "$APPDATA\MatricaRMZ\ledger-client-key.json" 0 clientMaterialsKept
    RMDir /r "$APPDATA\@matricarmz\electron-app"
    CreateDirectory "$APPDATA\@matricarmz\electron-app"
    CopyFiles /SILENT "$APPDATA\MatricaRMZ\ledger-client-key.json" "$APPDATA\@matricarmz\electron-app\ledger-client-key.json"
    Delete "$APPDATA\MatricaRMZ\ledger-client-key.json"
    DetailPrint "Материалы клиента сняты (папка данных очищена)."
    Goto clientMaterialsDone
  clientNoLedgerKey:
    RMDir /r "$APPDATA\@matricarmz\electron-app"
    DetailPrint "Материалы клиента сняты (папка данных очищена)."
    Goto clientMaterialsDone
  clientMaterialsKept:
    DetailPrint "Ключ журнала клиента вынести не удалось — материалы клиента оставлены как есть."
  clientMaterialsDone:
    ; Пустая папка «MatricaRMZ» в планировщике остаётся: schtasks удаляет задачи, но
    ; не каталоги. Косметика, отдельного кода (COM/PowerShell) ради неё не заводим.
  ${endIf}
!macroend

; --- Помощник по Касперскому ------------------------------------------------
; Кладём на Рабочий стол защищённый паролем архив с помощником (scripts/client-ops)
; и памятку к нему. Пароль — не секрет (он напечатан в памятке), он лишь делает архив
; непрозрачным для Касперского: без этого антивирус забирает неподписанный .ps1 сразу,
; ещё до того, как для него заведено исключение (GOTCHAS M94). Оператор по памятке
; выключает защиту, распаковывает (пароль 111), запускает помощник, вносит исключения
; и включает защиту обратно. Архив на столе остаётся как всегда доступный «семенной»
; экземпляр — Касперский его не тронет.
;
; CopyFiles в каталог (сохраняет имя), затем Rename в понятное русское имя. Оба файла
; приезжают через win.extraResources в $INSTDIR\resources. Ошибки не críticos —
; неудача с помощником не должна ронять установку клиента (best-effort, как watchdog).
!macro InstallKasperskyHelper
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\resources\kaspersky-matrica.zip" "$DESKTOP"
  Delete "$DESKTOP\Настройка Касперского.zip"
  Rename "$DESKTOP\kaspersky-matrica.zip" "$DESKTOP\Настройка Касперского.zip"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\resources\kaspersky-desktop-readme.txt" "$DESKTOP"
  Delete "$DESKTOP\Настройка Касперского — ПРОЧТИ.txt"
  Rename "$DESKTOP\kaspersky-desktop-readme.txt" "$DESKTOP\Настройка Касперского — ПРОЧТИ.txt"
  ClearErrors
!macroend

; --- Праздничное оформление «Валентинки» ---------------------------------------
; Отдельная программа агента «Компик», поставленная клиентом В КАТАЛОГ УСТАНОВКИ САМОГО
; КЛИЕНТА: $INSTDIR\Валентинки (заказ владельца 07.12.2026 — «устанавливались и обновления
; Валентинки, тоже в тот же каталог, где и сама программа, иначе Касперский ее блокирует»).
;
; При честном удалении клиента её файлы и ярлыки убираем — иначе на парке накапливается
; мусор: десятки мегабайт неподписанных .exe на каждой машине. Настройки оформления
; (%LOCALAPPDATA%\Валентинки\settings.ini) НЕ трогаем — это выбор оператора, а не мусор.
;
; Сначала снимаем процессы: у работающей программы файлы заняты, и RMDir их не удалит.
; Имена утилит латинские, менеджер кириллический — команда уходит в CreateProcessW, NSIS
; Unicode, кириллица доезжает как есть.
;
; Процессы снимаем и при ОБНОВЛЕНИИ клиента (макрос StopValentinkiProcesses выше): программа
; живёт теперь внутри $INSTDIR, а каталог установки при обновлении переписывается — занятые
; файлы утилит оформления остановили бы замену. Саму папку при обновлении не трогаем: клиент
; больше ничего не ставит, но прежняя программа может ещё работать — решает оператор.
;
; ⚠️ С 21.12.2026 клиент отдельную программу «Валентинки» НЕ ставит: оформление рисует
; нативный оверлей (переход на натив). Прежняя программа снимается на машине один раз — по
; решению оператора в настройках оформления («Заменить нативным оформлением»): снимаются её
; процессы, папки установки и ярлык автозапуска, а %LOCALAPPDATA%\Валентинки\settings.ini
; (выбор оператора) сохраняется — его читает нативный оверлей.
;
; ⚠️ ПОЧЕМУ ЧИСТКА ТОЛЬКО ПРИ УДАЛЕНИИ (ветка ${ifNot} ${isUpdated} сохранена). При обновлении
; деинсталлятор тоже выполняется, и без этой ветки он снёс бы ярлык автозапуска прежней
; программы. Но решение оператора («Оставить отдельную программу») ещё не принято: программа
; остаётся на машине, а её автозапуск — это её собственный способ включиться. Снести его до
; решения — значит оставить оператора с установленной, но не запускающейся программой. Снос
; прежней программы (включая ярлыки) делает клиент по явному решению оператора.
!macro RemoveValentinki
  ${ifNot} ${isUpdated}
    !insertmacro StopValentinkiProcesses
    Delete "$SMSTARTUP\Валентинки.lnk"
    Delete "$DESKTOP\Валентинки.lnk"
    ; Папка установки оформления — внутри каталога клиента ($INSTDIR\Валентинки): её сносит
    ; сам деинсталлятор вместе с каталогом. Ниже — ПРЕЖНЯЯ раскладка (до 07.12.2026), когда
    ; программа стояла рядом с клиентом: её убираем, чтобы на парке не осталось двух копий.
    RMDir /r "$LOCALAPPDATA\Programs\Валентинки"
    ; Кэш поставки в данных клиента: распакованный установщик и пометка версии.
    RMDir /r "$APPDATA\@matricarmz\electron-app\Валентинки"
    ; ⚠️ %LOCALAPPDATA%\Валентинки НЕ трогаем: там settings.ini — выбор оператора, который
    ; читает нативный оверлей.
  ${endIf}
!macroend

!macro customInstall
  !insertmacro InstallWatchdog
  !insertmacro InstallKasperskyHelper
  !insertmacro InstallClientAutostart
  !insertmacro StartClientAfterSilentInstall
!macroend

!macro customUnInstall
  !insertmacro RemoveWatchdog
  !insertmacro RemoveValentinki
!macroend


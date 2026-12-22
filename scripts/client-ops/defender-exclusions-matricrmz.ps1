# Исключения Microsoft Defender для папок клиента «Матрица РМЗ» (тихий режим).
#
# ЗАЧЕМ (исторически). Установщик «Валентинок» (Valentinki-Setup.exe) — неподписанный .exe.
# Windows Defender на машине парка помечал его как Trojan:Win32/Yomal!rfn и снимал с диска сразу
# после распаковки (живой факт 15.12.2026: Get-MpThreatDetection → ThreatID 2147927549;
# повторно 17.12.2026 10:06 — срабатывания 1116/1117 совпали с секундами жалобы клиента,
# значит исключения на этот путь тогда не действовали).
#
# ⚠️ С 21.12.2026 клиент отдельную программу «Валентинки» НЕ ставит: оформление рисует нативный
# оверлей клиента (переход на натив). Неподписанного установщика в сборке больше нет, и исключения
# нужны машинам, где прежняя сборка уже стояла (её файлы ещё лежат на диске) — поэтому помощник
# остаётся, а проверка прежних срабатываний ниже так и называется — «прежние».
#
# ⚠️ ПУТИ (исправлено 15.12.2026 по фактам журнала Defender на PC79). Установщик распаковывался
# в ПАПКУ ДАННЫХ клиента, а она живёт в %APPDATA% (Roaming), а не в %LOCALAPPDATA%:
#   C:\Users\<пользователь>\AppData\Roaming\@matricarmz\electron-app\Валентинки\Valentinki-Setup.exe
# Прежняя версия помощника исключала %LOCALAPPDATA%\@matricarmz\electron-app — такой папки на
# машине нет, и Defender продолжал забирать установщик. Теперь исключается Roaming.
#
# ЧТО ДОБАВЛЯЕТСЯ:
#   1) %APPDATA%\@matricarmz — папка данных клиента (туда распаковывался установщик; она же
#      переживает автообновление). Покрывает и стенды разработки (electron-app-cdp-*).
#   2) %LOCALAPPDATA%\Programs\MatricaRMZ — каталог установки клиента (там жила «Валентинки»).
#   3) %LOCALAPPDATA%\Temp\ValentinkiUpdate — прежняя раскладка установщика (срабатывание
#      Defender 13.12.2026); в текущем клиенте не используется, но закрывает старые сборки.
#
# РЕЖИМ. Без окна консоли (окно PowerShell скрыто), с запросом прав администратора (UAC) и
# сообщением о результате в окне. Скрипт идемпотентен: повторный запуск ничего не ломает.
# Журнал — рядом со скриптом: defender-exclusions-matricrmz.log
#
# ЗАПУСК. Двойной клик по «Запустить-исключения-Defender.vbs» (тихо, с UAC) либо
# в PowerShell от администратора: powershell -NoProfile -ExecutionPolicy Bypass -File .\defender-exclusions-matricrmz.ps1
#
# ПРАВА. Прав администратора у агентской сессии нет: Defender отвечает «Must be an administrator».
# Поэтому исключения добавляет владелец — этим помощником (решение владельца 15.12.2026).
#
# ОТКАТ (если исключения больше не нужны):
#   Remove-MpPreference -ExclusionPath "$env:APPDATA\@matricarmz"
#   Remove-MpPreference -ExclusionPath "$env:LOCALAPPDATA\Programs\MatricaRMZ"
#   Remove-MpPreference -ExclusionPath "$env:LOCALAPPDATA\Temp\ValentinkiUpdate"

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $PSScriptRoot 'defender-exclusions-matricrmz.log'

function Write-Log([string]$text) {
  $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -LiteralPath $logPath -Value "[$stamp] $text" -Encoding UTF8
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Права администратора нужны: без них Defender отвечает «недостаточно разрешений».
if (-not (Test-Admin)) {
  Write-Log 'прав администратора нет — перезапуск с повышением'
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @(
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', ('"{0}"' -f $PSCommandPath)
    )
  } catch {
    Write-Log "не удалось запросить права администратора: $($_.Exception.Message)"
    [System.Windows.Forms.MessageBox]::Show(
      "Не удалось запросить права администратора.`n`n$($_.Exception.Message)",
      'Исключения Defender — «Матрица РМЗ»',
      'OK', 'Error'
    ) | Out-Null
  }
  exit 0
}

# ⚠️ Именно эти три пути (см. пояснение в шапке): папка данных клиента — Roaming.
$paths = @(
  (Join-Path $env:APPDATA '@matricarmz'),
  (Join-Path $env:LOCALAPPDATA 'Programs\MatricaRMZ'),
  (Join-Path $env:LOCALAPPDATA 'Temp\ValentinkiUpdate')
)

$existing = @()
try {
  $existing = @(Get-MpPreference -ErrorAction Stop | Select-Object -ExpandProperty ExclusionPath)
} catch {
  Write-Log "не удалось прочитать список исключений: $($_.Exception.Message)"
}

$added = @()
$already = @()
foreach ($p in $paths) {
  if ($existing -contains $p) {
    $already += $p
    continue
  }
  try {
    Add-MpPreference -ExclusionPath $p -ErrorAction Stop
    $added += $p
    Write-Log "добавлено исключение: $p"
  } catch {
    Write-Log "НЕ добавлено ($($_.Exception.Message)): $p"
  }
}

$after = @()
try {
  $after = @(Get-MpPreference -ErrorAction Stop | Select-Object -ExpandProperty ExclusionPath)
} catch {
  Write-Log "проверка после не удалась: $($_.Exception.Message)"
}
$ok = ($paths | Where-Object { $after -contains $_ }).Count

# Что Defender снимал раньше — показать владельцу, чтобы он узнал прежние срабатывания.
$detections = @()
try {
  $detections = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object {
    ($_.Resources -join ' ') -match 'Valentinki-Setup\.exe'
  } | Sort-Object InitialDetectionTime -Descending | Select-Object -First 3)
} catch {
  Write-Log "история срабатываний недоступна: $($_.Exception.Message)"
}
$lines = @()
$lines += "Исключения Defender для «Матрицы РМЗ»."
$lines += ''
if ($added.Count -gt 0) { $lines += ('Добавлено: ' + ($added -join '; ')) }
if ($already.Count -gt 0) { $lines += ('Уже было: ' + ($already -join '; ')) }
$lines += ''
$lines += "Исключений на месте: $ok из $($paths.Count)."
if ($detections.Count -gt 0) {
  $lines += ''
  $lines += 'Прежние срабатывания Defender на установщик «Валентинок» (до исключений):'
  foreach ($d in $detections) {
    $lines += ("  {0} — {1}" -f $d.InitialDetectionTime, ($d.Resources -join '; '))
  }
}
$lines += ''
$lines += 'Проверка: Настройки → Валентинки — оформление рисует сама «Матрица РМЗ».'
$lines += 'Отдельная программа «Валентинки» больше не ставится: если она стоит на машине —'
$lines += 'выберите в настройках «Заменить нативным оформлением» или «Оставить отдельную программу».'
$lines += ''
$lines += "Журнал: $logPath"
$text = $lines -join [Environment]::NewLine
Write-Log "итог: добавлено $($added.Count), уже было $($already.Count), на месте $ok"

Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show(
  $text,
  'Исключения Defender — «Матрица РМЗ»',
  'OK',
  $(if ($ok -eq $paths.Count) { 'Information' } else { 'Warning' })
) | Out-Null

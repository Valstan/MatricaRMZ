' Silent launcher for the Defender exclusions helper (Matrica RMZ).
'
' Thread rule: our scripts run with no terminal window. Started hidden
' (WScript.Shell.Run(..., 0, False)); the script itself asks for admin rights (UAC)
' and reports the result in a message box.
'
' Usage: double-click this file.
'
' NOTE: ASCII on purpose. VBScript is read as ANSI, so Cyrillic here would be mojibake.
Option Explicit

Dim shell, fso, scriptPath, base
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

base = fso.GetParentFolderName(WScript.ScriptFullName)
scriptPath = base & "\defender-exclusions-matricrmz.ps1"

If Not fso.FileExists(scriptPath) Then
  MsgBox "defender-exclusions-matricrmz.ps1 not found next to this file." & vbCrLf & _
         "Expected: " & scriptPath, vbCritical, "Defender exclusions - Matrica RMZ"
  WScript.Quit 1
End If

shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & scriptPath & """", 0, False

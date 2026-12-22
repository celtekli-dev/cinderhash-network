; Included by electron-builder (nsis.include in electron-builder.yml).

; The uninstaller has already terminated the app when this runs, so the app could not undo its
; system proxy change, remove its system-wide name-resolution rules or its login item. Run it once
; in headless mode to do all of that, before its files are deleted. Removing the rules shows one
; Windows administrator prompt (only if the app's rules exist). Skipped during updates: the new
; version recovers on its next start (and keeps the update cache).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Restoring network settings..."
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --restore-network' $0
    ; 3 = the administrator prompt for removing the rules was declined (see restore-network-mode.ts).
    ${if} $0 == 3
      MessageBox MB_OK|MB_ICONEXCLAMATION "Cinderhash Network could not remove its name-resolution rules because administrator permission was declined. Until they are removed, Discord and the other listed sites will not open.$\r$\n$\r$\nTo remove them, run this in PowerShell as administrator:$\r$\nGet-DnsClientNrptRule | Where-Object DisplayName -eq 'CinderhashNetwork' | Remove-DnsClientNrptRule -Force" /SD IDOK
    ${endIf}
    ; The installer keeps a copy of itself (for smaller update downloads) and electron-updater keeps
    ; downloaded updates in %LOCALAPPDATA%\cinderhash-network-updater (per user, like the app data).
    ; electron-builder's uninstaller leaves that folder behind; remove it with the rest.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    RMDir /r "$LOCALAPPDATA\cinderhash-network-updater"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
  ${endIf}
!macroend

; Included by electron-builder (nsis.include in electron-builder.yml).

; The uninstaller has already terminated the app when this runs, so the app could not undo its
; system proxy change, its system-wide DNS change or remove its login item. Run it once in
; headless mode to do all of that, before its files are deleted. Undoing the DNS change shows one
; Windows administrator prompt (only if system-wide mode was on). Skipped during updates: the new
; version recovers on its next start.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Restoring network settings..."
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --restore-network' $0
    ; 3 = the administrator prompt for restoring DNS was declined (see restore-network-mode.ts).
    ${if} $0 == 3
      MessageBox MB_OK|MB_ICONEXCLAMATION "Cinderhash Network could not restore your DNS settings because administrator permission was declined.$\r$\n$\r$\nOpen Settings > Network & internet > your connection > DNS server assignment and set it back to Automatic (DHCP)." /SD IDOK
    ${endIf}
  ${endIf}
!macroend

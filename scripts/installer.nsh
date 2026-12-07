; Included by electron-builder (nsis.include in electron-builder.yml).

; The uninstaller has already terminated the app when this runs, so the app could not undo its
; system proxy change or remove its login item. Run it once in headless mode to do both, before
; its files are deleted. Skipped during updates: the new version recovers on its next start.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Restoring network settings..."
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --restore-network' $0
  ${endIf}
!macroend

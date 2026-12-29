; Extra steps for the electron-builder installer (package.json > build.nsis.include).
; The work is in installer_wireguard.ps1, shipped as resources\installer_wireguard.ps1.

!macro runWireGuardScript ACTION
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer_wireguard.ps1" ${ACTION}`
  Pop $0
!macroend

!macro customInstall
  SetDetailsPrint both
  DetailPrint "Setting up WireGuard (downloaded from wireguard.com if it is missing)..."
  !insertmacro runWireGuardScript install
  ${if} $0 != 0
    MessageBox MB_OK|MB_ICONINFORMATION "WireGuard could not be installed. Measuring your connection works without it, but the relay needs it.$\r$\n$\r$\nRun this setup again when you are online, or install it from https://www.wireguard.com/install/" /SD IDOK
  ${endIf}
!macroend

!macro customUnInstall
  ; An upgrade runs the old uninstaller with --updated: keep the tunnel and the start-up entry then.
  ${ifNot} ${isUpdated}
    !insertmacro runWireGuardScript remove
    ${if} $0 != 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "The relay tunnel could not be removed and may still be running.$\r$\n$\r$\nTo remove it, open a terminal as administrator and run:$\r$\n$\"$PROGRAMFILES64\WireGuard\wireguard.exe$\" /uninstalltunnelservice gaming-route" /SD IDOK
    ${endIf}
    ; "Start when Windows starts" (value name = the app id set in electron\main.cjs)
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
  ${endIf}
!macroend

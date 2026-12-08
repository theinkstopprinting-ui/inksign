; InkSign installer additions.
;
; Before an update, the installer runs the old version's uninstaller. The uninstallers made by
; InkSign 1.17.0 and earlier have a wrong NSIS checksum ("installer integrity check has failed"),
; so the update stopped with "InkSign cannot be closed" even though InkSign wasn't running.
; (Fixed at the source in scripts/nsis-linux-build.js.) Here we run the old uninstaller ourselves
; with /NCRC, which skips that checksum; if it still fails, we forget it (remove its
; UninstallString) so the update simply installs over the old files. Settings, devices and jobs
; are in the user's AppData folder and are never touched.

!macro inkForgetBrokenUninstaller ROOT
  ClearErrors
  ReadRegStr $R1 ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ${if} $R1 != ""
    ; file name: the text between the first pair of quotes (or the whole string)
    StrCpy $R5 $R1 1
    ${if} $R5 == '"'
      StrCpy $R2 $R1 "" 1
      StrCpy $R6 0
      ${Do}
        StrCpy $R5 $R2 1 $R6
        ${If} $R5 == '"'
        ${OrIf} $R5 == ""
          ${ExitDo}
        ${EndIf}
        IntOp $R6 $R6 + 1
      ${Loop}
      StrCpy $R2 $R2 $R6
    ${else}
      StrCpy $R2 $R1
    ${endif}
    ${if} $R2 != ""
    ${andIf} ${FileExists} "$R2"
      ; its folder: everything before the last backslash
      StrLen $R6 $R2
      ${Do}
        IntOp $R6 $R6 - 1
        StrCpy $R5 $R2 1 $R6
        ${If} $R5 == "\"
        ${OrIf} $R6 <= 0
          ${ExitDo}
        ${EndIf}
      ${Loop}
      StrCpy $R3 $R2 $R6
      ClearErrors
      ; /NCRC skips the damaged checksum so the old uninstaller can still run (silently)
      ExecWait '"$R2" /NCRC /S /KEEP_APP_DATA --updated _?=$R3' $R4
      ${if} ${Errors}
      ${orIf} $R4 != 0
        DetailPrint "The old InkSign uninstaller didn't run (code $R4) — installing over the old version."
        DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
        DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY}" QuietUninstallString
      ${endif}
    ${else}
      ; the uninstaller file is gone — nothing to run
      DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
      DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY}" QuietUninstallString
    ${endif}
  ${endif}
  ClearErrors
!macroend

!macro customInit
  !insertmacro inkForgetBrokenUninstaller HKCU
  !insertmacro inkForgetBrokenUninstaller HKLM
!macroend

; if the old uninstaller still reports a problem, carry on instead of stopping the update
!macro customUnInstallCheck
  ${if} $R0 != 0
    DetailPrint "Old InkSign uninstaller returned $R0 — continuing."
  ${endif}
  ClearErrors
!macroend
!macro customUnInstallCheckCurrentUser
  ${if} $R0 != 0
    DetailPrint "Old InkSign uninstaller returned $R0 — continuing."
  ${endif}
  ClearErrors
!macroend

!define MUI_CUSTOMFUNCTION_GUIINIT IsluneSelectInstallDirectory

Function IsluneSelectInstallDirectory
  ; Redirect the upstream default for new installs. Keep selected paths and upgrades.
  ${If} $INSTDIR == "$LOCALAPPDATA\$(^Name)"
  ${AndIfNot} ${FileExists} "$INSTDIR\islune.exe"
    StrCpy $INSTDIR "$PROFILE\Islune"
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Silent installations skip GUI initialization.
  Call IsluneSelectInstallDirectory
  SetOutPath "$INSTDIR"
!macroend

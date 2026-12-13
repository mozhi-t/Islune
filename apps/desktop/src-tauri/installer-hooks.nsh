!define MUI_CUSTOMFUNCTION_GUIINIT IsluneSetupWindow
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.IsluneSetupWindow
!define ISLUNE_WEBVIEW2_CLIENT "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define ISLUNE_LEGACY_PRODUCT "Islune - 星序"
!define ISLUNE_LEGACY_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ISLUNE_LEGACY_PRODUCT}"
Var IsluneExistingProgram

!macro IsluneSkipCustomWindow
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ${GetOptions} $CMDLINE "/UPDATE" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
!macroend

Function IsluneSelectInstallDirectory
  ${If} $INSTDIR == "$LOCALAPPDATA\$(^Name)"
  ${AndIfNot} ${FileExists} "$INSTDIR\islune.exe"
  ${AndIfNot} ${FileExists} "$INSTDIR\.islune-data-location"
  ${AndIfNot} ${FileExists} "$INSTDIR\data\user_data\*.*"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Islune"
  ${EndIf}
FunctionEnd

Function IsluneSetupWindow
  Call IsluneSelectInstallDirectory
  !insertmacro IsluneSkipCustomWindow
  ; Hand off the remembered directory from packages published under the old name.
  ${IfNot} ${FileExists} "$INSTDIR\islune.exe"
    ReadRegStr $0 SHCTX "Software\github\${ISLUNE_LEGACY_PRODUCT}" ""
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\islune.exe"
      StrCpy $INSTDIR $0
    ${EndIf}
  ${EndIf}
  HideWindow
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"

  ; The custom window needs WebView2 before the standard Install section runs.
  ${If} ${RunningX64}
    ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${ISLUNE_WEBVIEW2_CLIENT}" "pv"
  ${Else}
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${ISLUNE_WEBVIEW2_CLIENT}" "pv"
  ${EndIf}
  ${If} $0 == ""
    ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${ISLUNE_WEBVIEW2_CLIENT}" "pv"
  ${EndIf}
  ${If} $0 == ""
    NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$PLUGINSDIR\MicrosoftEdgeWebView2Setup.exe"
    Pop $0
    ${If} $0 != "success"
      MessageBox MB_OK|MB_ICONSTOP "无法下载 Microsoft Edge WebView2。请联网后重试。"
      SetErrorLevel 2
      Quit
    ${EndIf}
    ClearErrors
    ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebView2Setup.exe" /silent /install' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
      MessageBox MB_OK|MB_ICONSTOP "无法安装 Microsoft Edge WebView2。请联网后重试。"
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}

  File "/oname=islune-setup.exe" "$%ISLUNE_SETUP_BINARY%"
  ClearErrors
  ExecWait '"$PLUGINSDIR\islune-setup.exe" --install "$EXEPATH" "$INSTDIR"' $0
  ${If} ${Errors}
    StrCpy $0 2
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法打开 Islune 安装或升级窗口。"
  ${EndIf}
  SetErrorLevel $0
  Quit
FunctionEnd

Function un.IsluneSetupWindow
  !insertmacro IsluneSkipCustomWindow
  HideWindow
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  CopyFiles /SILENT "$INSTDIR\islune-setup.exe" "$PLUGINSDIR"
  ClearErrors
  ExecWait '"$PLUGINSDIR\islune-setup.exe" --uninstall "$INSTDIR"' $0
  ${If} ${Errors}
    StrCpy $0 2
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法打开 Islune 卸载窗口。"
  ${EndIf}
  SetErrorLevel $0
  Quit
FunctionEnd

!macro IsluneProgress value
  Push $0
  Push $1
  ReadEnvStr $0 "ISLUNE_SETUP_PROGRESS"
  ${If} $0 != ""
    FileOpen $1 "$0" a
    ${IfNot} ${Errors}
      FileSeek $1 0 END
      FileWrite $1 "${value}$\r$\n"
      FileClose $1
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Silent installations do not call .onGUIInit.
  ReadEnvStr $0 "ISLUNE_SETUP_PROGRESS"
  ${If} $0 == ""
    Call IsluneSelectInstallDirectory
  ${EndIf}
  StrCpy $IsluneExistingProgram ""
  ${If} ${FileExists} "$INSTDIR\islune.exe"
    StrCpy $IsluneExistingProgram "1"
  ${EndIf}
  SetOutPath "$INSTDIR"
  !insertmacro IsluneProgress 30
  !insertmacro IsluneProgress "extract ${ESTIMATEDSIZE}"
!macroend

!macro IsluneMigrateShortcut folder
  !insertmacro IsShortcutTarget "${folder}\${ISLUNE_LEGACY_PRODUCT}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ${IfNot} ${FileExists} "${folder}\${PRODUCTNAME}.lnk"
      Rename "${folder}\${ISLUNE_LEGACY_PRODUCT}.lnk" "${folder}\${PRODUCTNAME}.lnk"
    ${Else}
      !insertmacro IsShortcutTarget "${folder}\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $0
      ${If} $0 = 1
        Delete "${folder}\${ISLUNE_LEGACY_PRODUCT}.lnk"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro IsluneForgetLegacyLocation publisher
  ReadRegStr $0 SHCTX "Software\${publisher}\${ISLUNE_LEGACY_PRODUCT}" ""
  ${If} $0 == $INSTDIR
    DeleteRegValue SHCTX "Software\${publisher}\${ISLUNE_LEGACY_PRODUCT}" ""
    DeleteRegKey /ifempty SHCTX "Software\${publisher}\${ISLUNE_LEGACY_PRODUCT}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Only retire the legacy entry if it belongs to this installation.
  ReadRegStr $0 SHCTX "${ISLUNE_LEGACY_UNINSTALL}" "InstallLocation"
  ${If} $0 == $INSTDIR
  ${OrIf} $0 == "$\"$INSTDIR$\""
    !insertmacro IsluneMigrateShortcut "$DESKTOP"
    !insertmacro IsluneMigrateShortcut "$SMPROGRAMS"
    DeleteRegKey SHCTX "${ISLUNE_LEGACY_UNINSTALL}"
  ${EndIf}
  !insertmacro IsluneForgetLegacyLocation "github"
  !insertmacro IsluneForgetLegacyLocation "Islune"
  ; Remove the known notice files from older installers. Preserve any other contents.
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\licenses") i.r0'
  IntOp $0 $0 & 0x400
  ${If} $0 == 0
    Delete "$INSTDIR\licenses\HarmonyOS-Sans-LICENSE.txt"
    Delete "$INSTDIR\licenses\AndroidLiquidGlass-LICENSE.txt"
    Delete "$INSTDIR\licenses\NOTICE.txt"
    Delete "$INSTDIR\licenses\OpenSSL.txt"
    Delete "$INSTDIR\licenses\SQLCipher.txt"
    RMDir "$INSTDIR\licenses"
  ${EndIf}
  ReadEnvStr $0 "ISLUNE_SETUP_PROGRESS"
  ${If} $0 == ""
  ${AndIf} $IsluneExistingProgram != "1"
  ${AndIfNot} ${FileExists} "$INSTDIR\.islune-data-location"
    CreateDirectory "$INSTDIR\data\user_data"
    CreateDirectory "$INSTDIR\data\attachments"
    CreateDirectory "$INSTDIR\data\plugins"
    CreateDirectory "$INSTDIR\data\sync"
    CreateDirectory "$INSTDIR\data\backups"
  ${EndIf}
  !insertmacro IsluneProgress 92
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro IsluneProgress 28
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Classes\AppUserModelId\${BUNDLEID}" "DisplayName"
    DeleteRegValue HKCU "Software\Classes\AppUserModelId\${BUNDLEID}" "IconUri"
    DeleteRegKey /ifempty HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
    Delete "$LOCALAPPDATA\${BUNDLEID}\notification-icon.png"
  ${EndIf}
  !insertmacro IsluneProgress 92
!macroend

; The Windows installer. Installs for the current user, so no administrator is needed. Built by apps/build.ps1.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
Name "Gate Pass"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Gate Pass"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Gate Pass"
VIAddVersionKey FileDescription "Gate Pass Setup"
VIAddVersionKey CompanyName "SmartInnovate"
VIAddVersionKey LegalCopyright "SmartInnovate"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GatePass"
!define MUI_ICON "${FILES}\GatePass.ico"
!define MUI_UNICON "${FILES}\GatePass.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\GatePass.exe"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
  SetOutPath "$INSTDIR"
  ; A running copy keeps its files locked. It holds nothing unsaved except a half-filled form, so ask first.
  again:
  ClearErrors
  ${If} ${FileExists} "$INSTDIR\GatePass.exe"
    Delete "$INSTDIR\GatePass.exe"
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close Gate Pass first, then choose Retry." /SD IDCANCEL IDRETRY again
      Abort
    ${EndIf}
  ${EndIf}
  File /r "${FILES}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\Gate Pass.lnk" "$INSTDIR\GatePass.exe"
  CreateShortCut "$DESKTOP\Gate Pass.lnk" "$INSTDIR\GatePass.exe"
  WriteRegStr HKCU "${KEY}" DisplayName "Gate Pass"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" Publisher "SmartInnovate"
  WriteRegStr HKCU "${KEY}" DisplayIcon "$INSTDIR\GatePass.exe"
  WriteRegStr HKCU "${KEY}" UninstallString '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" QuietUninstallString '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" NoModify 1
  WriteRegDWORD HKCU "${KEY}" NoRepair 1
SectionEnd

Section Uninstall
  ClearErrors
  Delete "$INSTDIR\GatePass.exe"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close Gate Pass first, then uninstall it again." /SD IDOK
    Abort
  ${EndIf}
  Delete "$INSTDIR\GatePass.ico"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\WebView2-LICENSE.txt"
  RMDir /r "$INSTDIR\runtimes"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Gate Pass.lnk"
  Delete "$DESKTOP\Gate Pass.lnk"
  ; The sign-in of this computer
  RMDir /r "$LOCALAPPDATA\GatePass"
  DeleteRegKey HKCU "${KEY}"
SectionEnd

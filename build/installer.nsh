; Windows installer additions (electron-builder `nsis.include`).
;
; The installer is "assisted" (oneClick: false) but kept to the fewest pages:
;   1. Options: a checkbox, checked by default,
;      "Associate .chris files with ChrisCut";
;   2. progress, with the feature slides playing; 3. finish (with "run the app").
; It always installs for the current user only (no admin): the "for all users
; or only me?" page is skipped (customInstallMode) and the folder cannot be
; changed (allowToChangeInstallationDirectory is off).
;
; The association is written here, not with electron-builder's
; `fileAssociations` (that one always registers, and only for per-machine
; installs): HKCU\Software\Classes\.chris -> ProgID ChrisCut.project,
; with the document icon (resources\file-icon.ico, from build/file-icon.ico)
; and "open" running the app with the file. The uninstaller removes it.
; Silent installs (/S) associate (the checkbox default).
;
;
; The progress page plays the feature slides: build/installer-slides/slides-<lang>.avi
; (animated SVGs captured by `npm run installer:slides`), in the system's language.
; NSIS cannot show SVG nor run script code while the files are copied (the
; install runs in its own thread), so the slides are an AVI (RLE8) played by the
; Windows animation control (SysAnimate32) by itself. If anything fails (no
; control, no file), the page stays as it was and the install goes on.
;
; This file must stay UTF-8 *with BOM*: makensis reads files without a BOM in
; the system code page, which would garble the accents.

!include LogicLib.nsh

!define CHRIS_EXT ".chris"
!define CHRIS_PROGID "ChrisCut.project"
; The slides, next to this file (defined here: inside a macro ${__FILEDIR__} would be the caller's folder).
!define CHRIS_SLIDES "${__FILEDIR__}\installer-slides"

; Removes the association, if it is ours. Used on uninstall and when the box is unchecked.
!macro chrisRemoveAssociation
  Push $0
  ReadRegStr $0 HKCU "Software\Classes\${CHRIS_EXT}" ""
  ${If} $0 == "${CHRIS_PROGID}"
    DeleteRegValue HKCU "Software\Classes\${CHRIS_EXT}" ""
    DeleteRegValue HKCU "Software\Classes\${CHRIS_EXT}" "Content Type"
  ${EndIf}
  DeleteRegValue HKCU "Software\Classes\${CHRIS_EXT}\OpenWithProgids" "${CHRIS_PROGID}"
  DeleteRegKey /ifempty HKCU "Software\Classes\${CHRIS_EXT}\OpenWithProgids"
  DeleteRegKey /ifempty HKCU "Software\Classes\${CHRIS_EXT}"
  DeleteRegKey HKCU "Software\Classes\${CHRIS_PROGID}"
  Pop $0
  ; SHCNE_ASSOCCHANGED: Explorer refreshes icons and "open with".
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; Writes an existing shortcut to the app again (target, icon, taskbar identity), with no comment.
!macro chrisRewriteShortcut LINK
  ${If} ${FileExists} "${LINK}"
    Delete "${LINK}"
    CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0
    ClearErrors
    WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
  ${EndIf}
!macroend

; Install for the current user only: skips the "who should this be installed for" page.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
  Var chrisAssociate    ; 1 = associate .chris files (the checkbox state)
  Var chrisAssociateBox ; the checkbox

  !macro customInit
    StrCpy $chrisAssociate 1
  !macroend

  ; Animation control (commctrl.h).
  !define /ifndef WS_CHILD 0x40000000
  !define /ifndef WS_VISIBLE 0x10000000
  !define CHRIS_ACS_CENTER 0x1
  !define CHRIS_ACS_TRANSPARENT 0x2
  !define CHRIS_ACS_AUTOPLAY 0x4
  !define CHRIS_ICC_ANIMATE_CLASS 0x80
  !ifdef NSIS_UNICODE
    !define CHRIS_ACM_OPEN 0x467 ; ACM_OPENW
  !else
    !define CHRIS_ACM_OPEN 0x464 ; ACM_OPENA
  !endif

  ; The "Options" page, shown before the files are copied; then the progress
  ; page (electron-builder inserts MUI_PAGE_INSTFILES right after this macro).
  !macro customPageAfterChangeDir
    Page custom chrisOptionsPageCreate chrisOptionsPageLeave
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW chrisSlidesShow

    Function chrisOptionsPageCreate
      !insertmacro MUI_HEADER_TEXT "Options" "Installing ChrisCut for your user."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateLabel} 0 0 100% 24u "The app is installed only for your user, without asking for administrator permission, with shortcuts on the desktop and in the Start menu."
      Pop $0
      ${NSD_CreateCheckbox} 0 36u 100% 12u "Associate .chris files with ChrisCut"
      Pop $chrisAssociateBox
      ${NSD_SetState} $chrisAssociateBox $chrisAssociate
      ${NSD_CreateLabel} 12u 50u 95% 24u "Projects (.chris) open in the editor with a double click and get the ChrisCut icon."
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function chrisOptionsPageLeave
      ${NSD_GetState} $chrisAssociateBox $chrisAssociate
    FunctionEnd

    ; Progress page shown (before the install thread starts): the slides go
    ; below the progress bar, as wide as it, down to the bottom of the page.
    Function chrisSlidesShow
      Push $0
      Push $1
      Push $2
      Push $3
      Push $4
      Push $5
      Push $6
      Push $7
      InitPluginsDir
      ; The system's display language (its primary language id).
      System::Call 'kernel32::GetUserDefaultUILanguage() i .r0'
      IntOp $0 $0 & 0x3FF
      ClearErrors
      ${If} $0 = 0x16
        File "/oname=$PLUGINSDIR\chris-slides.avi" "${CHRIS_SLIDES}\slides-pt.avi"
      ${ElseIf} $0 = 0x0A
        File "/oname=$PLUGINSDIR\chris-slides.avi" "${CHRIS_SLIDES}\slides-es.avi"
      ${ElseIf} $0 = 0x04
        File "/oname=$PLUGINSDIR\chris-slides.avi" "${CHRIS_SLIDES}\slides-zh.avi"
      ${Else}
        File "/oname=$PLUGINSDIR\chris-slides.avi" "${CHRIS_SLIDES}\slides-en.avi"
      ${EndIf}
      ${IfNot} ${Errors}
        FindWindow $1 "#32770" "" $HWNDPARENT
        GetDlgItem $2 $1 1004 ; the progress bar
        ${If} $1 <> 0
        ${AndIf} $2 <> 0
          System::Call '*(i 0, i 0, i 0, i 0) p .r3'
          ${If} $3 <> 0
            System::Call 'user32::GetWindowRect(p r2, p r3)'
            System::Call 'user32::MapWindowPoints(p 0, p r1, p r3, i 2)'
            System::Call '*$3(i .r4, i, i .r5, i .r6)'
            System::Call 'user32::GetClientRect(p r1, p r3)'
            System::Call '*$3(i, i, i, i .r7)'
            System::Free $3
            IntOp $5 $5 - $4 ; width
            IntOp $6 $6 + 16 ; top
            IntOp $7 $7 - $6 ; height
            ${If} $5 > 0
            ${AndIf} $7 > 0
              System::Call '*(i 8, i ${CHRIS_ICC_ANIMATE_CLASS}) p .r3'
              System::Call 'comctl32::InitCommonControlsEx(p r3)'
              System::Free $3
              System::Call 'user32::CreateWindowEx(i 0, t "SysAnimate32", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${CHRIS_ACS_CENTER}|${CHRIS_ACS_TRANSPARENT}|${CHRIS_ACS_AUTOPLAY}, i r4, i r6, i r5, i r7, p r1, p 0, p 0, p 0) p .r0'
              ${If} $0 <> 0
                ; Opens the AVI and, with ACS_AUTOPLAY, loops it in the control's own thread.
                SendMessage $0 ${CHRIS_ACM_OPEN} 0 "STR:$PLUGINSDIR\chris-slides.avi"
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ClearErrors
      Pop $7
      Pop $6
      Pop $5
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd
  !macroend

  ; Runs at the end of the install section ($appExe is the installed app).
  !macro customInstall
    ${If} $chrisAssociate == 1
      WriteRegStr HKCU "Software\Classes\${CHRIS_EXT}" "" "${CHRIS_PROGID}"
      WriteRegStr HKCU "Software\Classes\${CHRIS_EXT}" "Content Type" "application/x-chriscut-project"
      WriteRegStr HKCU "Software\Classes\${CHRIS_EXT}\OpenWithProgids" "${CHRIS_PROGID}" ""
      WriteRegStr HKCU "Software\Classes\${CHRIS_PROGID}" "" "Projeto do ChrisCut"
      WriteRegStr HKCU "Software\Classes\${CHRIS_PROGID}\DefaultIcon" "" '"$INSTDIR\resources\file-icon.ico",0'
      WriteRegStr HKCU "Software\Classes\${CHRIS_PROGID}\shell\open\command" "" '"$appExe" "%1"'
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    ${Else}
      !insertmacro chrisRemoveAssociation
    ${EndIf}
    ; An update keeps the shortcuts an older install made, and those were written with a comment
    ; longer than a shortcut holds (package.json's description, 314 characters), which left the icon
    ; path in them as garbage: Windows then draws a blank document, and the taskbar takes the running
    ; app's icon from the Start menu shortcut. Each one that exists is written again, in place (a
    ; taskbar pin stays pinned). The description is short now; test/app-icon.test.ts keeps it so.
    !insertmacro chrisRewriteShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    !insertmacro chrisRewriteShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
    !insertmacro chrisRewriteShortcut "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
    ; The exe keeps its path across installs, so Explorer, the taskbar and the shortcuts
    ; would go on showing the icon they cached from an older build: rebuild the icon cache.
    Push $0
    nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
    Pop $0 ; the exit code (ignored)
    Pop $0
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  !macroend
!else
  !macro customUnInstall
    !insertmacro chrisRemoveAssociation
  !macroend
!endif

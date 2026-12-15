; Tauri's installer keeps the install folder in HKCU\Software\<publisher>\<product>, and finds an earlier install, and
; its uninstaller, through it. The publisher was "autonomous" up to 0.1.14, so the folder an older install wrote moves
; to the new publisher's key before the installer reads it. Only 0.1.14 and older write the old key and every newer
; install removes it, so it holds the last install's folder even over a folder the new key kept from before. Tauri
; includes this file before it defines its own key names, hence the names written out here.
!define HARNESS_OLD_VENDOR_KEY "Software\autonomous"
!define HARNESS_OLD_PRODUCT_KEY "Software\autonomous\Harness Device"
!define HARNESS_PRODUCT_KEY "Software\Autonomous Inc.\Harness Device"

!macro HARNESS_MOVE_INSTALL_FOLDER
  Push $0
  ReadRegStr $0 HKCU "${HARNESS_OLD_PRODUCT_KEY}" ""
  ${If} $0 != ""
    WriteRegStr HKCU "${HARNESS_PRODUCT_KEY}" "" $0
    StrCpy $INSTDIR $0
    DeleteRegKey HKCU "${HARNESS_OLD_PRODUCT_KEY}"
    DeleteRegKey /ifempty HKCU "${HARNESS_OLD_VENDOR_KEY}"
  ${EndIf}
  Pop $0
!macroend

; A GUI or passive (/P, the updater's) install: after .onInit has read the key, before the reinstall page runs the
; old uninstaller on the folder the key holds.
!define MUI_CUSTOMFUNCTION_GUIINIT HarnessMoveInstallFolder
Function HarnessMoveInstallFolder
  !insertmacro HARNESS_MOVE_INSTALL_FOLDER
FunctionEnd

; The macros below run where the template inserts NSIS_HOOK_PREINSTALL, in its Install section, after it has defined
; MAINBINARYNAME, BUNDLEID and VERSION, declared $UpdateMode and included FileFunc.nsh (GetParameters, GetOptions): a
; macro's ${...} are read where it is inserted.

; One line in the app's own log, as log.rs writes it: `<UTC time> <text>` in the UTC day's `app-YYYYMMDD.log`, in the
; folder the app logs to (its identifier's folder in the local app data, then `logs`). A file that cannot be opened
; loses the line, as the app's own lines are lost. The installer writes only fixed text and counts of milliseconds, so
; the log's redaction rule (device-app/AGENTS.md) holds without a redaction here.
Var HarnessLogLine
!macro HARNESS_LOG _text
  StrCpy $HarnessLogLine "${_text}"
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ; A SYSTEMTIME: year, month, day of the week, day, hour, minute, second, millisecond.
  System::Alloc 16
  Pop $0
  System::Call 'kernel32::GetSystemTime(p r0)'
  System::Call '*$0(&i2 .r1, &i2 .r2, &i2, &i2 .r3, &i2 .r4, &i2 .r5, &i2 .r6)'
  System::Free $0
  IntFmt $2 "%02d" $2
  IntFmt $3 "%02d" $3
  IntFmt $4 "%02d" $4
  IntFmt $5 "%02d" $5
  IntFmt $6 "%02d" $6
  CreateDirectory "$LOCALAPPDATA\${BUNDLEID}\logs"
  ClearErrors
  FileOpen $0 "$LOCALAPPDATA\${BUNDLEID}\logs\app-$1$2$3.log" a
  ${IfNot} ${Errors}
    FileSeek $0 0 END
    FileWrite $0 "$1-$2-$3T$4:$5:$6Z $HarnessLogLine$\n"
    FileClose $0
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; $0 is 1 when a process runs from the installed harness-device.exe, else 0. At most 4096 processes are looked at.
!macro HARNESS_MAIN_BINARY_RUNS
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $0 0
  System::Alloc 16384
  Pop $1
  System::Call 'kernel32::K32EnumProcesses(p r1, i 16384, *i .r2) i .r3'
  ${If} $3 <> 0
    ; The last pid's index.
    IntOp $2 $2 / 4
    IntOp $2 $2 - 1
    ${For} $3 0 $2
      IntOp $4 $3 * 4
      IntPtrOp $4 $1 + $4
      System::Call '*$4(i .r4)'
      ; PROCESS_QUERY_LIMITED_INFORMATION
      System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r4) p .r5'
      ${If} $5 P<> 0
        System::Call 'kernel32::QueryFullProcessImageNameW(p r5, i 0, w .r4, *i ${NSIS_MAX_STRLEN})'
        System::Call 'kernel32::CloseHandle(p r5)'
        ${If} $4 == "$INSTDIR\${MAINBINARYNAME}.exe"
          StrCpy $0 1
          ${Break}
        ${EndIf}
      ${EndIf}
    ${Next}
  ${EndIf}
  System::Free $1
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
!macroend

; The one argument the old harness-device.exe is started again with when an update finds it held, in
; $HarnessHeldArgument: `--update-held=${VERSION},<tries>`. The app (app.rs) then waits for this version as for one
; whose install failed <tries> times: two checks for one try, then four, eight, up to an hour, so a file held for good
; costs a growing wait, not a download every half minute. <tries> is 1, or one more than the tries of an
; `--update-held=` for this same version among the updater's /ARGS, read as the template reads /ARGS: the updater passes
; there the arguments of the app that started this update, so the count goes on from one held update to the next. It
; stops at 99, so the text stays bounded. Only this version and a count this macro checked reach the argument: no other
; text of the command line. The app reads no other argument, so none is passed on. After an update that installs, the
; template's /R start passes the same /ARGS to the new version, which is then told to wait for its own version:
; harmless, as no check offers a version that is not newer.
Var HarnessHeldArgument
!macro HARNESS_HELD_ARGUMENT
  Push $0
  Push $1
  Push $2
  StrCpy $2 1
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/ARGS" $1
  ${IfNot} ${Errors}
    ${GetOptions} $1 "--update-held=" $0
    ${IfNot} ${Errors}
      StrLen $1 "${VERSION},"
      StrCpy $HarnessHeldArgument $0 $1
      ${If} $HarnessHeldArgument == "${VERSION},"
        StrCpy $0 $0 "" $1
        IntOp $1 $0 + 0
        ; Only a count written plain: "4", not "04", "4a" or "0x4", which IntOp reads too.
        ${If} $1 == $0
        ${AndIf} $1 >= 1
          ${If} $1 >= 99
            StrCpy $2 99
          ${Else}
            IntOp $2 $1 + 1
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  StrCpy $HarnessHeldArgument "--update-held=${VERSION},$2"
  Pop $2
  Pop $1
  Pop $0
!macroend

; The updater starts this installer (/UPDATE) and then exits the app, so harness-device.exe can still be held, by the
; app still exiting, when the template copies it: Restart Manager finds no app to end, and the copy's "Error opening
; file for writing" dialog waits on a person (#5444). So an update first waits, every 250 ms for HARNESS_RELEASE_WAIT_MS
; at most, but only while another process has the file open in a way that bars writing: it opens the file for writing,
; sharing reading, as the copy does, and keeps waiting only on a sharing or lock violation (32, 33), which a process
; that holds or runs the file causes. Any other failure, such as access denied on a read-only file, which the copy
; handles by clearing the flag, ends the wait at once and the template carries on as before. Only an update waits: in
; any other install a held file is an app that runs, which Restart Manager offers to end at once. A fresh install has no
; file to wait on.
; Still held past the wait, by Harness Device itself, which runs from harness-device.exe hung or slow to exit, the
; template's Restart Manager step that follows ends it, as it did before the wait, and the install goes on: one line
; says so. Held by another program, the update fails with one coded line in the app's log and the old version left
; working: the old harness-device.exe is untouched and started again, with HARNESS_HELD_ARGUMENT, so the app, which
; checks for updates as it starts, tries again once its wait for this version is over. It quits with no page or
; dialog, so nothing waits on a person, and ends nothing. Every update that waited logs how long, to set the bound from.
!define HARNESS_RELEASE_WAIT_MS 30000
!macro HARNESS_WAIT_FOR_MAIN_BINARY
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    System::Call 'kernel32::GetTickCount() i .r1'
    StrCpy $2 0
    StrCpy $4 0
    ${Do}
      ; GENERIC_WRITE, FILE_SHARE_READ, OPEN_EXISTING; ?e pushes GetLastError.
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 1, p 0, i 3, i 0, p 0) p .r0 ?e'
      Pop $3
      ${If} $0 P<> -1
        System::Call 'kernel32::CloseHandle(p r0)'
        StrCpy $4 1
        ${Break}
      ${EndIf}
      ; No sharing or lock violation, so no process holds the file: the copy meets this error as it did before.
      ${If} $3 <> 32
      ${AndIf} $3 <> 33
        StrCpy $4 1
        ${Break}
      ${EndIf}
      ${IfThen} $2 = 0 ${|} DetailPrint "Waiting for Harness Device to close" ${|}
      IntOp $2 $2 + 1
      System::Call 'kernel32::GetTickCount() i .r3'
      IntOp $3 $3 - $1
      ${IfThen} $3 >= ${HARNESS_RELEASE_WAIT_MS} ${|} ${Break} ${|}
      Sleep 250
    ${Loop}
    ${If} $2 > 0
      System::Call 'kernel32::GetTickCount() i .r3'
      IntOp $3 $3 - $1
      !insertmacro HARNESS_LOG "update: waited $3 ms for ${MAINBINARYNAME}.exe"
    ${EndIf}
    ; $3 is the wait's length: it ran out, so it waited.
    ${If} $4 = 0
      !insertmacro HARNESS_MAIN_BINARY_RUNS
      ${If} $0 = 1
        !insertmacro HARNESS_LOG "update: ${MAINBINARYNAME}.exe still runs after $3 ms; Restart Manager ends it"
      ${Else}
        !insertmacro HARNESS_LOG "update: install failed: ${MAINBINARYNAME}.exe held (code update-held)"
        !insertmacro HARNESS_HELD_ARGUMENT
        nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$HarnessHeldArgument"
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; A silent (/S) install runs no .onGUIInit. The section has already made the output folder from $INSTDIR: when the move
; changes it, the output folder follows and the one made, still empty, goes (RMDir removes no folder with files). Then
; an update waits for harness-device.exe, above.
!macro NSIS_HOOK_PREINSTALL
  Push $0
  StrCpy $0 $INSTDIR
  !insertmacro HARNESS_MOVE_INSTALL_FOLDER
  ${If} $0 != $INSTDIR
    SetOutPath $INSTDIR
    RMDir $0
  ${EndIf}
  Pop $0
  !insertmacro HARNESS_WAIT_FOR_MAIN_BINARY
!macroend

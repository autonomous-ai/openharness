; Tauri's installer keeps the install folder in HKCU\Software\<publisher>\<product>, and finds an earlier install, and
; its uninstaller, through it. The publisher was "autonomous" up to 0.1.14, so the folder an older install wrote moves
; to the new publisher's key before the installer reads it. Only 0.1.14 and older write the old key and every newer
; install removes it, so it holds the last install's folder even over a folder the new key kept from before. Tauri
; includes this file before it defines its own key names, hence the names written out here.
!define HARNESS_OLD_VENDOR_KEY "Software\autonomous"
!define HARNESS_OLD_PRODUCT_KEY "Software\autonomous\Harness Device"
!define HARNESS_PRODUCT_KEY "Software\Autonomous Inc.\Harness Device"
; The app's identifier and its exe, written out for the same reason: .onInstFailed below is a function, compiled here.
; packaging.rs holds them to the app's own. HARNESS_ASIDE is where an update moves the exe aside, beside it, one at a
; time (HARNESS_MOVE_MAIN_BINARY_ASIDE); the app removes it as it starts when the installer could not (update.rs).
!define HARNESS_BUNDLE_ID "ai.autonomous.harness.device"
!define HARNESS_EXE "harness-device.exe"
!define HARNESS_ASIDE "harness-device.exe.old"

; A file the installer cannot write fails the install, never skipped: its error box offers Retry and Cancel, and a
; silent install answers Cancel, where the default, Ignore, went on without the file. So an update that moved
; harness-device.exe aside either writes the new one or fails, and .onInstFailed puts the old one back.
AllowSkipFiles off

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
; VERSION, declared $UpdateMode, and included FileFunc.nsh (GetOptions) and Win\RestartManager.nsh (RestartManager_*):
; a macro's ${...} are read where it is inserted. HARNESS_LOG, which uses none of them, also runs in .onInstFailed.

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
  CreateDirectory "$LOCALAPPDATA\${HARNESS_BUNDLE_ID}\logs"
  ClearErrors
  FileOpen $0 "$LOCALAPPDATA\${HARNESS_BUNDLE_ID}\logs\app-$1$2$3.log" a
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

; The identity of the file at _path, which may be a register, as the file system knows it: $R4 its volume's serial
; number, $R5 and $R6 its index's high and low halves, and $R8 1; $R8 0 when the file does not open or tell. So two
; paths that reach one file by different text, through a junction or a short name, are the same file. $R7 is a
; BY_HANDLE_FILE_INFORMATION of 52 bytes the caller made. FILE_READ_ATTRIBUTES is no read or write of the file's data,
; so no share mode, not even that of a process that holds it, bars it.
!macro HARNESS_FILE_ID _path
  StrCpy $R8 0
  ; FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, OPEN_EXISTING.
  System::Call 'kernel32::CreateFileW(w s, i 0x80, i 7, p 0, i 3, i 0, p 0) p .R4' "${_path}"
  ${If} $R4 P<> -1
    System::Call 'kernel32::GetFileInformationByHandle(p R4, p R7) i .R8'
    System::Call 'kernel32::CloseHandle(p R4)'
    ${If} $R8 <> 0
      StrCpy $R8 1
      ; dwVolumeSerialNumber at 28, then nFileIndexHigh and nFileIndexLow at 44 and 48: attributes 4, three FILETIMEs
      ; 24, and serial, size high, size low and links 4 each, every member 4-byte aligned.
      IntPtrOp $R4 $R7 + 28
      System::Call '*$R4(i .R4)'
      IntPtrOp $R5 $R7 + 44
      System::Call '*$R5(i .R5, i .R6)'
    ${EndIf}
  ${EndIf}
!macroend

; Who holds the installed harness-device.exe, as Restart Manager, which the template's CheckIfAppIsRunning ends it with,
; sees it: $0 is 1 when it lists one process or more and every one runs from that file, else 0; $1 is 1 when any it
; lists does. A process is ours when the file of its image, by QueryFullProcessImageNameW, is the installed file
; (HARNESS_FILE_ID): by identity, not by the text of the path. $0 is 0 when any call fails, when Restart Manager lists
; no process (it cannot see every holder), and past 64 processes. The session ends on every path.
!define HARNESS_RM_MAX_PROCESSES 64
!macro HARNESS_RM_HOLDERS_ARE_OURS
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  ; $5 the processes listed, $6 1 once the whole list was read, $8 the ones that are ours.
  StrCpy $5 0
  StrCpy $6 0
  StrCpy $8 0
  System::Alloc 52
  Pop $R7
  !insertmacro HARNESS_FILE_ID "$INSTDIR\${HARNESS_EXE}"
  StrCpy $R1 $R4
  StrCpy $R2 $R5
  StrCpy $R3 $R6
  ${If} $R8 = 1
    !insertmacro RestartManager_StartSession $R0
    ${If} $R0 != ""
      ; Sets $0: 0 is ERROR_SUCCESS.
      !insertmacro RestartManager_RegisterFile $R0 "$INSTDIR\${HARNESS_EXE}"
      ${If} $0 = 0
        ; First the count: ERROR_SUCCESS with none, ERROR_MORE_DATA with $2 needed. Then the list, into an array of that
        ; many, as RmGetList documents; a list grown in between answers ERROR_MORE_DATA again, and is foreign.
        System::Call 'RSTRTMGR::RmGetList(i R0, *i 0 .r2, *i 0 .r5, p 0, *i 0 .r4) i .r3'
        StrCpy $5 0
        ${If} $3 = ${ERROR_MORE_DATA}
        ${AndIf} $2 > 0
        ${AndIf} $2 <= ${HARNESS_RM_MAX_PROCESSES}
          ; RM_PROCESS_INFO (RestartManager.h) is 668 bytes on x86, x64 and arm64: RM_UNIQUE_PROCESS (dwProcessId at
          ; 0, then the FILETIME ProcessStartTime, two DWORDs) 12, strAppName WCHAR[CCH_RM_MAX_APP_NAME + 1 = 256]
          ; 512, strServiceShortName WCHAR[CCH_RM_MAX_SVC_NAME + 1 = 64] 128, then ApplicationType, AppStatus,
          ; TSSessionId and bRestartable 4 each; no pointer, and every member 4-byte aligned, so no padding.
          IntOp $3 $2 * 668
          System::Alloc $3
          Pop $7
          StrCpy $5 $2
          System::Call 'RSTRTMGR::RmGetList(i R0, *i 0 .r2, *i r5 .r5, p r7, *i 0 .r4) i .r3'
          ${If} $3 = 0
            StrCpy $6 1
            ${If} $5 > 0
              IntOp $3 $5 - 1
              ${For} $1 0 $3
                ; The entry's RM_UNIQUE_PROCESS.dwProcessId, at its offset 0.
                IntOp $R9 $1 * 668
                IntPtrOp $R9 $7 + $R9
                System::Call '*$R9(i .R9)'
                ; PROCESS_QUERY_LIMITED_INFORMATION
                System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i R9) p .r0'
                ${If} $0 P<> 0
                  System::Call 'kernel32::QueryFullProcessImageNameW(p r0, i 0, w .r9, *i ${NSIS_MAX_STRLEN}) i .R9'
                  System::Call 'kernel32::CloseHandle(p r0)'
                  ${If} $R9 <> 0
                    !insertmacro HARNESS_FILE_ID $9
                    ${If} $R8 = 1
                    ${AndIf} $R4 = $R1
                    ${AndIf} $R5 = $R2
                    ${AndIf} $R6 = $R3
                      IntOp $8 $8 + 1
                    ${EndIf}
                  ${EndIf}
                ${EndIf}
              ${Next}
            ${EndIf}
          ${EndIf}
          System::Free $7
        ${EndIf}
      ${EndIf}
      !insertmacro RestartManager_EndSession $R0
    ${EndIf}
  ${EndIf}
  System::Free $R7
  StrCpy $0 0
  ${If} $6 = 1
  ${AndIf} $5 > 0
  ${AndIf} $8 = $5
    StrCpy $0 1
  ${EndIf}
  StrCpy $1 0
  ${IfThen} $8 > 0 ${|} StrCpy $1 1 ${|}
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
!macroend

; The one argument the old harness-device.exe is started again with when an update finds it held, in
; $HarnessHeldArgument: `--update-held=${VERSION},<tries>`. The app (app.rs) then waits for this version as for one
; whose install failed <tries> times: two checks for one try, then four, eight, up to an hour, so a file held for good
; costs a growing wait, not a download every half minute. <tries> is 1, or one more than the tries of an
; `--update-held=` for this same version among the updater's /ARGS, read as the template reads /ARGS, from $CMDLINE
; with GetOptions: the updater passes there the arguments of the app that started this update, so the count goes on
; from one held update to the next. It stops at 99, so the text stays bounded. Only this version and a count this macro
; checked reach the argument: no other text of the command line. The app reads no other argument, so none is passed
; on. After an update that installs, the template's /R start passes the same /ARGS to the new version, which drops a
; held version that is not newer than its own, unsaid.
Var HarnessHeldArgument
!macro HARNESS_HELD_ARGUMENT
  Push $0
  Push $1
  Push $2
  StrCpy $2 1
  ClearErrors
  ${GetOptions} $CMDLINE "/ARGS" $1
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

; The updater starts this installer (/UPDATE) and then exits the app, so harness-device.exe can be held when the
; template copies it: by the app still exiting, or a moment after the app let go by a virus scanner, which opens a new
; exe to read it. The copy's "Error opening file for writing" dialog then waits on a person (#5444). So an update first
; moves the old harness-device.exe aside, to HARNESS_ASIDE beside it, and the copy writes a path nothing holds. A move
; needs only that every process with the file open shares deleting, as a scanner does and as Windows does for a running
; exe; on a holder that does not, MoveFileW fails with a sharing violation (32), the one error it gives for any open
; without FILE_SHARE_DELETE.
; It tries every 250 ms for HARNESS_RELEASE_WAIT_MS at most. Each pass:
; - While Restart Manager lists Harness Device running from the file (HARNESS_RM_HOLDERS_ARE_OURS), it waits: the app is
;   still exiting, and moved aside it would run on as the old version, while the new one, started after the install,
;   would leave as a second copy (instance.rs).
; - Else it moves the file aside, first deleting a HARNESS_ASIDE an earlier update left. Moved, the wait ends and one
;   line says so. A sharing violation, or an old HARNESS_ASIDE that cannot be deleted, as one still in use, keeps it
;   waiting.
;   Any other error ends the wait, one line gives its code, and the template carries on as before the move.
; Past the wait, held by Harness Device alone, hung or slow to exit, the template's Restart Manager step that follows
; ends it, as it did before the move, and the install goes on: one line says so. Held by anything else, a process that
; is not ours or a holder Restart Manager does not list, the update fails with one coded line in the app's log and the
; old version left working: harness-device.exe is untouched and, unless Harness Device still runs from it, started again
; with HARNESS_HELD_ARGUMENT, so the app, which checks for updates as it starts, tries again once its wait for this
; version is over. It quits with no page or dialog, so nothing waits on a person, and ends nothing; NSIS runs no
; .onInstFailed after Quit, and none is needed, as nothing was moved. Every update that waited logs how long, to set the
; bound from. Only an update moves the file: in any other install a held file is an app that runs, which Restart
; Manager offers to end at once. A fresh install has no file to move.
!define HARNESS_RELEASE_WAIT_MS 30000
; 1 from the move until the copy is in place (NSIS_HOOK_POSTINSTALL): what .onInstFailed puts back.
Var HarnessMovedAside
!macro HARNESS_MOVE_MAIN_BINARY_ASIDE
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "$INSTDIR\${HARNESS_EXE}"
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    ; $5 the start, $2 the passes that waited, and $4 how the wait ended: 0 it ran out, 1 moved, 2 another error, $6.
    System::Call 'kernel32::GetTickCount() i .r5'
    StrCpy $2 0
    StrCpy $4 0
    ${Do}
      ; $0 is 1 when Harness Device alone holds the file, $1 when it runs from it at all.
      !insertmacro HARNESS_RM_HOLDERS_ARE_OURS
      ${If} $1 = 0
        ${If} ${FileExists} "$INSTDIR\${HARNESS_ASIDE}"
          Delete "$INSTDIR\${HARNESS_ASIDE}"
        ${EndIf}
        ${IfNot} ${FileExists} "$INSTDIR\${HARNESS_ASIDE}"
          ; ?e pushes GetLastError.
          System::Call 'kernel32::MoveFileW(w "$INSTDIR\${HARNESS_EXE}", w "$INSTDIR\${HARNESS_ASIDE}") i .r3 ?e'
          Pop $6
          ${If} $3 <> 0
            StrCpy $4 1
            ${Break}
          ${EndIf}
          ${If} $6 <> 32
            StrCpy $4 2
            ${Break}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${IfThen} $2 = 0 ${|} DetailPrint "Waiting for Harness Device to close" ${|}
      IntOp $2 $2 + 1
      System::Call 'kernel32::GetTickCount() i .r3'
      IntOp $3 $3 - $5
      ${IfThen} $3 >= ${HARNESS_RELEASE_WAIT_MS} ${|} ${Break} ${|}
      Sleep 250
    ${Loop}
    ${If} $2 > 0
      System::Call 'kernel32::GetTickCount() i .r3'
      IntOp $3 $3 - $5
      !insertmacro HARNESS_LOG "update: waited $3 ms for ${HARNESS_EXE}"
    ${EndIf}
    ${If} $4 = 1
      StrCpy $HarnessMovedAside 1
      !insertmacro HARNESS_LOG "update: ${HARNESS_EXE} moved aside"
    ${ElseIf} $4 = 2
      !insertmacro HARNESS_LOG "update: ${HARNESS_EXE} not moved aside (error $6)"
    ; The wait ran out, so $3 is its length; $0 and $1 are from its last pass.
    ${ElseIf} $0 = 1
      !insertmacro HARNESS_LOG "update: ${HARNESS_EXE} still runs after $3 ms; left to Restart Manager"
    ${Else}
      !insertmacro HARNESS_LOG "update: install failed: ${HARNESS_EXE} held (code update-held)"
      ; A second Harness Device leaves the one still running (instance.rs).
      ${If} $1 = 0
        !insertmacro HARNESS_HELD_ARGUMENT
        nsis_tauri_utils::RunAsUser "$INSTDIR\${HARNESS_EXE}" "$HarnessHeldArgument"
      ${EndIf}
      SetErrorLevel 2
      Quit
    ${EndIf}
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; A silent (/S) install runs no .onGUIInit. The section has already made the output folder from $INSTDIR: when the move
; changes it, the output folder follows and the one made, still empty, goes (RMDir removes no folder with files). Then
; an update moves harness-device.exe aside, above.
!macro NSIS_HOOK_PREINSTALL
  Push $0
  StrCpy $0 $INSTDIR
  !insertmacro HARNESS_MOVE_INSTALL_FOLDER
  ${If} $0 != $INSTDIR
    SetOutPath $INSTDIR
    RMDir $0
  ${EndIf}
  Pop $0
  !insertmacro HARNESS_MOVE_MAIN_BINARY_ASIDE
!macroend

; The copy is in place: with AllowSkipFiles off, one that failed has failed the install before this. The old
; harness-device.exe goes, or an earlier one any install finds there; one still in use stays for the app's next start,
; which removes it (update.rs).
!macro NSIS_HOOK_POSTINSTALL
  StrCpy $HarnessMovedAside 0
  Delete "$INSTDIR\${HARNESS_ASIDE}"
!macroend

; An install that fails after the update moved harness-device.exe aside, at the copy or after it, puts the old one back,
; so a person is never left without the app. NSIS runs this when a section aborts, as the copy's Cancel and the
; template's Abort do: a silent install as it ends, any other once the person closes the page that says it failed. One
; MoveFileExW with MOVEFILE_REPLACE_EXISTING puts it back over a new harness-device.exe, whole or partial, when there is
; one. That one still held, as by whatever failed the copy, it tries again every 250 ms for HARNESS_PUT_BACK_WAIT_MS at
; most, then says it could not, with a code: a HARNESS_ASIDE gone is such a failure too.
!define HARNESS_PUT_BACK_WAIT_MS 5000
Function .onInstFailed
  ${If} $HarnessMovedAside = 1
    Push $0
    Push $1
    Push $2
    System::Call 'kernel32::GetTickCount() i .r1'
    ${Do}
      System::Call 'kernel32::MoveFileExW(w "$INSTDIR\${HARNESS_ASIDE}", w "$INSTDIR\${HARNESS_EXE}", i 1) i .r0'
      ${IfThen} $0 <> 0 ${|} ${Break} ${|}
      System::Call 'kernel32::GetTickCount() i .r2'
      IntOp $2 $2 - $1
      ${IfThen} $2 >= ${HARNESS_PUT_BACK_WAIT_MS} ${|} ${Break} ${|}
      Sleep 250
    ${Loop}
    ${If} $0 <> 0
      StrCpy $HarnessMovedAside 0
      !insertmacro HARNESS_LOG "update: install failed; ${HARNESS_EXE} put back"
    ${Else}
      !insertmacro HARNESS_LOG "update: install failed: ${HARNESS_EXE} not put back (code update-put-back)"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
FunctionEnd

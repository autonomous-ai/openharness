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
; harness-device.exe aside either writes the new one or fails, and .onInstFailed puts the old one back. The updater runs
; this installer silent (/S, its quiet mode in tauri.conf.json), so that box, and the one for a write that fails part
; way, as on a full disk, are answered by the installer itself: a passive one (/P) showed them and waited on a person.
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

; A GUI or passive (/P) install: after .onInit has read the key, before the reinstall page runs the old uninstaller on
; the folder the key holds.
!define MUI_CUSTOMFUNCTION_GUIINIT HarnessMoveInstallFolder
Function HarnessMoveInstallFolder
  !insertmacro HARNESS_MOVE_INSTALL_FOLDER
FunctionEnd

; The macros below run where the template inserts NSIS_HOOK_PREINSTALL, in its Install section, after it has defined
; VERSION, declared $UpdateMode, and included FileFunc.nsh (GetOptions): a macro's ${...} are read where it is
; inserted. HARNESS_LOG, which uses none of them, also runs in .onInstFailed.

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
  System::Call 'kernel32::CreateFileW(w "${_path}", i 0x80, i 7, p 0, i 3, i 0, p 0) p .R4'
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

; The processes that run from the installed harness-device.exe: every process K32EnumProcesses lists, its list grown
; while it comes back full, up to HARNESS_MAX_PROCESSES, that has not exited and whose image, by
; QueryFullProcessImageNameW, is that file by its identity (HARNESS_FILE_ID), never by its name or the text of its path:
; a program of the same name elsewhere is not ours. Only an image named harness-device.exe, in any case, is opened for
; its identity: the wait runs this every 250 ms, and opening every process's image file each time is the cost the name
; saves; the name only rules a process out, the identity still decides. Restart Manager is not asked: on the Windows
; runner it did not report a suspended Harness Device as ours (#5444). $0 is how many run. With _end 1, each is ended
; (TerminateProcess) and waited on, all within HARNESS_END_WAIT_MS, and $0 is how many still run after: the handle whose
; image passed the identity check is the one ended and waited on, so a process id reused after an exit is never ended.
; A process that does not open for its image is another account's or the system's, never this install's app. When the
; list cannot be read, $0 is 0.
!define HARNESS_MAX_PROCESSES 65536
!define HARNESS_END_WAIT_MS 10000
!macro HARNESS_OUR_APPS _end
  Push $1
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
  StrCpy $0 0
  System::Alloc 52
  Pop $R7
  !insertmacro HARNESS_FILE_ID "$INSTDIR\${HARNESS_EXE}"
  StrCpy $R1 $R4
  StrCpy $R2 $R5
  StrCpy $R3 $R6
  ${If} $R8 = 1
    ; The process ids, into $R0, $2 of them at most; $3 the bytes written. A list that fills the buffer may have more:
    ; again, twice as large.
    StrCpy $2 1024
    StrCpy $R0 0
    ${Do}
      IntOp $R9 $2 * 4
      System::Alloc $R9
      Pop $R0
      System::Call 'kernel32::K32EnumProcesses(p R0, i R9, *i 0 .r3) i .r1'
      ${If} $1 <> 0
      ${AndIf} $3 < $R9
        ${Break}
      ${EndIf}
      System::Free $R0
      StrCpy $R0 0
      ${IfThen} $1 = 0 ${|} ${Break} ${|}
      IntOp $2 $2 * 2
      ${IfThen} $2 > ${HARNESS_MAX_PROCESSES} ${|} ${Break} ${|}
    ${Loop}
    ${If} $R0 P<> 0
      System::Call 'kernel32::GetTickCount() i .r8'
      IntOp $4 $3 / 4
      IntOp $4 $4 - 1
      ${For} $5 0 $4
        IntOp $R9 $5 * 4
        IntPtrOp $R9 $R0 + $R9
        System::Call '*$R9(i .r6)'
        ; One handle for the whole look at the process, held until it is ended and waited on, so its id cannot be
        ; reused in between. $2 is 1 when that handle may end it.
        !if "${_end}" == "1"
          ; PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE. One that does not open so is still
          ; looked at, without them: ours, it is counted as still running.
          StrCpy $2 1
          System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i r6) p .r7'
          ${If} $7 P= 0
            StrCpy $2 0
            System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r6) p .r7'
          ${EndIf}
        !else
          ; PROCESS_QUERY_LIMITED_INFORMATION
          System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r6) p .r7'
        !endif
        ${If} $7 P<> 0
          StrCpy $1 0
          ; STILL_ACTIVE (259): a process that has exited, still open somewhere, runs nothing.
          System::Call 'kernel32::GetExitCodeProcess(p r7, *i 0 .R9) i .R8'
          ${If} $R8 <> 0
          ${AndIf} $R9 = 259
            System::Call 'kernel32::QueryFullProcessImageNameW(p r7, i 0, w .r9, *i ${NSIS_MAX_STRLEN}) i .r1'
          ${EndIf}
          ${If} $1 <> 0
            ; The image's base name, by the last characters of its full path: `==` ignores case, as Windows does.
            StrLen $3 "\${HARNESS_EXE}"
            IntOp $3 0 - $3
            StrCpy $3 $9 "" $3
            ${IfThen} $3 != "\${HARNESS_EXE}" ${|} StrCpy $1 0 ${|}
          ${EndIf}
          ${If} $1 <> 0
            !insertmacro HARNESS_FILE_ID $9
            ${If} $R8 = 1
            ${AndIf} $R4 = $R1
            ${AndIf} $R5 = $R2
            ${AndIf} $R6 = $R3
              !if "${_end}" == "1"
                ; It still runs unless the wait sees it exit, within what is left of HARNESS_END_WAIT_MS since the
                ; first.
                StrCpy $1 1
                ${If} $2 = 1
                  System::Call 'kernel32::TerminateProcess(p r7, i 1)'
                  System::Call 'kernel32::GetTickCount() i .R9'
                  IntOp $R9 $R9 - $8
                  IntOp $R9 ${HARNESS_END_WAIT_MS} - $R9
                  ${IfThen} $R9 < 0 ${|} StrCpy $R9 0 ${|}
                  ; WAIT_OBJECT_0: it has exited.
                  System::Call 'kernel32::WaitForSingleObject(p r7, i R9) i .R9'
                  ${IfThen} $R9 = 0 ${|} StrCpy $1 0 ${|}
                ${EndIf}
                IntOp $0 $0 + $1
              !else
                IntOp $0 $0 + 1
              !endif
            ${EndIf}
          ${EndIf}
          System::Call 'kernel32::CloseHandle(p r7)'
        ${EndIf}
      ${Next}
      System::Free $R0
    ${EndIf}
  ${EndIf}
  System::Free $R7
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
  Pop $1
!macroend

; The one argument the old harness-device.exe is started again with when an update finds it held or cannot move it
; aside, or fails after the move and puts it back, in $HarnessHeldArgument: `--update-held=${VERSION},<tries>`. The app
; (app.rs) then waits for this version as for one whose install failed <tries> times: two checks for one try, then
; four, eight, up to an hour, so a file held for good costs a growing wait, not a download every half minute. <tries>
; is 1, or one more than the tries of an `--update-held=` for this same version among the updater's /ARGS, read as the
; template reads /ARGS, from $CMDLINE with GetOptions: the updater passes there the arguments of the app that started
; this update, so the count goes on from one held update to the next. It stops at 99, so the text stays bounded. Only
; this version and a count this macro checked reach the argument: no other text of the command line. The app reads no
; other argument, so none is passed on. After an update that installs, the template's /R start passes the same /ARGS to
; the new version, which drops a held version that is not newer than its own, unsaid.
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

; An update that installed nothing starts the old harness-device.exe again with $HarnessHeldArgument, which
; HARNESS_MOVE_MAIN_BINARY_ASIDE set, so the app, which checks for updates as it starts, tries again once its wait for
; this version is over. Not while Harness Device still runs from the file: a second one leaves the one still running
; (instance.rs). Uses $0. Also inserted in .onInstFailed, a function compiled where this file is included, so it reads
; no define of the template's, such as VERSION, and calls no nsis_tauri_utils, whose folder the template adds only
; later: kernel32's CreateProcessW, through NSIS's own System plugin, starts it. The install is per user (installMode
; currentUser), never elevated, so the app runs as the person without the plugin's RunAsUser.
; One line says whether it started, a failure with Windows' error and a code: NSIS's Exec only set the error flag, so a
; relaunch that never ran left no trace (#5444). CreateProcessW returns once the process exists, its first thread
; running, so the installer's quit right after cannot stop it being made. The command line goes in a register, which
; System copies into a buffer of its own that CreateProcessW may write; the app runs in the install folder, as with
; Exec, and both handles it returns are closed.
!macro HARNESS_START_HELD
  !insertmacro HARNESS_OUR_APPS 0
  ${If} $0 = 0
    Push $1
    Push $2
    Push $3
    Push $4
    ; Zeroed (System::Alloc), the sizes of an x86 installer's STARTUPINFOW, whose cb says its size, and
    ; PROCESS_INFORMATION: two handles, then two ids.
    !if ${NSIS_PTR_SIZE} != 4
      !error "HARNESS_START_HELD sizes its structures for an x86 installer"
    !endif
    System::Alloc 68
    Pop $1
    System::Call '*$1(i 68)'
    System::Alloc 16
    Pop $2
    StrCpy $3 '"$INSTDIR\${HARNESS_EXE}" $HarnessHeldArgument'
    ; ?e pushes GetLastError.
    System::Call 'kernel32::CreateProcessW(p 0, w r3, p 0, p 0, i 0, i 0, p 0, w "$INSTDIR", p r1, p r2) i .r4 ?e'
    Pop $3
    ${If} $4 <> 0
      System::Call '*$2(p .r3, p .r4)'
      System::Call 'kernel32::CloseHandle(p r3)'
      System::Call 'kernel32::CloseHandle(p r4)'
      !insertmacro HARNESS_LOG "update: started the old app"
    ${Else}
      !insertmacro HARNESS_LOG "update: the old app did not start (error $3) (code update-start-failed)"
    ${EndIf}
    System::Free $1
    System::Free $2
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  ${EndIf}
!macroend

; One try at moving harness-device.exe aside, to HARNESS_ASIDE, first deleting one an earlier update left. $4 is 1 when
; it moved; 2 on an error that is no hold, its code in $6; 0 when it is held: a sharing violation (32), or an old
; HARNESS_ASIDE that cannot be deleted, as one still in use. Uses $3.
!macro HARNESS_TRY_MOVE_ASIDE
  StrCpy $4 0
  ${If} ${FileExists} "$INSTDIR\${HARNESS_ASIDE}"
    Delete "$INSTDIR\${HARNESS_ASIDE}"
  ${EndIf}
  ${IfNot} ${FileExists} "$INSTDIR\${HARNESS_ASIDE}"
    ; ?e pushes GetLastError.
    System::Call 'kernel32::MoveFileW(w "$INSTDIR\${HARNESS_EXE}", w "$INSTDIR\${HARNESS_ASIDE}") i .r3 ?e'
    Pop $6
    ${If} $3 <> 0
      StrCpy $4 1
    ${ElseIf} $6 <> 32
      StrCpy $4 2
    ${EndIf}
  ${EndIf}
!macroend

; The updater starts this installer (/UPDATE) and then exits the app, so harness-device.exe can be held when the
; template copies it: by the app still exiting, or a moment after the app let go by a virus scanner, which opens a new
; exe to read it. The copy's "Error opening file for writing" dialog then waits on a person (#5444). So an update first
; moves the old harness-device.exe aside, to HARNESS_ASIDE beside it, and the copy writes a path nothing holds. A move
; needs only that every process with the file open shares deleting, as a scanner does and as Windows does for a running
; exe; on a holder that does not, MoveFileW fails with a sharing violation (32), the one error it gives for any open
; without FILE_SHARE_DELETE.
; It tries every 250 ms for HARNESS_RELEASE_WAIT_MS at most. Each pass:
; - While Harness Device runs from the file (HARNESS_OUR_APPS), it waits: the app is still exiting, and moved aside it
;   would run on as the old version, while the new one, started after the install, would leave as a second copy
;   (instance.rs).
; - Else it tries the move (HARNESS_TRY_MOVE_ASIDE). Moved, the wait ends and one line says so. Held, it waits. Any
;   other error, as access denied (5) in a folder that refuses new files (a locked-down folder, or Defender's
;   Controlled Folder Access), ends the wait, and the update with it, as below; the old exe still runs there. (A file
;   whose own ACL denies deleting it refuses the move too, but Windows will not start it either.) An update writes the
;   new exe only into the path the move freed, never over the old one in place: a copy that failed part way there, as
;   on a full disk in such a folder, which lets its files be written, would leave a broken exe, and nothing to put
;   back.
; Past the wait with Harness Device still running from the file, hung or too slow to exit, the hook ends it, and only
; it, by the file's identity, waiting HARNESS_END_WAIT_MS at most for it to exit: one line says so, and the file is
; moved aside as above, a held move tried again for HARNESS_ENDED_MOVE_WAIT_MS at most. Held by anything else, a
; process that is not ours or one ours that did not end, or not moved for another error, the update fails with one
; coded line in the app's log, update-held or update-move-failed with the error's number, and the old version left
; working: harness-device.exe is untouched and started again (HARNESS_START_HELD). It quits with no page or dialog, so
; nothing waits on a person; NSIS runs no .onInstFailed after Quit, and none is needed, as nothing was moved. Every
; update that waited logs how long, to set the bound from.
; The lines hold fixed text and numbers only: no path and no user name. Only an update moves the file: in any other
; install a held file is an app that runs, which the template's Restart Manager step offers to end. A fresh install has
; no file to move.
!define HARNESS_RELEASE_WAIT_MS 30000
!define HARNESS_ENDED_MOVE_WAIT_MS 3000
; 1 from the move until the copy is in place (NSIS_HOOK_POSTINSTALL): what .onInstFailed puts back.
Var HarnessMovedAside
!macro HARNESS_MOVE_MAIN_BINARY_ASIDE
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "$INSTDIR\${HARNESS_EXE}"
    Push $0
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    ; $5 the start, $2 the passes that waited, $0 the processes of ours the last pass found, and $4 as
    ; HARNESS_TRY_MOVE_ASIDE sets it, 0 when the wait ran out.
    System::Call 'kernel32::GetTickCount() i .r5'
    StrCpy $2 0
    StrCpy $4 0
    ${Do}
      !insertmacro HARNESS_OUR_APPS 0
      ${If} $0 = 0
        !insertmacro HARNESS_TRY_MOVE_ASIDE
        ${IfThen} $4 <> 0 ${|} ${Break} ${|}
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
    ; The wait ran out, so $3 is its length, with Harness Device still running from the file.
    ${If} $4 = 0
    ${AndIf} $0 > 0
      !insertmacro HARNESS_OUR_APPS 1
      ${If} $0 = 0
        !insertmacro HARNESS_LOG "update: ${HARNESS_EXE} still ran after $3 ms; ended it"
        ; An ended process can still hold its exe for a moment as Windows tears it down, so a held move tries again
        ; every 250 ms, for HARNESS_ENDED_MOVE_WAIT_MS at most; $2 the start, $5 how long since.
        System::Call 'kernel32::GetTickCount() i .r2'
        ${Do}
          !insertmacro HARNESS_TRY_MOVE_ASIDE
          ${IfThen} $4 <> 0 ${|} ${Break} ${|}
          System::Call 'kernel32::GetTickCount() i .r5'
          IntOp $5 $5 - $2
          ${IfThen} $5 >= ${HARNESS_ENDED_MOVE_WAIT_MS} ${|} ${Break} ${|}
          Sleep 250
        ${Loop}
      ${EndIf}
    ${EndIf}
    ; Here, where VERSION is defined, for HARNESS_START_HELD below or in .onInstFailed.
    !insertmacro HARNESS_HELD_ARGUMENT
    ${If} $4 = 1
      StrCpy $HarnessMovedAside 1
      !insertmacro HARNESS_LOG "update: ${HARNESS_EXE} moved aside"
    ${Else}
      ${If} $4 = 2
        !insertmacro HARNESS_LOG "update: install failed: ${HARNESS_EXE} not moved aside (error $6) (code update-move-failed)"
      ${Else}
        !insertmacro HARNESS_LOG "update: install failed: ${HARNESS_EXE} held (code update-held)"
      ${EndIf}
      !insertmacro HARNESS_START_HELD
      SetErrorLevel 2
      Quit
    ${EndIf}
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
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

; An uninstall removes a harness-device.exe.old an update left that no start of the app has removed yet: before the
; template's RMDir, which removes only an empty folder, so the install folder goes too. One still in use is marked to
; go at the next restart, so the uninstall goes on without it.
!macro NSIS_HOOK_PREUNINSTALL
  Delete /REBOOTOK "$INSTDIR\${HARNESS_ASIDE}"
!macroend

; An update that fails after the move ends by itself: the old harness-device.exe, moved aside, is put back, with one
; coded line in the app's log, and started again as after a held update (HARNESS_START_HELD), as the template starts
; the app only after an install that succeeded. NSIS runs this when a section aborts, as the copy's Cancel and the
; template's Abort do: a silent install as it ends, any other once the person closes the page that says it failed. One
; MoveFileExW with MOVEFILE_REPLACE_EXISTING puts it back over a new harness-device.exe, whole or partial, when there is
; one. That one still held, as by whatever failed the copy, it tries again every 250 ms for HARNESS_RELEASE_WAIT_MS at
; most, the bound of the wait before the move, as a virus scanner holding the new file holds it as long as the old one;
; then it says it could not, with a code, and starts nothing: a HARNESS_ASIDE gone is such a failure too.
; $UpdateMode is the template's, declared after this file is included, so it cannot be read here: $HarnessMovedAside,
; set only by an update's move, says there is something to put back. An update that did not move the file has quit
; before any copy (HARNESS_MOVE_MAIN_BINARY_ASIDE), and any other install's failure, as the WebView2 section's, which
; aborts only outside an update, starts nothing and logs nothing.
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
      ${IfThen} $2 >= ${HARNESS_RELEASE_WAIT_MS} ${|} ${Break} ${|}
      Sleep 250
    ${Loop}
    ${If} $0 <> 0
      StrCpy $HarnessMovedAside 0
      !insertmacro HARNESS_LOG "update: install failed; ${HARNESS_EXE} put back (code update-install-failed)"
      !insertmacro HARNESS_START_HELD
    ${Else}
      !insertmacro HARNESS_LOG "update: install failed: ${HARNESS_EXE} not put back (code update-put-back)"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
FunctionEnd

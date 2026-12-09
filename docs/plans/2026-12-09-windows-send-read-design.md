# Windows: `harness send` reads its file through `harness-pty read-file` (#5036)

## Why

`harness send --file` and `--text-file` run with no permission question and, on Codex, outside the sandbox. So they
must never read for an agent a file the agent could not read itself, and they read only from the temporary folder. This
is the PM's first condition on #4995.

On macOS and Linux, #4995 proves this. On Windows it only narrows a race, because Node can neither open a file without
following links nor name the file a handle holds. This item closes the race on Windows.

## Goals

- On Windows, the CLI sends only bytes read through a handle whose own final path is inside a temporary folder, from a
  regular file with exactly one name.
- macOS and Linux behave as they do today, and Windows refuses only what a Mac would refuse, with the same copy. The
  differences: on Windows 11 22H2 and later a junction the account made in the folder is not followed, where a Mac
  reads through a link the account made (Design step 4); and a file another program holds open with the right to
  delete it is not read until that program lets it go (Design step 6).
- When the installed `harness-pty.exe` cannot do the read, it fails closed.

- The temporary folder is the account's own, never one the command's environment names (the leader, 2026-12-09:
  "otherwise the rule is a setting the command chooses"). On macOS and Linux, #4995 (PR #5043) does this before it
  merges. On Windows, this item does it.

**Non-goals:** reading anything other than these two flags' files; a change to how the terminal host updates or rolls
back.

**Anti-goals:**
- a new binary, addon or language;
- an operation of the running terminal host, since the most trusted process meets the outside least;
- any fallback to a Node read on Windows.

## Approaches

1. **Proof in TypeScript by handle identity** (the PM's first choice). This is what #4995 already does: the bigint
   `fstat` of the opened handle equals the `lstat` of the checked name, with `nlink` 1. It proves that the file opened
   is the file looked up. It does not prove that the lookup stayed inside the folder. On Windows, Node resolves every
   lookup again from the whole path. A folder on that path swapped for a junction (no privilege needed) sends the `lstat`
   and the open to the same outside file, so the identities match. **Rejected:** it cannot close the race.
2. **Only files directly in the temporary folder, with the folder pinned as the working folder.** This would close
   the race, but Windows would then refuse what a Mac takes (any subfolder), against the Windows rules. **Rejected.**
3. **A one-shot `read-file` in `harness-pty.exe`** (chosen; the leader's go, 2026-12-09). It opens the file without
   following a reparse point, checks the opened handle's final path, and reads through that same handle. The binary is
   already shipped, signed and installed on every Windows install. The CLI already runs its one-shots (`ps --json`
   proves `send`'s pane in `callerPane.ts`). This follows the one-shot rule of
   `docs/plans/2026-11-27-windows-codex-rescan-design.md`: never an op of the running host, `{"unsupported":true}` off
   Windows, nothing logged, output on stdout.

## Decided

- **Approach 3** (the leader's go). Two security reviews before the PR is ready (the leader).
- **Fail closed** (the leader, answer A). If the installed `harness-pty.exe` has no `read-file`, `send` refuses and
  sends nothing. That covers an unknown one-shot (exit 2) and a rolled-back host. Tests cover both.
- **A red test first, on Windows CI** (the PM).
- **No exploit steps in public text** (the leader).
- **The temporary folder comes from the account** (the leader, answer A on the builder check). On Windows, it is the
  account's profile folder plus `AppData\Local\Temp`, found by `read-file` itself; nothing the account can set chooses
  it, its registry's `TEMP` included (the leader, after a security review, 2026-12-10). macOS and Linux are done in
  #5043.
- **The builder's three calls, confirmed by the leader:**
  - the base is `main` after #4995 merges;
  - a link as the file's last name is followed, then judged by the handle's final path, as a Mac follows it (on
    Windows 11 22H2 and later, not a junction an account that is no administrator made: the leader, after a security
    review, 2026-12-10);
  - the CLI's path check runs first, and device paths are refused.

## Design

### `harness-pty read-file` (Rust, `pty/src/`)

`harness-pty read-file --max <bytes> -- <path>`

1. The arguments are parsed strictly, as the other one-shots' are: `--max` is from 1 to 20 MiB + 1, and `<path>` is
   exactly one absolute path. Anything else exits 2 with the usage line, which is also what an older binary does for
   the unknown command.
2. **The temporary folder is the account's.** It is the profile folder `GetUserProfileDirectoryW` gives for the
   process token, plus `\AppData\Local\Temp`. Nothing from an environment chooses it: not the process's own, and not
   `TEMP` in the account's registry (`HKCU\Environment`), which the account itself can write. The profile's path in
   the registry may hold `%SystemDrive%`, which `GetUserProfileDirectoryW` expands from the process's environment, so
   `read-file` first sets its own `SystemRoot` and `SystemDrive` from `GetSystemWindowsDirectoryW` and that folder's
   drive (none of the caller's), and names no folder if it cannot (a security review, 2026-12-10). The folder is
   opened in its `\\?\` form as a directory (`FILE_FLAG_BACKUP_SEMANTICS`) and named by `GetFinalPathNameByHandleW`
   (`VOLUME_NAME_DOS`, then `open_files::dos_path`). That name must be the expected path, A–Z case aside (the profile's
   path as Windows keeps it may differ in case from the names on the disk), on a drive of this computer, and not a
   drive's root. So a link on the way, a share or a root names no folder. If any of this fails, the answer is
   `{"refused":"outside"}` with no folder named. A folder Windows keeps for each logon session (`…\Temp\2`) is inside it,
   so its files count. Today's second folder, `<drive>:\tmp`, is dropped on Windows: a folder at a drive's root can be
   made by any user, so through the working folder's drive the command would choose it. Windows has no `/tmp`
   convention to keep.
3. **Paths that cannot be a file in that folder are refused before anything is opened:** device and raw namespaces
   (`\\.\`, `\\?\`, `\??\`). The path is also made whole with `GetFullPathNameW` (string only) and must start
   with the folder as typed or as its final path, each of the folder's names as given or in its 8.3 form (A–Z
   folded), so a path typed through the folder's 8.3 short form is not refused where a Mac reads it. The 8.3 forms are
   the folder's own (`GetShortPathNameW` of the folder), never looked up on the typed path, which a link could lead to
   another computer. This is a pre-filter only, so nothing on a path outside is looked up or opened; step 5 decides.
4. Before anything is opened, `read-file` turns on Windows' redirection trust policy for its own process
   (`SetProcessMitigationPolicy`, `ProcessRedirectionTrustPolicy`, `EnforceRedirectionTrust`; Windows 11 22H2 and
   later): no junction an account that is no administrator made is followed, and an open through one answers
   `{"refused":"missing","code":"ERROR_UNTRUSTED_MOUNT_POINT"}`. A Mac reads through a link the account made, so this
   is a difference. Older Windows refuses the call, and `read-file` goes on without it, as it does if a Windows that
   has the policy refuses: every open is still judged by its final path in step 5, and refusing every file would leave
   the sender nothing to do. `<path>` is opened with `CreateFileW` for its attributes only, sharing read, write and
   delete, as `OPEN_EXISTING`, with `FILE_FLAG_BACKUP_SEMANTICS` so a folder can be judged too. A link as the last
   name is followed, as on a Mac, and what was opened is judged in step 5.
5. On that handle, in order (the final review):
   - `GetFileType` is `FILE_TYPE_DISK`, else `outside`: a pipe or a device is never a file in the folder, so its type
     tells nothing of what is outside (the leader, after a security review, 2026-12-10);
   - the final path (`GetFinalPathNameByHandleW`, `dos_path`) is inside the folder, else `outside`: the folder's final
     path plus a separator is a prefix, compared exactly, since both names come from Windows itself;
   - the attributes are not a directory, else `not_a_file`;
   - `NumberOfLinks` is 1, else `linked`.
6. `read-file` reopens that same file for reading with `ReOpenFile` (`GENERIC_READ`, `FILE_FLAG_SEQUENTIAL_SCAN`, no
   backup semantics, so the file's own access rules apply). It shares reading and writing, not deletion, so while it
   is held no name of the file can be removed or renamed. It judges that handle again: the last three checks of step
   5, then the file's own list of its names (`FileHardLinkInformation`) holds exactly one, whose folder, opened by its
   id, is the folder or inside it, and no delete is pending (else `missing`, `ERROR_DELETE_PENDING`). A name the first
   judgement saw may have gone since; this one stays. A file another program holds open with the right to delete it
   answers `missing` (`ERROR_SHARING_VIOLATION`) until that program lets it go. `read-file` reads through that
   handle, at most `--max` bytes, writes one header line `{"size":<bytes at open>}` and then the bytes, and exits 0.
7. A refusal writes one line `{"refused":"outside"|"not_a_file"|"linked","folder":"<the account's temporary folder>"}`
   and exits 1. The folder is named so that the CLI's copy can say where to copy the file. An OS failure writes
   `{"refused":"missing","code":"<ERROR_* name or number>"}` and exits 1. Off Windows the answer is
   `{"unsupported":true}` with exit 3.
8. Nothing is logged, and no path or content goes to stderr.

### CLI (`cli/src/messages/command.ts`)

- On win32, `readInTempFolder` asks `harness-pty read-file` for the bytes, through a new small module beside
  `windows/processTable.ts`. The binary is found as `callerPane` finds it:
  `ptyHostBinary({ env: {}, runtimeDir: harnessPath('runtime', accountHome()) })`. A binary that the command's
  environment names is never run.
- The call is `execFile` with `windowsHide`, a 10 s timeout and `maxBuffer` of the header plus `--max`, and never less
  than the longest refusal line: its folder is at most 32,767 UTF-16 units, each at most 6 bytes once JSON-escaped.
  - `--max` is `LIMITS.fileBytes + 1`, as today.
  - The host's environment is `SystemRoot` and a `PATH` of its `System32` alone, never the caller's (the leader,
    after a security review, 2026-12-10): with `PATH` given, libuv copies none of the caller's folders for Windows to
    look for a library in. libuv still adds the other few variables Windows programs expect from the CLI's own;
    `read-file` reads none of them, and sets its own `SystemRoot` and `SystemDrive` (Design step 2).
  - The path is the typed one, resolved against the working folder. On Windows the CLI names no folders: `read-file`
    takes the account's.
  - The refusal copy names the folder `read-file` reported.
- The answer maps onto today's `Read | Refused`, so `readSendFile` and `readMessageFile` keep their codes and copy
  (`FILE_NOT_IN_TMP`, `NOT_A_FILE`, `FILE_UNREADABLE`, `TEXT_FILE`, `FILE_TOO_LARGE`).
- **Fail closed:** exit 2, a missing binary, a timeout, or output that does not parse all refuse with a new code,
  `FILE_READER_OLD`. Its copy is: "This computer's terminal host could not read the file for harness send (<cause>).
  Update Harness, then send again.", the cause one of `exit 2`, `timed out`, `not found` (no binary) and `bad answer`
  (anything else: output past the buffer, a crash, output that does not parse). Nothing is sent.
- Off win32 nothing changes.
- On win32, the chdir and identity path is no longer used and is removed, together with its Windows-only comment.

### Tests

- **Red first, on Windows CI** (`command.windows.spec.ts`):
  - A folder on the checked path becomes a junction to an outside folder after the check, staged through the seam.
    Today's read returns the outside bytes. The fixed read refuses as `FILE_NOT_IN_TMP` with nothing read.
  - A command that sets its own `TEMP`/`TMP` to an outside folder cannot read a file there. Today it can.
- **CLI specs:**
  - an older binary that exits 2 refuses with `FILE_READER_OLD`;
  - so does a rolled-back host, where `current-pty` names a version without `read-file`;
  - so do a missing binary and a timeout;
  - a header plus bytes maps to the same `SendFile` as today.
- **Rust tests** on the `windows-pty` runners (`cargo test`):
  - a file in the folder is read whole, with its size;
  - `--max` stops the read;
  - a junction folder on the path pointing outside is refused;
  - a hard link, a directory and a path outside are refused;
  - a process whose own `TEMP`, `TMP`, `USERPROFILE`, `LOCALAPPDATA` or `SystemDrive` names another folder, or whose
    account's registry `TEMP` and `TMP` do, still gets the profile's folder;
  - a device path is refused before anything is opened;
  - a link as the last name pointing inside the folder is read, and one pointing outside or to a device is `outside`;
  - a file with one name in the folder and one outside is `linked` by the one and `outside` by the other, and one
    whose name in the folder went after it was opened is refused (in the binary's own tests);
  - a junction the account made in the folder is not followed where Windows has the redirection trust policy, and is
    read where it has not;
  - a file no one may read is not read with the backup right on, and a folder no one may open shows the right reaches
    `read-file`;
  - a missing file answers `missing`;
  - bad arguments exit 2;
  - `{"unsupported":true}` with exit 3 off Windows (Linux `pty-checks`).
- `scripts/ci-plan.py`: no change expected. `command.windows.spec.ts` is already in `WINDOWS_SPECS`, and `pty/` already
  selects `windows-e2e` and `windows-pty`. A change there gets the two required security reviews.

### Docs

- `docs/windows-rules.md`: the new one-shot, beside `ps --ancestors`, `files --json` and `open-link`.
- `cli.rs` USAGE, `docs/plans/2026-12-09-send-file-design.md`'s known gap: closed.

## Constraints

- Within the architecture: Rust stays in a binary that already ships. `windows-sys` 0.59 already enables
  `Win32_Storage_FileSystem` and `Win32_UI_Shell` (`GetUserProfileDirectoryW`); `Wdk_Storage_FileSystem` is added,
  for the file's list of its names (`NtQueryInformationFile`), and `Win32_System_SystemInformation`, for the
  computer's Windows folder (`GetSystemWindowsDirectoryW`).
- No content, name, path or id in a log or an error.
- No hot path: one short process per `send --file` on Windows.
- Platforms: Windows (x64 and arm64) is changed. macOS and Linux are unchanged and checked by their existing specs.
- Rust is built and tested on Windows CI only, since the builder's Mac has no cargo.

## Known limits

- A name in the temporary folder can lead to another computer, and making one needs no right. Windows contacts that
  computer when the file is opened, before the handle is checked. No bytes are sent: the final path is outside, so the
  file is refused. On Windows 11 22H2 and later `read-file` follows no junction an account that is no administrator
  made (Design step 4); older Windows keeps this limit, as does a symbolic link where Developer Mode lets the account
  make one. It is stated in the PR as a known limit, with no issue (the leader, 2026-12-09, corrected after a security
  review, 2026-12-10).
- A `TEMP` the account moved elsewhere is not the folder (closed after a security review, 2026-12-10: the registry no
  longer chooses it). A file in the moved folder is refused `FILE_NOT_IN_TMP`, and the copy names the profile's
  `AppData\Local\Temp` to copy it into.
- If `read-file` cannot name the account's folder, the copy reads "Copy the file to the temporary folder first; <path>
  is not in it." (the leader, 2026-12-09).

## Left to the builder

- The module name for the CLI side and the exact Rust file (`pty/src/read_file.rs` is proposed).
- How the red test stages the swap through the seam.
- How the older-binary spec fakes exit 2 on Windows (an injected exec, or a built stand-in).

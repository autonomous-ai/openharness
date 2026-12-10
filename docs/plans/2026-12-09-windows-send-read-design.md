# Windows: `harness send` reads its file through `harness-pty read-file` (#5036)

## Why

`harness send --file` and `--text-file` run with no permission question and, on Codex, outside the sandbox. So they
must never read for an agent a file the agent could not read itself, and they read only from the temporary folder. This
is the PM's first condition on #4995.

On macOS and Linux, #4995 proves this. On Windows it only narrows a race, because Node can neither open a file without
following links nor name the file a handle holds. This item closes the race on Windows.

## Goals

- On Windows, the CLI sends only bytes read through a handle whose own final path is inside a temporary folder, from a
  regular file with exactly one name, opened with no link or junction below the profile folder followed.
- macOS and Linux behave as they do today, and Windows refuses only what a Mac would refuse, with the same copy. The
  differences: a link or junction in the folder is refused as `outside`, as the last name or on the way, where a Mac
  follows a link as the last name and judges what it reaches (Design step 4); and a file another program holds open
  with the right to delete it is not read until that program lets it go (Design step 6).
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
  - no link or junction below the profile folder is followed, as the file's last name or on the way: one is refused as
    `outside`, the answer a Mac gives a link it refuses. One at or above the profile folder is an administrator's to
    make, and is followed (the leader, after a security review, 2026-12-10; this replaces following a link as the last
    name and Windows' redirection trust policy);
  - the path is checked before anything is opened, and device paths are refused: on Windows the CLI does no path
    check before it calls the host, and `read-file` filters the path before any open (Design step 3).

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
   opened one name at a time, each relative to the handle of the folder before it (`NtCreateFile`), from the root of
   the profile's drive by its name in Windows' global names (`\GLOBAL??\C:\`). That root is the one path `read-file`
   opens by name: a drive letter a logon session or a process defines for itself is not seen there. A link or junction
   on the profile folder's own path is followed, as only an administrator makes one there. `AppData`, `Local` and
   `Temp` are opened without following one (`FILE_OPEN_REPARSE_POINT`), and one that is a link or junction names no
   folder. The folder's handle is held, and the folder is named by `GetFinalPathNameByHandleW` (`VOLUME_NAME_DOS`, then
   `open_files::dos_path`). That name must be the expected path, A–Z case aside (the profile's path as Windows keeps
   it may differ in case from the names on the disk), on a drive of this computer, and not a drive's root. So a link
   on the way, a share or a root names no folder. If any of this fails, the answer is
   `{"refused":"outside"}` with no folder named. A folder Windows keeps for each logon session (`…\Temp\2`) is inside it,
   so its files count. Today's second folder, `<drive>:\tmp`, is dropped on Windows: a folder at a drive's root can be
   made by any user, so through the working folder's drive the command would choose it. Windows has no `/tmp`
   convention to keep.
3. **Paths that cannot be a file in that folder are refused before anything is opened:** device and raw namespaces
   (`\\.\`, `\\?\`, `\??\`). The path is also made whole with `GetFullPathNameW` (string only) and must start
   with the folder as typed or as its final path, each of the folder's names as given or in its 8.3 form (A–Z
   folded), so a path typed through the folder's 8.3 short form is not refused where a Mac reads it. The 8.3 forms are
   the folder's own, asked of the handles it was opened through (`NtQueryInformationFile`,
   `FileAlternateNameInformation`), so no name is looked up for them. This is a pre-filter only, so nothing on a path
   outside is looked up or opened. What it leaves is the names below the folder, which step 4 opens.
4. Each name below the folder is opened relative to the handle of the folder before it, one name at a time
   (`NtCreateFile`), for its attributes only, sharing read, write and delete. It is opened with
   `FILE_OPEN_REPARSE_POINT`, so a link or junction is opened itself and never followed, and with no backup intent,
   so each opens only with the account's own rights, whatever right its caller holds; a folder opens too, to be
   judged. A folder on the way that is a link or junction (`FILE_ATTRIBUTE_REPARSE_POINT`) is refused as `outside`,
   wherever it leads. One that is missing or no folder answers `missing` (`ERROR_PATH_NOT_FOUND`). The last name is
   judged in step 5. Every name is opened in a folder on the disk, so nothing opened is a pipe or a device. A Mac
   follows a link as the last name, so this is a difference (Goals).
5. On that handle, in order (the final review):
   - it is no link or junction (`FILE_ATTRIBUTE_REPARSE_POINT`), else `outside`;
   - the final path as the kernel names it (`GetFinalPathNameByHandleW`, `VOLUME_NAME_NT`) is inside the folder's,
     named the same way from the folder's own handle, else `outside`: the folder's path plus a separator is a prefix,
     compared exactly, since both names come from Windows itself and neither depends on how the sign-in session names
     drives;
   - the attributes are not a directory, else `not_a_file`;
   - `NumberOfLinks` is 1, else `linked`.
6. `read-file` reopens that same file for reading with `ReOpenFile` (`GENERIC_READ`, `FILE_FLAG_SEQUENTIAL_SCAN`,
   `FILE_FLAG_OPEN_REPARSE_POINT` so a file that became a link since is not followed, no backup semantics, so the
   file's own access rules apply). It shares reading and writing, not deletion, so while it is held no name of the
   file can be removed or renamed. It judges that handle again: the checks of step 5, then the file's own list of its
   names (`FileHardLinkInformation`) holds exactly one, whose folder, opened by its id (`NtCreateFile`,
   `FILE_OPEN_BY_FILE_ID` and `FILE_DIRECTORY_FILE`, with no backup intent, as every open of the read), is the folder
   or inside it, and no delete is pending (else `missing`, `ERROR_DELETE_PENDING`). A name the first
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
- harness send runs only the installed terminal host, and on Windows runs no program it finds by name: the process
  table that proves its daemon is the installed host's (`lib/windows/installedHost.ts`), and a `TMUX_PANE` names no pane.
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
  - a header plus bytes maps to the same `SendFile` as today;
  - a link to a file in the folder is refused as `FILE_NOT_IN_TMP` on Windows, and read on macOS and Linux.
- **Rust tests** on the `windows-pty` runners (`cargo test`):
  - a file in the folder is read whole, with its size;
  - `--max` stops the read;
  - a junction folder on the path pointing outside is refused;
  - a hard link, a directory and a path outside are refused;
  - a process whose own `TEMP`, `TMP`, `USERPROFILE`, `LOCALAPPDATA` or `SystemDrive` names another folder, or whose
    account's registry `TEMP` and `TMP` do, still gets the profile's folder;
  - a device path is refused before anything is opened, and so is the folder typed through a share that leads to
    it (`\\localhost\C$\…`, by name and by address), which the test's own process reads through;
  - a link or junction as the last name, or a link or junction folder on the way, is refused as `outside` and not
    followed, whether it leads into the folder, out of it or to a device; what it leads to is kept from every open, so
    a refusal shows it was never reached;
  - a file with one name in the folder and one outside is `linked` by the one and `outside` by the other, and one
    whose name in the folder went after it was opened is refused (in the binary's own tests);
  - the folder's 8.3 form, asked of the handles it was opened through, is the one Windows looks up by name
    (`GetShortPathNameW`, in the test alone), and under CI a runner's user folder is seen to have one; a path typed
    through it is read;
  - the read opens one path by name, the drive's root in global names, and every other name relative to a folder it
    holds open: the builder of that root is tested on every OS, and a test of `read_file.rs` itself holds every Windows
    function and file system call its code makes to a list, each with its reason, so no other open or look-up by name
    (`CreateFileW`, `GetShortPathNameW` and the like) passes;
  - with the backup right on in the caller, a folder no one may open is not opened, as the last name or on the way,
    nor by its id as the folder holding the file's one name, and a file no one may read is not read; the list test
    refuses backup intent in the read's code;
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
  for the file's list of its names and its 8.3 name (`NtQueryInformationFile`) and for opening one name in a folder
  (`NtCreateFile`), `Wdk_Foundation` for that open's `OBJECT_ATTRIBUTES`, `Win32_System_SystemInformation`, for
  the computer's Windows folder (`GetSystemWindowsDirectoryW`), `Win32_System_Environment`, for a test's
  `ExpandEnvironmentStringsW`, and `Win32_Globalization`, for comparing variable names as Windows does
  (`CompareStringOrdinal`).
- `read-file` loads libraries from System32 only.
- harness.exe and harness-launch.exe give node the computer's own Windows folder, and none of Node's own start
  settings (`NODE_START_VARIABLES`), each name once whatever copies in other case the caller's environment holds:
  harness.exe through `Command`'s `env` and `env_remove`, which merge a name's copies; harness-launch.exe through
  a block of its own, each name once, the first copy kept (a security review, 2026-12-10). The host `read-file`
  gets each name once too: Node drops copies of a name from the environment it is given, and libuv adds only
  the names it lacks.
- No content, name, path or id in a log or an error.
- No hot path: one short process per `send --file` on Windows.
- Platforms: Windows (x64 and arm64) is changed. macOS and Linux are unchanged and checked by their existing specs.
- Rust is built and tested on Windows CI only, since the builder's Mac has no cargo.

## Known limits

- A link or junction at or above the profile folder is followed: making one there is an administrator's. None below
  it is (Design steps 2 and 4; the leader, after a security review, 2026-12-10).
- The read uses the account's rights, not an agent sandbox's, as on macOS and Linux (#4995).
- A `TEMP` the account moved elsewhere is not the folder (closed after a security review, 2026-12-10: the registry no
  longer chooses it). A file in the moved folder is refused `FILE_NOT_IN_TMP`, and the copy names the profile's
  `AppData\Local\Temp` to copy it into.
- If `read-file` cannot name the account's folder, the copy reads "Copy the file to the temporary folder first; <path>
  is not in it." (the leader, 2026-12-09).
- An agent that can change how this sign-in session names drives is out of scope: it already chooses what every
  program it starts loads.

## Left to the builder

- The module name for the CLI side and the exact Rust file (`pty/src/read_file.rs` is proposed).
- How the red test stages the swap through the seam.
- How the older-binary spec fakes exit 2 on Windows (an injected exec, or a built stand-in).

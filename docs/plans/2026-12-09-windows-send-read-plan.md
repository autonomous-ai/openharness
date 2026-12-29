# Windows: `harness send` reads through `harness-pty read-file` (#5036) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: docs/joining.md phase 3 (implement from a queue). Steps use checkbox
> (`- [ ]`) syntax for tracking.

> **Changed after the security reviews:** the folder is the profile's `AppData\Local\Temp`
> (`GetUserProfileDirectoryW`), not `TEMP` from `CreateEnvironmentBlock`. `read-file` opens each name relative to the
> folder before it, from the root of the profile's drive in Windows' global names; it follows no link or junction below
> the profile folder, and answers `outside` for one; and it judges again on the handle it reads through. The design is
> the truth where the tasks below differ.

**Goal:** On Windows, `harness send --file` and `--text-file` send only bytes read through a handle whose own final path
is inside the account's temporary folder, and fail closed when the installed terminal host cannot do that read.

**Architecture:** A one-shot `harness-pty read-file --max <bytes> -- <path>` (Rust, `pty/src/read_file.rs`) finds the
account's `TEMP` with `CreateEnvironmentBlock`, refuses device paths and typed paths outside it before opening, opens the
file, judges the handle (disk file, not a folder, one name, final path inside) and reads through it. The CLI's Windows
branch (`cli/src/messages/command.ts`) runs it through a small module (`cli/src/lib/windows/hostReadFile.ts`) and maps
its answer onto today's refusals; macOS and Linux keep today's read.

**Tech Stack:** Rust 2024 with `windows-sys` 0.59 (one more feature), TypeScript (Node 24), Vitest, `cargo test`.

**Spec:** `docs/plans/2026-12-09-windows-send-read-design.md` (approved by the leader). Read it with this plan.

## Before phase 3

- The branch is rebased onto `main` with #4995 (PR #5043) merged. This plan names #5043's `command.ts` as of its head
  `c2a0f969c` (which only runs `getconf` with `env: {}`; no name changed): `accountTempFolders(platform, getconf)` (its
  `win32` line returns `[tmpdir(), '/tmp']`), the cached `tempFolders()`, `folderNames(folders, os)`, `TempFolderOs {
  platform; realpath }`, `SendFileFs`, `readInTempFolder`, `readHere`, `inFolders`, `realInFolders`, `pathsOf`,
  `readSendFile(path, folders, fs, os)` and `readMessageFile(path, folders, fs, os)`. If the merged file differs, the builder re-reads Tasks 1 and 5 against it
  before dispatching them.
- Two security reviews before the pull request is ready (phase 4, the leader's call; not a task).

## Global Constraints

- `read-file --max`: 1 to 20 MiB + 1 (20,971,521). The CLI passes `LIMITS.fileBytes + 1`.
- Answers on stdout, one JSON line first: `{"size":<bytes at open>}` then the bytes, exit 0;
  `{"refused":"outside"|"not_a_file"|"linked","folder":"<the account's temporary folder>"}`, exit 1 (`folder` absent
  when the folder could not be named); `{"refused":"missing","code":"<ERROR_* name or number>"}`, exit 1; usage, exit 2;
  `{"unsupported":true}`, exit 3, off Windows. Keys in that order, `refused` first.
- Nothing logged. No path or content on stderr, usage errors included.
- "Inside": the folder's final path plus `\` is a prefix of the file's final path, A–Z folded and nothing else.
- Refused before anything is opened: `\\.\`, `\\?\`, `\??\` (either separator), and a typed path whose
  `GetFullPathNameW` form does not start with the folder as `TEMP` gives it or as its final path.
- The folder: `TEMP` (else `TMP`) from `CreateEnvironmentBlock(token, FALSE)` of this process's token. Never the
  process's own environment. No `<drive>:\tmp` on Windows.
- CLI call: 10 s timeout, `windowsHide`, `maxBuffer` = header room + `--max`, at least the longest refusal line. The binary is
  `ptyHostBinary({ env: {}, runtimeDir: harnessPath('runtime', <the account's home from the user database>) })`, never
  `HARNESS_PTY_BIN`.
- Fail closed: exit 2, a missing binary, a timeout, any other exit or output that does not parse refuse
  `FILE_READER_OLD`: "This computer's terminal host could not read the file for harness send (<cause>). Update
  Harness, then send again.", the cause `exit 2`, `timed out`, `not found` or `bad answer` (the leader, final review).
  Nothing is sent. No fallback to a Node read on Windows.
- Kept codes and copy: `FILE_NOT_IN_TMP`, `NOT_A_FILE`, `FILE_UNREADABLE`, `TEXT_FILE`, `FILE_TOO_LARGE`.
- No new binary, addon, crate or language; no op of the running host. `windows-sys` 0.59 gains
  `Win32_System_Environment` only.
- macOS and Linux behave as today.
- No exploit steps in public text: commit messages, code comments, the pull request.
- **Rust runs locally first.** The builder's Mac has a user-local Rust (stable 1.100.1, clippy, targets
  `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`), not on PATH; every shell that runs cargo starts with
  `export RUSTUP_HOME=$HOME/harnesses/rust/rustup CARGO_HOME=$HOME/harnesses/rust/cargo PATH=$HOME/harnesses/rust/cargo/bin:$PATH`.
  A Rust task lands only after its **Rust gate** passes in its worktree, from `pty/`:
  1. `cargo test --locked` for the task's tests (macOS runs the every-OS cases; the `#[cfg(windows)]` ones compile
     only for Windows);
  2. for each of `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`: `cargo clippy --locked --all-targets --target
     <target>`, which type-checks everything `cargo check` does, the Windows tests included, with no linker. No warning
     may name a file the task touches; `main` already has warnings in `src/desktop/` and `tests/desktop_common/` only.

  Windows behavior (the Windows cases of `pty/tests/read_file.rs`, the Windows CLI specs) still runs on Windows CI
  alone: see CI runs.
- Platforms: Windows x64 and arm64 change; macOS and Linux are checked by their existing specs.

## Decisions this plan makes

The spec leaves these to the builder or does not say; each is the smallest choice that meets its goals.

1. **Synchronous call.** `spawnSync`, not `execFile`: `--text-file` is read inside the synchronous `parseSendArgs`, and a
   `spawnSync` result carries the exit and stdout without throwing. The spec's options are kept.
2. **The open's flags.** Besides the spec's: `FILE_FLAG_BACKUP_SEMANTICS`, so a folder opens and answers `not_a_file`
   (`NOT_A_FILE`, as on a Mac, not `FILE_UNREADABLE`); `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`, so a path
   that leads to a pipe cannot impersonate the reader (as `pty/src/transport/windows.rs` asks); and the path opened is
   the checked `GetFullPathNameW` form with `\\?\` (`\\?\UNC\` for a share) in front, so a path past 260 characters
   opens and a device name in the folder is a plain name.
3. **Whole or nothing.** `read-file` reads the file into memory (at most `--max`) before it writes anything, so a read
   that fails midway answers `missing` and never a short file.
4. **`FILE_READER_OLD` for both flags**, `--text-file` too: the spec gives every fail-closed case that code.
5. **The seam.** `TempFolderOs` gains `ptyHost(): string | null`, the host that reads on Windows. Windows specs pass the
   built host (`HARNESS_PTY_BIN`) through it; the default is the installed one.
6. **Names.** `pty/src/read_file.rs`, `pty/tests/read_file.rs`, `cli/src/lib/windows/hostReadFile.ts`.

The leader's answers (2026-12-09): with no folder named, the copy is "Copy the file to the temporary folder first;
<path> is not in it." (and its `--text-file` twin); a link to another computer is a known limit stated in the pull
request, with no issue and no task (PR body notes); Rust runs locally before CI (Global Constraints).

## Review Focus

1. **Names people use:** spaces, Vietnamese letters and shell characters in a file name (`Báo cáo & ảnh 100%.zip`) or
   in the user folder (`C:\Users\Đức\…`) → read whole and named as typed; a refusal shows the folder as Windows names it.
   Tests: Task 2 (answer line with `Đức`), Task 3 (`a_name_with_spaces_vietnamese_and_shell_characters_is_read`), Task 4
   (the path reaches the host as one argument), Task 5 (Windows CLI case).
2. **The size bound:** a file of exactly 20 MiB is sent; one byte more is `FILE_TOO_LARGE` with its size, never
   `FILE_READER_OLD` from a buffer one byte short. Tests: Task 4 (`maxBuffer`), Task 5 (stand-in and real host).
3. **The same folder typed another way:** the 8.3 form `TEMP` gives, the long form, another A–Z case, forward slashes, a
   relative path → read. The CLI never hands `read-file` an argument it would refuse as usage (exit 2 reads as "too
   old"). Tests: Task 2 (`windows_absolute`), Task 3 (typed forms), Task 5 (relative and `..` forms on Windows).
4. **Windows-only file states:** a file another program holds without sharing → `FILE_UNREADABLE` naming
   `ERROR_SHARING_VIOLATION`; a path longer than 260 characters → read. Tests: Task 3, Task 5 (code mapping).
5. **Device names inside the folder** (`%TEMP%\NUL`, `CON`) → refused, nothing that blocks, an answer in well under the
   timeout. Test: Task 3 (`device_names_in_the_folder_are_refused_quickly`).

## Files

| File | Task | What it holds |
|---|---|---|
| `cli/src/messages/command.windows.spec.ts` | 1, 5 | the two red cases (R1, R2); the Windows cases against the built host |
| `pty/src/read_file.rs` | 2, 3 | the rules (every OS), then the Windows read |
| `pty/src/lib.rs` | 2 | `pub mod read_file;` |
| `pty/src/cli.rs` | 3 | `read-file` parsed, dispatched, in `USAGE` |
| `pty/Cargo.toml` | 3 | `Win32_System_Environment` |
| `pty/tests/read_file.rs` | 3 | the binary run as the CLI runs it |
| `cli/src/lib/windows/hostReadFile.ts` (+ `.spec.ts`) | 4 | runs `read-file`, parses its answer, fails closed |
| `cli/src/messages/command.ts`, `command.spec.ts` | 5 | the Windows branch; the old Windows read removed |
| `docs/windows-rules.md`, `docs/plans/2026-12-09-send-file-design.md`, `docs/design/2026-10-10-agent-messages.md` | 6 | the rule, the closed gap, the new code |

`scripts/ci-plan.py` does not change: `pty/`, `cli/src/lib/windows/` and `command.windows.spec.ts` already select
`windows-e2e` (x64 and arm64, as `pty/` is Windows-only code) and `pty-checks`. The new spec in `cli/src/lib/windows/`
imports only its own folder, `cli/src/testing/executableFixture.ts` (already in `WINDOWS_E2E_HARNESS_PATHS`), Node and
Vitest, so `WINDOWS_SPEC_FOLDER_IMPORTS` needs no entry.

## Queue

| Task | Depends on | Effort | Red test first |
|---|---|---|---|
| 1. Red: the read stays in the account's folder (CLI, Windows) | — | xhigh | R1, R2 (red on Windows CI, run R) |
| 2. `read_file.rs` rules (every OS) | — | xhigh | the rules' unit tests (red and green on macOS) |
| 3. `read-file`: command line and the Windows read | 2 | xhigh | `pty/tests/read_file.rs` (every-OS cases red on macOS; Windows cases red by construction, see CI runs) |
| 4. `hostReadFile.ts` | — | xhigh | `hostReadFile.spec.ts` |
| 5. The CLI reads through the host on Windows | 1, 4 | xhigh | `command.spec.ts` Windows-branch cases |
| 6. Docs | — | medium | none (one commit) |

Tasks 1, 2, 4 and 6 start at once. Longest chain: 2 tasks (2 → 3, 1 → 5, 4 → 5).

**One landing gate** (for the red evidence the PM asked for): CI run R goes on the head where Task 1 has just landed.
Tasks 3 and 5 land only after run R is dispatched; Tasks 2, 4 and 6 land at once (Task 2 changes no Windows behavior and
its tests have passed on macOS, so run R may carry them). A task held by the gate is still worked on; only its
cherry-pick waits.

## CI runs

Rust compiles, lints and runs its every-OS tests on the builder's Mac (the Rust gate, Global Constraints), so CI is
dispatched only for what needs Windows: the red evidence and the Windows cases. The builder (never an implementer)
pushes the feature branch (`git push -u origin <branch>`; no pull request until phase 4) and dispatches these runs by
hand; a run checks out the branch head at dispatch, so later landings never change it. Find the run with `gh run list
--workflow <file> --branch <branch> --limit 1 --json databaseId,headSha,status` (its `headSha` must be the pushed head)
and wait with `gh run watch <databaseId>` as a background command. Each run's link and outcome go in the pull request
body.

| Run | When | Command | What passing means |
|---|---|---|---|
| R (red) | Task 1 landed, before Tasks 3 and 5 | `gh workflow run windows.yml --ref <branch>` | On x64 and arm64 the Rust steps pass and the step "Contract suite against the real host, and the Windows CLI specs" fails with exactly R1 and R2: R1 shows the outside text read, R2 the file read under the command's own `TEMP`. |
| G (green) | Tasks 3 and 5 both landed | `gh workflow run windows.yml --ref <branch>` | Every job passes on x64 and arm64: the Windows cases of `pty/tests/read_file.rs`, R1, R2 and the other Windows CLI specs. |

- **Budget: 2 Windows runs** (R and G), the fewest the red-first order allows: R must hold the red CLI tests alone, and
  G is the first head with both halves of the fix. No Linux `pty` run is dispatched: the Rust gate runs the every-OS
  cases on macOS, and the pull request's own run (phase 5, automatic) runs `pty-checks` on Linux.
- Rust's red is not run on its own on Windows: every Windows case of `pty/tests/read_file.rs` asserts an exit of 0, 1
  or 3 against a binary that answers 2 to `read-file`, and each case carries its own positive control (the same file
  read before it is made unreadable), so a green that proves nothing fails instead. Its every-OS cases are red on macOS
  before Task 3's change.
- A failure: the builder reads the log; one fresh implementer fixes every failure of that run (a behavior fix red then
  green, and the Rust gate again when `pty/` changed); its landing reruns G. At most two fix rounds (so at most 4
  Windows runs in all); a third failure goes to the leader. A failure that is not this branch's goes to the leader with
  the run link, as phase 5 says.

---

### Task 1: Red tests — on Windows the read stays in the account's folder

**Files:**
- Modify: `cli/src/messages/command.windows.spec.ts`

**Interfaces:**
- Consumes: today's `readSendFile(path, folders?, fs?, os?)`, `readMessageFile(...)`, `SendFileFs`, `TempFolderOs`.
- Produces (Task 5 reuses them in this file): `outsideTemp(): string`, a new folder under `cli/src/.tmp/` (gitignored;
  as `outsideBoth()` in `command.spec.ts`), outside every temporary folder; `builtHost(): string`,
  `process.env.HARNESS_PTY_BIN` or an `Error` that says to set it to the built `harness-pty.exe` (Windows cases never
  skip for want of it). The seam field name Task 5 adds: `ptyHost`.

- [ ] **Step 1: Write R1**, `it.runIf(process.platform === 'win32')('refuses unread a file whose folder on the path
  leads out of the temporary folder when it is opened, for --file and --text-file', …)`.

  Two files, `<dir>\file-race\secret` and `<dir>\message-race\secret` (`<dir>` from `mkdtempSync` under `tmpdir()`),
  each "the agent's own"; `outsideTemp()` holds `secret`, "kept from the agent". Each read gets its own `os` object,
  left unannotated (today's `TempFolderOs` has no `ptyHost`):
  - `platform: 'win32'`;
  - `realpath(at)`: answers as `realpathSync.native`, and keeps the race folder the real folder whenever today's code
    checks a path and a junction to the outside folder at every other lookup. Windows will not rename a folder that is
    the process's working folder, so the junction is in place before today's code enters the folder, and the real
    folder comes back only to answer the check of `'.'`;
  - `ptyHost()`: puts the junction in place, then returns `builtHost()`.

  A junction is removed only as a link (never with `recursive`). The `SendFileFs` counts `readSync` calls.

  ```ts
  expect(outcomes).toEqual([{ refused: 'FILE_NOT_IN_TMP', text: undefined }, { refused: 'TEXT_FILE', text: undefined }])
  expect(reads).toBe(0)
  ```
  Called as `readSendFile(file.path, undefined, fs, file.os)` and `readMessageFile(message.path, undefined, fs,
  message.os)`.

- [ ] **Step 2: Write R2**, `it.runIf(process.platform === 'win32')('reads only from the account\'s temporary folder,
  never one the command names in its own TEMP and TMP', async () => …)`.

  `own = outsideTemp()` holding `secret`; `vi.stubEnv('TEMP', own)`, `vi.stubEnv('TMP', own)`; then `vi.resetModules()`
  and `await import('./command.js')`, as a new `harness send` starts (today's folders are asked once a process). The
  `os` is `{ platform: 'win32', realpath: realpathSync.native, ptyHost: builtHost }`.

  ```ts
  expect(codeOf(() => fresh.readSendFile(join(own, 'secret'), undefined, undefined, os))).toBe('FILE_NOT_IN_TMP')
  expect(codeOf(() => fresh.readMessageFile(join(own, 'secret'), undefined, undefined, os))).toBe('TEXT_FILE')
  expect(messageOf(() => fresh.readSendFile(join(own, 'secret'), undefined, undefined, os))).not.toContain(own)
  ```
  `messageOf` is `codeOf`'s twin for the error's message. `afterEach`: `vi.unstubAllEnvs()`, remove `own`.

- [ ] **Step 3: Run here.** `cd cli && npx vitest run src/messages/command.windows.spec.ts` → R1 and R2 skipped on
  macOS, every other case passes. `npm run typecheck` passes.

- [ ] **Step 4: Commit the red tests alone**, e.g. `test(messages): on Windows a sent file is read only inside the
  account's temporary folder (red) (#5036)`. No exploit steps in the message or the comments.

- [ ] **Step 5 (the builder):** CI run R shows R1 and R2 red on Windows.

### Task 2: `read_file.rs` — the rules, on every OS

**Files:**
- Create: `pty/src/read_file.rs` (module doc: what `read-file` is for, the spec's path)
- Modify: `pty/src/lib.rs` (`pub mod read_file;`)

**Interfaces:**
- Produces (Task 3):
  ```rust
  pub const MAX_BYTES: u64 = 20 * 1024 * 1024 + 1;
  pub enum Why { Outside, NotAFile, Linked }
  pub enum Answer { Size(u64), Refused { why: Why, folder: Option<String> }, Missing(u32) }
  impl Answer { pub fn line(&self) -> String }          // one JSON object and '\n', keys in the spec's order
  pub fn error_name(code: u32) -> String                 // ERROR_* name, else the number
  pub fn windows_absolute(path: &str) -> bool            // `X:\` or `X:/`, or two leading separators
  pub fn namespaced(path: &str) -> bool                  // `\\.\`, `\\?\`, `\??\`, after every `/` is made `\`
  pub fn inside(folder: &str, path: &str) -> bool        // folder (trailing `\` dropped) + `\` a prefix, A–Z folded only
  ```
  `line` serializes a struct (field order kept); `serde_json::json!` sorts keys. `error_name`: 2
  `ERROR_FILE_NOT_FOUND`, 3 `ERROR_PATH_NOT_FOUND`, 5 `ERROR_ACCESS_DENIED`, 32 `ERROR_SHARING_VIOLATION`, 33
  `ERROR_LOCK_VIOLATION`, 123 `ERROR_INVALID_NAME`, 1920 `ERROR_CANT_ACCESS_FILE`, 1921 `ERROR_CANT_RESOLVE_FILENAME`.
  `inside` ports the cases of #5043's `realInFolders` Windows tests, which Task 5 removes from the CLI.

- [ ] **Step 1: Write the unit tests** (`#[cfg(test)] mod tests`, every OS):
  ```rust
  // inside_needs_the_folder_and_a_separator
  assert!(inside(r"C:\Temp", r"C:\Temp\a"));
  assert!(inside(r"C:\Temp\", r"C:\Temp\a"));        // GetFullPathNameW keeps a trailing separator TEMP was given with
  assert!(inside(r"\\srv\share\T", r"\\srv\share\T\x"));
  assert!(!inside(r"C:\Temp", r"C:\Temp"));
  assert!(!inside(r"C:\Temp", r"C:\Temp2\note.md"));
  // inside_folds_a_to_z_and_nothing_else
  assert!(inside(r"C:\Users\RUNNERADMIN\AppData\Local\Temp", r"c:\users\runneradmin\appdata\local\temp\note.md"));
  assert!(!inside(r"C:\Users\ken\Temp", "C:\\Users\\\u{212A}en\\Temp\\note.md")); // NTFS keeps the Kelvin sign apart from k
  assert!(!inside(r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp\x"));
  // namespaced_paths_are_device_or_raw
  for p in [r"\\.\C:\x", r"\\?\C:\x", r"\??\C:\x", "//./C:/x", "//?/C:/x", r"\/.\C:\x", r"\\.\pipe\x", r"\\?\UNC\srv\s\x"] { assert!(namespaced(p), "{p}") }
  for p in [r"C:\x", "C:/x", r"\\srv\share\x"] { assert!(!namespaced(p), "{p}") }
  // an_absolute_windows_path
  for p in [r"C:\x", "c:/x", r"\\srv\share\x", "//srv/share/x", r"\\?\C:\x"] { assert!(windows_absolute(p), "{p}") }
  for p in ["C:x", r"x\y", r"\x", "/x", ""] { assert!(!windows_absolute(p), "{p:?}") }
  // answers_are_one_json_line
  assert_eq!(Answer::Size(9).line(), "{\"size\":9}\n");
  assert_eq!(Answer::Refused { why: Why::Outside, folder: Some(r"C:\Users\Đức\AppData\Local\Temp".into()) }.line(),
             "{\"refused\":\"outside\",\"folder\":\"C:\\\\Users\\\\Đức\\\\AppData\\\\Local\\\\Temp\"}\n");
  assert_eq!(Answer::Refused { why: Why::Linked, folder: None }.line(), "{\"refused\":\"linked\"}\n");
  assert_eq!(Answer::Refused { why: Why::NotAFile, folder: None }.line(), "{\"refused\":\"not_a_file\"}\n");
  assert_eq!(Answer::Missing(2).line(), "{\"refused\":\"missing\",\"code\":\"ERROR_FILE_NOT_FOUND\"}\n");
  assert_eq!(Answer::Missing(4390).line(), "{\"refused\":\"missing\",\"code\":\"4390\"}\n");
  ```
- [ ] **Step 2: Run** `cd pty && cargo test --locked --lib read_file` with the items above declared and
  `unimplemented!()` bodies → it compiles and every test fails. **Commit red.**
- [ ] **Step 3: Write the bodies.**
- [ ] **Step 4: Verify.** The Rust gate: `cargo test --locked --lib read_file` → all pass; `cargo clippy --locked
  --all-targets --target <each Windows target>` → no warning in `src/read_file.rs` or `src/lib.rs`. On Windows, run R
  or G runs them again.
- [ ] **Step 5: Commit** the bodies.

### Task 3: `harness-pty read-file` — the command line and the Windows read

**Files:**
- Modify: `pty/src/read_file.rs` (a `#[cfg(windows)] mod windows`, as `open_files.rs` has; `pub use windows::run`)
- Modify: `pty/src/cli.rs`, `pty/Cargo.toml`
- Create: `pty/tests/read_file.rs`

**Interfaces:**
- Consumes: Task 2's items; `crate::open_files::{dos_path, MAX_PATH_UNITS}`.
- Produces (Task 4 runs it): `harness-pty read-file --max <bytes> -- <path>` with the Global Constraints' answers.
  `Command::ReadFile { max: u64, path: String }`; `#[cfg(windows)] pub fn run(max: u64, path: &str) -> i32` (writes
  stdout, returns the exit code).

**`cli.rs`:** `Some("read-file")` takes exactly `--max <n> -- <path>`: `<n>` ASCII digits only, `1..=MAX_BYTES`;
`<path>` passes `windows_absolute`. Its errors are fixed text and never echo an argument. `USAGE` gains
`| read-file --max <bytes> -- <path>`; the module doc's first line lists it. `main` dispatches to `fn read_file(max,
path)`: on Windows `std::process::exit(crate::read_file::run(max, &path))`; elsewhere `{"unsupported":true}`, exit 3, as
`raise` does. `Cargo.toml`: add `Win32_System_Environment` to `windows-sys`' features (Cargo.lock does not change).

**`run`, in order** (spec Design steps 2–8; every refusal writes `Answer::…line()` and returns 1):
1. The folder: `OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE)`,
   `CreateEnvironmentBlock(&mut block, token, 0)`, `TEMP` else `TMP` (names compared without A–Z case, entries starting
   with `=` skipped), `DestroyEnvironmentBlock`. The value must pass `windows_absolute`; `GetFullPathNameW` gives the
   folder as typed; opened with `FILE_READ_ATTRIBUTES`, sharing read, write and delete, `OPEN_EXISTING`,
   `FILE_FLAG_BACKUP_SEMANTICS`, and `GetFinalPathNameByHandleW(VOLUME_NAME_DOS)` + `dos_path` give its final path. Any
   failure: `Refused { Outside, folder: None }`.
2. `namespaced(path)` → `Outside`. `GetFullPathNameW(path)` (failure → `Missing(GetLastError())`); `namespaced(full)` →
   `Outside`; `full` inside neither the typed nor the final folder → `Outside`. Nothing opened yet.
3. `CreateFileW(<\\?\ form of full>, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, null,
   OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN | FILE_FLAG_BACKUP_SEMANTICS | SECURITY_SQOS_PRESENT |
   SECURITY_IDENTIFICATION, null)`; failure → `Missing(GetLastError())`. A link as the last name is followed.
4. On that handle: `GetFileType != FILE_TYPE_DISK` → `NotAFile`; `FileStandardInfo` (failure → `Missing`) `Directory` →
   `NotAFile`; `NumberOfLinks != 1` → `Linked`; its final path (buffer `MAX_PATH_UNITS + 1`, failure → `Missing`) not
   `inside` the folder's final path → `Outside`.
5. `ReadFile` on the same handle up to `max` bytes into memory (failure → `Missing`); then `Answer::Size(EndOfFile)`
   and the bytes on stdout, flushed; return 0 (a failed write returns 1).

- [ ] **Step 1: Write `pty/tests/read_file.rs`** (black box: `env!("CARGO_BIN_EXE_harness-pty")`, as `tests/raise.rs`).
  Helpers: `account_folder()` = the `folder` of the refusal for a path outside (so files are made where the binary
  itself reads); `outside_dir()` = a `tempfile` folder in `env!("CARGO_TARGET_TMPDIR")`, asserted not inside the account
  folder; `junction(link, target)` by `cmd /C mklink /J` (no privilege needed); a file link that the OS refuses to make
  skips its case with a line on stderr, except under `CI`, where it fails. Every Windows case asserts stderr is empty.
  - every OS, `bad_arguments_exit_2_and_name_no_path`: `read-file`; `--max 0`; `--max 20971522`; `--max x`; `--max -1`;
    `--max 5 C:\x` (no `--`); two paths; `secret\file` (relative); `C:x` → exit 2, and stderr never contains the path
    argument (give each a distinctive name, `C:\path-7f3\x`).
  - `#[cfg(not(windows))] off_windows_it_is_unsupported`: `read-file --max 1 -- C:\x` → stdout `{"unsupported":true}\n`,
    exit 3.
  - `#[cfg(windows)] mod windows`:
    - `the_account_folder_is_this_process_temp_as_windows_names_it`: folder == `canonicalize(temp_dir())` without `\\?\`.
    - `a_file_in_the_folder_is_read_whole_with_its_size`, `an_empty_file_is_read` (`{"size":0}\n`),
      `max_stops_the_read_and_the_size_is_the_whole_file` (10 bytes, `--max 4` → `{"size":10}\n` + 4 bytes).
    - `the_folder_typed_short_long_in_another_case_or_with_slashes_reads_the_same_file` (`TEMP` as given, the final
      form, A–Z upper-cased, `/` for `\`).
    - `a_name_with_spaces_vietnamese_and_shell_characters_is_read` (`Báo cáo & ảnh 100%.zip`).
    - `a_path_longer_than_max_path_is_read` (over 300 characters inside the folder).
    - `a_junction_folder_on_the_path_that_leads_outside_is_refused`: read through the real folder first; then the folder
      is a junction to an outside folder holding a file of the same name → `outside`, its bytes nowhere in stdout.
    - `a_hard_link_a_folder_and_the_folder_itself_are_refused`: both names of a hard link → `linked`; a folder inside
      → `not_a_file`; the folder itself → `outside`.
    - `a_path_outside_is_refused_unopened`: the outside file held with `share_mode(0)` → `outside` (an open would have
      answered `missing`, `ERROR_SHARING_VIOLATION`).
    - `device_and_raw_paths_are_refused_unopened`: `\\.\`, `\\?\`, `\??\` and `//./` before an inside file held with
      `share_mode(0)` → `outside`.
    - `device_names_in_the_folder_are_refused_quickly`: `<folder>\NUL`, `<folder>\CON` → exit 1, answer `outside` or
      `missing` (Windows versions differ), within 5 s.
    - `its_own_temp_and_tmp_do_not_choose_the_folder`: run with `TEMP` and `TMP` set to `outside_dir()` → a file there
      is `outside` naming the account folder; a file in the account folder is still read.
    - `a_link_as_the_last_name_is_refused_and_not_followed`: a file link to a file inside, to a file outside and to a
      device → `outside`, what each leads to kept from every open. The same for a junction as the last name
      (`a_junction_as_the_last_name_is_refused_and_not_followed`) and a link or junction folder on the way
      (`a_folder_link_on_the_path_is_refused_and_not_followed`, `a_junction_on_the_path_is_refused_and_not_followed`).
    - `a_missing_file_or_folder_answers_missing`: `ERROR_FILE_NOT_FOUND`; a missing folder on the path →
      `ERROR_PATH_NOT_FOUND`.
    - `a_file_held_without_sharing_answers_missing_with_its_code`: inside, held with `share_mode(0)` →
      `{"refused":"missing","code":"ERROR_SHARING_VIOLATION"}`.
- [ ] **Step 2: Run** `cd pty && cargo test --locked --test read_file` → `off_windows_it_is_unsupported` fails (today's
  binary exits 2, not 3); `bad_arguments_exit_2_and_name_no_path` already passes, as its exit 2 is today's too. `cargo
  clippy --locked --all-targets --target x86_64-pc-windows-msvc` → the Windows cases compile.
  **Commit red** (`pty/tests/read_file.rs` alone; today's binary answers 2 to every case).
- [ ] **Step 3: Implement** `cli.rs`, `Cargo.toml` and `run` as above, with `parses_read_file` in `cli.rs`' tests (the
  bounds `1` and `20971521` taken, the bad lines above refused).
- [ ] **Step 4: Verify.** The Rust gate: `cd pty && cargo test --locked --test read_file && cargo test --locked --lib`
  → all pass on macOS; `cargo clippy --locked --all-targets --target <each Windows target>` → no warning in
  `src/read_file.rs`, `src/cli.rs` or `tests/read_file.rs`. The Windows cases run in CI run G.
- [ ] **Step 5: Commit.**

### Task 4: `hostReadFile.ts` — run `read-file`, fail closed

**Files:**
- Create: `cli/src/lib/windows/hostReadFile.ts`, `cli/src/lib/windows/hostReadFile.spec.ts`

**Interfaces:**
- Produces (Task 5):
  ```ts
  export const HOST_READ_TIMEOUT_MS = 10_000
  /** Room for the header line, `{"size":<up to 20 digits>}\n`. */
  export const HOST_READ_HEADER_BYTES = 64
  export type HostRead =
    | { bytes: Buffer; size: number }
    | { refused: 'outside' | 'not_a_file' | 'linked'; folder: string | null }
    | { refused: 'missing'; code: string }
    | { refused: 'reader_old' }
  export interface HostRunResult { status: number | null; stdout: Buffer; error?: Error }
  export type HostRun = (file: string, args: readonly string[],
    options: { timeout: number; maxBuffer: number; windowsHide: boolean }) => HostRunResult
  export interface HostReadOptions { binary?: () => string | null; run?: HostRun }
  /** This account's installed host, as callerPane.ts finds it; never one the command's environment names. */
  export function installedPtyHost(runtimeDir?: string): string | null
  export function hostReadFile(path: string, max: number, options?: HostReadOptions): HostRead
  ```
  `installedPtyHost` defaults `runtimeDir` to `harnessPath('runtime', userInfo().homedir)` and returns
  `ptyHostBinary({ env: {}, runtimeDir })`. `hostReadFile` defaults `binary` to `installedPtyHost` and `run` to
  `spawnSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] })`. It runs
  `[ 'read-file', '--max', String(max), '--', path ]` with `{ timeout: HOST_READ_TIMEOUT_MS, maxBuffer: max +
  HOST_READ_HEADER_BYTES, windowsHide: true }`. Parsing: exit 0 → the first line is exactly `{"size":<safe integer ≥
  0>}` and the rest at most `max` bytes; exit 1 → exactly one line, `refused` one of the three with `folder` absent or a
  non-empty string, or `missing` with `code` matching `/^(ERROR_[A-Z_]+|\d+)$/`, and no other keys. Anything else,
  including `binary()` null or throwing and any `error`, is `{ refused: 'reader_old' }`.

- [ ] **Step 1: Write the spec** (any OS; a stand-in script runs only where `/bin/sh` does):
  - `reads the header and the bytes the host wrote`: a `run` stub answering `{ status: 0, stdout: '{"size":9}\nthe
    build' }` → `{ bytes: 'the build', size: 9 }`, and it was called with `('C:\\h\\harness-pty.exe', ['read-file',
    '--max', '21', '--', 'C:\\T\\x'], { timeout: 10_000, maxBuffer: 85, windowsHide: true })`.
  - `keeps the folder a refusal names, or none`: `outside`, `not_a_file`, `linked` with `C:\\Users\\Đức\\AppData\\Local\\Temp`
    → that folder; `{"refused":"outside"}` → `folder: null`; `missing` with `ERROR_FILE_NOT_FOUND` and with `1920`.
  - `fails closed on anything else` (each → `{ refused: 'reader_old' }`, `run` never called for the first two): `binary`
    null; `binary` throws; `error` `ENOENT`; `ETIMEDOUT` with `status: null`; `ENOBUFS`; exit 2 with usage on stderr;
    exit 3 `{"unsupported":true}`; exit 0 with no newline; a header that is not JSON; a header with another key; `size`
    `-1`, `1.5`, `"9"`; bytes longer than `max`; exit 1 with a second line; an unknown `refused`; `missing` without a
    code; a code that is a path; `folder` `""` or `7`; exit null.
  - `the installed host is the one current-pty names, never HARNESS_PTY_BIN`: a runtime folder with
    `pty/current-pty` = `0.0.1` and binaries in `pty/0.0.1/` and `pty/0.0.2/`; `HARNESS_PTY_BIN` stubbed to a third →
    `installedPtyHost(runtime)` is the `0.0.1` one; with no `current-pty` → null.
  - `a rolled-back host fails closed`: `binary: () => installedPtyHost(runtime)` where `0.0.1` is the older host; a
    `run` stub that records the file and answers exit 2 → `reader_old`, file is `0.0.1`'s. Off Windows, the same with
    a real stand-in (`writeExecutable`, prints usage to stderr, exits 2) and the default `run`.
  - `skipIf(win32)` `passes the path to the host as one argument`: the default `run` and a stand-in that writes its
    arguments to a file and answers a header → `C:\Users\Đức\Báo cáo & "ảnh" 100%.zip` arrives unchanged as the fifth.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/lib/windows/hostReadFile.spec.ts` → fails (no module). **Commit red.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the spec → passes; `npm run typecheck` passes.
- [ ] **Step 5: Commit.**

### Task 5: The CLI reads through the host on Windows

**Files:**
- Modify: `cli/src/messages/command.ts`, `cli/src/messages/command.spec.ts`, `cli/src/messages/command.windows.spec.ts`

**Interfaces:**
- Consumes: Task 4's `hostReadFile`, `installedPtyHost`, `HostRead`; Task 1's `outsideTemp`, `builtHost`.
- Produces:
  - `TempFolderOs { platform: NodeJS.Platform; realpath(path: string): string; ptyHost(): string | null }`;
    `NODE_OS.ptyHost` is `() => installedPtyHost()`.
  - `readSendFile(path, folders?: readonly string[], fs = NODE_FS, os = NODE_OS)` and `readMessageFile(...)` the same:
    `folders` and `fs` are macOS and Linux's. On `os.platform === 'win32'`:
    `hostReadFile(win32.resolve(path), LIMITS.fileBytes + 1, { binary: () => os.ptyHost() })`; `folders`, `fs` and
    `os.realpath` are never used. Elsewhere `readInTempFolder(path, folders ?? tempFolders(), fs, os)`, its refusals
    given `folder: folders.join(' or ')`, so one copy path names the folder for both.
  - Copy, from `read.folder`: `Copy the file to the temporary folder (<folder>) first; <path> is not in it.` and `Write
    the message to a file in the temporary folder (<folder>) first; <path> is not one.`; with no folder, the same
    without ` (<folder>)` (the leader). `reader_old` → `MessageError('FILE_READER_OLD', <Global Constraints copy>)`
    from both functions.
- Removed (Windows no longer reaches them): `accountTempFolders`' `win32` line and the Windows sentence of its doc;
  `folderNames`; `pathsOf` (posix always); `inFolders`' A–Z folding and its Windows doc (now `read_file.rs`' `inside`);
  the Windows sentences of `readInTempFolder`'s doc (one line points to `lib/windows/hostReadFile.ts`) and of
  `READ_FLAGS`' comment. `grep -rn "5036" cli/src` finds nothing after this task.

- [ ] **Step 1: Write the failing tests** in `command.spec.ts` (stand-ins by `writeExecutable`, so `skipIf(win32)`
  unless noted). `winOs(binary)` = `{ platform: 'win32', realpath: () => { throw new Error('the CLI names no folder on
  Windows') }, ptyHost: () => binary }`; a `SendFileFs` whose every call throws proves no Node read.
  - `on Windows the terminal host reads the file, and its answer is the SendFile a Mac reads`: stand-in writes its
    arguments and answers `{"size":9}\nthe build` → `readSendFile('C:\\Users\\ken\\AppData\\Local\\Temp\\build.zip',
    undefined, throwingFs, winOs(standIn))` equals `{ name: 'build.zip', bytes, sha256 }`; `readMessageFile` → `'the
    build'`; arguments `['read-file', '--max', '20971521', '--', 'C:\\Users\\ken\\AppData\\Local\\Temp\\build.zip']`.
  - `on Windows a refusal names the folder the terminal host reported`: `outside` and `linked` with
    `C:\Users\Đức\AppData\Local\Temp` → `FILE_NOT_IN_TMP` "Copy the file to the temporary folder
    (C:\Users\Đức\AppData\Local\Temp) first; <path> is not in it."; `not_a_file` → `NOT_A_FILE`; `missing`
    `ERROR_SHARING_VIOLATION` → `FILE_UNREADABLE` "Harness could not read <path> (ERROR_SHARING_VIOLATION)." and
    `TEXT_FILE` "There is no file at <path>."; `{"refused":"outside"}` → the copy without a folder.
  - `on Windows an older terminal host, a missing one or none refuses FILE_READER_OLD, and nothing is sent`: stand-in
    exit 2; and on every OS `winOs(null)` and `winOs(<a path that does not exist>)` → `FILE_READER_OLD` with its copy,
    from both functions, `throwingFs` never called. `sendCommand(['api', 'x', '--file', 'C:\\T\\b.zip', '--json'],
    { …, readFile: (p) => readSendFile(p, undefined, throwingFs, winOs(null)), line: <fails the test if opened> })` → 1,
    `{"error":"FILE_READER_OLD", …}`. `parseSendArgs(['api', '--text-file', 'C:\\T\\n.md'], (p) => readMessageFile(p,
    undefined, throwingFs, winOs(null)))` throws `FILE_READER_OLD`.
  - `on Windows a file of 20 MiB is sent whole, and one byte more is FILE_TOO_LARGE`: stand-ins answering a header and
    20,971,520 bytes, and a header `{"size":26214400}` and 20,971,521 bytes.
  - Every POSIX `TempFolderOs` in the file gets `ptyHost: () => { throw new Error('asked on Windows only') }`.
  - Removed: the `realInFolders` cases that pass `platform: 'win32'` (Task 2 ports them); the "skips a folder that is
    not there" case is kept with posix paths; the `accountTempFolders` case loses its `win32` assertion and `#5036`.
- [ ] **Step 2: Update `command.windows.spec.ts`** (Windows cases run the built host, never skip):
  `hostOs = { platform: 'win32', realpath: realpathSync.native, ptyHost: builtHost }`, passed as `os` on Windows and
  `undefined` elsewhere.
  - The two existing reads take it; on Windows the refusal names `realpathSync.native(tmpdir())`.
  - "refuses a file outside it, and a link to one": on Windows `outside` is `outsideTemp()`; a link to a file inside
    the folder is read on macOS and Linux and refused as `FILE_NOT_IN_TMP` on Windows.
  - The existing swap case is `skipIf(win32)` (R1 is Windows').
  - New, Windows: `never runs a terminal host the command's environment names`: all defaults → `FILE_READER_OLD`
    (skipped when `installedPtyHost()` finds an installed host on this machine).
  - New, every OS: `a name with spaces, Vietnamese letters and shell characters is read and named as typed`
    (`Báo cáo & ảnh 100%.zip`); `a relative path and one through .. are read` (`process.chdir` into `dir`, restored
    after); `a file of 20 MiB is sent whole and one byte more is FILE_TOO_LARGE`.
- [ ] **Step 3: Run** `cd cli && npx vitest run src/messages/command.spec.ts src/messages/command.windows.spec.ts` →
  the new cases fail. **Commit red.**
- [ ] **Step 4: Implement** `command.ts` as above.
- [ ] **Step 5: Run** the two specs and `src/lib/windows/hostReadFile.spec.ts` → pass; `npm run typecheck` passes;
  `grep -rn "5036" cli/src` → nothing.
- [ ] **Step 6: Commit.** R1 and R2 turn green on Windows in run G, unchanged.

### Task 6: Docs

**Files:**
- Modify: `docs/windows-rules.md`, `docs/plans/2026-12-09-send-file-design.md`, `docs/design/2026-10-10-agent-messages.md`

- [ ] **Step 1:** `docs/windows-rules.md` §3 Files, after "There is no `lsof`": **A path checked, then opened, can be
  two files.** Node looks every path up whole again and cannot open without following links or name the file a handle
  holds. A read that must stay inside a folder goes through `harness-pty read-file` (`pty/src/read_file.rs`,
  `cli/src/lib/windows/hostReadFile.ts`): it judges the handle it opened by its final path and reads through it. The
  account's temporary folder is `TEMP` from `CreateEnvironmentBlock`, never the process's own. An older host fails
  closed (`FILE_READER_OLD`). Tests: `pty/tests/read_file.rs`, the Windows cases of
  `cli/src/messages/command.windows.spec.ts`. No exploit steps.
- [ ] **Step 2:** `docs/plans/2026-12-09-send-file-design.md`: every "until #5036" says what Windows does now
  (`harness-pty read-file`, the account's `TEMP`, the refusal naming it), with this spec's path; any known-gap text
  about the Windows read is closed.
- [ ] **Step 3:** `docs/design/2026-10-10-agent-messages.md` Files table: a row `On Windows, a terminal host too old to
  read files for harness send | — | FILE_READER_OLD, with "Update Harness"`.
- [ ] **Step 4:** `grep -rn "5036" docs/windows-rules.md docs/design docs/plans/2026-12-09-send-file-design.md` names
  only closed work. **Commit** (one commit, no red test).

## Verification

1. **CI runs R, P, G** (above), by the builder, links in the pull request body.
2. **The pull request's own CI** (phase 5): `ci/required` with `windows-e2e` on x64 and arm64, `pty-checks`, `cli`.
3. **Real Windows, needs the user** (a Windows 11 machine or Ken's VM, in the person's session; a test account or
   signed out, never production data): install the head's Windows build (the `windows-pty` artifact of run G, as
   windows.yml's `install` job installs it), turn on Agent Messages, and in one tab run a Claude Code and a Codex
   harness. In each pane:
   - `echo $env:TEMP`, then `harness send <other> "x" --file C:\Windows\win.ini`: the refusal names the folder; it is
     the same folder as `$env:TEMP` there. If an engine gives its agent another `TEMP`, report both: its agents' copies
     would be refused.
   - `harness send <other> "build" --file "$env:TEMP\<a 1 MB file>"` arrives whole.
   - A file in the project folder → `FILE_NOT_IN_TMP` naming the folder.
   - Point `%USERPROFILE%\.harness\runtime\pty\current-pty` at an installed older version folder (one without
     `read-file`): the send refuses `FILE_READER_OLD` and nothing arrives. Restore `current-pty`.
4. **The Rust gate** (Global Constraints) in each Rust task's worktree before it lands, and once more on the branch
   head before phase 4: `cargo test --locked` (macOS) and `cargo clippy --locked --all-targets` for
   `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`. Results in the pull request body.
5. **Local gates, run here on the Mac.** `python3 scripts/local-checks.py --list` on the branch's paths names one gate,
   `cli-pty` (macOS, from `cli/`: `cargo build --locked` of `pty/` and `npm run test:terminal-contract` against it); the
   CLI and docs paths name none. With the Rust environment exported, the builder runs `python3 scripts/local-checks.py
   --run` from a clean tree at the tested head and pastes its fence into the pull request body.
6. **What PR CI does not run** for these areas: the PTY specs, which `cli-pty` covers; nothing else.

No workflow to propose: `windows.yml` already runs these Windows specs and the host's Rust tests on every pull request
that touches them.

## Notes for the two security reviews

- The folder is the account's profile folder plus `AppData\Local\Temp`, taken only where Windows names it so (spec,
  Design step 2). It no longer comes from `TEMP` in the account's registry (`HKCU\Environment`), which the account
  itself can write: the leader's rule A after a security review (2026-12-10).
- No link or junction below the profile folder is followed: each name is opened relative to the folder before it,
  from the root of the profile's drive in Windows' global names, and one that is a link or junction is refused as
  `outside` (spec, Design steps 2 and 4). One at or above the profile folder is an administrator's to make, and is
  followed.
- The bytes are read through a handle that shares no deletion and is judged again, the file's own list of its names
  included (spec, Design step 6), so a name the first judgement saw cannot go between the judgement and the read.

## Pull request body notes

- **Known limits** (the leader, 2026-12-10; no issue, no task), in these words or shorter: "A link or junction at or
  above the profile folder is followed: making one there is an administrator's. None below it is." and "The read uses
  the account's rights, not an agent sandbox's, as on macOS and Linux (#4995)." No exploit steps.
- The links and outcomes of CI runs R and G (and any fix rerun), the Rust gate's results, the `local-checks.py --run`
  fence, the real-Windows check (Verification 3) and the platforms: Windows x64 and arm64 changed; macOS and Linux
  checked by their existing specs.

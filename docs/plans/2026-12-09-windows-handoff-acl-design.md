# Windows: handoff files owner-only (#4946)

## Intent
On POSIX a handoff's files in a project (`<repo>/.harness/handoff`) are owner-only (`0o700` folder, `0o600` files). On
Windows Node ignores those modes, so the folder and its files inherit the repository's access; a repository outside the
profile (`D:\src`) is usually readable by every account on the machine (Authenticated Users, Users). The handoff holds a
conversation's transcript. Make the folder and its files owner-only on Windows too.

## Goals, non-goals
- Goal: on Windows, before any file is written into `<repo>\.harness\handoff`, that folder grants only its owner (this
  process's account, by SID), SYSTEM and Administrators, with inheritance from above removed; files already there (from
  an earlier release) lose the access they inherited.
- Non-goals: `<repo>\.harness` itself, the repository, the receipts folder in Harness's data (it is in the profile, owner
  only already), POSIX (unchanged).
- Anti-goal: a file written into a folder that is not private. A failure to make it private holds the publication.

## Approach (chosen: A)
- **A. icacls on the handoff folder, in the publication (core).** As `lib/windows/elevated.ts` makes its staging folder
  private: `icacls <folder> /inheritance:r /grant:r *<owner SID>:(OI)(CI)F *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F`.
  The owner's SID from `whoami /user /fo csv /nh` (`lib/windows/whoami.ts`), read once a process and kept. Windows
  propagates the folder's new inheritable entries to the files in it, so earlier files are fixed too.
- B. Move the project writes out of the core: large, and the core owns the publication's authority. Rejected.
- C. Warn only: does not meet the issue. Rejected.

## Design
- New `cli/src/lib/windows/privateFolder.ts`: `privateFolders({ runner, log, now })` returns
  `(path, until) => Promise<void>`; on success logs `[handoff] private folder · whoami <n> ms · icacls <n> ms · read back <n> ms`
  (whoami 0 once kept); on failure logs `[handoff] private folder · <CODE>` with no path (`WHOAMI_FAILED`,
  `WHOAMI_TIMEOUT`, `ICACLS_FAILED`, `ICACLS_TIMEOUT`, `FOLDER_UNREADABLE`, `ACL_UNREADABLE`, `ACL_OPEN`) and throws
  `HandoffError('HANDOFF_UNAVAILABLE')`. Each command is bounded by what the request has left (the core passes its end, the
  publication's start plus `HANDOFF_DEADLINE_MS`); one with no time left does not run. A saved list it cannot remove is logged
  (`saved list not removed · <code>`) and changes nothing; with two failures the cause is the last line. A failure is kept for nothing: the next publication tries
  again.
- `publishHandoff` (`lib/handoffPublication.ts`) takes an optional `privateFolder`; it is called right after the
  handoff folder is made and trusted, before the ignore file or any stage is written in it (an existing folder from an
  earlier release is fixed on its next publication).
- Once a process for a folder (review, Builder01): icacls walks every file in the folder and a handoff's stages stay, so
  a folder is remembered by its path and file id (64 at most) and not made private again; one removed and made again
  (another id) is. Then the folder's access list is read back (`icacls /save`, SDDL by SID): a DACL not protected, or
  anything but exactly what was set holds with `ACL_OPEN` (PM, after the fix reviews): the DACL `D:P` or `D:PAI` with
  the three entries `(A;OICI;FA;;;<owner>)`, `(A;OICI;FA;;;SY)`, `(A;OICI;FA;;;BA)` in any order, no more and no fewer;
  the owner by its SID, or `LA` when whoami's SID is the built-in Administrator's (RID 500). Nothing is parsed: another
  entry, a condition, a quote, a NULL DACL or a SACL is refused. `OW` (owner rights) is not accepted, as the folder's
  owner is not checked on Windows. A folder whose saved list has another part (a mandatory label's `S:`, as under
  `%LOCALAPPDATA%Low`) is held too: the safe way, untested.
- A folder remembered is not read back again until the daemon restarts: only its owner, an administrator or SYSTEM can
  change its access list then (accepted, PM).
- `createHandoffPublisher` (`core/handoffPublication.ts`) passes one, made on Windows (`hostPlatform() === 'win32'`)
  with `runGuestCommand` and `console.warn`; none elsewhere.
- The core spawns `icacls.exe` (twice: the grant, then `/save` to read it back) the first time a process publishes into a
  folder, and `whoami.exe` once a process (System32, by `systemProgram`), on Windows only. `privateFolder.ts`, `whoami.ts` and their imports join the core's file list.

## Tests
- Mac/Linux (`privateFolder.spec.ts`, `handoffPublication.spec.ts`): the exact commands; the SID read once; a failed or
  timed-out command holds the publication, logs its code with no path, writes nothing into the folder; it is called
  before the first file in the folder; not called off Windows.
- Windows runner (`privateFolder.windows.real.spec.ts`, in `windows.yml` and `WINDOWS_SPECS`): a folder under a parent
  that grants Users read, holding a file written before the fix; after `privateFolder`, neither the folder nor the old
  file grants Users, Everyone or Authenticated Users, and the owner still reads and writes; a new file is likewise
  private. It measures whoami + icacls per call and prints it for the PR.

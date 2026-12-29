# Trusted-state files on Windows (#4919)

## Why

Harness trusts some files it reads as its own state only after checking them: the right type, owned by this account,
writable by nobody else. Several of these checks are POSIX-only (`mode & 0o022`, `mode !== 0o700`, `uid !==
process.getuid()`) and have no Windows branch. On Windows, Node reports every file's mode as `0o100666` (`0o100444`
read-only) and has no `getuid`, so such a check refuses every file.

Found while running the purge specs on a Windows 11 x64 machine (#4901, PR #4916): 61 of 132 fail on `main`, mostly
because their fixtures write the legacy engine-home catalog, which `engines/kit/homeCatalog.ts` `inspect()` then
refuses.

What a person meets today: a normal Windows install has no legacy catalog (`engine-homes.json`; no Windows build writes
it, and a missing catalog reads as empty), so it is not affected. A data folder copied from a Mac carries one, and
there the purge keeps Claude Code transcripts ("could not verify"), binding and the registry load hold Claude Code and
Codex sessions, and hooks are not installed into adopted homes.

## How Windows trusts a file today

No production code reads a file's owner or ACL on Windows. The code trusts a file by where it is:
`lib/secureState.ts` `requireWindowsStateFile(file)` refuses a link or junction and requires the real path inside the
profile or the data folder (`windowsStateRoots()`), whose ACLs protect what is in them. `readPrivateStateFile`,
`hookAuth`, `registryPersistence`, `pipeAuth` and `stoppedAgents` use it; about a dozen other checks skip the mode test
on win32. `windowsShape` (`engines/kit/transcriptOpen.ts`) only checks a path's shape (device, stream, share): it is
not a permission check.

## Goal

One way to trust a state file on Windows, as the rest of the code does (PM, 2026-12-09): every trusted-state check
that is POSIX-only and that Windows can reach gets a Windows branch that uses `requireWindowsStateFile` (or the same
location rule for a folder), in place of its mode and owner tests. POSIX checks are unchanged.

Non-goals: reading Windows ACLs (approach B); a check Windows cannot reach is not changed, and the PR names it.

## Approaches

- **A, chosen by the PM:** the location check above, the one the code already uses.
- B: read the real ACL (a new helper, or `icacls`): stronger, but a new mechanism nothing else uses, and a spawn.
- C: fix `homeCatalog.ts` alone: leaves the same cause in the other checks.

## Design

1. **Which checks Windows reaches (the first task).** For each POSIX-only check: `homeCatalog.ts` `inspect()`;
   `homeAdoption.ts` `inspectJournalEntry` (today it trusts location on win32 only by a comment); `handoffFiles.ts`
   (`0o022`/`0o077`); `lib/handoffPublication.ts` (a directory, `0o022`); `publishedGridConfig.ts` (`mode !== 0o700`,
   called from `core/main.ts`); and any other the task finds. Trace whether a Windows daemon or worker can call it. The
   answer for each, with its evidence, goes in the PR; one that cannot be reached is not changed.
2. **A Windows branch for each reachable one.** Decided by the host platform the way `homeAdoption` already decides
   (`hostPlatform()`, so POSIX-hosted specs keep testing the POSIX branch): the type check stays, and the mode and owner
   tests are replaced by `requireWindowsStateFile(file)` (a folder: the same rule for folders, from `secureState.ts`,
   exported if it is not). Its refusals map to each check's own error. Reads, sizes and limits are unchanged.
3. **The purge specs on Windows.** The `afterEach` that removes a spec's temp folder fails with `EPERM` on Windows
   while a file in it is still open: close what the spec opened before removing it (the cause), never a retry or a
   wait. Then the five purge specs (`purgeAgentService`, `nativeHistoryDeletion`, `nativeHistoryAuthority`,
   `transcriptBindings`, `kit/sessionLocation`) pass on Windows and are added to `windows.yml`'s `WINDOWS_SPECS`.
   A case that cannot hold on Windows is skipped there with its reason, as the specs already do.

## Tests (red first)

- For each changed check: on win32 (by the host-platform seam), a file Harness wrote in the data folder is trusted; a
  link or junction, or a file outside the profile and data folder, is refused. On POSIX the existing mode and owner
  tests still refuse.
- `homeCatalog`: a legacy catalog in a Windows data folder is read, so a Claude Code transcript is erased on delete
  (the case #4916 keeps).
- The five purge specs on the Windows test machine (Dell x64, the PM's turn) before and after; then green in
  `windows.yml` on the PR.

## Platforms

Windows (the fix), macOS and Linux (unchanged, still tested). The core's process is touched (`core/main.ts` calls
`publishedGridConfig`; `homeCatalog` feeds the purge and the registry): `npm run test:core` is the local gate.

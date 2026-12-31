# Choosing any folder on another computer of one's own (#6486)

**Status:** approved in the issue, 2026-12-31.

Choosing a folder on another computer only went inside that computer's home folder. An agent runs fine in `D:\work`, so
only the choosing was fenced.

## Behavior

- The account's owner, from a computer or phone of their own, browses to and types any folder their user can read there.
  It opens in the home folder. On macOS and Linux, Up goes to `/`; on Windows, up from `C:\` come the drives.
- Git, the branch and the preview are read for the folder chosen.
- Anyone the computer is shared with stays as before. Reading media files is unchanged. No new button or setting.

## How

- **Who may** is `accountOwnerOnly` in `cli/src/services/projects.ts`: a process on that computer, or an app the gateway's
  pairing record holds as the owner's. Never a field of the request. It is handed to the three readers as `anywhere`.
- **Drives:** the answer for a drive's top says `drives: true`; Up then asks `fs_list_dir` with `drives: true`, and gets
  the drives with an empty path, which can't be selected. They come from Windows' own list (`lib/windows/drives.ts`), so
  no drive is asked anything.
- **A disk that doesn't answer:** the first question to a folder is bounded (`lib/folderFirst.ts`): on Windows by the
  folder check, elsewhere, outside the home, as the accounts ask theirs.
- **Git only looks.** Choosing a folder starts no program that its repository names.

## Design ([rules](../feature-design-rules.md))

1. **Growth:** N/A, nothing is stored.
2. **Concurrency:** reads only. Reads of one folder that are under way are shared, apart for who may see it.
3. **Read cost:** as before: one level, 2,000 names.
4. **Scale:** 26 drives; 64 reads at once, 4 s each. `[folders]` and `[accounts] disk given up on` lines come first.
5. **Compatibility:** a new app with an old CLI has no Up at `C:\` and the refusal of before. An old app with a new CLI
   browses and types wider, as the computer decides by who asks, and has no list of drives.
6. **Migration and rollback:** none; the old CLI has its fence.
7. **Audience:** the predicate above on each read. A guest is refused by the core before the service. Sharing a folder
   with guests keeps its own rules. No path is logged.
8. **Identity:** the user the daemon runs as, as the owner's agents there.
9. **Failure:** no right to read, a silent or empty drive and an unread list of drives are each said in the picker, with
   Retry; Up goes back to the folder still shown. Sharing a folder with guests refuses a whole drive in words.
10. **Platforms:** the CLI on macOS, Linux and Windows; Desktop; phone.

**Limits, as before:** links and junctions are not listed, but open when typed. Git reads a repository whose files belong
to another user as none (`safe.directory`).

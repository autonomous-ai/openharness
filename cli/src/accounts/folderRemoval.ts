/**
 * The one way an account folder Harness made is deleted: Remove, `takeAway` and the removals an earlier release left (#5896).
 * Such a folder holds links into System default's (its history, its shared setup), so each entry is looked at by `lstat`
 * alone and no link is followed: the link goes, and what it leads to stays, unread. What holds the person's conversations
 * stays too: a history kept apart, a clash or entries still to move beside a link (claudeHistory.ts), prompts of the
 * account's own and Codex's sessions, and the conversations of agents left on the account (stoppedToDefault.ts). The rest
 * goes, bottom up, and the folder itself once it is empty.
 *
 * The walk stays on the folder's own disk: a folder on another, mounted in it, is kept as it is.
 *
 * Another process may put a link in a folder's place meanwhile, as a setup's `replaceFolder` does: a path through it would
 * then lead into System default's. So before anything in a folder is removed, the folder is looked at again, and the walk
 * stops with `MOVED` when it is no longer the one that was read.
 */
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { launch } from '../engines/codex/launch.js'
import { sessionStore } from '../engines/codex/sessionStore.js'
import { ADDING } from '../lib/addingAccount.js'
import { answered, answeredAt } from './answered.js'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { onceFree } from './files.js'
import { isOne, see } from './store.js'
import type { AccountEngine } from './types.js'

/** Entries read in one walk, its folders together: past it the walk stops, and the next goes on from what is left. */
export const REMOVAL_LIMITS = { entries: 100_000 }

/** `unlinked`: the links taken out. `kept`: the entries at the folder's top that stay. */
export interface Removal { unlinked: number; kept: number }

/** What the walk asks of the system, for a test to stand in. */
export interface RemovalIo {
  lstat(path: string, options: { bigint: true }): Promise<BigIntStats>
  readdir(path: string): Promise<string[]>
  realpath(path: string): Promise<string>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
}

const FILES: RemovalIo = { lstat, readdir, realpath, unlink, rmdir }
const BIG = { bigint: true } as const
const PROMPTS = 'history.jsonl'
/** A clash, or entries still to move, beside a history link: `<name>.harness-merge[-N][.offset]` and
 *  `<name>.harness-replaced[-N]` (claudeHistory.ts). They are conversations. */
const WAITING = /\.harness-(merge|replaced)(-\d+)?(\.offset)?$/
/** Each engine's history at the top of its folder, kept while it is no link. Not Claude Code's `sessions`: that is the live
 *  processes of the folder's engines. */
const HISTORY: Record<AccountEngine, readonly string[]> = {
  claude: HISTORY_FOLDERS,
  codex: [launch.resumeRepair!.sessions.folder, sessionStore.sessions.archived!],
}

/** A folder being walked: [id] is what it was when it was found, [names] its entries once read. [holds]: something in it
 *  stays, so it does too. */
interface Folder { path: string; id: string; names: string[] | null; next: number; holds: boolean }

/** The real path of [account]'s folder when it is one Harness made to delete, else null. Touches nothing. Made by Harness,
 *  right under [places]'s `profiles`, not System default's and no link: a link put in its place, even to a folder beside
 *  it, is not the folder that was made. */
export async function ownFolder(account: { engine: AccountEngine; home: string; made: boolean },
  places: { profiles: string; systemDefault: string | null }): Promise<string | null> {
  if (!account.made) return null
  const [there, profiles, standard] = await Promise.all([
    see(account.home), see(places.profiles), places.systemDefault === null ? null : see(places.systemDefault),
  ])
  if (!there || !profiles || dirname(there.real) !== profiles.real || standard && isOne(standard, there)) return null
  // Resolved: with a separator at its end, the path's last name is followed even by lstat (POSIX), and a link there would pass
  // for the folder.
  const own = resolve(account.home)
  return (await answered(own, () => lstat(own))).isDirectory() ? there.real : null
}

/** Unlinks every link under [folder], the real path [ownFolder] answered, without following one; keeps what stays and
 *  deletes the rest bottom up, [folder] last once it is empty. [systemDefault]: the engine's System default folder, whose
 *  `history.jsonl` an account's may be a hard link to (Windows). [files]: files that stay too, with the folders that hold
 *  them, each by its real path: one that is not in [folder] by its real path, as one behind a link, is none of it, and the
 *  link goes. Rejects with code `MOVED`, `TOO_MANY_ENTRIES` or the system's, having removed what it removed: a second walk
 *  goes on from there. */
export async function removeFolder(engine: AccountEngine, folder: string, systemDefault: string | null,
  io: RemovalIo = FILES, files: readonly string[] = []): Promise<Removal> {
  const removal: Removal = { unlinked: 0, kept: 0 }
  const left = await realPaths(files, io)
  const found = await folderAt(folder, io)
  const top: Folder = { path: folder, id: idOf(found), names: null, next: 0, holds: false }
  const stack = [top]
  let read = 0, adding = false
  const unchanged = async (at: Folder): Promise<void> => {
    if (idOf(await folderAt(at.path, io)) !== at.id) throw failure('MOVED')
  }
  const keep = (at: Folder): void => {
    at.holds = true
    if (at === top) removal.kept++
  }
  /** At the top: whether [name] holds history of the account's own. */
  const stays = async (name: string, item: BigIntStats): Promise<boolean> => HISTORY[engine].includes(name)
    || name === PROMPTS && !(item.isFile() && await isSharedPrompts(item, systemDefault, io))
  const remove = (path: string, how: (path: string) => Promise<void>): Promise<void> =>
    onceFree(process.platform, () => answeredAt(path, () => how(path)))
  /** The link alone. Windows may refuse to unlink a link to a folder: a junction then goes as a folder does. */
  const removeLink = (path: string): Promise<void> => remove(path, (at) => io.unlink(at).catch(async (error: unknown) => {
    if (process.platform !== 'win32' || codeOf(error) !== 'EPERM') throw error
    await io.rmdir(at)
  }))
  while (stack.length) {
    const at = stack[stack.length - 1]
    if (!at.names) {
      await unchanged(at)
      at.names = await answeredAt(at.path, () => io.readdir(at.path))
      if ((read += at.names.length) > REMOVAL_LIMITS.entries) throw failure('TOO_MANY_ENTRIES')
    }
    if (at.next === at.names.length) {
      stack.pop()
      if (at === top) break
      if (at.holds) keep(stack[stack.length - 1])
      else {
        await unchanged(at)
        await remove(at.path, (path) => io.rmdir(path))
      }
      continue
    }
    const name = at.names[at.next++], path = join(at.path, name)
    if (WAITING.test(name) || left.has(path)) {
      keep(at)
      continue
    }
    // Last, so that a walk cut short leaves an account that is still being added (folders.ts, takeUnused).
    if (at === top && name === ADDING) {
      adding = true
      continue
    }
    let item: BigIntStats, staying: boolean
    // What was found counts only while [at] is still the folder that was read, looked at again right before anything in it
    // goes: through a link put in its place, it is System default's.
    try {
      item = await answeredAt(path, () => io.lstat(path, BIG))
      staying = at === top && !item.isSymbolicLink() && await stays(name, item)
    } finally { await unchanged(at) }
    // Another disk mounted in it, by the person or the system, is none of the account's: it is neither walked nor deleted.
    if (staying || item.dev !== found.dev) keep(at)
    else if (item.isSymbolicLink()) {
      await removeLink(path)
      removal.unlinked++
    } else if (item.isDirectory()) stack.push({ path, id: idOf(item), names: null, next: 0, holds: false })
    else await remove(path, (each) => io.unlink(each))
  }
  if (adding) {
    await unchanged(top)
    await remove(join(folder, ADDING), (path) => io.unlink(path))
  }
  if (!top.holds) {
    await unchanged(top)
    await remove(folder, (path) => io.rmdir(path))
  }
  return removal
}

/** Where [files] really are, as the walk names what it finds: in the folder's own letter case, by no other way to it. One
 *  that is not there has nothing to keep. */
async function realPaths(files: readonly string[], io: RemovalIo): Promise<Set<string>> {
  const found = await Promise.all(files.map((file) => answered(file, () => io.realpath(file)).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null
    throw error
  })))
  return new Set(found.filter((path): path is string => path !== null))
}

/** Whether [item] is System default's `history.jsonl` by a second name, the hard link Harness makes on Windows
 *  (claudeHistory.ts): by its file id alone, never its name or bytes. One with no number on its disk is no file id: every
 *  file there would have it. */
async function isSharedPrompts(item: BigIntStats, systemDefault: string | null, io: RemovalIo): Promise<boolean> {
  if (systemDefault === null) return false
  const shared = join(systemDefault, PROMPTS)
  const there = await answered(shared, () => io.lstat(shared, BIG)).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  })
  return there !== null && there.ino !== 0n && item.ino !== 0n && idOf(there) === idOf(item)
}

/** [path], a folder itself and no link. Anything else, or nothing there, is `MOVED`. */
async function folderAt(path: string, io: RemovalIo): Promise<BigIntStats> {
  const there = await answeredAt(path, () => io.lstat(path, BIG)).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null
    throw error
  })
  if (!there?.isDirectory()) throw failure('MOVED')
  return there
}

const idOf = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}`
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code
const failure = (code: string): Error => Object.assign(new Error(code), { code })

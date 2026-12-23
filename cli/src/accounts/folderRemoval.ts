/**
 * The one way an account folder Harness made is deleted: Remove, `takeAway` and the removals an earlier release left (#5896).
 * Such a folder holds links into System default's (its history, its shared setup), so each entry is looked at by `lstat`
 * alone and no link is followed: the link goes, and what it leads to stays, unread. What holds the person's conversations
 * stays too: a history kept apart, a clash or entries still to move beside a link (claudeHistory.ts), prompts of the
 * account's own, Codex's sessions and those kept apart ([KEPT]), and the conversations of agents left on the account
 * (stoppedToDefault.ts). The rest goes, bottom up, and the folder itself once it is empty.
 *
 * The walk stays on the folder's own disk: a folder on another, mounted in it, is kept as it is.
 *
 * Another process may put a link in a folder's place meanwhile, as a setup's `replaceFolder` does: a path through it would
 * then lead into System default's. A look before each delete leaves a moment between the two, so the folder is first moved
 * to a private name beside it, `.removing-<its name>-<random>`, and walked there: every other writer knows the account by
 * its path, and finds nothing at it. What stays comes back to that path, where the agents left on the account have it.
 * Before anything in a folder is removed, the folder is still looked at again, and the walk stops with `MOVED` when it is
 * no longer the one that was read. A walk the service went during is finished at a start ([removeLeftovers]): by the
 * name it carries, a folder whose path is still an account's or an agent's goes back to it first.
 */
import { randomBytes } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, opendir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { launch } from '../engines/codex/launch.js'
import { sessionStore } from '../engines/codex/sessionStore.js'
import { ADDING } from '../lib/addingAccount.js'
import { within } from '../lib/pathContainment.js'
import { answered, answeredAt, close } from './answered.js'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { onceFree } from './files.js'
import { isOne, see } from './store.js'
import type { AccountEngine } from './types.js'

/** Entries read in one walk, its folders together, each counted as it is read: past it the walk stops, having removed what
 *  came before, and the next goes on from what is left. Also of Harness's folder, as [removeLeftovers] reads it. */
export const REMOVAL_LIMITS = { entries: 100_000 }

/** A folder's name while it is walked: its own, then 16 random hex digits. */
const REMOVING = /^\.removing-(.+)-[0-9a-f]{16}$/

/** Whether [name] is one a walk gives a folder: what is in it is a start's to finish ([removeLeftovers]), no account's. */
export const isRemoving = (name: string): boolean => REMOVING.test(name)

/** `unlinked`: the links taken out. `kept`: the entries at the folder's top that stay. */
export interface Removal { unlinked: number; kept: number }

/** A folder's entries, read a few at a time, as node:fs/promises' `Dir` gives them. */
export interface Entries {
  read(): Promise<{ name: string } | null>
  close(): Promise<void>
}

/** What the walk asks of the system, for a test to stand in. */
export interface RemovalIo {
  platform: NodeJS.Platform
  lstat(path: string, options: { bigint: true }): Promise<BigIntStats>
  opendir(path: string): Promise<Entries>
  realpath(path: string): Promise<string>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
}

const FILES: RemovalIo = { platform: process.platform, lstat, opendir, realpath, unlink, rmdir, rename }
const BIG = { bigint: true } as const
const PROMPTS = 'history.jsonl'
/** Where a Codex account's history step keeps the conversations that differ from System default's of the same name (#5930).
 *  They are nowhere else. */
export const KEPT = 'harness-kept'
/** A clash, or entries still to move, beside a history link: `<name>.harness-merge[-N][.offset]` and
 *  `<name>.harness-replaced[-N]` (claudeHistory.ts). They are conversations. */
const WAITING = /\.harness-(merge|replaced)(-\d+)?(\.offset)?$/
/** Each engine's history at the top of its folder, kept while it is no link. Not Claude Code's `sessions`: that is the live
 *  processes of the folder's engines. */
const HISTORY: Record<AccountEngine, readonly string[]> = {
  claude: HISTORY_FOLDERS,
  codex: [launch.resumeRepair!.sessions.folder, sessionStore.sessions.archived!, KEPT],
}

/** A folder being walked: [id] is what it was when it was found, [entries] its entries while they are read. [holds]:
 *  something in it stays, so it does too. */
interface Folder { path: string; id: string; entries: Entries | null; holds: boolean }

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
 *  deletes the rest bottom up, [folder] last once it is empty. All that under a private name beside it: what stays is back
 *  at [folder] after. [systemDefault]: the engine's System default folder, whose `history.jsonl` an account's may be a hard
 *  link to (Windows). [files]: files that stay too, with the folders that hold them, each by its real path: one that is not
 *  in [folder] by its real path, as one behind a link, is none of it, and the link goes. Rejects with code `MOVED`,
 *  `TOO_MANY_ENTRIES`, `EEXIST` (something was put at [folder] meanwhile: what stays is left aside) or the system's (a move the system refuses, `EXDEV` or Windows' `EPERM`, before anything goes), having
 *  removed what it removed, the folder back at [folder]: a second walk goes on from there. */
export async function removeFolder(engine: AccountEngine, folder: string, systemDefault: string | null,
  io: RemovalIo = FILES, files: readonly string[] = []): Promise<Removal> {
  // Looked for before the folder moves: by their paths, they are in it.
  const left = await realPaths(files, io)
  const found = await folderAt(folder, io)
  const aside = join(dirname(folder), `.removing-${basename(folder)}-${randomBytes(8).toString('hex')}`)
  await move(folder, aside, io)
  let removal: Removal
  try {
    // The walk's first look at it is that it is still the folder that was found: one put in its place before the move is not.
    removal = await walk(engine, aside, found, systemDefault, io, rebased(left, folder, aside))
  } catch (error) {
    // Where a second Remove finds it. With something in its place meanwhile, it stays aside, for a start to finish.
    await moveBack(aside, folder, io).catch(() => {})
    throw error
  }
  if (removal.kept) await moveBack(aside, folder, io)
  return removal
}

/** What a start did with the folders walks left: `back` at their path, left as they are as their path is `taken`, and
 *  `folders` walked. */
export interface Leftovers extends Removal { folders: number; back: number; taken: number }

/** Finishes each folder a walk left under its private name in [profiles], Harness's `<engine>-profiles`, as the service went
 *  during it. Its Remove's files to keep, of the agents left on the account, were in memory: so while a record or an
 *  agent still names the path it had ([named]), it goes back there, for the start to finish as Remove does, its agents
 *  moved first and their files kept; with something at that path, it is left as it is. One nothing names is walked where
 *  it is, by [ownFolder]'s checks, so one that is a link is not, and only what holds conversations stays, back at that
 *  path when nothing is there. [systemDefault]
 *  is asked once there is one. In turn with the makes (folders.ts `inTurn`): none makes a folder at that path meanwhile. */
export async function removeLeftovers(engine: AccountEngine, profiles: string, systemDefault: () => Promise<string | null>,
  named: (path: string) => Promise<boolean>, io: RemovalIo = FILES): Promise<Leftovers> {
  const done = { folders: 0, unlinked: 0, kept: 0, back: 0, taken: 0 }
  const names = await leftovers(profiles, io)
  let standard: string | null | undefined
  for (const { name, was } of names) {
    const path = join(profiles, was)
    if (await named(path)) {
      if (await isAt(path, io)) done.taken++
      else {
        await move(join(profiles, name), path, io)
        done.back++
      }
      continue
    }
    standard ??= await systemDefault()
    const real = await ownFolder({ engine, home: join(profiles, name), made: true }, { profiles, systemDefault: standard })
    if (!real) continue
    const removal = await walk(engine, real, await folderAt(real, io), standard, io, new Set())
    // What stays is back at its path, as a Remove's is: under its private name every start would walk it again.
    if (removal.kept && !await isAt(path, io)) await move(real, path, io)
    done.folders++
    done.unlinked += removal.unlinked
    done.kept += removal.kept
  }
  return done
}

/** The folders in [profiles] walks left, each by its name and the name it had, read as a walk reads, within its bound. A
 *  name no walk gives is not Harness's. */
async function leftovers(profiles: string, io: RemovalIo): Promise<{ name: string; was: string }[]> {
  const entries = await answeredAt(profiles, () => io.opendir(profiles), (late) => { void close(profiles, late) }).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  })
  if (!entries) return []
  const names: { name: string; was: string }[] = []
  try {
    for (let read = 1; ; read++) {
      const entry = await answeredAt(profiles, () => entries.read())
      if (!entry) return names
      if (read > REMOVAL_LIMITS.entries) throw failure('TOO_MANY_ENTRIES')
      const was = REMOVING.exec(entry.name)?.[1]
      if (was !== undefined && was !== '.' && was !== '..') names.push({ name: entry.name, was })
    }
  } finally { await close(profiles, entries) }
}

/** [from] renamed [to], in its own folder. Windows may hold a folder a moment after a file in it closed. */
const move = (from: string, to: string, io: RemovalIo): Promise<void> =>
  onceFree(io.platform, () => answeredAt(from, () => io.rename(from, to)))

/** [aside] back at [folder], never over what somebody put there meanwhile: a rename takes an empty folder's place. */
async function moveBack(aside: string, folder: string, io: RemovalIo): Promise<void> {
  if (await isAt(folder, io)) throw failure('EEXIST')
  await move(aside, folder, io)
}

/** [paths] in [from] named as they are once it is [to]; any other as it is. */
const rebased = (paths: ReadonlySet<string>, from: string, to: string): Set<string> =>
  new Set([...paths].map((path) => within(from, path) ? join(to, relative(from, path)) : path))

/** The walk of [folder], [found] as it was looked at: see [removeFolder]. */
async function walk(engine: AccountEngine, folder: string, found: BigIntStats, systemDefault: string | null, io: RemovalIo,
  left: ReadonlySet<string>): Promise<Removal> {
  const removal: Removal = { unlinked: 0, kept: 0 }
  const top: Folder = { path: folder, id: idOf(found), entries: null, holds: false }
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
  const remove = (path: string, how: (path: string) => Promise<void>, also?: readonly string[]): Promise<void> =>
    onceFree(io.platform, () => answeredAt(path, () => how(path)), also)
  /** Windows keeps a deleted file another process has open until it closes it: its folder is not empty for that moment. */
  const removeEmpty = (path: string): Promise<void> => remove(path, (at) => io.rmdir(at), ['ENOTEMPTY'])
  /** The link alone. Windows may refuse to unlink a link to a folder: a junction then goes as a folder does. */
  const removeLink = (path: string): Promise<void> => remove(path, (at) => io.unlink(at).catch(async (error: unknown) => {
    if (io.platform !== 'win32' || codeOf(error) !== 'EPERM') throw error
    await io.rmdir(at)
  }))
  /** [at]'s entries closed as it leaves the walk: Windows deletes no folder that is open. */
  const shut = async (at: Folder): Promise<void> => {
    const { entries } = at
    at.entries = null
    if (entries) await close(at.path, entries)
  }
  try {
    while (stack.length) {
      const at = stack[stack.length - 1]
      if (!at.entries) {
        await unchanged(at)
        at.entries = await answeredAt(at.path, () => io.opendir(at.path), (late) => { void close(at.path, late) })
      }
      const entries = at.entries
      const entry = await answeredAt(at.path, () => entries.read())
      if (!entry) {
        stack.pop()
        await shut(at)
        if (at === top) break
        if (at.holds) keep(stack[stack.length - 1])
        else {
          await unchanged(at)
          await removeEmpty(at.path)
        }
        continue
      }
      // Counted as each is read, not once a folder is read whole: a walk stopped by the bound has removed what came before.
      if (++read > REMOVAL_LIMITS.entries) throw failure('TOO_MANY_ENTRIES')
      const { name } = entry, path = join(at.path, name)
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
      } else if (item.isDirectory()) stack.push({ path, id: idOf(item), entries: null, holds: false })
      else await remove(path, (each) => io.unlink(each))
    }
  } finally {
    // A walk that stopped closes what it was reading.
    await Promise.all(stack.map(shut))
  }
  if (adding) {
    await unchanged(top)
    await remove(join(folder, ADDING), (path) => io.unlink(path))
  }
  if (!top.holds) {
    await unchanged(top)
    await removeEmpty(folder)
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

/** Whether anything is at [path], a link too. */
async function isAt(path: string, io: RemovalIo): Promise<boolean> {
  try {
    await answeredAt(path, () => io.lstat(path, BIG))
    return true
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false
    throw error
  }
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

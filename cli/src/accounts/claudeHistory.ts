/**
 * An added Claude Code account's history is the person's, whichever account an agent runs on (#5832, the design on #5844):
 * its conversations and their memory, plans, todos and the rest are System default's folders, linked (a junction on
 * Windows, which anybody may make). A switch then copies no conversation: it is already where the next account reads it.
 *
 * What an account already holds moves into System default's first, entry by entry, and System default's only gains: a
 * folder it lacks moves in whole, a file by a new name for the same bytes (a hard link, then the old name goes), so an
 * engine that has it open goes on writing it there. Nothing there is written over but a conversation that the account's
 * copy goes on from, and nothing is removed. A clash stays in `<name>.harness-merge` beside the link, kept; a memory
 * comes in beside its namesake with a line in the index, so it is not forgotten. `history.jsonl`, the prompts typed, is
 * merged by its lines, then linked. `sessions` stays each folder's own: it is the live processes of that folder's engines.
 * Nothing but these is read; the log says how many, never a name or a line.
 */
import { constants, type BigIntStats, type Dirent } from 'node:fs'
import { appendFile, copyFile, link, lstat, mkdir, open, readdir, realpath, rename, rmdir, stat, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, join, parse } from 'node:path'
import { CLAUDE_HISTORY_FOLDERS } from '../engines/kit/claudeHistoryLink.js'
import { atomicWriteFileAsync } from '../lib/secureState.js'
import { errorKind } from '../lib/log.js'
import { answered } from './answered.js'
import { hashOf, linesFrom, onceFree, sameFor } from './files.js'
import { anotherName, overlapping } from './samePlace.js'

/** Claude Code's history, at the top of its folder. Not `sessions`. The links on Windows are the one kind the core's walk
 *  follows, so the list is the core's (engines/kit/claudeHistoryLink.ts). */
export const HISTORY_FOLDERS = CLAUDE_HISTORY_FOLDERS
const PROMPTS = 'history.jsonl'
/** Where an account's own entries wait as they move, and where a clash stays. */
export const MERGING = '.harness-merge'
/** Which shared prompts file the account's is a hard link to, on Windows: one put in its place since is not followed. */
const PROMPTS_LINK = `${PROMPTS}.harness-link`
/** Entries looked at in one call, all folders together: what is past it moves at the next. */
export const HISTORY_LIMITS = { entries: 200_000 }
const INDEX = 'MEMORY.md'
/** Names tried beside a memory of the same name: `<name>.<account>.md`, then `.2` and on. */
const BESIDE_MAX = 9
const LINK_REFUSED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'EXDEV'])
/** Why a folder stays as it is: System default's is the account's own place by another name (samePlace.ts). */
const SAME_PLACE = 'same place'

export interface HistoryShare { linked: number; moved: number; kept: number; left: number }

interface Merge {
  /** The account's `Account <n>`, which names a memory that comes in beside one of the same name. */
  number: number | null
  result: HistoryShare
  /** Entries still to look at. */
  budget: number
  /** An entry that could not move, by why: it waits beside for the next call. */
  held: (reason: string) => void
}

/** [home]'s history linked to [source]'s, System default's. Never rejects: a folder it could not do stays as it was, and is
 *  counted with why. */
export async function shareHistory({ home, source, number }: { home: string; source: string; number: number | null }): Promise<HistoryShare> {
  const result: HistoryShare = { linked: 0, moved: 0, kept: 0, left: 0 }
  const why = new Map<string, number>()
  const leave = (reason: string): void => { result.left++; why.set(reason, (why.get(reason) ?? 0) + 1) }
  const merge: Merge = { number, result, budget: HISTORY_LIMITS.entries, held: (reason) => { result.kept++; why.set(reason, (why.get(reason) ?? 0) + 1) } }
  try {
    // A folder that does not answer, as a network volume's, is asked no more this time (answered.ts).
    await answered(source, () => mkdir(source, { recursive: true, mode: 0o700 }))
    // An account's folder that is System default's, or inside it or around it, is its history already (#5934).
    if (await overlapping(home, source)) leave(SAME_PLACE)
    else {
      for (const name of HISTORY_FOLDERS) {
        try { counted(await mergeInto(join(home, name), join(source, name), merge), result, leave) }
        catch (error) { leave(errorKind(error)) }
      }
      try { counted(await sharePrompts(home, source), result, leave) }
      catch (error) { leave(errorKind(error)) }
    }
  } catch (error) { leave(errorKind(error)) }
  if (result.linked || result.moved || result.kept || result.left) {
    const reasons = [...why].map(([reason, count]) => ` · ${reason}${count > 1 ? ` ×${count}` : ''}`).join('')
    console.log(`[accounts] claude history · linked ${result.linked} · moved ${result.moved} · kept ${result.kept}${result.left ? ` · left ${result.left}` : ''}${reasons}`)
  }
  return result
}

/** Whether each of [home]'s history folders is a link already, as one made by this release has them: a start leaves it be.
 *  A look at a folder that does not answer rejects (answered.ts). */
export async function isShared(home: string): Promise<boolean> {
  for (const name of HISTORY_FOLDERS) if (!(await answered(home, () => present(join(home, name))))?.isSymbolicLink()) return false
  return true
}

/** Whether [home]'s history stays its own however often it is tried again: a folder of it on another disk than [source]'s,
 *  System default's, or one the account has as a link elsewhere or as a file. Not one that only waits, as a folder Windows
 *  won't rename while a file in it is open. */
export async function keptApart(home: string, source: string): Promise<boolean> {
  const device = (await stat(source, { bigint: true })).dev
  for (const name of HISTORY_FOLDERS) {
    const there = await present(join(home, name))
    if (!there) continue
    if (there.isSymbolicLink() ? !await sameTarget(join(home, name), join(source, name)) : !there.isDirectory() || there.dev !== device) return true
  }
  return false
}

export type Outcome = 'linked' | 'unchanged' | string

function counted(outcome: Outcome, result: HistoryShare, leave: (reason: string) => void): void {
  if (outcome === 'linked') result.linked++
  else if (outcome !== 'unchanged') leave(outcome)
}

async function mergeInto(own: string, shared: string, merge: Merge): Promise<Outcome> {
  await mkdir(shared, { recursive: true, mode: 0o700 })
  // What a call before left: clashes, or entries a call cut short had still to move.
  // Paths below are said from the top of the engine's folder: `projects/<project>/memory/<name>`.
  const top = basename(shared)
  const device = (await stat(shared, { bigint: true })).dev
  const besides = await mergingBeside(own), there = await present(own)
  // System default's a link or a mount into what would move: each file would be found there already, by its only name.
  for (const place of [dirname(own), ...besides, ...there && !there.isSymbolicLink() ? [own] : []]) {
    if (await overlapping(place, shared)) return SAME_PLACE
  }
  for (const waiting of besides) {
    // System default moved to another disk since: it goes back to being the account's own, whole.
    if ((await stat(waiting, { bigint: true })).dev !== device) {
      if (!await present(own)) await moveAside(waiting, own)
      return 'another disk'
    }
    await drain(waiting, shared, merge, top)
  }
  if (there?.isSymbolicLink()) return await sameTarget(own, shared) ? 'unchanged' : 'its own link'
  if (there && !there.isDirectory()) return 'not a folder'
  let waiting: string | undefined
  if (there) {
    // A file moves by a new name for its bytes, which another disk can't give.
    if ((await stat(own, { bigint: true })).dev !== device) return 'another disk'
    // Each file is System default's too before the link is: an engine that appends by its path, as Claude Code does, writes on
    // in the same file through the folder or the link. With the link first, a line written before the move reached its file
    // would begin a new one there, and the conversation would be in two.
    if (!await gather(own, shared, merge, top)) return 'more next time'
    waiting = await free(`${own}${MERGING}`)
    await moveAside(own, waiting)
  }
  try { await symlink(shared, own, process.platform === 'win32' ? 'junction' : 'dir') } catch (error) {
    // Made again meanwhile (an engine that started): its entries go back with it.
    if (waiting && !await present(own)) await rename(waiting, own)
    throw error
  }
  if (waiting) await drain(waiting, shared, merge, top)
  return 'linked'
}

/** Each file of [from] given its name in [to] too, the same file, where [to] has none or has the start of it: a conversation
 *  a switch copied and that went on in [from]. What else [to] has is the drain's to settle. False: past what one call looks
 *  at, so nothing is linked this time. */
async function gather(from: string, to: string, merge: Merge, under = ''): Promise<boolean> {
  return (await eachIn(from, under, async (name) => {
    if (merge.budget-- <= 0) return false
    const [at, into, path] = [join(from, name), join(to, name), under ? `${under}/${name}` : name]
    // One that can't be given its name here, as one another process holds, is left for the drain, which moves it or counts it.
    try {
      const item = await lstat(at, { bigint: true }), existing = await present(into)
      if (item.isDirectory()) {
        if (!existing) await mkdir(into, { mode: 0o700 })
        if ((!existing || existing.isDirectory()) && !await gather(at, into, merge, path)) return false
      } else if (item.isFile() && !existing) {
        await link(at, into)
        merge.result.moved++
      } else if (item.isFile() && existing?.isFile() && !isMemory(path) && !sameFile(item, existing) && item.size > existing.size
        && BigInt(await sameFor(at, into)) === existing.size) {
        // Its name in [to] goes to the longer, by a name beside that then takes its place: [to]'s never lacks the file.
        const beside = await free(`${into}${MERGING}`)
        await link(at, beside)
        await rename(beside, into)
        merge.result.moved++
      }
    } catch { /* see above */ }
    return true
  })).every(Boolean)
}

/** At once in one folder: a first move of thousands of files, each by its own calls, would take seconds more one by one. */
const AT_ONCE = 16

/** [work] for each entry of [folder], in name order, [AT_ONCE] at a time; one by one in a memory folder, whose index each
 *  of them may add to. */
async function eachIn<T>(folder: string, under: string, work: (name: string) => Promise<T>): Promise<T[]> {
  const names = (await readdir(folder)).sort(), results: T[] = []
  const atOnce = isMemory(`${under}/x`) ? 1 : AT_ONCE
  for (let index = 0; index < names.length; index += atOnce) results.push(...await Promise.all(names.slice(index, index + atOnce).map(work)))
  return results
}

const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino
const isMemory = (path: string): boolean => {
  const parts = path.split('/')
  return parts.length === 4 && parts[0] === 'projects' && parts[2] === 'memory'
}

/** [from]'s entries into [to], and [from] gone once nothing is left in it. */
async function drain(from: string, to: string, merge: Merge, under = ''): Promise<void> {
  await eachIn(from, under, async (name) => {
    if (merge.budget-- <= 0) return
    const [at, into, path] = [join(from, name), join(to, name), under ? `${under}/${name}` : name]
    // One entry held, as a file another process locks, stops none of the rest.
    try {
      const item = await lstat(at, { bigint: true }), existing = await present(into)
      if (!existing) {
        if (await moveIn(at, into, item)) merge.result.moved++
        else if (item.isDirectory() && (await present(into))?.isDirectory()) await drain(at, into, merge, path)
        else merge.result.kept++
      } else if (item.isDirectory() && existing.isDirectory()) await drain(at, into, merge, path)
      else if (item.isFile() && existing.isFile()) await settle(at, into, item, existing, merge, path)
      else merge.result.kept++
    } catch (error) { merge.held(errorKind(error)) }
  })
  if (!(await readdir(from)).length) await rmdir(from)
}

/** Whether [folder] has a link anywhere in it, by lstat, never through one. Past [LINK_LOOKS] entries it counts as one: the
 *  entry-by-entry move is the one that holds. */
async function holdsLink(folder: string): Promise<boolean> {
  let looks = 0
  const walk = async (at: string): Promise<boolean> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      if (++looks > LINK_LOOKS || entry.isSymbolicLink()) return true
      if (entry.isDirectory() && await walk(join(at, entry.name))) return true
    }
    return false
  }
  return walk(folder)
}
const LINK_LOOKS = 10_000

/** A file of the account's beside one of System default's of the same name. */
async function settle(at: string, into: string, item: BigIntStats, existing: BigIntStats, merge: Merge, path: string): Promise<void> {
  // The same file already, by a second name. Only a name of its own in System default's goes: one reached through a link to
  // this folder is this one.
  if (sameFile(item, existing)) return void (await anotherName(at, into) ? await unlink(at) : merge.held(SAME_PLACE))
  if (isMemory(path)) {
    await joinMemory(at, dirname(into), basename(path), merge.number)
    merge.result.moved++
    return void await unlink(at)
  }
  // A conversation a switch copied, gone on with on one side: the longer has all of the other.
  const common = await sameFor(at, into)
  if (BigInt(common) === existing.size) {
    if (item.size > existing.size) await rename(at, into)
    else await unlink(at)
    merge.result.moved++
  } else if (BigInt(common) === item.size) {
    await unlink(at)
    merge.result.moved++
  } else merge.result.kept++
}

/** [at] as [into], never over another: false when it stays where it is. A link stays: made again in another folder, one that
 *  says its target from where it stands would lead somewhere else (#5900). */
async function moveIn(at: string, into: string, item: BigIntStats): Promise<boolean> {
  if (item.isSymbolicLink()) return false
  // Renamed whole, it would take a link in it along: one with a link anywhere in it is made here and moved entry by entry.
  if (item.isDirectory() && await holdsLink(at)) {
    await mkdir(into, { mode: 0o700 })
    return false
  }
  if (item.isDirectory()) {
    try { await rename(at, into); return true } catch (error) {
      if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
      throw error
    }
  }
  try { await link(at, into) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (code === 'EEXIST' || LINK_REFUSED.has(code)) return false
    throw error
  }
  await unlink(at)
  return true
}

/** The prompts typed: the account's lines that System default's lacks come at its end, then its file is a link to that
 *  one (a hard link on Windows, where a file's own link needs a right). */
async function sharePrompts(home: string, source: string): Promise<Outcome> {
  const [own, shared] = [join(home, PROMPTS), join(source, PROMPTS)]
  await appendFile(shared, '', { mode: 0o600 })
  const besides = await mergingBeside(own)
  // System default's file a link or a mount to one waiting: draining it into itself, then removing it, would take its only
  // name (#5934).
  for (const waiting of besides) if (await overlapping(waiting, shared)) return SAME_PLACE
  for (const waiting of besides) {
    // One that can't be read now waits for the next call, and the link is made all the same.
    try { await drainPrompts(waiting, shared) } catch (error) { console.log(`[accounts] claude history · prompts wait · ${errorKind(error)}`) }
  }
  const there = await present(own)
  if (there?.isSymbolicLink()) return await sameTarget(own, shared) ? 'unchanged' : 'its own link'
  if (there && !there.isFile()) return 'not a file'
  const windows = process.platform === 'win32'
  const sharedIs = identity(await stat(shared, { bigint: true }))
  let replaced = false
  if (windows && there) {
    if (identity(there) === sharedIs) {
      // Without its record a later shared file put in its place would be taken for this one's, and get back what was deleted.
      // Looked at, not read: each link made writes its own, so one that is there is this one's.
      if (!await present(join(home, PROMPTS_LINK))) await atomicWriteFileAsync(join(home, PROMPTS_LINK), `${sharedIs}\n`, 'cache')
      return 'unchanged'
    }
    if (there.dev !== (await stat(shared, { bigint: true })).dev) return 'another disk'
    // Its old link, to a file put in the shared one's place since: what it holds was taken out there, and stays out.
    replaced = identity(there) === await linkRecord(home)
  }
  if (there && await overlapping(own, shared)) return SAME_PLACE
  let waiting: string | undefined
  if (there) {
    waiting = await free(`${own}${replaced ? '.harness-replaced' : MERGING}`)
    await moveAside(own, waiting)
  }
  try {
    if (windows) {
      await link(shared, own)
      // A link with no record of it is none: see above.
      await atomicWriteFileAsync(join(home, PROMPTS_LINK), `${sharedIs}\n`, 'cache').catch(async (error: unknown) => {
        await unlink(own)
        throw error
      })
    } else await symlink(shared, own)
  } catch (error) {
    if (waiting && !await present(own)) await rename(waiting, own)
    throw error
  }
  if (waiting && !replaced) await drainPrompts(waiting, shared)
  return 'linked'
}

/** [waiting]'s lines into [shared]. It is kept until a later call finds it as it was then: an engine that opened it before it
 *  was set aside may still write in it, and with it gone those lines would be lost. */
async function drainPrompts(waiting: string, shared: string): Promise<void> {
  const cursor = `${waiting}.offset`, { size } = await stat(waiting)
  if (Number((await linesOf(cursor).catch(missingAsEmpty))[0]) === size) {
    // The cursor first: one cut short between the two is drained again, and its lines are there already.
    await unlink(cursor)
    return void await unlink(waiting)
  }
  await appendLacking(waiting, shared)
  await atomicWriteFileAsync(cursor, `${size}\n`, 'cache')
}

/** [from] renamed [to], tried again on Windows while an engine holds it. */
const moveAside = (from: string, to: string): Promise<void> => onceFree(process.platform, () => rename(from, to))

/** [from]'s lines that [to] lacks, at [to]'s end. A line over 1 MiB is not compared, and not brought. */
async function appendLacking(from: string, to: string): Promise<void> {
  const there = new Set(await linesOf(to))
  const lacked = (await linesOf(from)).filter((line) => !there.has(line))
  if (lacked.length) await appendFile(to, `${await endsWithBreak(to) ? '' : '\n'}${lacked.join('\n')}\n`)
}

async function linkRecord(home: string): Promise<string | null> {
  return (await linesOf(join(home, PROMPTS_LINK)).catch(() => []))[0] ?? null
}

const identity = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}`

/** A memory of the account's, into System default's [folder] as [name] or beside it; the index by its lines. */
async function joinMemory(from: string, folder: string, name: string, number: number | null): Promise<void> {
  if (name === INDEX) return void await indexed(folder, await linesOf(from))
  const hash = await hashOf(from)
  for (const each of besides(name, number)) {
    const found = await hashOf(join(folder, each)).catch(missingAsNull)
    if (found === null) await copyFile(from, join(folder, each), constants.COPYFILE_EXCL)
    else if (found !== hash) continue
    // One beside another of its name is in no index: a line of its own there, or it is kept and forgotten.
    if (each !== name) await indexed(folder, [`- [${each}](${each}) — from ${number === null ? 'an added account' : `Account ${number}`}`])
    return
  }
  throw Object.assign(new Error('no name beside it'), { code: 'EEXIST' })
}

/** [lines] that [folder]'s index lacks, added at its end; the index made with them when there is none. */
async function indexed(folder: string, lines: string[]): Promise<void> {
  const own = await linesOf(join(folder, INDEX)).catch(missingAsEmpty)
  const lacked = lines.filter((line) => line.trim() && !own.includes(line))
  if (lacked.length) await appendFile(join(folder, INDEX), `${!own.length || await endsWithBreak(join(folder, INDEX)) ? '' : '\n'}${lacked.join('\n')}\n`)
}

function besides(name: string, number: number | null): string[] {
  const { name: stem, ext } = parse(name), mark = number ?? 'account'
  return [name, ...Array.from({ length: BESIDE_MAX }, (_, index) => `${stem}.${mark}${index ? `.${index + 1}` : ''}${ext}`)]
}

/** Each line of [path], in pieces (files.ts), the last one's break aside. */
async function linesOf(path: string): Promise<string[]> {
  const lines: string[] = []
  for await (const line of linesFrom(path, 0)) if (line !== null && line !== '') lines.push(line)
  return lines
}

/** Whether [path] is empty or its last byte is a line break: one byte read, at its end. */
async function endsWithBreak(path: string): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    if (!size) return true
    const last = Buffer.alloc(1)
    return (await handle.read(last, 0, 1, size - 1)).bytesRead === 1 && last[0] === 0x0a
  } finally { await handle.close() }
}

/** What waits beside [own] from a call before, oldest first: `<name>.harness-merge`, then `-2` and on. */
async function mergingBeside(own: string): Promise<string[]> {
  const prefix = `${basename(own)}${MERGING}`
  const order = (name: string): number => name === prefix ? 1 : /^-\d+$/.test(name.slice(prefix.length)) ? Number(name.slice(prefix.length + 1)) : NaN
  return (await entries(dirname(own))).map(({ name }) => [name, order(name)] as const).filter(([, at]) => !Number.isNaN(at))
    .sort(([, a], [, b]) => a - b).map(([name]) => join(dirname(own), name))
}

async function free(path: string): Promise<string> {
  for (let index = 1; ; index++) {
    const name = index === 1 ? path : `${path}-${index}`
    if (!await present(name)) return name
  }
}

async function sameTarget(link: string, target: string): Promise<boolean> {
  const [leads, wanted] = await Promise.all([realpath(link).catch(() => null), realpath(target).catch(() => null)])
  return leads !== null && leads === wanted
}

async function present(path: string): Promise<BigIntStats | null> {
  return lstat(path, { bigint: true }).catch(missingAsNull)
}

const missingAsNull = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  throw error
}
const missingAsEmpty = (error: unknown): string[] => missingAsNull(error) ?? []

async function entries(folder: string): Promise<Dirent[]> {
  return readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
}


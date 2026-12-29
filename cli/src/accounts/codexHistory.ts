/**
 * An added Codex account's conversations are the person's (#5900): its `sessions`, `archived_sessions` and
 * `thread-writer-locks` are System default's, linked (a junction on Windows), whichever account an agent signs in with. A
 * switch then copies nothing: the next account's Codex finds the conversation by its id in the same folder. And with one
 * folder of writer locks for every home, Codex itself refuses a second writer of a conversation from another account
 * (codex-rs/rollout/src/writer_lock.rs), as archiving, deleting and compressing one do too.
 *
 * What a home made by an earlier release holds moves there once, only while no Codex writes in it: no agent's row uses the
 * home, and every writer lock of it, its coordination first, is held here for as long as the move takes (writerLocks.ts).
 * The locks themselves move last in that window, each once it is held here and its coordination after the rest; none is
 * removed: one whose name System default has is kept in `harness-kept/` beside the conversations. On Linux nothing is held:
 * `/proc/locks` says that no Codex holds one, and the row's check stands for the rest of the window.
 * Only regular files and real folders move, each by `lstat`: a link stays where it is, is counted, and keeps its folder
 * from being linked. Each rollout goes to the same place in System default's folder, by a rename on one disk, and across
 * two by a copy of that very file, flushed and renamed into place before its source goes, so a move cut short at any step
 * is finished, or done again, by the next call from the files alone. A name that is there already keeps the longer of the
 * two where one is the start of the other, as a conversation a switch copied and that went on; a compressed and a plain one
 * are compared by their text. Two that differ past their common start keep System default's in its place and the account's
 * in `<home>/harness-kept/`, out of Codex's sight. Nothing else is deleted, and nothing through a link. The emptied folder
 * gives way to the link, made beside it and renamed into its place; then what was written into it meanwhile moves too, and
 * it goes by `rmdir`, empty, folder by folder. Every folder Harness makes in System default's is the person's alone (0700):
 * a conversation holds what the agent read. The log says how many, never a name.
 */
import type { BigIntStats } from 'node:fs'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { launch } from '../engines/codex/launch.js'
import { sessionStore } from '../engines/codex/sessionStore.js'
import { refusedPath } from '../config/localPath.js'
import { CODEX_HISTORY_FOLDERS } from '../engines/kit/claudeHistoryLink.js'
import { errorKind } from '../lib/log.js'
import { answered } from './answered.js'
import { asideOf, drop, makeLink, onceFree, removePart } from './files.js'
import { KEPT } from './folderRemoval.js'
import { anotherName, overlapping } from './samePlace.js'
import { COORDINATION, holdWriterLocks, type LockDeps, type WriterLocks } from './writerLocks.js'

/** Codex's conversations and their writer locks, at the top of its folder: the locks last, once the rest is moved. The
 *  core's own list, as it reads an agent's conversation through these links on Windows (engines/kit/claudeHistoryLink.ts). */
export { CODEX_HISTORY_FOLDERS }
const [SESSIONS, ARCHIVED, LOCKS] = CODEX_HISTORY_FOLDERS
const PLAIN = launch.resumeRepair!.sessions.suffix
const PACKED = PLAIN + sessionStore.compression!.suffix
/** A rollout's name. Its thread names a writer lock, so it is taken only in the shape Codex gives a thread's id. */
const THREAD = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i
/** Entries looked at in one call, the folders together: what is past it moves at the next. */
export const MOVE_LIMITS = { entries: 200_000 }
/** At once in one folder: a first move of thousands of rollouts, each by its own calls, would take seconds more one by one. */
const AT_ONCE = 16
const PIECE_BYTES = 1024 * 1024
/** A file can have no second name there: on another disk, or a volume with no hard links. */
const ONE_NAME = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'])
/** Why a folder stays as it is: System default's is the account's own place by another name (samePlace.ts). */
const SAME_PLACE = 'same place'

export interface CodexShare {
  /** Folders linked. */
  linked: number
  /** Conversations moved into System default's, or in the place of a shorter one there, and writer locks moved there. */
  moved: number
  /** The account's that System default had already, whole or longer. */
  same: number
  /** The account's that differ from System default's, and its writer locks System default has one of the same name of: in
   *  `harness-kept`. */
  kept: number
  /** Folders that wait for a later call, and entries that could not move. */
  left: number
}

export interface ShareDeps extends LockDeps {
  /** Whether an agent's row uses [home] now. Without it, a home with conversations of its own waits. */
  inUse?(): Promise<boolean>
  /** Every account's folder: System default's folders never lead into one (#5934). */
  homes?: readonly string[]
}

type Outcome = 'linked' | 'unchanged' | string

/** [home]'s conversations linked to [source]'s, System default's. Never rejects: a folder it could not do stays as it was,
 *  and is counted with why. */
export async function shareCodexHistory({ home, source }: { home: string; source: string }, deps: ShareDeps = {}): Promise<CodexShare> {
  const result: CodexShare = { linked: 0, moved: 0, same: 0, kept: 0, left: 0 }
  const why = new Map<string, number>()
  const leave = (reason: string): void => { result.left++; why.set(reason, (why.get(reason) ?? 0) + 1) }
  let asked: Promise<string | null> | undefined
  const move: Move = { home, source, deps, result, budget: MOVE_LIMITS.entries, held: leave }
  /** Why the account's conversations and writer locks may not move now. Null: they may, and no Codex of that folder writes
   *  one until the locks are let go. Asked once a call. */
  const free = (): Promise<string | null> => asked ??= (async () => {
    if (!deps.inUse) return 'not known in use'
    if (await deps.inUse()) return 'in use'
    move.locks = await holdWriterLocks(home, undefined, deps) ?? undefined
    return move.locks ? null : 'written there'
  })()
  try {
    // A junction can't lead to another computer, and every conversation would be copied onto it before that is known.
    if (await onAnotherComputer(source, deps.platform ?? process.platform)) leave('on another computer')
    else await shareFolders()
  } catch (error) { leave(errorKind(error)) } finally { await move.locks?.release() }
  if (result.linked || result.moved || result.same || result.kept || result.left) {
    const reasons = [...why].map(([reason, count]) => ` · ${reason}${count > 1 ? ` ×${count}` : ''}`).join('')
    console.log(`[accounts] codex history · linked ${result.linked} · moved ${result.moved} · same ${result.same} · kept ${result.kept}`
      + `${result.left ? ` · left ${result.left}` : ''}${reasons}`)
  }
  return result

  async function shareFolders(): Promise<void> {
    // A folder that does not answer, as a network volume's, is asked no more this time (answered.ts).
    await answered(source, () => mkdir(source, { recursive: true, mode: 0o700 }))
    for (const name of [SESSIONS, ARCHIVED]) {
      try { counted(await shareFolder(name, move, free), result, leave) } catch (error) { leave(errorKind(error)) }
    }
    // The locks' own folder last, in the same window: a Codex of this home that starts meanwhile finds the conversations
    // there already.
    if (await isLinked(home, source, SESSIONS) && await isLinked(home, source, ARCHIVED)) {
      try { counted(await shareFolder(LOCKS, move, free), result, leave) } catch (error) { leave(errorKind(error)) }
    } else leave('waits')
  }
}

/** Whether Windows takes [path] from another computer: by its name (`\\server\share`), or through a drive mapped to one,
 *  whose real path names it. The nearest folder of it that is there says, as one not made yet would be made on its drive. */
export async function onAnotherComputer(path: string, platform: NodeJS.Platform, realOf: (path: string) => Promise<string> = realpath): Promise<boolean> {
  if (platform !== 'win32') return false
  if (refusedPath(path, platform)) return true
  for (let at = path; ; at = dirname(at)) {
    const real = await answered(at, () => realOf(at)).catch(() => null)
    if (real !== null) return refusedPath(real, platform)
    if (dirname(at) === at) return false
  }
}

/** Whether each of [home]'s conversation folders is a link already: then it is set up for good, and is a switch's to go to.
 *  A look at a folder that does not answer rejects (answered.ts). */
export async function isCodexShared(home: string): Promise<boolean> {
  for (const name of CODEX_HISTORY_FOLDERS) if (!(await answered(home, () => present(join(home, name))))?.isSymbolicLink()) return false
  return true
}

/** Those of [candidates] a switch may go to: an added Codex account whose conversations are its own still is none, as the
 *  agent's would not be there (#5900). One with no such folder yet is linked by the switch's setup, with nothing to move. One
 *  whose folder does not answer is none either. */
export async function switchable<T extends { account: { engine: string; home: string | null } }>(candidates: readonly T[]): Promise<T[]> {
  const ready = await Promise.all(candidates.map(({ account: { engine, home } }) =>
    engine !== 'codex' || home === null ? true : hasNoneOfItsOwn(home).catch(() => false)))
  return candidates.filter((_, index) => ready[index])
}

/** Rejects for a [home] that is not there. */
async function hasNoneOfItsOwn(home: string): Promise<boolean> {
  await answered(home, () => lstat(home))
  for (const name of CODEX_HISTORY_FOLDERS) {
    const there = await answered(home, () => present(join(home, name)))
    if (there && !there.isSymbolicLink()) return false
  }
  return true
}

function counted(outcome: Outcome, result: CodexShare, leave: (reason: string) => void): void {
  if (outcome === 'linked') result.linked++
  else if (outcome !== 'unchanged') leave(outcome)
}

/** Whether [home]'s [name] is a link to System default's, [source]'s. */
const isLinked = async (home: string, source: string, name: string): Promise<boolean> =>
  (await present(join(home, name)))?.isSymbolicLink() === true && sameTarget(join(home, name), join(source, name))

interface Move {
  home: string
  source: string
  deps: ShareDeps
  result: CodexShare
  /** Entries still to look at. */
  budget: number
  /** An entry that could not move, by why: it waits for the next call. */
  held: (reason: string) => void
  /** The account's writer locks, held while its folders may move. */
  locks?: WriterLocks
}

/** One of the folders: System default's made if it has none, the account's moved into it, then linked. */
async function shareFolder(name: string, move: Move, free: () => Promise<string | null>): Promise<Outcome> {
  const { home, source } = move
  const [own, shared] = [join(home, name), join(source, name)]
  // The one folder Harness makes there, Codex's own name for it: Codex would make it at its first conversation.
  await answered(source, () => mkdir(shared, { recursive: true, mode: 0o700 }))
  const aside = asideOf(own)
  const there = await present(own)
  // System default's a link or a mount into what would move: each file would be found there already, by its only name (#5934).
  for (const place of [home, ...move.deps.homes ?? [], ...there?.isSymbolicLink() ? [] : [own], aside]) {
    if (await overlapping(shared, place)) return SAME_PLACE
  }
  if (there?.isSymbolicLink()) {
    // A home whose folder is a link of its own leads somewhere else: it is no earlier release's, and is left as it is.
    if (!await sameTarget(own, shared)) return 'its own link'
    // Cut short after the link was there: what was written into the emptied folder meanwhile moves, then it goes.
    if (!await present(aside)) return 'unchanged'
    const waits = await free()
    return waits ?? (await emptied(aside, shared, move, name) ? 'unchanged' : 'more next time')
  }
  if (there && !there.isDirectory()) return 'not a folder'
  if (there) {
    const waits = await free()
    if (waits) return waits
    if (!await moveAll(own, shared, move, name)) return 'more next time'
    // One set aside by a call cut short before its link: emptied first, as no folder is renamed onto one that holds anything.
    if (await present(aside) && !await emptied(aside, shared, move, name)) return 'more next time'
    await onceFree(process.platform, () => rename(own, aside))
  } else if (!await present(aside)) {
    // A home with nothing there yet, as a new one: nothing moves, and the link is all.
    await makeLink(shared, own, true)
    return 'linked'
  }
  try { await makeLink(shared, own, true) } catch (error) {
    // Made again meanwhile, by a Codex that started: its own folder is back in the next call's hands.
    if (!await present(own)) await rename(aside, own).catch(() => {})
    throw error
  }
  // A Codex may have written into the folder between the last look and the rename: that moves too.
  await emptied(aside, shared, move, name)
  return 'linked'
}

/** [aside]'s entries into [shared], then [aside] itself gone, empty. False: something stays there for the next call. */
async function emptied(aside: string, shared: string, move: Move, name: string): Promise<boolean> {
  if (!await moveAll(aside, shared, move, name)) return false
  await rmdir(aside)
  return true
}

/** Each entry of [from] into [to], the same path below, the folders in [from] gone once nothing is left in them. False: one
 *  could not move, or it is past what one call looks at, so nothing is linked this time. */
async function moveAll(from: string, to: string, move: Move, path: string): Promise<boolean> {
  const names = (await readdir(from)).sort()
  // The coordination last: while it is held, no Codex of the home takes a thread's lock as the others move.
  const last = path === LOCKS && names.includes(COORDINATION) ? [COORDINATION] : []
  const each = async (batch: readonly string[]): Promise<boolean> => (await Promise.all(batch.map(async (name) => {
    if (move.budget-- <= 0) return false
    const [at, into] = [join(from, name), join(to, name)]
    // One entry held, as a file another process locks, stops none of the rest.
    try { return await moveEntry(at, into, move, `${path}/${name}`) } catch (error) {
      move.held(errorKind(error))
      return false
    }
  }))).every(Boolean)
  const first = names.filter((name) => !last.includes(name))
  let all = true
  for (let index = 0; index < first.length; index += AT_ONCE) all = await each(first.slice(index, index + AT_ONCE)) && all
  return all && await each(last)
}

/** [at], one entry of the account's at [path] from its folder, into [into] in System default's. */
async function moveEntry(at: string, into: string, move: Move, path: string): Promise<boolean> {
  const item = await lstat(at, { bigint: true })
  if (item.isDirectory()) {
    const there = await present(into)
    if (there && !there.isDirectory()) {
      move.held('not a folder there')
      return false
    }
    if (!there) await mkdir(into, { mode: 0o700 })
    const below = await moveAll(at, into, move, path)
    // A folder goes by itself, never through a link, and only empty.
    if (below) await rmdir(at)
    return below
  }
  // A link is never followed, nor made again in another folder, where one that says its target from where it stands would
  // lead elsewhere: it stays, and its folder with it.
  if (!item.isFile()) {
    move.held(item.isSymbolicLink() ? 'a link' : 'not a file')
    return false
  }
  if (path.startsWith(`${LOCKS}/`)) return await moveLock(at, into, move, path)
  // What a copy across disks cut short left beside it: the part is never the file, and it is made again.
  await removePart(into)
  const other = twinOf(into)
  const [existing, twin] = [await present(into), other === null ? null : await present(other)]
  if (!existing && !twin) {
    await placeAs(at, into, item)
    move.result.moved++
    return true
  }
  const theirs = existing ? into : other!, look = (existing ?? twin)!
  if (look.dev === item.dev && look.ino === item.ino) {
    // The same file: its name here goes only when System default's folder holds a name of its own for it.
    if (!await anotherName(at, theirs)) {
      move.held(SAME_PLACE)
      return false
    }
    await drop(at)
    move.result.same++
    return true
  }
  const order = look.isFile() ? await compareTexts(at, item, theirs) : 'differ'
  if (order === 'same' || order === 'shorter') {
    // On Linux nothing holds the writer locks: a line a Codex added since the look would go with the file. It stays then.
    await sameStill(at, item)
    await drop(at)
    move.result.same++
  } else if (order === 'longer') {
    // System default's own Codex may be writing the shorter one: then it waits for the next call.
    const thread = THREAD.exec(into.slice(dirname(into).length + 1))?.[1]
    const locks = await holdWriterLocks(move.source, thread ? [thread] : [], move.deps)
    if (!locks) {
      move.held('written there')
      return false
    }
    try {
      if (existing || !into.endsWith(PACKED)) await placeAs(at, into, item)
      // Codex reads the plain one of two: the account's text takes the place of System default's shorter one.
      else await unpackInto(at, item, theirs)
    } finally { await locks.release() }
    move.result.moved++
  } else {
    const kept = await freeName(await keptPlace(move.home, path))
    await onceFree(process.platform, () => rename(at, kept))
    move.result.kept++
  }
  return true
}

/** A writer lock of the account's, [at], into System default's folder as [into]. It moves only once it is this process's, so
 *  never one a Codex holds, and none is ever removed: one whose name System default has stays the account's, out of sight. */
async function moveLock(at: string, into: string, move: Move, path: string): Promise<boolean> {
  if (!await move.locks?.take(at)) {
    move.held('written there')
    return false
  }
  await move.locks!.letGo(at)
  if (await present(into)) {
    const kept = await freeName(await keptPlace(move.home, path))
    await onceFree(process.platform, () => rename(at, kept))
    move.result.kept++
    return true
  }
  // A second name, then the first goes: a lock System default's Codex made meanwhile is never put out of its place.
  try { await link(at, into) } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException
    if (code === 'EEXIST') {
      move.held('written there')
      return false
    }
    if (!ONE_NAME.has(code)) throw error
    // Across disks, or where a file has one name: a lock holds nothing but its name, made there anew.
    await (await open(into, 'wx', 0o600)).close()
  }
  await onceFree(process.platform, () => unlink(at))
  move.result.moved++
  return true
}

/** Where [path] is kept in [home]'s `harness-kept`, its folders made as they are needed. A link on the way is refused: a
 *  folder made through one would be somewhere else. */
async function keptPlace(home: string, path: string): Promise<string> {
  let folder = home
  for (const name of [KEPT, ...path.split('/').slice(0, -1)]) {
    folder = join(folder, name)
    const there = await present(folder)
    if (!there) await mkdir(folder, { mode: 0o700 })
    else if (!there.isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'KEPT_REFUSED' })
  }
  return join(folder, path.split('/').at(-1)!)
}

/** [at], whose look was [item], as [into], in the place of what is there. On one disk a rename; across two a copy of that
 *  very file, flushed and renamed into place, and only then does [at] go. */
async function placeAs(at: string, into: string, item: BigIntStats): Promise<void> {
  try { return await onceFree(process.platform, () => rename(at, into)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
  }
  await written(into, (part) => openSame(at, item).then((from) => pipeline(from.createReadStream({ highWaterMark: PIECE_BYTES }), part)))
  await sameStill(at, item)
  await drop(at)
}

/** The compressed [at]'s text, as the plain [into], flushed and renamed into its place; then [at] goes. */
async function unpackInto(at: string, item: BigIntStats, into: string): Promise<void> {
  await written(into, (part) => openSame(at, item).then((from) =>
    pipeline(from.createReadStream({ highWaterMark: PIECE_BYTES }), createZstdDecompress(), part)))
  await sameStill(at, item)
  await drop(at)
}

/** [into] as [fill] writes it: beside its place as `<into>.harness-part`, made new, flushed as it closes, then renamed into
 *  place. Each stream closes its own file: a handle a stream still holds never closes. A failure leaves no part. */
async function written(into: string, fill: (part: Writable) => Promise<void>): Promise<void> {
  const part = `${into}.harness-part`
  await drop(part)
  const handle = await open(part, 'wx', 0o600)
  try { await fill(handle.createWriteStream({ flush: true })) } catch (error) {
    await handle.close().catch(() => {})
    await drop(part).catch(() => {})
    throw error
  }
  await onceFree(process.platform, () => rename(part, into))
}

/** [path] open, when it is still the regular file [item] was, by its device and number, and no link. */
async function openSame(path: string, item: BigIntStats): Promise<FileHandle> {
  // Windows has neither flag (an absent one is 0): the identity check after the open stands for them there.
  const handle = await answered(path, () => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  const opened = await handle.stat({ bigint: true }).catch(async (error: unknown) => {
    await handle.close()
    throw error
  })
  if (!opened.isFile() || opened.dev !== item.dev || opened.ino !== item.ino) {
    await handle.close()
    throw Object.assign(new Error('changed'), { code: 'CHANGED' })
  }
  return handle
}

/** Rejects when [path] is no longer the file [item] was, or has grown: then the copy is not the whole of it. */
async function sameStill(path: string, item: BigIntStats): Promise<void> {
  const now = await lstat(path, { bigint: true })
  if (now.dev !== item.dev || now.ino !== item.ino || now.size !== item.size) throw Object.assign(new Error('changed'), { code: 'CHANGED' })
}

/** How [ours]' text stands to [theirs]': the same, the start of it (`shorter`), going on from it (`longer`), or neither. */
async function compareTexts(ours: string, item: BigIntStats, theirs: string): Promise<'same' | 'shorter' | 'longer' | 'differ'> {
  const theirItem = await lstat(theirs, { bigint: true })
  const [a, b] = [textOf(ours, item), textOf(theirs, theirItem)]
  let [x, y]: Buffer[] = [Buffer.alloc(0), Buffer.alloc(0)]
  let [endX, endY] = [false, false]
  try {
    for (;;) {
      while (!x.length && !endX) { const next = await a.next(); if (next.done) endX = true; else x = next.value }
      while (!y.length && !endY) { const next = await b.next(); if (next.done) endY = true; else y = next.value }
      if (!x.length || !y.length) return !x.length && !y.length ? 'same' : x.length ? 'longer' : 'shorter'
      const both = Math.min(x.length, y.length)
      if (!x.subarray(0, both).equals(y.subarray(0, both))) return 'differ'
      ;[x, y] = [x.subarray(both), y.subarray(both)]
    }
  } finally { await Promise.all([a.return(undefined), b.return(undefined)]) }
}

/** [path]'s text in pieces, a compressed rollout's as Codex reads it, from the file [item] was. */
async function* textOf(path: string, item: BigIntStats): AsyncGenerator<Buffer, undefined> {
  const file = await openSame(path, item)
  try {
    const raw: Readable = file.createReadStream({ highWaterMark: PIECE_BYTES })
    for await (const piece of path.endsWith(PACKED) ? raw.pipe(createZstdDecompress()) : raw) yield piece as Buffer
  } finally { await file.close() }
  return undefined
}

/** The other of a rollout's two names, plain and compressed. Null: no rollout's. */
const twinOf = (path: string): string | null => path.endsWith(PACKED) ? path.slice(0, -sessionStore.compression!.suffix.length)
  : path.endsWith(PLAIN) ? path + sessionStore.compression!.suffix : null

async function freeName(path: string): Promise<string> {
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
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
}

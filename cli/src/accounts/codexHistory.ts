/**
 * An added Codex account's conversations are the person's (#5900): its `sessions` and `archived_sessions` are System
 * default's, linked (a junction on Windows), whichever account an agent signs in with. A switch then copies nothing: the
 * next account's Codex finds the conversation by its id in the same folder.
 *
 * What a home made by an earlier release holds moves there once, only while no Codex writes in it: no agent's row uses the
 * home, and every writer lock of it is held here for as long as the move takes (writerLocks.ts). Each rollout goes to the
 * same place in System default's folder, by a rename on one disk, and across two by a copy flushed and renamed into place
 * before its source goes, so a move cut short at any step is finished, or done again, by the next call from the files
 * alone. A name that is there already keeps the longer of the two where one is the start of the other, as a conversation
 * a switch copied and that went on; a compressed and a plain one are compared by their text. Two that differ past their
 * common start keep System default's in its place and the account's in `<home>/harness-kept/`, out of Codex's sight.
 * Nothing else is deleted, and nothing through a link. The emptied folder gives way to the link, made beside it and
 * renamed into its place. The log says how many, never a name.
 */
import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rmdir, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { launch } from '../engines/codex/launch.js'
import { sessionStore } from '../engines/codex/sessionStore.js'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { errorKind } from '../lib/log.js'
import { answered } from './answered.js'
import { asideOf, copyFile, drop, makeLink, onceFree, removePart } from './files.js'
import { holdWriterLocks, type LockDeps, type WriterLocks } from './writerLocks.js'

/** Codex's conversations, at the top of its folder: the open ones, and those the person archived. */
export const CODEX_HISTORY_FOLDERS = [launch.resumeRepair!.sessions.folder, sessionStore.sessions.archived!] as const
/** Where a conversation of the account's that differs from System default's of the same name is kept. */
export const KEPT = 'harness-kept'
const PLAIN = launch.resumeRepair!.sessions.suffix
const PACKED = PLAIN + sessionStore.compression!.suffix
/** A rollout's name: the thread is the id after its time, which names its writer lock. */
const THREAD = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([0-9a-zA-Z-]{8,128}?)(?:_[0-9a-zA-Z-]+)?\.jsonl(?:\.zst)?$/
/** Entries looked at in one call, both folders together: what is past it moves at the next. */
export const MOVE_LIMITS = { entries: 200_000 }
/** At once in one folder: a first move of thousands of rollouts, each by its own calls, would take seconds more one by one. */
const AT_ONCE = 16
const PIECE_BYTES = 1024 * 1024

export interface CodexShare {
  /** Folders linked. */
  linked: number
  /** Conversations moved into System default's, or in the place of a shorter one there. */
  moved: number
  /** The account's that System default had already, whole or longer. */
  same: number
  /** The account's that differ from System default's: in `harness-kept`. */
  kept: number
  /** Folders that wait for a later call, and entries that could not move. */
  left: number
}

export interface ShareDeps extends LockDeps {
  /** Whether an agent's row uses [home] now. Without it, a home with conversations of its own waits. */
  inUse?(): Promise<boolean>
}

type Outcome = 'linked' | 'unchanged' | string

/** [home]'s conversations linked to [source]'s, System default's. Never rejects: a folder it could not do stays as it was,
 *  and is counted with why. */
export async function shareCodexHistory({ home, source }: { home: string; source: string }, deps: ShareDeps = {}): Promise<CodexShare> {
  const result: CodexShare = { linked: 0, moved: 0, same: 0, kept: 0, left: 0 }
  const why = new Map<string, number>()
  const leave = (reason: string): void => { result.left++; why.set(reason, (why.get(reason) ?? 0) + 1) }
  let locks: WriterLocks | undefined
  let asked: Promise<string | null> | undefined
  /** Why the account's conversations may not move now. Null: they may, and no Codex of that folder writes one until the call
   *  ends. Asked once a call. */
  const free = (): Promise<string | null> => asked ??= (async () => {
    if (!deps.inUse) return 'not known in use'
    if (await deps.inUse()) return 'in use'
    locks = await holdWriterLocks(home, undefined, deps) ?? undefined
    return locks ? null : 'written there'
  })()
  const move: Move = { home, source, result, deps, budget: MOVE_LIMITS.entries, held: leave }
  try {
    for (const name of CODEX_HISTORY_FOLDERS) {
      try { counted(await shareFolder(name, move, free), result, leave) } catch (error) { leave(errorKind(error)) }
    }
  } finally { await locks?.release() }
  if (result.linked || result.moved || result.same || result.kept || result.left) {
    const reasons = [...why].map(([reason, count]) => ` · ${reason}${count > 1 ? ` ×${count}` : ''}`).join('')
    console.log(`[accounts] codex history · linked ${result.linked} · moved ${result.moved} · same ${result.same} · kept ${result.kept}`
      + `${result.left ? ` · left ${result.left}` : ''}${reasons}`)
  }
  return result
}

/** Whether each of [home]'s conversation folders is a link already: then it is set up for good, and is a switch's to go to.
 *  A look at a folder that does not answer rejects (answered.ts). */
export async function isCodexShared(home: string): Promise<boolean> {
  for (const name of CODEX_HISTORY_FOLDERS) if (!(await answered(home, () => present(join(home, name))))?.isSymbolicLink()) return false
  return true
}

/** Those of [candidates] a switch may go to: an added Codex account whose conversations are not System default's yet is
 *  none, as the agent's would not be there (#5900). One whose folder does not answer is none either. */
export async function switchable<T extends { account: { engine: string; home: string | null } }>(candidates: readonly T[]): Promise<T[]> {
  const ready = await Promise.all(candidates.map(({ account: { engine, home } }) =>
    engine !== 'codex' || home === null ? true : isCodexShared(home).catch(() => false)))
  return candidates.filter((_, index) => ready[index])
}

function counted(outcome: Outcome, result: CodexShare, leave: (reason: string) => void): void {
  if (outcome === 'linked') result.linked++
  else if (outcome !== 'unchanged') leave(outcome)
}

interface Move {
  home: string
  source: string
  result: CodexShare
  deps: ShareDeps
  /** Entries still to look at. */
  budget: number
  /** An entry that could not move, by why: it waits for the next call. */
  held: (reason: string) => void
}

/** One of the two folders: System default's made if it has none, the account's moved into it, then linked. */
async function shareFolder(name: string, move: Move, free: () => Promise<string | null>): Promise<Outcome> {
  const { home, source } = move
  const [own, shared] = [join(home, name), join(source, name)]
  // The one folder Harness makes in System default's: Codex would make it at its first conversation.
  await answered(source, () => mkdir(shared, { recursive: true, mode: 0o700 }))
  const aside = asideOf(own)
  const there = await present(own)
  if (there?.isSymbolicLink()) {
    // A call cut short after the link was there: the emptied folder is all that is left of it.
    await rmdir(aside).catch(missingIsNothing)
    return await sameTarget(own, shared) ? 'unchanged' : 'its own link'
  }
  if (there && !there.isDirectory()) return 'not a folder'
  if (there) {
    const waits = await free()
    if (waits) return waits
    if (!await moveAll(own, shared, move, name)) return 'more next time'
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
  await rmdir(aside)
  return 'linked'
}

/** Each entry of [from] into [to], the same path below, the folders in [from] gone once nothing is left in them. False: one
 *  could not move, or it is past what one call looks at, so nothing is linked this time. */
async function moveAll(from: string, to: string, move: Move, path: string): Promise<boolean> {
  const names = (await readdir(from)).sort()
  let all = true
  for (let index = 0; index < names.length; index += AT_ONCE) {
    const done = await Promise.all(names.slice(index, index + AT_ONCE).map(async (name) => {
      if (move.budget-- <= 0) return false
      const [at, into] = [join(from, name), join(to, name)]
      // One entry held, as a file another process locks, stops none of the rest.
      try { return await moveEntry(at, into, move, `${path}/${name}`) } catch (error) {
        move.held(errorKind(error))
        return false
      }
    }))
    all &&= done.every(Boolean)
  }
  return all
}

/** [at], one entry of the account's at [path] from its folder, into [into] in System default's. */
async function moveEntry(at: string, into: string, move: Move, path: string): Promise<boolean> {
  const item = await lstat(at, { bigint: true })
  if (item.isDirectory()) {
    await mkdir(into, { recursive: true, mode: 0o700 })
    const below = await moveAll(at, into, move, path)
    // A folder goes by itself, never through a link, and only empty.
    if (below) await rmdir(at).catch(missingIsNothing)
    return below
  }
  if (!item.isFile() && !item.isSymbolicLink()) {
    move.held('not a file')
    return false
  }
  // What a copy across disks cut short left beside it: the part is never the file, and it is made again.
  await removePart(into)
  const other = twinOf(into)
  const [existing, twin] = [await present(into), other === null ? null : await present(other)]
  if (!existing && !twin) {
    await placeAs(at, into, item)
    move.result.moved++
    return true
  }
  // A link of the account's is no conversation Codex writes: one in the way of another is kept.
  const theirs = existing ? into : other!
  const order = item.isFile() && (existing ?? twin)!.isFile() ? await compareTexts(at, theirs) : 'differ'
  if (order === 'same' || order === 'shorter') {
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
      else await unpackInto(at, theirs)
    } finally { await locks.release() }
    move.result.moved++
  } else {
    const kept = await freeName(join(move.home, KEPT, path))
    await mkdir(dirname(kept), { recursive: true, mode: 0o700 })
    await onceFree(process.platform, () => rename(at, kept))
    move.result.kept++
  }
  return true
}

/** [at] as [into], in the place of what is there. On one disk a rename; across two a copy, flushed and renamed into place,
 *  and only then does [at] go. A link is made again as a link, never followed. */
async function placeAs(at: string, into: string, item: BigIntStats): Promise<void> {
  try { return await onceFree(process.platform, () => rename(at, into)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
  }
  if (item.isSymbolicLink()) {
    await symlink(await readlink(at), into)
  } else await copyFile(at, into, { size: Number(item.size) })
  await drop(at)
}

/** The compressed [at]'s text, as the plain [into], flushed and renamed into its place; then [at] goes. */
async function unpackInto(at: string, into: string): Promise<void> {
  const part = `${into}.harness-part`
  await drop(part)
  const [from, to] = [await openTranscript(at), await open(part, 'wx', 0o600)]
  try {
    await pipeline(from.createReadStream({ highWaterMark: PIECE_BYTES }), createZstdDecompress(), to.createWriteStream())
    await to.sync()
  } catch (error) {
    await drop(part).catch(() => {})
    throw error
  } finally { await Promise.all([from.close().catch(() => {}), to.close().catch(() => {})]) }
  await onceFree(process.platform, () => rename(part, into))
  await drop(at)
}

/** How [ours]' text stands to [theirs]': the same, the start of it (`shorter`), going on from it (`longer`), or neither. */
async function compareTexts(ours: string, theirs: string): Promise<'same' | 'shorter' | 'longer' | 'differ'> {
  const [a, b] = [textOf(ours), textOf(theirs)]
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

/** [path]'s text in pieces: a compressed rollout's as Codex reads it. Never through a link (transcriptOpen.ts). */
async function* textOf(path: string): AsyncGenerator<Buffer, undefined> {
  const file = await answered(path, () => openTranscript(path))
  try {
    const raw = file.createReadStream({ highWaterMark: PIECE_BYTES, autoClose: false })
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

function missingIsNothing(error: NodeJS.ErrnoException): void {
  if (error.code !== 'ENOENT') throw error
}

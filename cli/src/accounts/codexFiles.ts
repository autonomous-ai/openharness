/**
 * The rollouts of one Codex conversation, each in the same place in both accounts' folders (copy.ts): its own, those it
 * begins in, and its subagents', which Codex and the agent's cards look up there. One it begins in can be in another place
 * there, archived: Codex finds it by its id.
 *
 * A fork goes on in a rollout of its own, and so does a conversation whose earlier prompt was edited, under the id it had:
 * the name then ends in the rollout's own id. The first line says in which rollout they begin and how far into it
 * (`history_base`, 0.178.0). `forked_from_id` beside it doesn't: a fork of a fork can begin in the first of the three, and
 * a fork that holds its whole history begins in none.
 *
 * Nothing else of the folder can come with them, as its login is in there too. An id is never made into a path: a rollout is
 * found by its name in the two folders of them, links left out, and its first line has to say it is that conversation's.
 * None is written through a link below those two in the other account either: it could lead anywhere, and Codex would not
 * find the rollout there.
 */
import { readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'
import { launch } from '../engines/codex/launch.js'
import { sessionStore } from '../engines/codex/sessionStore.js'
import { firstRecordMeta } from '../engines/kit/sessionRecords.js'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { within } from '../lib/pathContainment.js'
import { answered, answeredAt, close, leadsTo } from './answered.js'
import { orNothing, whatIs, type SessionFile, type SessionFiles } from './copy.js'
import { linesFrom } from './files.js'

const { folder: SESSIONS, suffix: PLAIN, id: ID } = launch.resumeRepair!.sessions
const FOLDERS = [SESSIONS, sessionStore.sessions.archived!]
const PACKED = PLAIN + sessionStore.compression!.suffix
const FIRST = sessionStore.first!
const NAME = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([^_]+)(?:_([^_]+))?$/
/** Each prompt that was edited adds one, the newest too, so 32 were soon passed. A circle ends by itself: this only bounds the
 *  work. How long 1,000 take to copy goes by the disk's load: 14 to 18 s on a busy Mac and 45 to 101 s on a busier one, and
 *  0.65 to 2.9 s once they were there (2026-12-19). */
const PARENTS_MOST = 1_000
const SUBAGENTS_MOST = 256
/** Names looked at in an account's folder. The core's walk ends at 5,000, where a parent can be older than that. */
const NAMES_MOST = 100_000

/** `folder`: one of the two, and `path`: from there on. `thread`: the conversation it is of, whose first rollout has the same
 *  `id`. `packed`: compressed, as some versions of Codex keep one that is a week old. */
interface Rollout { folder: string; path: string; thread: string; id: string; packed: boolean }
/** What a rollout says: the one it begins in and how many bytes of that, the thread that started it as a subagent, and the
 *  threads it names as its own subagents. */
interface Said { base?: { id: string; upTo: number }; startedBy: string | null; started: Set<string> }

/** The files of [sessionId], from the account folder [home] into [into], which is there. Rejects for what is not that
 *  conversation's rollout, for one it begins in that is gone, where no folder can be there for one of these, with `OTHER_COPY` when the other account goes on in another
 *  rollout of it, or has one it begins in that can't be compared, and when a folder can't be read or doesn't answer. Nothing
 *  is written then. */
export async function codexFiles(home: string, into: string, transcriptPath: string, sessionId: string): Promise<SessionFiles> {
  const own = await rolloutAt(home, transcriptPath)
  if (own?.thread !== sessionId) throw failure('NOT_THE_SESSION')
  // One that is gone is not made again.
  await realOf(into)
  const ours = rolloutsOf(home), theirs = rolloutsOf(into)
  const inBoth = async (rollout: Rollout, there = rollout): Promise<SessionFile> => ({ from: await placeOf(home, rollout), to: await placeOf(into, there) })
  /** Looked at once each: the folders below the two that there are, by their path from the account's folder. */
  const folders = new Map<string, Promise<boolean>>()
  /** Whether [path] there, from the account's folder on, is a folder by no link, or can be made one. */
  const canBe = (path: string): Promise<boolean> => {
    if (FOLDERS.includes(path)) return Promise.resolve(true)
    const known = folders.get(path) ?? (async () => {
      if (!await canBe(dirname(path))) return false
      const [folder, ...rest] = path.split(sep)
      const there = await whatIs(join(await leadsTo(join(into, folder)), ...rest))
      return !there || there.isDirectory()
    })()
    folders.set(path, known)
    return known
  }
  const hasPlace = ({ folder, path }: Rollout): Promise<boolean> => canBe(dirname(join(folder, path)))
  const left = new Map<string, number>()
  const leave = (why: string, count = 1): void => { left.set(why, (left.get(why) ?? 0) + count) }
  const read = async (rollout: Rollout, upTo?: number): Promise<Said | undefined> => {
    // Its lines stay unread, but for the first.
    if (rollout.packed && upTo !== 0) leave('of a compressed one')
    return orNothing(said(await placeOf(home, rollout), rollout, upTo))
  }

  // Codex goes on in the rollout of a conversation that it last had there, whichever this one is.
  if (isElsewhere(own, await theirs.ofThread(sessionId))) throw failure('OTHER_COPY')
  if (!await hasPlace(own)) throw failure('NO_FOLDER_THERE')
  const transcript = await inBoth(own), others: SessionFile[] = []
  const begins = new Set([own.id]), named = new Set<string>()
  for (let rollout = own, upTo: number | undefined; ;) {
    // Codex finds no subagent of another conversation, whose fork this is.
    const its = await read(rollout, rollout.thread === sessionId ? upTo : 0)
    if (!its) throw failure('NOT_THE_SESSION')
    for (const id of its.started) named.add(id)
    if (!its.base || begins.has(its.base.id)) break
    if (begins.size > PARENTS_MOST) throw failure('TOO_MANY_PARENTS')
    const parent = await ours.byId(its.base.id)
    if (!parent) throw failure('PARENT_MISSING')
    // Either account can have archived its own. Compressed in one alone, the two can't be compared.
    const there = await theirs.byId(parent.id)
    if (there && there.packed !== parent.packed) throw failure('OTHER_COPY')
    if (!await hasPlace(there ?? parent)) throw failure('NO_FOLDER_THERE')
    upTo = its.base.upTo
    // It counts the bytes of the lines, not of a compressed file: there, another than ours is another copy.
    // An earlier one of this conversation comes after it: alone there, it is the one Codex would go on in.
    others.push({ ...await inBoth(parent, there), upTo: parent.packed ? Infinity : upTo, ...(parent.thread === sessionId && { after: true }) })
    begins.add(parent.id)
    rollout = parent
  }

  const threads = new Set([sessionId]), asked = new Set(threads), waiting: Rollout[] = []
  for (let looked = 0; ; looked++) {
    for (const id of named) {
      if (asked.has(id)) continue
      asked.add(id)
      const rollout = await ours.ofThread(id)
      if (rollout) waiting.push(rollout)
      else leave('missing')
    }
    named.clear()
    const rollout = waiting.sort(byAge).pop()
    if (!rollout) break
    if (looked === SUBAGENTS_MOST) {
      leave(`past ${SUBAGENTS_MOST}`, waiting.length + 1)
      break
    }
    const its = await read(rollout)
    if (!its?.startedBy || !threads.has(its.startedBy)) {
      leave('not its own')
      continue
    }
    threads.add(rollout.thread)
    for (const id of its.started) named.add(id)
    if (isElsewhere(rollout, await theirs.ofThread(rollout.thread))) leave('there already')
    else if (!await hasPlace(rollout)) leave('no folder there')
    else others.push({ ...await inBoth(rollout), kept: true })
  }
  if (left.size) console.log(`[accounts] codex session · subagents left out: ${[...left].map(([why, count]) => `${why} ${count}`).join(', ')}`)
  return { transcript, others, isTalk }
}

const failure = (code: string): Error => Object.assign(new Error(code), { code })
const realOf = (path: string): Promise<string> => answered(path, () => realpath(path))
const placeOf = async (account: string, { folder, path }: Rollout): Promise<string> => join(await leadsTo(join(account, folder)), path)
const isElsewhere = (rollout: Rollout, there?: Rollout): boolean => there !== undefined && (there.folder !== rollout.folder || there.path !== rollout.path)
/** A name begins with the time. */
const byAge = (a: Rollout, b: Rollout): number => basename(a.path) < basename(b.path) ? -1 : 1

/** The rollout of that name, at [path] in [folder]. */
function rolloutOf(folder: string, path: string): Rollout | undefined {
  const name = basename(path), packed = name.endsWith(PACKED)
  if (!packed && !name.endsWith(PLAIN)) return undefined
  const [, thread, id = thread] = NAME.exec(name.slice(0, -(packed ? PACKED : PLAIN).length)) ?? []
  return thread && ID.test(thread) && ID.test(id) ? { folder, path, thread, id, packed } : undefined
}

/** The rollout that [path] is in the account's folder [home]. */
async function rolloutAt(home: string, path: string): Promise<Rollout | undefined> {
  const at = await realOf(dirname(path))
  for (const folder of FOLDERS) {
    const root = await orNothing(realOf(join(home, folder)))
    if (root !== undefined && within(root, at)) return rolloutOf(folder, join(relative(root, at), basename(path)))
  }
  return undefined
}

/** The rollouts in an account's folder by their own id, and the newest of each thread. All that are asked for are looked for
 *  in one walk, which goes no further than it has to. */
function rolloutsOf(account: string): Record<'byId' | 'ofThread', (id: string) => Promise<Rollout | undefined>> {
  const ids = new Map<string, Rollout>(), threads = new Map<string, Rollout>()
  const walk = walked(account)
  const looked = async (found: Map<string, Rollout>, id: string): Promise<Rollout | undefined> => {
    while (!found.has(id)) {
      const next = await walk.next()
      if (next.done) break
      for (const rollout of next.value) {
        if (!ids.has(rollout.id)) ids.set(rollout.id, rollout)
        if (!threads.has(rollout.thread)) threads.set(rollout.thread, rollout)
      }
    }
    return found.get(id)
  }
  return { byId: (id) => looked(ids, id), ofThread: (id) => looked(threads, id) }
}

/** The rollouts of each folder that has some, both the newest first. */
async function* walked(account: string): AsyncGenerator<Rollout[], undefined> {
  let names = 0
  for (const folder of FOLDERS) {
    const root = await leadsTo(join(account, folder)), paths = ['']
    for (let path; (path = paths.pop()) !== undefined;) {
      const place = join(root, path)
      const inside = await orNothing(answeredAt(place, () => readdir(place, { withFileTypes: true }))) ?? []
      // The rest is as if it were not there.
      if ((names += inside.length) > NAMES_MOST) return undefined
      const files = new Set<string>()
      for (const entry of inside.sort((a, b) => a.name < b.name ? -1 : 1)) {
        if (entry.isDirectory()) paths.push(join(path, entry.name))
        else if (entry.isFile()) files.add(entry.name)
      }
      // Codex reads the plain one of two.
      yield [...files].filter((name) => !name.endsWith(PACKED) || !files.has(name.slice(0, PLAIN.length - PACKED.length)))
        .flatMap((name) => rolloutOf(folder, join(path, name)) ?? []).reverse()
    }
  }
  return undefined
}

/** What [rollout], at [place], says in its first [upTo] bytes. Nothing when it is gone, or its first line is not its thread's. */
async function said(place: string, { thread, packed }: Rollout, upTo = Infinity): Promise<Said | undefined> {
  let first: Omit<Said, 'started'> | undefined, at = 0
  const started = new Set<string>()
  for await (const line of packed ? [await packedFirst(place)] : linesFrom(place, 0)) {
    if (!first && !(first = firstOf(line, thread))) break
    const id = startedIn(line)
    if (id) started.add(id)
    if (line !== null && (at += Buffer.byteLength(line) + 1) >= upTo) break
  }
  return first && { ...first, started }
}

/** What a rollout's first line says. Nothing when it is not [thread]'s, or can't be read. */
function firstOf(line: string | null, thread: string): Omit<Said, 'started'> | undefined {
  try {
    const meta = line === null ? null : firstRecordMeta(line, FIRST)
    if (line === null || meta?.id !== thread) return undefined
    const base = (JSON.parse(line) as { payload: { history_base?: { thread_id: string; end_byte_offset: unknown } } }).payload.history_base
    return { startedBy: meta.parentThreadId, ...(base && { base: { id: base.thread_id, upTo: Number(base.end_byte_offset) } }) }
  } catch { return undefined }
}

/** A line that can name a subagent: the event of its start, or the answer to the call that started it, JSON in a string. */
const NAMES_ONE = /"SubAgentActivity"|\\"(?:agent|thread)_id\\"/

/** The thread [line] says was started, as engines/codex/normalizer.ts reads it for the agent's card. Another tool's answer can
 *  look the same: what is found by it says itself who started it. */
function startedIn(line: string | null): string | undefined {
  if (line === null || !NAMES_ONE.test(line)) return undefined
  try {
    const { payload } = JSON.parse(line) as { payload: { item?: { agent_thread_id?: string }; output: string } }
    if (payload.item) return payload.item.agent_thread_id
    const answer = JSON.parse(payload.output) as { agent_id?: string; thread_id?: string }
    return answer.agent_id ?? answer.thread_id
  } catch { return undefined }
}

/** The first line of a compressed rollout, or nothing when it can't be read. The rest is not read here. */
async function packedFirst(place: string): Promise<string | null> {
  const file = await answeredAt(place, () => openTranscript(place), (late) => { void close(place, late) })
  // More than the first block, which is of 128 KiB at most.
  const bytes = Buffer.allocUnsafe(2 * FIRST.maxBytes)
  let length: number
  try { length = (await answeredAt(place, () => file.read(bytes, 0, bytes.length, 0))).bytesRead } finally { await close(place, file) }
  let text = ''
  try {
    for await (const part of Readable.from([bytes.subarray(0, length)]).pipe(createZstdDecompress()).setEncoding('utf8')) {
      text += part
      const end = text.indexOf('\n')
      if (end >= 0) return text.slice(0, end)
      if (text.length > FIRST.maxBytes) break
    }
  } catch { /* It is cut before its first line ends, or no such file at all. */ }
  return null
}

/** What the person and the agent said and did. After the last of it Codex adds only its own events and counts. A line that can't
 *  be read can be half a turn. */
function isTalk(line: string): boolean {
  if (!line.trim()) return false
  try {
    const type = (JSON.parse(line) as { type?: unknown } | null)?.type
    return type === 'response_item' || type === 'compacted'
  } catch { return true }
}

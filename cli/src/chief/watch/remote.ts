/**
 * Chief watched from another computer of the person's (devices/harness-pro/docs/chief.md, "Watching it"). The command
 * asks the devices process of the computer Chief runs on, in the request their notices take, `notice_post` with
 * `{"chief":{"watch":…}}`, over the paired relay the `harness` verbs take: sealed, and answered only to another computer
 * of the account that is pinned there. Its page is this computer's own.
 */
import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { errorKind } from '../../lib/log.js'
import type { Log } from '../types.js'
import { askIn, type Answer, type LiveWords, type News, type Now, type Watched } from './protocol.js'
import { dropSteps, keepSteps, readRunning, stepsFiles, stepsFolder } from './store.js'
import { openWatcher, type Watcher } from './watcher.js'

const pack = promisify(gzip), unpack = promisify(gunzip)
/** What an answer may open to: a step whole is under 1 MB, five hundred short ones 300 KB. */
const OPEN_BYTES = 64 * 1024 * 1024
/** How long a question for what is new is held until there is some. */
export const HOLD_MS = 8_000
/** With no question for this long nobody watches from there, and the files are let go. */
export const IDLE_MS = 60_000
/** How many tellings the words of a thought are kept for a computer that has not asked yet. */
const WORDS_KEPT = 40
const ASK_MS = 15_000
const FIND_MS = 6_000
/** Another try at a computer that does not answer: this long after the first, doubling. */
const AGAIN_MS = 1_000
const AGAIN_MAX_MS = 15_000

/** Whether Chief runs there, and when it last wrote a step, or kept a look where no steps were kept: of two at work the one that
 *  thinks writes. */
export interface Where { runs: boolean; wrote: number }

export async function whereOf(folder: string | null): Promise<Where> {
  if (!folder || !readRunning(folder)) return { runs: false, wrote: 0 }
  const last = (await stepsFiles(stepsFolder(folder))).at(-1)
  return { runs: true, wrote: await stat(last ? join(stepsFolder(folder), last) : join(folder, 'looks.json')).then((is) => is.mtimeMs, () => 0) }
}

type Payload = Record<string, unknown>
const packed = async (value: unknown): Promise<Payload> => ({ ok: true, gz: (await pack(JSON.stringify(value))).toString('base64') })

interface Desk { folder: string; watcher: Watcher; name: string; count: number; changed: Map<string, number>; events: Map<string, number>; words: Map<string, { count: number; words: LiveWords }>; now?: Now; waiting: Set<() => void> }

/** The devices process's part, on the computer Chief runs on. `heard`: the `watch` of a computer it accepted. */
export interface WatchDesk { heard(watch: unknown): Promise<Payload>; close(): void }

export function createWatchDesk(folderNow: () => string | null, log: Log): WatchDesk {
  let open: Desk | null = null
  let idle: NodeJS.Timeout | undefined

  const close = (): void => {
    clearTimeout(idle)
    open?.watcher.close()
    for (const done of open?.waiting ?? []) done()
    open = null
  }
  const desk = (folder: string): Desk => {
    if (open && open.folder !== folder) close()
    if (!open) {
      const it: Desk = { folder, watcher: openWatcher(folder, log), name: randomBytes(4).toString('hex'), count: 1, changed: new Map(), events: new Map(), words: new Map(), waiting: new Set() }
      it.watcher.follow((news) => {
        it.now = news.now ?? it.now
        it.count += 1
        for (const step of news.steps ?? []) it.changed.set(step.id, it.count)
        for (const event of news.events ?? []) it.events.set(event.id, it.count)
        // Only the newest of each, and only while it is thought.
        for (const words of news.words ?? []) it.words.set(`${words.step} ${words.run}`, { count: it.count, words })
        for (const [key, one] of it.words) if (it.count - one.count > WORDS_KEPT) it.words.delete(key)
        for (const done of it.waiting) done()
      })
      open = it
    }
    clearTimeout(idle)
    idle = setTimeout(close, IDLE_MS)
    idle.unref()
    return open
  }

  return {
    close,
    async heard(watch) {
      const { ask, find, off, since, desk: known } = (typeof watch === 'object' && watch !== null ? watch : {}) as Payload
      const folder = folderNow()
      if (off === true) {
        close()
        if (folder) dropSteps(folder)
        return { ok: true }
      }
      if (find === true) {
        const where = await whereOf(folder)
        // Whoever looks for the Chief that thinks watches it from now on, and another computer of theirs may be the next that thinks.
        if (folder) keepSteps(folder)
        return { ok: true, ...where }
      }
      if (!folder) return { ok: false, error: 'NO_CHIEF' }
      if (ask !== undefined) {
        const asked = askIn(ask)
        if (!asked) return { ok: false, error: 'BAD_REQUEST' }
        const { watcher } = desk(folder)
        await watcher.ready
        return packed(await watcher.ask(asked))
      }
      if (!Number.isSafeInteger(since)) return { ok: false, error: 'BAD_REQUEST' }
      const it = desk(folder)
      await it.watcher.ready
      // Another desk, or this one closed in between: what it counted says nothing here.
      const again = known !== it.name
      if (!again && it.count <= (since as number)) {
        await new Promise<void>((resolve) => {
          const done = (): void => { clearTimeout(timer); it.waiting.delete(done); resolve() }
          const timer = setTimeout(done, HOLD_MS)
          it.waiting.add(done)
        })
      }
      const ids = again ? [] : [...it.changed].filter(([, at]) => at > (since as number)).map(([id]) => id)
      const count = it.count, after = since as number
      const events = again ? [] : [...it.events].filter(([, at]) => at > after).flatMap(([id]) => it.watcher.event(id) ?? [])
      const words = again ? [] : [...it.words.values()].filter((one) => one.count > after).map((one) => one.words)
      const news: News = { now: it.now, ...(again ? { again: true as const } : {}), ...(ids.length ? { steps: it.watcher.briefs(ids) } : {}), ...(events.length ? { events } : {}), ...(words.length ? { words } : {}) }
      return packed({ desk: it.name, since: count, news })
    },
  }
}

export interface Elsewhere {
  /** One request to that computer. Rejects when it cannot be reached. */
  ask(payload: Payload, timeoutMs: number): Promise<Payload>
  name: string
  close(): void
}

async function opened<T>(answer: Payload): Promise<T> {
  if (typeof answer.gz !== 'string') throw Object.assign(new Error('no answer'), { code: typeof answer.error === 'string' ? answer.error : 'NO_ANSWER' })
  return JSON.parse((await unpack(Buffer.from(answer.gz, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8')) as T
}
const watching = (watch: Payload): Payload => ({ chief: { watch } })

/** Chief on another computer, as `openWatcher` is here. */
export function watchElsewhere(there: Elsewhere, log: Log = () => {}): Watched {
  const followers = new Set<(news: News) => void>()
  const over = new AbortController()
  let last: Now | undefined
  let running = false
  const tell = (news: News): void => { for (const one of followers) one(news) }

  const follow = async (): Promise<void> => {
    let desk = '', since = 0, wait = AGAIN_MS, isAway = false
    while (!over.signal.aborted && followers.size) {
      try {
        const answer = await opened<{ desk: string; since: number; news: News }>(await there.ask(watching({ since, desk }), HOLD_MS + ASK_MS))
        const isFirst = desk === ''
        ;({ desk, since } = answer)
        wait = AGAIN_MS
        if (answer.news.now) last = { ...answer.news.now, on: there.name }
        const { again, ...news } = answer.news
        tell({ ...news, ...(last ? { now: last } : {}), ...((again && !isFirst) || isAway ? { again: true } : {}) })
        isAway = false
      } catch (error) {
        if (over.signal.aborted) return
        if (!isAway) log(`${there.name} does not answer: ${errorKind(error)}`)
        isAway = true
        last = { computers: [], agents: [], waiting: [], ...last, doing: [], chief: 'away', on: there.name }
        tell({ now: last })
        await new Promise<void>((done) => { const timer = setTimeout(done, wait); over.signal.addEventListener('abort', () => { clearTimeout(timer); done() }, { once: true }) })
        wait = Math.min(wait * 2, AGAIN_MAX_MS)
      }
    }
    running = false
  }

  return {
    async ask(ask) {
      try { return await opened<Answer>(await there.ask(watching({ ask }), ASK_MS)) } catch { return { error: `${there.name} does not answer.` } }
    },
    follow(told) {
      followers.add(told)
      if (last) told({ now: last })
      if (!running) { running = true; void follow() }
      return () => { followers.delete(told) }
    },
    close() { over.abort(); followers.clear(); there.close() },
  }
}

/** The person's other computers that are on and linked with this one, and a line to one. */
export interface Found { computers(): Promise<Array<{ id: string; name: string }>>; open(id: string): Promise<Omit<Elsewhere, 'name'>> }

/** No computer of theirs keeps Chief's steps any more. The names of those that did not say so. */
export async function dropElsewhere(found: Found): Promise<string[]> {
  const missed = await Promise.all((await found.computers()).map(async ({ id, name }) => {
    const line = await found.open(id).catch(() => null)
    try { return (await line?.ask(watching({ off: true }), FIND_MS))?.ok === true ? [] : [name] } catch { return [name] } finally { line?.close() }
  }))
  return missed.flat()
}

/** The computer whose Chief wrote last, among [found] and the one here; null for this one. */
export async function findChief(here: Where, found: Found, log: Log = () => {}): Promise<Elsewhere | null> {
  const computers = await found.computers().catch((error: unknown) => { log(`Your other computers could not be asked: ${errorKind(error)}`); return [] })
  const asked = await Promise.all(computers.map(async ({ id, name }) => {
    let late: NodeJS.Timeout | undefined
    const opening = (async () => {
      const line = await found.open(id)
      try {
        const { runs, wrote } = await line.ask(watching({ find: true }), FIND_MS)
        // One from before this, or with no Chief, answers something else.
        if (runs === true) return { name, wrote: typeof wrote === 'number' ? wrote : 0, ...line }
      } catch (error) { line.close(); throw error }
      line.close()
      return null
    })().catch((error: unknown) => { log(`${name} does not answer: ${errorKind(error)}`); return null })
    try {
      return await Promise.race([opening, new Promise<null>((done) => { late = setTimeout(() => { log(`${name} does not answer: timeout`); done(null); void opening.then((line) => line?.close()) }, FIND_MS) })])
    } finally { clearTimeout(late) }
  }))
  const running = asked.flatMap((one) => one ?? []).sort((a, b) => b.wrote - a.wrote)
  const [first, ...others] = running
  for (const one of others) one.close()
  if (!first) return null
  if (here.runs && here.wrote >= first.wrote) { first.close(); return null }
  return { name: first.name, ask: first.ask, close: first.close }
}

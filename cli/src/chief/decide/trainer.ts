/**
 * Has a model of the person's own learn from what they decide, and learn on (devices/harness-pro/training). It is sent every call of theirs that is known: as
 * soon as there are enough, again each time there are half as many more, and every night that some are new. What it learned goes stale: of one
 * person's calls it had 90 in 100 right in the first week after, and 83 after two (2026-12-30).
 *
 * Nobody has to do anything for it, and nothing waits for it: Chief's pick is made with what they chose before until theirs is right more often, which its
 * nights say (`own.ts` asks it as each decision opens). Where it stands is told by its server alone, so there is nothing here that could differ from that:
 * a server that knows nothing of them is sent all of it again, as where theirs went away and they are on another. By that Chief also knows whether it was
 * learned before they had everything forgotten: then it is forgotten there as well, first of all, and asked for until it is.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { setImmediate as others } from 'node:timers/promises'
import { createGzip } from 'node:zlib'
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Book } from '../shared/book.js'
import { parsed } from '../shared/book.js'
import type { DecideAccess, Decision, Log, Trace } from '../types.js'
import type { Decisions } from '../brain/decisions.js'
import type { Past } from './past.js'
import { known } from './recall.js'

/** With fewer it learns nothing that holds (training/nightly.py). While Chief still looks back it waits for more: of one person's 1,007 it had 789 right
 *  having learned from 150, which is what their past calls beside the question give, 793 from 300, 805 from 600 and 807 from all 2,439. */
const LEAST = 100, FIRST = 300
/** With so many times what it had it learns again by day, however many that is: nothing they decided waits for a night while Chief reads on. */
const MORE = 1.5
/** So many new ones are worth a night. */
const NEW = 20
/** Their night begins then, and what comes after counts for the next one. */
const NIGHT = 3
const HOUR_MS = 60 * 60_000
/** As far apart as a server's clock and this one may be. */
const CLOCKS_MS = 10 * 60_000
/** While it learns, which takes 10 to 30 minutes, and after it could not be asked: then twice as long each time, up to [LATEST_MS]. Where too
 *  many send theirs at once, that or up to half of it less, each time. */
const AGAIN_MS = 10 * 60_000, LATEST_MS = 2 * HOUR_MS
const ASK_MS = 60_000
/** Under what its server takes, as text and packed: 64 MB there, and 8 MB on the way. It is against a Chief that is broken, and no choice of what counts: one
 *  person's 2,592 decisions are 4.3 MB, and 0.8 packed (2026-12-30). In letters of three bytes they pack to half, which would be refused every night. */
const MOST_BYTES = 63_000_000, MOST_PACKED = 7_900_000
/** So many lines of them at once, which take 4 ms, the mask with them. */
const STEP = 50
/** What it learns from, and nothing else of a decision leaves for it (training/dataset.py). */
const SENT = ['id', 'w', 't', 'kind', 'question', 'options', 'facts', 'spoken', 'proposed', 'pick', 'beside', 'recalled', 'imported', 'read', 'call', 'words', 'reason', 'how', 'called', 'afterView'] as const

/** Where it stands (training/serve.py): [calls] is what it last learned from, [knew] how many Chief had when it sent them, [newest] when the last of these was made and [at] when it learned, and of [of] calls that it
 *  had not seen it had [right], and past calls beside the question [recalled]. [failed]: at [at] nothing was learned, and what it says of calls is of the time before.
 *  [since]: when what it learns from now came there. */
interface State { ready: boolean; learning: boolean; since?: string; failed?: boolean; at?: string; calls?: number; knew?: number; newest?: string | null; right?: number; of?: number; recalled?: number }

/** The last time that a night of theirs began, which is [its] after [NIGHT]. */
function lastNight(now: number, its: number): number {
  const at = new Date(now - its)
  at.setHours(NIGHT, 0, 0, 0)
  if (at.getTime() > now - its) at.setDate(at.getDate() - 1)
  return at.getTime() + its
}
/** How long after [NIGHT] the Chief of [folder] has it: at another moment of that hour than others, as a server learns from one person after the other. */
export const momentOf = (folder: string): number => createHash('sha256').update(basename(folder)).digest().readUInt32BE() / 2 ** 32 * HOUR_MS
const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)

/** Whether it is to learn from [calls] now. [isAll]: Chief no longer looks back, since [ended]. [sent]: when it was last sent any, where that is known: it says when
 *  it had learned, 10 to 30 minutes later. */
export function isDue(calls: readonly Decision[], state: State, { isAll, ended, sent }: { isAll: boolean; ended?: string; sent?: string }, now: number, its = 0): boolean {
  // Held against how many Chief knew then: its server sets some aside, as an answer that was given again, and by its own count half as many more could be there
  // every hour.
  const { at, calls: learned = 0, knew: before = learned, newest } = state
  // Chief may have read older ones since.
  const fresh = Math.max(calls.length - before, calls.filter(({ called }) => time(called) > time(newest)).length)
  if (calls.length < (isAll ? LEAST : FIRST) || now - time(at) < HOUR_MS) return false
  // What an older way of reading had found was read anew, and there may be fewer now: so once more after that, whatever their number.
  if (time(sent ?? at) < time(ended)) return true
  if (fresh < NEW) return false
  // A night that failed for want of room fails an hour later as well: all their calls went to it twelve times in a day.
  return (calls.length >= MORE * before && !state.failed) || time(at) < lastNight(now, its)
}

/** Whether all that is there is from after [forgot], when they had everything forgotten: by the calls' own times, or for what is learned now by when it came. Where
 *  the clocks leave that open it goes as well, as what they decided since then is only sent again. */
const isSince = ({ newest, learning, since }: State, forgot: string): boolean =>
  (!newest || time(newest) > time(forgot)) && (learning ? time(since) >= time(forgot) + CLOCKS_MS : !!newest)

/** What it is sent, packed: [about] them, and every line of [calls] in the file, as a question reworded once they had answered is not what they were asked. The
 *  newest, where all are too much. Of 10,000 calls it held up this process for half a second, and the same one talks with them (2026-12-30): so it is made in
 *  steps of [STEP], and packed beside it. */
export async function packed(file: string, calls: readonly Decision[], about: { zone: string; knew: number }): Promise<Buffer> {
  const by = new Map<unknown, string[]>()
  for (let from = 0, n = 0; from < file.length; n++) {
    if (n % STEP === STEP - 1) await others()
    const end = file.indexOf('\n', from), line = parsed(file.slice(from, end < 0 ? file.length : end))
    from = end < 0 ? file.length : end + 1
    if (!line) continue
    // As it stands in the file, where a Chief of before may have kept it with an older mask.
    const text = JSON.stringify(Object.fromEntries(SENT.flatMap((field) => (line[field] === undefined ? [] : [[field, line[field]]]))), (name, value: unknown) => (typeof value === 'string' && name !== 'id' ? redact(value) : value))
    const its = by.get(line.id)
    if (its) its.push(text)
    else by.set(line.id, [text])
  }
  // The newest first.
  const all: string[][] = []
  let bytes = 0
  for (let n = calls.length - 1; n >= 0; n--) {
    const lines = by.get(calls[n]!.id)
    if (!lines) continue
    if ((bytes += lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)) > MOST_BYTES) break
    all.push(lines)
  }
  for (;;) {
    const body = await pack(about, all)
    if (body.length <= MOST_PACKED) return body
    all.length = Math.floor(all.length * MOST_PACKED / body.length)
  }
}
async function pack(about: object, newestFirst: readonly string[][]): Promise<Buffer> {
  async function* pieces(): AsyncGenerator<string> {
    yield `${JSON.stringify(about).slice(0, -1)},"calls":[`
    for (let left = newestFirst.length; left > 0; left -= STEP) {
      yield `${newestFirst.slice(Math.max(0, left - STEP), left).reverse().flat().join()}${left > STEP ? ',' : ''}`
      await others()
    }
    yield ']}'
  }
  let body = Buffer.alloc(0)
  await pipeline(pieces, createGzip(), async (from) => { body = await buffer(from) })
  return body
}

export interface Trainer {
  /** A call of theirs is new, or Chief has looked back. */
  look(): void
  close(): Promise<void>
}

export function openTrainer({ book, decisions, past, decide, log, trace, now = Date.now, againMs = AGAIN_MS }: {
  book: Pick<Book, 'folder' | 'forgot'>
  decisions: Pick<Decisions, 'all' | 'past' | 'follow'>
  past: Pick<Past, 'isOver' | 'ended'>
  decide: DecideAccess
  log: Log
  trace: Trace
  now?: () => number
  againMs?: number
}): Trainer {
  const stop = new AbortController(), its = momentOf(book.folder)
  /** Where it stood when it was last asked. */
  let is: State | undefined, sent = 0, sentAt: string | undefined, waits = againMs, said: string | undefined, working: Promise<void> | undefined, isForgotten = false, isAsked = false
  let again: NodeJS.Timeout | undefined, night: NodeJS.Timeout | undefined
  const isNow = (mine: Decision[], state: State): boolean => isDue(mine, state, { isAll: past.isOver(), ended: past.ended(), sent: sentAt }, now(), its)
  const calls = (): Decision[] => known({ t: new Date(now()).toISOString() }, [...decisions.past(), ...decisions.all()])

  const ask = async (what: 'state' | 'calls' | 'forget', body?: object): Promise<State> => {
    const state = await decide(what, body, AbortSignal.any([stop.signal, AbortSignal.timeout(ASK_MS)])) as State | null
    if (typeof state?.learning !== 'boolean') throw new TypeError('no state')
    // An older server says not how many Chief knew. It has some set aside, so by its own count alone it would learn every hour (2026-12-30).
    return { ...state, knew: state.knew ?? (state.calls && Math.max(state.calls, sent)) }
  }

  const turn = async (): Promise<void> => {
    const before = is
    is = await ask('state')
    if (stop.signal.aborted) return
    if (book.forgot && !isForgotten && !isSince(is, book.forgot.w)) {
      // Also where nothing is known of them: another server may still have them, and is told as soon as it is back.
      is = await ask('forget')
      isForgotten = true
      log('[chief] their own model: forgotten, as the person said')
      if (stop.signal.aborted) return
    }
    if (before?.learning && !is.learning) learned(is)
    // Sent before this start of Chief, or by another of theirs.
    if (is.learning) sentAt ??= is.since
    const mine = calls()
    if (!is.learning && isNow(mine, is)) {
      // From here on, as what is new while it is on its way is not in it.
      const at = new Date(now()).toISOString()
      is = await ask('calls', await packed(await readFile(join(book.folder, 'decisions.jsonl'), 'utf8'), mine, { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, knew: mine.length }))
      if (stop.signal.aborted) return
      sent = mine.length
      sentAt = at
      log(`[chief] their own model: it learns from ${mine.length} calls`)
    }
    said = undefined
    waits = againMs
    if (is.learning) later(againMs)
  }
  const learned = (state: State): void => {
    const { ready, calls: from = 0, right = 0, of = 0, recalled = 0 } = state
    if (state.failed) {
      log('[chief] their own model: a night failed, and is tried again the next one')
      return void trace({ kind: 'think', title: 'Your own model could not learn from your calls this time. It tries again tonight' })
    }
    log(`[chief] their own model: it learned from ${from} calls, right ${right} of ${of}, recalling ${recalled}, ${ready ? 'in use' : 'not used'}`)
    trace({ kind: 'think', title: ready ? `Your own model learned from ${from} of your calls: ${right} right of ${of} it had not seen, ${recalled} without it` : `Your own model learned from ${from} of your calls, and is not better than your past calls yet` })
  }
  const later = (ms: number): void => { clearTimeout(again); again = setTimeout(begin, ms) }

  /** One at a time: what is new meanwhile is looked at right after it. Somebody new would else wait for their next decision, or for the night. */
  function begin(): void {
    if (stop.signal.aborted || working) return
    working = turn().catch((error: unknown) => {
      if (stop.signal.aborted) return
      const kind = errorKind(error)
      if (kind !== said) log(`[chief] their own model: it could not be asked (${kind})`)
      said = kind
      // Too many send theirs at this moment, which is over in seconds. Each comes back at a moment of its own, or they would all meet again.
      if ((error as { code?: unknown }).code === 'HTTP_429') return later(againMs * (1 + Math.random()) / 2)
      later(waits)
      waits = Math.min(2 * waits, LATEST_MS)
    }).finally(() => {
      working = undefined
      if (isAsked) look()
    })
  }
  /** Asks its server by day only where something may come of it. */
  const look = (): void => {
    isAsked = working !== undefined
    if (!isAsked && !said && is && !is.learning && isNow(calls(), is)) begin()
  }
  const nightly = (): void => { night = setTimeout(() => { begin(); nightly() }, lastNight(now(), its) + 24 * HOUR_MS - now()) }
  const unfollow = decisions.follow(look)
  begin()
  nightly()

  return {
    look,
    async close() {
      stop.abort()
      unfollow()
      clearTimeout(again)
      clearTimeout(night)
      await working
    },
  }
}

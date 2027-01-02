/**
 * Chief's end of the devices' listener (devices/harness-pro/docs/chief.md, "At the devices' listener"): the stream
 * `chief`, on which the devices say what the person said to their Pro and touched on it, and what Chief sends them, its
 * decisions, a clip, nothing to say, Live's order, and words for an agent. Chief's process alone uses it, and nothing here
 * throws: with no devices there is no Pro, a clip is not taken, and words are not sent.
 */
import { MODES, type ChiefClip, type ChiefLine, type ChiefRow, type Devices, type Mode, type Over, type PastAnswer, type Reader } from '../chief/types.js'
import { stoppedOf } from '../cable/chiefStop.js'
import { askDevices, streamDevices, tellDevices } from './listenerClient.js'

/** A stream that ends or does not open is opened again 1 s later, the wait doubling to 30 s while it does not open, as the
 *  watch's is (devices/client.ts). */
const RETRY_MS = 1_000
const RETRY_MAX_MS = 30_000
/** The longest line is what the person said: ten minutes of speech is about 10,000 letters. */
const LINE_MAX = 256 * 1024
/** Past the devices' own bound on a delivery (services/devicesListener.ts CHIEF_SEND_MS), so its answer is the one heard. */
export const SEND_WAIT_MS = 50_000
const isOver = (value: unknown): value is Over => value === 'changed' || value === 'closed' || value === 'answered'
/** Past the devices' own bound (services/devicesListener.ts CHIEF_SAY_MS) for what may begin a talk, which is answered once it sounds. */
export const SAY_WAIT_MS = 15_000
/** The person is waiting for their words to go, and nothing is waited for there. */
export const TAKE_WAIT_MS = 1_000
/** Past the devices' own bound on a page of old answers (services/devicesListener.ts CHIEF_PAST_MS), and what one may come to. */
export const PAST_WAIT_MS = 85_000
export const PAST_BYTES = 8 * 1024 * 1024
/** The agents a Pro holds (services/devicesListener.ts CHIEF_KEYS_MAX): the devices refuse a longer list. */
export const KEYS_MAX = 100
/** The choice that goes beside an answer (cable/chiefQuestion.ts OPTION_MAX). */
export const CHOICE_MAX = 1_000
/** The decisions a Pro holds (services/devicesListener.ts CHIEF_ROWS_MAX): the same. */
export const ROWS_MAX = 49
/** And the options they take with each, and so much of one (CHIEF_OPTIONS_MAX, CHIEF_OPTION_MAX). */
export const OPTIONS_MAX = 8
export const OPTION_MAX = 100

/** The devices as the brain uses them (chief/types.ts), and what Chief's process has of them beside. The first ROWS_MAX rows of
 *  the list, with as much of their options as the devices take, how far Chief has thought and Live's order are said again each
 *  time the stream opens. */
export interface ChiefClient extends Devices {
  /** Hands on each line of the stream until `close`, and opens it again when it ends. While it is not open there is no Pro:
   *  its end is told as the clips on their way, not played, and `{"pro":false}`. */
  openChief(onLine: (line: ChiefLine) => void): { close(): void }
  past: NonNullable<Reader['past']>
  /** Words of this computer's agents were written, for the person's other computers: told once for a burst. */
  wroteWords(): void
  readsApps(): void
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
/** From one word of new words to the next. */
const WORDS_MS = 250
/** The words a line says are doubted, where it says any. */
const doubted = ({ unsure }: Record<string, unknown>): { unsure?: string[] } => Array.isArray(unsure) && unsure.every((word) => typeof word === 'string') ? { unsure } : {}
/** How loud they were said, where it says so. */
const loudness = ({ loud }: Record<string, unknown>): { loud?: number } => typeof loud === 'number' ? { loud } : {}

/** Only what is exactly one of the devices' lines is one. */
function lineOf(text: string): ChiefLine | null {
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!object(value)) return null
  const { pro, quiet, seen, voices, opened, locked, speaking, perhaps, aside, heard, sure, speaks, touch, decision, mode, to, screen, note, outside, recorded, nothing, over, sent, said, thinks, from, plugged, shared, words, tookBack, taken, talks, out, back } = value
  if (typeof pro === 'boolean' && typeof quiet === 'boolean') {
    const { device } = value
    return { pro, quiet, ...(pro && typeof device === 'string' && /^[0-9a-f]{16}$/.test(device) && { device }) }
  }
  if (value.localPro === true) return { localPro: true }
  if (typeof speaking === 'boolean') return { speaking }
  if (object(perhaps) && typeof perhaps.id === 'string' && typeof perhaps.text === 'string') return { perhaps: { id: perhaps.id, text: perhaps.text, ...(typeof perhaps.silentMs === 'number' && { silentMs: perhaps.silentMs }), ...(perhaps.late === true && { late: true }), ...doubted(perhaps), ...loudness(perhaps) } }
  if (object(aside) && typeof aside.id === 'string' && typeof aside.n === 'number' && typeof aside.text === 'string') return { aside: { id: aside.id, n: aside.n, text: aside.text, ...(aside.isBefore === true && { isBefore: true }) } }
  if (object(heard) && typeof heard.id === 'string' && typeof heard.text === 'string') return { heard: { id: heard.id, text: heard.text, ...(typeof heard.ms === 'number' && { ms: heard.ms }), ...doubted(heard), ...loudness(heard), ...(typeof heard.to === 'string' && { to: heard.to }), ...(heard.isLeft === true && { isLeft: true as const }), ...(heard.mayChange === true && { mayChange: true as const }), ...(heard.text === '' && heard.tooMany === true && { tooMany: true as const }) } }
  if (object(sure) && typeof sure.id === 'string') return { sure: { id: sure.id } }
  if (object(speaks) && typeof speaks.id === 'number' && typeof speaks.voice === 'number' && typeof speaks.began === 'number') return { speaks: { id: speaks.id, voice: speaks.voice, began: speaks.began } }
  if (seen === true) return { seen }
  if (typeof voices === 'boolean') return { voices }
  if (typeof opened === 'string') return { opened }
  if (typeof locked === 'boolean') return { locked }
  if ((touch === 'talk' || touch === 'next') && typeof to === 'string') return { touch, to }
  if (touch === 'talk' || touch === 'stop' || touch === 'shut') return { touch }
  if (touch === 'next' && typeof decision === 'string') return { touch, decision }
  if (MODES.includes(mode as Mode)) return { mode: mode as Mode }
  if (nothing === true) return { nothing }
  if (recorded === true) return { recorded }
  if (screen === 'light' || screen === 'live' || screen === 'decisions') return { screen }
  if (object(outside) && [outside.agent, outside.name, outside.at, outside.text].every((one) => typeof one === 'string')) return { outside: { agent: outside.agent as string, name: outside.name as string, at: outside.at as string, text: outside.text as string, ...(outside.failed === true && { failed: true }) } }
  if (object(note) && typeof note.to === 'string' && typeof note.text === 'string') return { note: { to: note.to, text: note.text } }
  if (over === 'silence' || over === 'tap' || over === 'end' || over === 'lost' || over === 'elsewhere') return { over }
  if (object(sent) && typeof sent.id === 'string' && typeof sent.agentId === 'string' && typeof sent.ok === 'boolean') {
    return { sent: { id: sent.id, agentId: sent.agentId, ok: sent.ok, ...(typeof sent.reason === 'string' && { reason: sent.reason }) } }
  }
  if (object(said) && typeof said.id === 'number' && typeof said.ok === 'boolean') return { said: { id: said.id, ok: said.ok } }
  if (typeof thinks === 'boolean') return { thinks, ...(typeof from === 'string' && { from }) }
  if (typeof plugged === 'boolean') return { plugged }
  if (shared === true) return { shared }
  if (typeof words === 'string') {
    const { agents } = value
    return {
      words, ...(Array.isArray(tookBack) && { tookBack: tookBack.filter((n): n is number => typeof n === 'number') }),
      ...(Array.isArray(agents) && agents.every((id) => typeof id === 'string') && { agents }),
    }
  }
  if (typeof taken === 'string') return { taken }
  if (typeof talks === 'boolean') return { talks }
  if (typeof out === 'string') return { out }
  if (typeof back === 'string') return { back }
  return null
}

/** Why words were not sent, when it was not the devices that said so. */
function unsent(answer: number | null, why: string | undefined): string {
  if (answer === 429) return 'Too many messages at once. Try again in a moment.'
  // It was on its way: said twice is worse than looked at once.
  if (why?.startsWith('timeout')) return 'No answer came. It may have arrived: look before sending it again.'
  return 'Harness could not send it from this computer.'
}

export function createChiefClient(dataDir: string, deps: {
  tell?: typeof tellDevices
  ask?: typeof askDevices
  stream?: typeof streamDevices
} = {}): ChiefClient {
  const tell = deps.tell ?? tellDevices
  const ask = deps.ask ?? askDevices
  const stream = deps.stream ?? streamDevices
  /** What the devices show until they are told otherwise: said when it changes, one at a time so an older one never lands
   *  last, and again to devices that started again, which know none. */
  const shown = <T>(message: (now: T) => { type: string } & Record<string, unknown>) => {
    let now: { value: T } | undefined
    let line: Promise<void> = Promise.resolve()
    const again = (): Promise<void> => line = line.then(async () => { if (now) await tell(dataDir, message(now.value)) })
    return { again, say: (value: T): Promise<void> => { now = { value }; return again() } }
  }
  const listShown = shown(({ rows, mode }: { rows: readonly ChiefRow[]; mode?: Mode }) => ({ type: 'chiefList', rows, ...(mode && { mode }) }))
  const keysShown = shown((ids: readonly string[]) => ({ type: 'chiefKeys', ids }))
  const newsShown = shown((ids: readonly string[]) => ({ type: 'chiefNews', ids }))
  const wroteShown = shown((to: string | undefined) => ({ type: 'chiefWrote', ...(to !== undefined && { to }) }))
  const modelShown = shown(({ out, until }: { out: boolean; until?: number }) => ({ type: 'chiefModel', out, ...(until !== undefined && { until }) }))
  /** Clips the devices have, whose `said` has not come. */
  const saying = new Set<number>()
  let words: NodeJS.Timeout | undefined

  return {
    openChief(onLine) {
      const stop = new AbortController()
      let wait = RETRY_MS
      let reopen: ReturnType<typeof setTimeout> | undefined
      const give = (line: ChiefLine): void => {
        if (stop.signal.aborted) return
        if ('said' in line) saying.delete(line.said.id)
        // Thrown inside the stream's reading it would only end the stream: a fault of Chief's is Chief's process's to show.
        try { onLine(line) } catch (error) { queueMicrotask(() => { throw error }) }
      }
      const open = async (): Promise<void> => {
        let told = false
        const utf8 = new TextDecoder()
        let pending = ''
        const opened = await stream(dataDir, { type: 'chief' }, (data) => {
          pending += utf8.decode(data, { stream: true })
          for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
            const text = pending.slice(0, end)
            pending = pending.slice(end + 1)
            const line = lineOf(text)
            if (!line) continue
            if (!told) {
              void listShown.again()
              void keysShown.again()
              void newsShown.again()
              void wroteShown.again()
              void modelShown.again()
            }
            told = true
            give(line)
          }
          if (pending.length > LINE_MAX) pending = ''
        }, { signal: stop.signal })
        if (stop.signal.aborted) return
        if (opened) {
          wait = RETRY_MS
          for (const id of [...saying]) give({ said: { id, ok: false } })
          give({ pro: false, quiet: false })
        }
        reopen = setTimeout(() => void open(), wait)
        wait = Math.min(wait * 2, RETRY_MAX_MS)
      }
      void open()
      return {
        close: () => {
          stop.abort()
          clearTimeout(reopen)
        },
      }
    },
    // One option too long or too many would cost the whole list.
    list: (rows, mode) => listShown.say({ rows: rows.slice(0, ROWS_MAX).map((row) => row.options
      ? { ...row, options: row.options.filter((option) => option.trim()).slice(0, OPTIONS_MAX).map((option) => option.slice(0, OPTION_MAX)) } : row), mode }),
    keys: (ids) => keysShown.say(ids.slice(0, KEYS_MAX)),
    news: (ids) => newsShown.say(ids.slice(0, KEYS_MAX)),
    wrote: (to) => { void wroteShown.say(to) },
    wroteWords() { words ??= setTimeout(() => { words = undefined; void tell(dataDir, { type: 'chiefWords' }) }, WORDS_MS) },
    readsApps() { void tell(dataDir, { type: 'chiefReadsApps' }) },
    model: (out, until) => { void modelShown.say({ out, until }) },
    async take(id, forThem) {
      const answer = await ask(dataDir, { type: 'chiefTake', id, ...(forThem && { forThem }) }, { timeoutMs: TAKE_WAIT_MS }), ok = object(answer) ? answer.ok : undefined
      // Theirs go when no word comes, and Chief's own do not.
      return forThem ? ok === true : ok !== false
    },
    async past(machine, { before, limit }) {
      const answer = await ask(dataDir, { type: 'chiefPast', machine, limit, ...(before !== undefined && { before }) }, { timeoutMs: PAST_WAIT_MS, maxBytes: PAST_BYTES })
      return object(answer) && Array.isArray(answer.answers) ? { answers: answer.answers as PastAnswer[], more: answer.more === true } : null
    },
    async say({ id, text, answers, about, to, voice, ends, more, quiet, news }) {
      const adds = saying.has(id)
      // Before it is asked: a clip that fails at once is told on the stream before this answer is read.
      saying.add(id)
      const taken = await tell(dataDir, { type: 'chiefSay', id, text, ...(answers !== undefined && { answers }), ...(about !== undefined && { about }), ...(to !== undefined && { to }), ...(voice !== undefined && { voice }), ...(ends && { ends }), ...(more && { more }), ...(quiet !== undefined && { quiet }), ...(news && { news }) },
        { timeoutMs: answers === undefined ? SAY_WAIT_MS : undefined })
      // What came of one that was taken is told, whatever becomes of what adds to it.
      if (!taken && !adds) saying.delete(id)
      return taken
    },
    async makes(text) { await tell(dataDir, { type: 'chiefMakes', ...(text !== undefined && { text }) }) },
    async through(id, chance) { await tell(dataDir, { type: 'chiefThrough', id, chance }) },
    async ready(id, isPlain, isAsking) { await tell(dataDir, { type: 'chiefThrough', id, ready: true, ...(isPlain && { plain: true }), ...(isAsking !== undefined && { asks: isAsking }) }) },
    async aside(id, n, isTheirs) { await tell(dataDir, { type: 'chiefThrough', id, aside: n, isTheirs }) },
    async room(id) { await tell(dataDir, { type: 'chiefThrough', id, room: true }) },
    async end(renews, answers) {
      await tell(dataDir, { type: 'chiefEnd', ...(renews && { renews }), ...(answers !== undefined && { answers }) })
    },
    async over() { await tell(dataDir, { type: 'chiefEnd', over: true }) },
    async volume(level) {
      const answer = await ask(dataDir, { type: 'chiefVolume', ...(level !== undefined && { level }) })
      return object(answer) && typeof answer.level === 'number' ? answer.level : undefined
    },
    async drop(id) {
      const answer = await ask(dataDir, { type: 'chiefDrop', id })
      return object(answer) && typeof answer.ok === 'boolean' ? answer.ok : undefined
    },
    async send({ agentId, text, machine, decision, about, rests, stops }) {
      // A choice that is cut is none: then all they said goes.
      const { option, ...its } = about ?? {}, of = about && { ...its, ...(option !== undefined && option.length <= CHOICE_MAX && { option }) }
      let why: string | undefined
      const answer = await ask(dataDir, { type: 'chiefSend', agentId, text, ...(machine !== undefined && { machine }), ...(decision !== undefined && { decision }), ...(of && { about: of }), ...(rests && { rests }), ...(stops && { stops }) }, { timeoutMs: SEND_WAIT_MS, why: (said) => { why = said } })
      if (!object(answer)) return { ok: false, reason: unsent(answer, why), ...(why?.startsWith('timeout') && { unknown: true }) }
      const followed = { ...(typeof answer.id === 'string' && { id: answer.id }), ...stoppedOf(answer) }
      if (answer.ok === true) return { ok: true, held: answer.held === true, ...(answer.asks === true && { asks: true }), ...followed }
      return { ok: false, reason: typeof answer.reason === 'string' && answer.reason ? answer.reason : unsent(null, why), ...(answer.unknown === true && { unknown: true }), ...(isOver(answer.over) && { over: answer.over }), ...followed }
    },
  }
}

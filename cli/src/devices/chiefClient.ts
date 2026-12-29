/**
 * Chief's end of the devices' listener (devices/harness-pro/docs/chief.md, "At the devices' listener"): the stream
 * `chief`, on which the devices say what the person said to their Pro and touched on it, and what Chief sends them, its
 * decisions, a clip, nothing to say, Live's order, and words for an agent. Chief's process alone uses it, and nothing here
 * throws: with no devices there is no Pro, a clip is not taken, and words are not sent.
 */
import type { ChiefClip, ChiefLine, ChiefRow, Devices } from '../chief/types.js'
import { env } from '../config/env.js'
import { REPLACED_LINE } from '../cable/hosts/tabs.js'
import { askDevices, streamDevices, tellDevices } from './listenerClient.js'

/** A stream that ends or does not open is opened again 1 s later, the wait doubling to 30 s while it does not open, as the
 *  watch's is (devices/client.ts). */
const RETRY_MS = 1_000
const RETRY_MAX_MS = 30_000
/** The longest line is what the person said: ten minutes of speech is about 10,000 letters. */
const LINE_MAX = 256 * 1024
/** Past the devices' own bound on a delivery (services/devicesListener.ts CHIEF_SEND_MS), so its answer is the one heard. */
export const SEND_WAIT_MS = 50_000
/** The person is waiting for their words to go: past what the devices give the other computers (chief/shared/share.ts
 *  TAKE_MS), and no more. */
export const TAKE_WAIT_MS = 1_000
/** The agents a Pro holds (services/devicesListener.ts CHIEF_KEYS_MAX): the devices refuse a longer list. */
export const KEYS_MAX = 100
/** The decisions a Pro holds (services/devicesListener.ts CHIEF_ROWS_MAX): the same. */
export const ROWS_MAX = 49
/** And the options they take with each, and so much of one (CHIEF_OPTIONS_MAX, CHIEF_OPTION_MAX). */
export const OPTIONS_MAX = 8
export const OPTION_MAX = 100

export interface ChiefClient {
  /** Hands on each line of the stream until `close`, and opens it again when it ends. While it is not open there is no Pro:
   *  its end is told as the clips on their way, not played, and `{"pro":false}`. */
  openChief(onLine: (line: ChiefLine) => void): { close(): void }
  /** The decisions that wait, whole, the most pressing first: the first ROWS_MAX, said again each time the stream opens. Of
   *  their options, as many and as much as the devices take. */
  chiefList(rows: readonly ChiefRow[]): ReturnType<Devices['list']>
  /** True once the devices took it: one `said` line tells what came of it. */
  chiefSay(clip: ChiefClip): ReturnType<Devices['say']>
  /** Nothing is said to what was heard, and Chief listens on. [renews]: it was for Chief, so for 20 s anew. */
  chiefEnd(renews?: true): ReturnType<Devices['end']>
  /** Live's order: the agents the person wrote to, the last first. The first KEYS_MAX, said again as the list is. */
  chiefKeys(ids: readonly string[]): Promise<void>
  /** How loud Chief speaks on the Pro the person spoke to, from 1 to 10. With [level] it is that from the next clip on, over
   *  restarts too. Undefined: no Pro. */
  chiefVolume(level?: number): Promise<number | undefined>
  /** What really happened, a refusal in plain words. An agent with a question of its own open on its screen is answered:
   *  with one of its choices when [text] is just that, else with all of [text]. A permission never is. [machine]: the
   *  computer that agent is on, where it is known. [decision]: the one they answered: its row turns green with the light. */
  chiefSend(to: { agentId: string; text: string; machine?: string; decision?: string }): ReturnType<Devices['send']>
  /** Whether the person's words for a decision may go from here. An answer that does not come stops nothing. */
  chiefTake(id: string): ReturnType<Devices['take']>
  /** Chief wrote in its files, and how far it has thought: said again as the list is. */
  chiefWrote(to?: string): void
  /** The model is refused, or answers again: said again as the list is. */
  chiefModel(out: boolean): ReturnType<Devices['model']>
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
/** The words a line says are doubted, where it says any. */
const doubted = ({ unsure }: Record<string, unknown>): { unsure?: string[] } => Array.isArray(unsure) && unsure.every((word) => typeof word === 'string') ? { unsure } : {}

/** Only what is exactly one of the devices' lines is one. */
function lineOf(text: string): ChiefLine | null {
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!object(value)) return null
  const { pro, quiet, seen, locked, speaking, perhaps, heard, speaks, touch, decision, nothing, over, sent, said, thinks, from, shared, taken, talks, out, back } = value
  if (typeof pro === 'boolean' && typeof quiet === 'boolean') return { pro, quiet }
  if (typeof speaking === 'boolean') return { speaking }
  if (object(perhaps) && typeof perhaps.id === 'string' && typeof perhaps.text === 'string') return { perhaps: { id: perhaps.id, text: perhaps.text, ...doubted(perhaps) } }
  if (object(heard) && typeof heard.id === 'string' && typeof heard.text === 'string') return { heard: { id: heard.id, text: heard.text, ...(typeof heard.ms === 'number' && { ms: heard.ms }), ...doubted(heard) } }
  if (object(speaks) && typeof speaks.id === 'number' && typeof speaks.voice === 'number' && typeof speaks.began === 'number') return { speaks: { id: speaks.id, voice: speaks.voice, began: speaks.began } }
  if (seen === true) return { seen }
  if (typeof locked === 'boolean') return { locked }
  if (touch === 'talk' || touch === 'stop') return { touch }
  if (touch === 'next' && typeof decision === 'string') return { touch, decision }
  if (nothing === true) return { nothing }
  if (over === 'silence' || over === 'tap' || over === 'end' || over === 'lost' || over === 'elsewhere') return { over }
  if (object(sent) && typeof sent.id === 'string' && typeof sent.agentId === 'string' && typeof sent.ok === 'boolean') {
    return { sent: { id: sent.id, agentId: sent.agentId, ok: sent.ok, ...(typeof sent.reason === 'string' && { reason: sent.reason }) } }
  }
  if (object(said) && typeof said.id === 'number' && typeof said.ok === 'boolean') return { said: { id: said.id, ok: said.ok } }
  if (typeof thinks === 'boolean') return { thinks, ...(typeof from === 'string' && { from }) }
  if (shared === true) return { shared }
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
  const list = shown((rows: readonly ChiefRow[]) => ({ type: 'chiefList', rows }))
  const keys = shown((ids: readonly string[]) => ({ type: 'chiefKeys', ids }))
  const wrote = shown((to: string | undefined) => ({ type: 'chiefWrote', ...(to !== undefined && { to }) }))
  const model = shown((out: boolean) => ({ type: 'chiefModel', out }))
  /** Clips the devices have, whose `said` has not come. */
  const saying = new Set<number>()

  return {
    openChief(onLine) {
      const stop = new AbortController()
      let wait = RETRY_MS
      let reopen: ReturnType<typeof setTimeout> | undefined
      // A newer Chief took the stream: this one stands by, so the two do not take it from each other.
      let standby = false
      const give = (line: ChiefLine): void => {
        if (stop.signal.aborted) return
        if ('said' in line) saying.delete(line.said.id)
        // Thrown inside the stream's reading it would only end the stream: a fault of Chief's is Chief's process's to show.
        try { onLine(line) } catch (error) { queueMicrotask(() => { throw error }) }
      }
      const open = async (): Promise<void> => {
        let replaced = false
        let told = false
        const utf8 = new TextDecoder()
        let pending = ''
        const opened = await stream(dataDir, { type: 'chief', ...(standby && { standby: true }) } as { type: string }, (data) => {
          pending += utf8.decode(data, { stream: true })
          for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
            const text = pending.slice(0, end)
            pending = pending.slice(end + 1)
            if (text === REPLACED_LINE) {
              replaced = true
              continue
            }
            const line = lineOf(text)
            if (!line) continue
            if (!told) {
              void list.again()
              void keys.again()
              void wrote.again()
              void model.again()
            }
            told = true
            give(line)
          }
          if (pending.length > LINE_MAX) pending = ''
        }, { signal: stop.signal })
        if (stop.signal.aborted) return
        if (opened) {
          wait = RETRY_MS
          standby = replaced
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
    chiefList: (rows) => list.say(rows.slice(0, ROWS_MAX).map((row) => row.options
      ? { ...row, options: row.options.filter((option) => option.trim()).slice(0, OPTIONS_MAX).map((option) => option.slice(0, OPTION_MAX)) } : row)),
    chiefKeys: (ids) => keys.say(ids.slice(0, KEYS_MAX)),
    chiefWrote: (to) => { void wrote.say(to) },
    chiefModel: (out) => { void model.say(out) },
    async chiefTake(id) {
      const answer = await ask(dataDir, { type: 'chiefTake', id }, { timeoutMs: TAKE_WAIT_MS })
      return !(object(answer) && answer.ok === false)
    },
    async chiefSay({ id, text, answers, about, ends, more }) {
      const adds = saying.has(id)
      // Before it is asked: a clip that fails at once is told on the stream before this answer is read.
      saying.add(id)
      const taken = await tell(dataDir, { type: 'chiefSay', id, text, ...(answers !== undefined && { answers }), ...(about !== undefined && { about }), ...(ends && { ends }), ...(more && { more }) })
      // What came of one that was taken is told, whatever becomes of what adds to it.
      if (!taken && !adds) saying.delete(id)
      return taken
    },
    async chiefEnd(renews) {
      await tell(dataDir, { type: 'chiefEnd', ...(renews && { renews }) })
    },
    async chiefVolume(level) {
      const answer = await ask(dataDir, { type: 'chiefVolume', ...(level !== undefined && { level }) })
      return object(answer) && typeof answer.level === 'number' ? answer.level : undefined
    },
    async chiefSend({ agentId, text, machine, decision }) {
      let why: string | undefined
      const answer = await ask(dataDir, { type: 'chiefSend', agentId, text, ...(machine !== undefined && { machine }), ...(decision !== undefined && { decision }) }, { timeoutMs: SEND_WAIT_MS, why: (said) => { why = said } })
      if (!object(answer)) return { ok: false, reason: unsent(answer, why), ...(why?.startsWith('timeout') && { unknown: true }) }
      const followed = typeof answer.id === 'string' && { id: answer.id }
      if (answer.ok === true) return { ok: true, held: answer.held === true, ...followed }
      return { ok: false, reason: typeof answer.reason === 'string' && answer.reason ? answer.reason : unsent(null, why), ...(answer.unknown === true && { unknown: true }), ...followed }
    },
  }
}

let own: ChiefClient | undefined
/** This process's, on its own data folder. */
const client = (): ChiefClient => own ??= createChiefClient(env.ADAPTER_DATA_DIR)

export const openChief: ChiefClient['openChief'] = (onLine) => client().openChief(onLine)
export const chiefList: ChiefClient['chiefList'] = (rows) => client().chiefList(rows)
export const chiefSay: ChiefClient['chiefSay'] = (clip) => client().chiefSay(clip)
export const chiefEnd: ChiefClient['chiefEnd'] = (renews) => client().chiefEnd(renews)
export const chiefKeys: ChiefClient['chiefKeys'] = (ids) => client().chiefKeys(ids)
export const chiefVolume: ChiefClient['chiefVolume'] = (level) => client().chiefVolume(level)
export const chiefSend: ChiefClient['chiefSend'] = (to) => client().chiefSend(to)
export const chiefTake: ChiefClient['chiefTake'] = (id) => client().chiefTake(id)
export const chiefWrote: ChiefClient['chiefWrote'] = (to) => client().chiefWrote(to)
export const chiefModel: ChiefClient['chiefModel'] = (out) => client().chiefModel(out)

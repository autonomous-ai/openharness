/**
 * The person's words, sent to an agent by Chief (devices/harness-pro/docs/chief.md, `chiefSend`). A voice note on the Pro may be answered
 * before anything is known of it (cableHost.ts `sendTurn`); Chief tells the person "sent" and lights the Pro green, so here an answer is
 * what became of the words, waited for, and never a guess. A refusal is a sentence Chief can say.
 *
 * They are taken by the computer the agent is on (chiefAnswer.ts), this one or another, the same way. Between two computers they go as a
 * request that the other's core starts its devices for, sealed, under an id: one whose answer is lost is asked for by that id and never
 * sent again.
 */
import { randomUUID } from 'node:crypto'
import type { About, Over } from '../chief/types.js'
import { NOT_LINKED } from '../device/deviceLink.js'
import { isMessageHold } from '../lib/messageHolds.js'
import type { Send } from './chiefAnswer.js'
import type { SaidOf } from './chiefHeld.js'
import { OPTION_MAX } from './chiefQuestion.js'

/** `unknown`: nobody knows whether they arrived. [id]: what becomes of them is followed, and told by it (chiefHeld.ts). */
export type Sent = { ok: true; held: boolean; id?: string } | { ok: false; reason: string; unknown?: true; id?: string; over?: Over }
/** The same, from the computer the agent is on. [follow]: they went to it as a prompt, so its conversation shows whether they came, and what
 *  is told of them now. An answer to a question on its screen stands in none. */
export type Became = Sent & { follow?: SaidOf }

/** The longest Chief waits for an answer. The Pro's light thinks for a minute at most from the person's last word
 *  (chiefPro.ts THINK_MS), and what they said is heard and Chief's answer spoken in that same minute. */
export const SEND_MS = 40_000

/** Another computer is asked again so soon what became of a send, and given so long to answer. */
const AGAIN_MS = 500
const ASK_MS = 25_000
/** Within which it answers that it is there: its devices may have to start first, as they do where nobody has a dial or a Pro. */
const READY_MS = 12_000

/** [machine]: the computer that agent is on, where Chief knows it. [decision]: the one the person answered, and [about] what it asked. [rests]: Chief's own, in Auto.
 *  They go only to an agent that rests with an empty box: held for one at work, or behind what the person types there, they came right after the person's own answer. */
export interface ChiefWords { agentId: string; text: string; machine?: string; decision?: string; about?: About; rests?: true }

export interface ChiefSendDeps {
  /** This computer. */
  here(): string
  /** The one that agent is on, by the lists known here. */
  machineOf(agentId: string): string
  /** A computer's name, and whether it is known to be off. */
  machine(machineId: string): { name: string; off: boolean }
  /** To an agent of this computer (chiefAnswer.ts). */
  take(send: Send): Promise<Became>
  /** Asks another computer's devices. */
  ask(machineId: string, chief: { ready: true } | { send: Send } | { became: string }, timeoutMs: number): Promise<Record<string, unknown>>
  /** Follows words sent [at] then to their end, which is told by [id]. [said]: what is told of them now. */
  follow(words: ChiefWords & { id: string; machine: string }, how: { at: number; said: SaidOf }): void
  /** An agent took them. */
  taken(words: ChiefWords): void
  log(line: string): void
}

const no = (reason: string): Became => ({ ok: false, reason })
/** Nobody said in time what came of it. An order went as a prompt, or not at all; an answer may stand on a screen, and is not looked for among
 *  the prompts: not found there it was called lost, and went once more. */
const lateOf = ({ about }: Send): Became => ({ ok: false, reason: REASONS.unknown, unknown: true, ...(!about && { follow: 'unknown' as const }) })
export const REASONS = {
  gone: 'It is not there any more.',
  stopped: 'It is not running.',
  question: 'It waits for an answer on its screen.',
  permission: 'It is asking for permission on its screen. That is answered at the keyboard.',
  screen: 'Something is open on its screen. It takes no words until that is closed.',
  draft: 'Words already wait in its prompt. They have to be sent or cleared first.',
  full: 'Too many messages wait for it already.',
  busy: 'It is at work, or somebody types to it.',
  refused: 'It did not take them. Try again.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
  changed: 'It asks something else now.',
  closed: 'It waits for that answer no more.',
  answered: 'It has an answer to that already.',
  unread: 'Its conversation cannot be read now, so nothing was sent to it.',
} as const

/** Why the core did not type them, as a sentence (lib/sessionInput.ts, lib/messageHolds.ts). */
export function paneReason(reason = ''): string {
  if (reason === 'question_open' || reason === 'resume_open') return REASONS.question
  if (reason === 'permission_open') return REASONS.permission
  if (reason === 'draft_open' || reason === 'enter_withheld' || reason.startsWith('left_in_box')) return REASONS.draft
  // A screen that could not be read may be read a moment later.
  if (isMessageHold(reason) && reason !== 'screen_unreadable' && reason !== 'prompt_hidden') return REASONS.screen
  if (reason === 'agent_gone' || reason.startsWith('runtime_gone') || reason === 'stopped') return REASONS.gone
  if (reason === 'not_resting' || reason === 'cancelled') return REASONS.busy
  return reason === 'queue_full' ? REASONS.full : REASONS.refused
}

export const isShort = (value: unknown, most = 64): value is string => typeof value === 'string' && value !== '' && value.length <= most
export const isAbout = (value: unknown): value is About => {
  const { conversation, asked, screen, isOther, read, option } = (value ?? {}) as Record<string, unknown>, { id, words } = (screen ?? {}) as Record<string, unknown>
  return (conversation === '' || isShort(conversation, 256)) && (asked === undefined || isShort(asked)) && (screen === undefined || ((id === undefined || isShort(id, 256)) && typeof words === 'string' && words.length <= 64)) && (isOther === undefined || isOther === true) && (option === undefined || isShort(option, OPTION_MAX))
    && Array.isArray(read) && read.length <= 16 && read.every((one) => isShort(one))
}
const isBecame = (value: unknown): value is Became => {
  const { ok, held, reason } = (value ?? {}) as Record<string, unknown>
  return ok === true ? typeof held === 'boolean' : ok === false && typeof reason === 'string'
}

export function createChiefSend(deps: ChiefSendDeps): (words: ChiefWords) => Promise<Sent> {
  const pause = (ms: number): Promise<void> => new Promise((again) => { setTimeout(again, ms) })
  /** Why that computer can take nothing now. Asked before the words go: once they went to one that left without a word, nobody knows whether
   *  they arrived. */
  const awayOf = async (machineId: string): Promise<string | undefined> => {
    const { name, off } = deps.machine(machineId), until = Date.now() + READY_MS
    if (off) return `${name} is off.`
    for (;;) {
      let code: unknown
      try {
        const { ready, error } = await deps.ask(machineId, { ready: true }, until - Date.now())
        if (ready === true) return undefined
        code = error
      } catch (error) {
        // A refusal of that computer comes as one, its code the message (devicesNotices.ts `laneAsks`).
        code = (error as Error).message
      }
      if (code === NOT_LINKED) return `${name} is not linked to this computer.`
      // It has no way to take a send: one from before.
      if (code === 'BAD_REQUEST' || code === 'UNSUPPORTED') return `Harness on ${name} needs an update first.`
      if (code === 'NOT_ALLOWED') return REASONS.refused
      // It starts.
      if (code !== 'NOT_READY' || until - Date.now() <= AGAIN_MS) return `${name} cannot be reached now.`
      await pause(AGAIN_MS)
    }
  }
  /** To an agent of another computer. They go once: an answer that is lost is asked for, by the send's id, until the time is up. */
  const far = async (machineId: string, send: Send, until: number): Promise<Became> => {
    const away = await awayOf(machineId)
    if (away) return no(away)
    for (let hasGone = false; ; hasGone = true) {
      // A lane asks once more on a new session (services/fleet.ts `laneAsk`), so none of its refusals says that nothing went.
      const answer = await deps.ask(machineId, !hasGone ? { send } : { became: send.id }, Math.min(ASK_MS, until - Date.now())).catch(() => undefined)
      if (isBecame(answer?.became)) return answer.became
      if (until - Date.now() <= AGAIN_MS) return lateOf(send)
      if (answer?.pending !== true) await pause(AGAIN_MS)
    }
  }
  return async ({ machine: known, ...words }) => {
    const began = performance.now(), at = Date.now(), id = randomUUID(), machine = known ?? deps.machineOf(words.agentId)
    const { agentId, text, decision, about, rests } = words, send: Send = { id, agentId, text, ...(decision !== undefined && { decision }), ...(about && { about }), ...(rests && { rests }) }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<Became>((resolve) => { timer = setTimeout(() => resolve(lateOf(send)), SEND_MS) })
    const { follow, ...sent } = await Promise.race([machine === deps.here() ? deps.take(send) : far(machine, send, at + SEND_MS), late]).finally(() => clearTimeout(timer))
    // One of our own sentences by its name. Any other may hold a computer's name or the agent's own choices.
    const why = sent.ok ? undefined : Object.entries(REASONS).find(([, reason]) => reason === sent.reason)?.[0] ?? 'other'
    deps.log(`[chief] send · ${sent.ok ? (sent.held ? 'held' : 'taken') : `refused · ${why}`} · ${Math.round(performance.now() - began)}ms`)
    if (sent.ok && !sent.held) deps.taken(words)
    // The person is told that they get there, or that nobody knows: what comes of them is told when it is known.
    if (follow) deps.follow({ ...words, id, machine }, { at, said: follow })
    return { ...sent, ...(follow && !(sent.ok && !sent.held) && { id }) }
  }
}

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
import { BLOCKED } from '../chief/blocked.js'
import type { About, Over } from '../chief/types.js'
import { NOT_LINKED } from '../device/deviceLink.js'
import { isMessageHold } from '../lib/messageHolds.js'
import type { Send } from './chiefAnswer.js'
import { isAsked, type SaidOf, type Seen } from './chiefHeld.js'
import { askedDigest } from '../chief/shared/saw.js'
import { stoppedOf, stopTurn, type Stopped } from './chiefStop.js'
import { answerTo, OPTION_MAX, type OpenQuestion, type QuestionAnswer } from './chiefQuestion.js'

/** `unknown`: nobody knows whether they arrived. `again`: they surely never did, and may the next time. [id]: what becomes of them is followed, and told by it (chiefHeld.ts). `asks`: an order that has not
 *  gone, as its agent asks something on its screen first. `isTyped`: one that waited stands in its running turn by now. */
export type Sent = ({ ok: true; held: boolean; asks?: true; isTyped?: true; id?: string } | { ok: false; reason: string; unknown?: true; again?: true; id?: string; over?: Over }) & Stopped
/** The same, from the computer the agent is on. [follow]: they went to it as a prompt, so its conversation shows whether they came, and what
 *  is told of them now. An answer to a question on its screen stands in none. */
export type Became = Sent & { follow?: SaidOf; /** Its computer cannot be reached just now, and nothing left this one. */ isAway?: true }

/** The longest Chief waits for an answer. The Pro's light thinks for a minute at most from the person's last word
 *  (chiefPro.ts THINK_MS), and what they said is heard and Chief's answer spoken in that same minute. */
export const SEND_MS = 40_000

/** Another computer is asked again so soon what became of a send, and given so long to answer. */
const AGAIN_MS = 500
const ASK_MS = 25_000
/** Within which it answers that it is there: its devices may have to start first, as they do where nobody has a dial or a Pro. */
const READY_MS = 12_000
/** A computer whose Harness knows nothing of Chief has typed them within this, and has them in its search. */
const PLAIN_MS = 15_000

/** [machine]: the computer that agent is on, where Chief knows it. [decision]: the one the person answered, and [about] what it asked. [rests]: Chief's own, in Auto.
 *  They go only to an agent that rests with an empty box: held for one at work, or behind what the person types there, they came right after the person's own answer. [stops]: the person wants that agent's turn stopped, and it gets these behind that. */
export interface ChiefWords { agentId: string; text: string; machine?: string; decision?: string; about?: About; rests?: true; stops?: true }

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
  /** What an agent does on that computer, and what it was asked since then (chiefLine.ts). Undefined while that cannot be asked. */
  look(machineId: string, agentId: string, since: number): Promise<Seen | undefined>
  /** Hands them to an agent of another computer the way a dial's words go there, which tells nothing of what became of them. False where there is no way. */
  plain(agentId: string, text: string): Promise<boolean>
  /** Presses Stop on it as a dial does. An older Harness gives no answer to that, which counts as pressed. */
  press(agentId: string): Promise<boolean>
  /** The question that an agent of another computer has open, and an answer to it as a dial gives one: false where there is no way. */
  question(agentId: string): OpenQuestion | undefined
  answer(agentId: string, answer: QuestionAnswer): Promise<boolean>
  /** Follows words sent [at] then to their end, which is told by [id]. [said]: what is told of them now. */
  follow(words: ChiefWords & { id: string; machine: string }, how: { at: number; said: SaidOf }): void
  /** Keeps an order until what that agent asks on its screen is over, and sends it then, told of by the same id (chiefHeld.ts). False where too many wait. */
  wait(words: ChiefWords & { id: string; machine: string }): boolean
  /** Whether an order for that agent waits so already. */
  waits(agentId: string): boolean
  /** An agent took them. */
  taken(words: ChiefWords): void
  log(line: string): void
}

const no = (reason: string): Became => ({ ok: false, reason })
/** How a computer answers whose Harness knows nothing of what Chief asks it. */
export const knowsNothing = (code: unknown): boolean => code === 'BAD_REQUEST' || code === 'UNSUPPORTED' || code === 'NOT_ALLOWED'
/** Nobody said in time what came of it. An order went as a prompt, or not at all; an answer may stand on a screen, and is not looked for among
 *  the prompts: not found there it was called lost, and went once more. */
const lateOf = ({ about }: Send): Became => ({ ok: false, reason: REASONS.unknown, unknown: true, ...(!about && { follow: 'unknown' as const }) })
export const REASONS = {
  gone: 'It is not there any more.',
  stopped: 'It is not running.',
  question: BLOCKED.question.reason,
  permission: BLOCKED.permission.reason,
  screen: BLOCKED.screen.reason,
  draft: BLOCKED.draft.reason,
  full: 'Too many messages wait for it already.',
  busy: 'It is at work, or somebody types to it.',
  refused: 'It did not take them. Try again.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
  changed: 'It asks something else now.',
  closed: 'It waits for that answer no more.',
  answered: 'It has an answer to that already.',
  unread: 'Its conversation cannot be read now, so nothing was sent to it.',
} as const

/** Nothing was typed, for a reason that passes: another held the pane, its screen could not be read yet, its queue was not read in time. By name and no other:
 *  words that stand in its box unsent are refused as well (lib/sessionInput.ts, 'enter_withheld'), and would be there twice. */
const PASSES: ReadonlySet<string> = new Set(['terminal control lease is unavailable or changed', 'screen_unreadable', 'prompt_hidden', 'not_submitted', 'paste_failed', 'queue_expired', 'held'])
export const mayAgain = (reason = ''): boolean => PASSES.has(reason)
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

/** [waited]: the id of an order that waited until now. Its agent's computer knows that one as refused, so each try has its own. */
export function createChiefSend(deps: ChiefSendDeps): (words: ChiefWords, waited?: string) => Promise<Sent> {
  const pause = (ms: number): Promise<void> => new Promise((again) => { setTimeout(again, ms) })
  /** Why that computer can take nothing now. Asked before the words go: once they went to one that left without a word, nobody knows whether
   *  they arrived. */
  const awayOf = async (machineId: string): Promise<Became | 'plain' | undefined> => {
    const { name, off } = deps.machine(machineId), until = Date.now() + READY_MS
    if (off) return { ...no(`${name} is off.`), isAway: true }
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
      if (code === NOT_LINKED) return no(`${name} is not linked to this computer.`)
      // It has no way to take a send, as its Harness knows nothing of Chief, or takes no notice from here; a dial's words it takes all the same.
      if (knowsNothing(code)) return 'plain'
      // It starts.
      if (code !== 'NOT_READY' || until - Date.now() <= AGAIN_MS) return { ...no(`${name} cannot be reached now.`), isAway: true }
      await pause(AGAIN_MS)
    }
  }
  /** They are there, as soon as [is] says so. */
  const seen = async (until: number, is: () => Promise<boolean | undefined>): Promise<Became | undefined> => {
    for (const end = Math.min(until, Date.now() + PLAIN_MS); Date.now() < end;) {
      await pause(AGAIN_MS)
      if (await is()) return { ok: true, held: false }
    }
    return undefined
  }
  /** To an agent of a computer whose Harness knows nothing of Chief: once, as a dial's words go. That tells nothing, so its screen is looked at before, and its conversation
   *  after it, where they stand once they are there. */
  const plain = async (machineId: string, { agentId, text, about, rests, stops }: Send, until: number): Promise<Became> => {
    const at = Date.now(), before = await deps.look(machineId, agentId, at)
    if (!before) return { ...no(`${deps.machine(machineId).name} cannot be reached now.`), isAway: true }
    const { state } = before
    if (state === 'gone' || state === 'stopped') return no(REASONS[state])
    if (state === 'draft') return no(REASONS.draft)
    if (state === 'waits') {
      const open = deps.question(agentId), screen = about?.screen
      if (!open || open.permission) return no(open ? REASONS.permission : REASONS.question)
      if (!screen) return no(REASONS.question)
      const { q = '', options = [] } = (open.questions[0] ?? {}) as { q?: string; options?: string[] }
      if (screen.id !== open.requestId && screen.words !== askedDigest(q, options)) return { ok: false, reason: REASONS.changed, over: 'changed' }
      const answer = answerTo(open, about.option ?? text)
      if ('reason' in answer) return no(answer.reason)
      if (!await deps.answer(agentId, answer)) return no(REASONS.refused)
      return await seen(until, async () => (await deps.look(machineId, agentId, at))?.state !== 'waits') ?? { ok: false, reason: REASONS.unknown, unknown: true }
    }
    if (rests && state !== 'rests') return no(REASONS.busy)
    const stop = stops && await stopTurn({ look: () => deps.look(machineId, agentId, at), press: () => deps.press(agentId) }), its = stop && { stop }
    if (!await deps.plain(agentId, text)) return { ...no(REASONS.refused), ...its }
    // One at work gets them as its turn ends, or in the middle of it.
    if (state === 'working' && stop !== 'over') return { ok: true, held: true, follow: 'held', ...its }
    return { ...await seen(until, async () => (await deps.look(machineId, agentId, at))?.asked?.some(({ ask }) => isAsked(text, ask)))
      ?? { ok: false, reason: REASONS.unknown, unknown: true, follow: 'unknown' }, ...its }
  }
  /** To an agent of another computer. They go once: an answer that is lost is asked for, by the send's id, until the time is up. */
  const far = async (machineId: string, send: Send, until: number): Promise<Became> => {
    const away = await awayOf(machineId)
    if (away === 'plain') return await plain(machineId, send, until)
    if (away) return away
    for (let hasGone = false; ; hasGone = true) {
      // A lane asks once more on a new session (services/fleet.ts `laneAsk`), so none of its refusals says that nothing went.
      const answer = await deps.ask(machineId, !hasGone ? { send } : { became: send.id }, Math.min(ASK_MS, until - Date.now())).catch(() => undefined)
      if (isBecame(answer?.became)) return { ...answer.became, stop: undefined, inApp: undefined, ...stoppedOf(answer.became) }
      if (until - Date.now() <= AGAIN_MS) return lateOf(send)
      if (answer?.pending !== true) await pause(AGAIN_MS)
    }
  }
  return async ({ machine: known, stops, ...words }, waited) => {
    const began = performance.now(), at = Date.now(), id = randomUUID(), machine = known ?? deps.machineOf(words.agentId)
    const { agentId, text, decision, about, rests } = words, send: Send = { id, agentId, text, ...(decision !== undefined && { decision }), ...(about && { about }), ...(rests && { rests }), ...(stops && { stops }) }
    const waits = (sent: Sent): Sent => (waited !== undefined || deps.wait({ ...words, id, machine }) ? { ok: true, held: true, asks: true, id: waited ?? id } : sent)
    const told = (sent: Sent): Sent => {
      // One of our own sentences by its name. Any other may hold a computer's name or the agent's own choices.
      const why = sent.ok ? undefined : Object.entries(REASONS).find(([, reason]) => reason === sent.reason)?.[0] ?? 'other'
      deps.log(`[chief] send · ${sent.ok ? (sent.asks ? 'waits' : sent.held ? 'held' : 'taken') : `refused · ${why}`}${sent.stop ? ` · stop ${sent.stop}` : sent.inApp !== undefined ? ' · stop in app' : ''} · ${Math.round(performance.now() - began)}ms`)
      return sent
    }
    // Behind those that they said before it.
    if (!about && waited === undefined && deps.waits(agentId)) return told(waits(no(REASONS.full)))
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<Became>((resolve) => { timer = setTimeout(() => resolve(lateOf(send)), SEND_MS) })
    const { follow, isAway, ...became } = await Promise.race([machine === deps.here() ? deps.take(send) : far(machine, send, at + SEND_MS), late]).finally(() => clearTimeout(timer))
    // "Tell Docs to stop" is no answer to "Delete them?": it waits until that is over. What they answer never does.
    const isBehind = !became.ok && !about && (became.reason === REASONS.question || (isAway && waited !== undefined))
    const sent = told(isBehind ? waits(no(REASONS.full)) : became)
    if (sent.ok && !sent.held) deps.taken(words)
    // The person is told that they get there, or that nobody knows: what comes of them is told when it is known.
    // One that waited is followed on by who sends it: typed into a turn that ends, it was never read.
    if (waited !== undefined && follow === 'taken') return { ok: true, held: true, isTyped: true, id: waited }
    if (follow && waited === undefined) deps.follow({ ...words, id, machine }, { at, said: follow })
    return { ...sent, ...(follow && !(sent.ok && !sent.held) && { id: waited ?? id }) }
  }
}

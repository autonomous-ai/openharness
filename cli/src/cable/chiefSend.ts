/**
 * The person's decision, sent to an agent by Chief (devices/harness-pro/docs/chief.md, `chiefSend`). A voice note on the Pro
 * may be answered before anything is known of it (cableHost.ts `sendTurn`); Chief tells the person "sent" and lights the
 * Pro green, so here an answer is what became of the words, waited for, and never a guess. A refusal is a sentence Chief
 * can say.
 */
import { isMessageHold } from '../lib/messageHolds.js'
import type { SendOutcome } from './cableSession.js'
import type { OnScreen } from '../chief/types.js'
import { answerTo, isAsked, type OpenQuestion, type QuestionAnswer } from './chiefQuestion.js'
import type { SaidOf } from './chiefHeld.js'
import { TYPED_MID_TURN, type PaneEnd } from './paneDelivery.js'

/** `unknown`: nobody knows whether they arrived. [id]: what becomes of them is followed, and told by it (chiefHeld.ts). */
export type Sent = { ok: true; held: boolean; id?: string } | { ok: false; reason: string; unknown?: true; id?: string }

/** The longest Chief waits for an answer. The Pro's light thinks for a minute at most from the person's last word
 *  (chiefPro.ts THINK_MS), and what they said is heard and Chief's answer spoken in that same minute. */
export const SEND_MS = 40_000

/** [machine]: the computer that agent is on, where Chief knows it. [decision]: the one the person answered. [rests]: Chief's own, in Auto. They go only to
 *  an agent that rests with an empty box: held for one at work, or behind what the person types there, they came right after the person's own answer.
 *  [question]: that is the one on its screen. */
export interface ChiefWords { agentId: string; text: string; machine?: string; decision?: string; rests?: true; question?: OnScreen }

export interface ChiefSendDeps {
  /** Reads this computer's agents again: the devices' copy is a moment old, and one made since is in no list of theirs. */
  refresh(): Promise<void>
  /** To another app's agent on this computer, by its source, which answers once they are typed, held or refused, and tells
   *  what came of held ones by [ended]. Undefined for any other agent. [rests]: nobody can say here whether that one does, so it takes none. */
  outside(agentId: string, text: string, ended: (end: { ok: boolean; reason?: string }) => void, rests?: true): SendOutcome | Promise<SendOutcome> | undefined
  /** Follows words sent [at] then to their end, and gives the id that is told by. [said]: what is told of them now.
   *  [isOutside]: their app tells what came of them, by [ended]. */
  follow(words: ChiefWords, how: { at: number; said: SaidOf; isOutside?: true }): string
  /** What an app made of words it held. */
  ended(id: string, end: { ok: boolean; reason?: string }): void
  /** What that agent has open on its screen, as its computer last said. */
  question(agentId: string): OpenQuestion | undefined
  /** The same, waited for a moment where nothing is known of it. */
  asked(agentId: string): Promise<OpenQuestion | undefined>
  /** Answers it on the computer it is on. Undefined when it was open no more, and nothing was typed. */
  answer(agentId: string, answer: QuestionAnswer): Promise<Sent | undefined>
  /** To a Harness agent running in a pane here, by the core's delivery. Undefined for any other. */
  pane(agentId: string, text: string, rests?: true): Promise<{ end: PaneEnd; reason?: string }> | undefined
  /** To any other: over a line to the computer it is on (chiefLine.ts), which answers for one that is nowhere too. */
  elsewhere(words: ChiefWords): Promise<Sent>
  /** An agent took them. */
  taken(words: ChiefWords): void
  log(line: string): void
}

const no = (reason: string): Sent => ({ ok: false, reason })
const own = ({ rests }: ChiefWords): [] | [true] => rests ? [rests] : []
export const REASONS = {
  gone: 'It is not there any more.',
  stopped: 'It is not running.',
  busy: 'It is at work, or somebody types to it.',
  question: 'It waits for an answer on its screen.',
  permission: 'It is asking for permission on its screen. That is answered at the keyboard.',
  screen: 'Something is open on its screen. It takes no words until that is closed.',
  draft: 'Words already wait in its prompt. They have to be sent or cleared first.',
  full: 'Too many messages wait for it already.',
  refused: 'It did not take them. Try again.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
} as const

/** Why the core did not type them, as a sentence (lib/sessionInput.ts, lib/messageHolds.ts). */
function paneReason(reason = ''): string {
  if (reason === 'question_open' || reason === 'resume_open') return REASONS.question
  if (reason === 'permission_open') return REASONS.permission
  if (reason === 'not_resting' || reason === 'cancelled') return REASONS.busy
  if (reason === 'draft_open' || reason === 'enter_withheld' || reason.startsWith('left_in_box')) return REASONS.draft
  // A screen that could not be read may be read a moment later.
  if (isMessageHold(reason) && reason !== 'screen_unreadable' && reason !== 'prompt_hidden') return REASONS.screen
  if (reason === 'agent_gone' || reason.startsWith('runtime_gone') || reason === 'stopped') return REASONS.gone
  return reason === 'queue_full' ? REASONS.full : REASONS.refused
}

/** One send. [asWords]: they went to a Harness agent as a prompt, so its conversation shows whether they came. An answer to a
 *  question on its screen stands in none. */
interface Went { at: number; asWords: boolean }

export function createChiefSend(deps: ChiefSendDeps): (words: ChiefWords) => Promise<Sent> {
  /** To [open], what that agent asks on its screen. Undefined when it is not answered, and the words may go as words. */
  const answer = async ({ agentId, text, decision, question }: ChiefWords, open: OpenQuestion | undefined): Promise<Sent | undefined> => {
    // A permission is never answered. Whether it still stands there, its screen says, as for any words.
    if (!open || open.permission) return undefined
    // A "Yes" to one question was picked for another, which was to delete something (2026-12-30).
    const isIts = decision === undefined || (question !== undefined && isAsked(open, question)), given = answerTo(open, question?.option ?? text)
    if (!isIts) return open.queued ? undefined : no('reason' in given && question === undefined ? given.reason : REASONS.question)
    if (!('reason' in given)) return deps.answer(agentId, given)
    return open.queued ? undefined : no(given.reason)
  }
  const say = async (words: ChiefWords, went: Went): Promise<Sent> => {
    went.asWords = true
    const pane = deps.pane(words.agentId, words.text, ...own(words))
    if (!pane) return deps.elsewhere(words)
    const { end, reason } = await pane
    // In its box, for when its turn lets it read them: an engine that ends before that never does.
    if (end === 'reached' && reason === TYPED_MID_TURN) deps.follow(words, { at: went.at, said: 'taken' })
    if (end === 'reached' || end === 'queued') return { ok: true, held: end === 'queued' }
    return no(end === 'refused' ? paneReason(reason) : REASONS.unknown)
  }
  const send = async (words: ChiefWords, went: Went): Promise<Sent> => {
    const { agentId, text } = words
    await deps.refresh()
    let id: string | undefined
    const outside = deps.outside(agentId, text, (end) => { if (id !== undefined) deps.ended(id, end) }, ...own(words))
    if (outside) {
      const sent = await outside
      if (!sent.ok) return no(sent.message ?? sent.reason ?? REASONS.refused)
      if (sent.queued) id = deps.follow(words, { at: went.at, said: 'held', isOutside: true })
      return { ok: true, held: sent.queued === true, ...(id !== undefined && { id }) }
    }
    const open = deps.question(agentId)
    // What asks on its screen is the person's to answer, whether it was known before the words went or only by them.
    if (words.rests) return open ? no(open.permission ? REASONS.permission : REASONS.question) : say(words, went)
    const sent = await answer(words, open) ?? await say(words, went)
    if (open || sent.ok || sent.reason !== REASONS.question) return sent
    // Its screen asks something the devices were not told of yet. Nothing was typed.
    const asked = await deps.asked(agentId)
    went.asWords = false
    return asked?.permission ? no(REASONS.permission) : await answer(words, asked) ?? sent
  }
  return async (words) => {
    const began = performance.now(), went: Went = { at: Date.now(), asWords: false }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<Sent>((resolve) => { timer = setTimeout(() => resolve(no(REASONS.unknown)), SEND_MS) })
    const sent = await Promise.race([send(words, went), late]).finally(() => clearTimeout(timer))
    // One of our own sentences by its name. Any other may hold a computer's name or the agent's own choices.
    const why = sent.ok ? undefined : Object.entries(REASONS).find(([, reason]) => reason === sent.reason)?.[0] ?? 'other'
    deps.log(`[chief] send · ${sent.ok ? (sent.held ? 'held' : 'taken') : `refused · ${why}`} · ${Math.round(performance.now() - began)}ms`)
    if (sent.ok && !sent.held) deps.taken(words)
    const isUnknown = why === 'unknown'
    // The person is told that they get there, or that nobody knows: what comes of them is told when it is known.
    const id = went.asWords && (isUnknown || (sent.ok && sent.held)) && { id: deps.follow(words, { at: went.at, said: isUnknown ? 'unknown' : 'held' }) }
    return { ...sent, ...(isUnknown && { unknown: true }), ...id }
  }
}

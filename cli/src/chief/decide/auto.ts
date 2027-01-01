/**
 * What Chief answers for the person by itself (devices/harness-pro/docs/decision-model.md, "What Auto decides"). No model is asked here: it is five rules, held
 * right before the words go, and what fails one of them is brought to the person as ever.
 */
import { errorKind } from '../../lib/log.js'
import { alike, isIdea, isOpen } from '../brain/check.js'
import type { Decisions } from '../brain/decisions.js'
import { cannotBeUndone } from './final.js'
import { lastingIn } from '../brain/lasting.js'
import { handles } from '../brain/names.js'
import { isUntold, questionsIn } from '../brain/speech.js'
import { aboutOf } from '../shared/saw.js'
import type { ChiefAgent, Decision, Devices, Log, Mode, Reader, Trace } from '../types.js'
import type { Modes } from './mode.js'

/** So many for one agent with no word of the person's to it in between: then it is theirs again. */
export const IN_A_ROW = 3
/** What the agent asks that they are talking with themselves is theirs for so long: half of what they answer there comes within 22 s, and 99 in 100 by then (574 answers, 2026-12-31). */
export const WITH_MS = 10 * 60_000
/** What it may take waits for nobody until all that is asked of it has said: proposing takes 2 s, and their own model 5 at most (own.ts). */
export const WEIGHS_MS = 12_000
/** One that is on its way to its agent waits for nobody either: looked at again so often. */
const SENDING_MS = 1_000
/** Asked whether its agent still waits, by what was written since. */
const STILL_MS = 5_000
/** What was answered so lately and is asked again was not settled by that. What is asked every day is asked anew. */
const LATELY_MS = 12 * 60 * 60_000
/** Two questions that share so much are one (brain/still.ts `asksSame`). */
const SAME = 0.85

/** What Chief never takes, whoever picks it: what nobody can take back, and what is no question to them alone in words. */
export function never(d: Decision): string | undefined {
  if (isIdea(d)) return "it is an idea of Chief's own"
  if (d.options.length < 2) return 'there is nothing to choose from'
  // A permission prompt stands on the agent's screen as its other questions do.
  if (d.screen !== undefined) return "it stands on its agent's screen"
  if (d.also?.length) return 'more than one agent waits for it'
  if (isUntold(d)) return 'nobody could put it in words'
  // As it was asked, and as they would be asked it.
  if (d.final) return 'by what its agent wrote it cannot simply be taken back'
  if (cannotBeUndone(d) || cannotBeUndone({ ...d, question: questionsIn(d.spoken) || d.spoken })) return 'it cannot be taken back'
  // What goes from the person only at a second yes, read back whole (brain/second.ts), never goes with none.
  if (lastingIn(d)) return 'it needs two yeses of theirs'
  return undefined
}
/** It is what the agent proposes, whoever picked: their own model, recalling, or the look. */
const isProposed = (d: Decision): boolean => d.proposed !== undefined && d.proposed >= 0 && d.pick === d.proposed

/** How many Chief took for [agent] since the person's own last word to it. */
export function inARow(agent: ChiefAgent, all: readonly Decision[]): number {
  const since = Date.parse(agent.personAt) || 0
  return all.filter((d) => d.how === 'auto' && d.agent === agent.id && Date.parse(d.called ?? d.t) > since).length
}

/** Whether its agent has an answer already, to the same question or to anything else of that message, from the person or from Chief: two computers that were apart may
 *  have opened one message twice, and an agent that asks again got nothing out of the answer before. */
const isAskedAgain = (d: Decision, all: readonly Decision[]): boolean => all.some((one) => one.id !== d.id && one.agent === d.agent && (one.how === 'said' || one.how === 'typed' || one.how === 'auto')
  && Date.parse(d.t) - Date.parse(one.called ?? one.t) < LATELY_MS && (one.message === d.message || alike(one.question, d.question) >= SAME))

/** Why [d] is the person's to decide, or undefined where Chief may take it, by the rules of the page in their order. */
export function theirs(d: Decision, { mode, agent, all }: { mode: Mode; agent: ChiefAgent | undefined; all: readonly Decision[] }): string | undefined {
  if (mode !== 'auto') return 'the mode is not Auto'
  if (d.how !== undefined) return d.how === 'later' ? 'they put it off' : 'it is over'
  if (d.call !== undefined || d.sent?.length) return 'they have answered it'
  if (d.tried) return 'Chief sent it once, and nobody knows that it arrived'
  if (d.brought === 'them') return 'they put it off, and want to be asked'
  if (!agent || agent.state !== 'idle') return 'its agent does not stand still'
  if (!d.message || agent.answered > d.message) return 'somebody has written to its agent since'
  // How sure whoever picked is says nothing of whether they would mind a small thing: 0.51 on 58 of them, where 0.5 is chance (training/README.md, "What Auto takes", 2027-01-01).
  if (d.other) return 'they would want something else than what is offered'
  if (!isProposed(d)) return 'it is not what the agent itself proposes'
  const no = never(d)
  if (no) return no
  if (isAskedAgain(d, all)) return 'its agent had an answer to that, and asks again'
  if (inARow(agent, all) >= IN_A_ROW) return `Chief took ${IN_A_ROW} for that agent, with no word of theirs to it in between`
  return undefined
}

/** What the agent gets: the option in full, whose answer it is, and who gave it (listen/authors.ts knows it by its end). */
export const autoText = (d: Pick<Decision, 'options' | 'spoken'>, option: number): string => `${d.options[option]}\n\nMy answer to "${d.spoken}", given for me by Chief.`

export interface Auto {
  /** So many ms more it is weighed, and waits for nobody meanwhile: the light would go on, and off again. 0: it is theirs, or taken. The same on every computer. */
  weighs(d: Decision): number
  /** Takes what it may, of all that is open or of one: once their model has picked, the mode is another, or a talk is over. */
  look(id?: string): void
  close(): Promise<void>
}

export function openAuto({ reader, decisions, devices, modes, isHere, isTalking, isWith, picking, still, small, trace, log, now = Date.now }: {
  reader: Reader
  decisions: Decisions
  devices: Pick<Devices, 'send' | 'take'>
  modes: Pick<Modes, 'get'>
  /** Whether the Chief that thinks is the one of this computer: no other answers. */
  isHere: () => boolean
  /** They talk with Chief, here or at another computer: what is open may be before them. */
  isTalking: () => boolean
  /** Whether they are talking with that agent themselves (brain/talk.ts `talkingWith`). */
  isWith: (agent: string) => boolean
  /** Whether somebody may still pick another (brain/better.ts). Undefined where none was asked at this computer. */
  picking: (id: string) => boolean | undefined
  /** Whether its agent still waits, by what was written since. */
  still: (id: string, ms: number) => Promise<boolean>
  /** Whether it is a small thing that can be made the other way tomorrow (final.ts), and would go at a bare yes of theirs (brain/effect.ts), by the model: with no answer it is none. */
  small: (d: Decision) => Promise<boolean>
  trace: Trace
  log: Log
  now?: () => number
}): Auto {
  const taking = new Map<string, Promise<void>>()
  let isOver = false, sending: string | undefined
  const why = (id: string): string | undefined => {
    const d = decisions.get(id)
    if (!d) return 'it is gone'
    if (isOver || !isHere()) return 'another computer thinks'
    if (isTalking()) return 'they are talking with Chief'
    if (isWith(d.agent) && now() - Date.parse(d.t) < WITH_MS) return 'they are talking with its agent themselves'
    // Recalling picks first, and their own model may pick another seconds later.
    if (picking(id)) return 'Chief is still weighing it'
    return theirs(d, { mode: modes.get(), agent: reader.agent(d.agent), all: decisions.all() })
  }
  const take = async (id: string): Promise<void> => {
    const asked = decisions.get(id)
    if (!asked || why(id) || decisions.busy(id)) return
    // Two things that code cannot know, asked at once: each can only hold it back.
    const [isSmall, waits] = await Promise.all([small(asked), still(id, STILL_MS)])
    if (!isSmall) return void decisions.better(id, { final: true })
    if (!waits || why(id) || decisions.busy(id)) return
    const release = decisions.answering(id)
    try {
      // Its own computer holds them to this very question, and to what was read until now (cable/chiefAnswer.ts).
      const about = await aboutOf(reader, reader.agent(asked.agent), { ...(asked.saw && { saw: asked.saw }) })
      // Every other computer of theirs has to say that nobody answers it there, or has gone out of Auto.
      if (!await devices.take(id, true)) return
      const no = why(id), d = decisions.get(id)
      if (no || !d) return
      const text = autoText(d, d.pick), who = handles(reader.agents()).get(d.agent) ?? 'its agent', machine = reader.agent(d.agent)?.machine
      const step = trace({ kind: 'sent', title: `Chief takes it for them: ${who}`, agent: d.agent, decision: id, in: text, code: ['the mode is Auto, it is a small thing, and it is what the agent itself proposes', ...(d.by === 'own' ? ['their own model picks it too'] : []), `the ${inARow(reader.agent(d.agent)!, decisions.all()) + 1}. for that agent since their own last word to it`] })
      decisions.sending(d.agent, text)
      sending = id
      decisions.tries(id)
      // Never held for an agent at work, or behind what the person types there: by the time these came they had answered it themselves.
      const answer = await devices.send({ agentId: d.agent, text, ...(machine && { machine }), decision: id, about, rests: true }).catch((error: unknown) => ({ ok: false, reason: errorKind(error), held: undefined }))
      trace({ id: step, title: answer.ok ? `${who} has it, as Chief took it for them` : `${who} did not take it, so it is theirs`, ...(!answer.ok && { code: [`nothing is sent again by itself${answer.reason ? `: ${answer.reason}` : ''}`] }) })
      if (answer.ok) decisions.took(id, d.pick, [{ agent: d.agent, ok: true, ...(answer.held && { held: true }) }])
    } finally { sending = undefined; release() }
  }
  /** One after the other: the third in a row is counted before the fourth. */
  let work: Promise<void> = Promise.resolve()
  const look = (id?: string): void => {
    for (const one of id === undefined ? decisions.all().filter(isOpen).map((d) => d.id) : [id]) {
      if (taking.has(one) || why(one)) continue
      const run = work = work.then(() => take(one)).catch((error: unknown) => { log(`auto: one could not be taken: ${errorKind(error)}`) }).finally(() => { taking.delete(one) })
      taking.set(one, run)
    }
  }
  // It may have asked in the middle of its work, and their model had picked before it came to rest.
  const unfollow = reader.follow(({ agent }) => { if (agent.state === 'idle') for (const d of decisions.all()) if (isOpen(d) && d.agent === agent.id) look(d.id) })
  return {
    weighs(d) {
      if (d.id === sending) return SENDING_MS
      if (modes.get() !== 'auto' || !isOpen(d) || d.how !== undefined || d.call !== undefined || d.sent?.length || d.tried || d.brought === 'them' || isAskedAgain(d, decisions.all())) return 0
      const left = Date.parse(d.t) + WEIGHS_MS - now(), agent = reader.agent(d.agent)
      // Theirs, and known to be: its agent proposes none, or nobody picks any more and the pick is another. Their own model is always the last that picks.
      const isTheirs = d.proposed === -1 || ((d.by === 'own' || picking(d.id) === false) && (!isProposed(d) || d.other === true))
      return left > 0 && !isTheirs && never(d) === undefined && (!agent || inARow(agent, decisions.all()) < IN_A_ROW) ? left : 0
    },
    look,
    async close() {
      isOver = true
      unfollow()
      await work
    },
  }
}

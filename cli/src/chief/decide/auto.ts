/**
 * What Chief answers for the person by itself (devices/harness-pro/docs/decision-model.md, "What Auto decides"). No model is asked here: it is five rules, held
 * right before the words go, and what fails one of them is brought to the person as ever.
 */
import { errorKind } from '../../lib/log.js'
import { isIdea, isOpen } from '../brain/check.js'
import type { Decisions } from '../brain/decisions.js'
import { cannotBeUndone } from './final.js'
import { handles } from '../brain/names.js'
import { isUntold, questionsIn } from '../brain/speech.js'
import type { ChiefAgent, Decision, Devices, Log, Mode, Reader, Trace } from '../types.js'
import type { Modes } from './mode.js'

/** So many for one agent with no word of the person's to it in between: then it is theirs again. */
export const IN_A_ROW = 3
/** What it may take waits for nobody until its own model has said: proposing takes 2 s, and that model 5 at most (own.ts). */
export const WEIGHS_MS = 12_000
/** Asked whether its agent still waits, by what was written since. */
const STILL_MS = 5_000

/** What Chief never takes, however sure their model is: what nobody can take back, and what is no question to them alone in words. */
export function never(d: Decision): string | undefined {
  if (isIdea(d)) return "it is an idea of Chief's own"
  if (d.options.length < 2) return 'there is nothing to choose from'
  // A permission prompt stands on the agent's screen as its other questions do.
  if (d.screen !== undefined) return "it stands on its agent's screen"
  if (d.also?.length) return 'more than one agent waits for it'
  if (isUntold(d)) return 'nobody could put it in words'
  // As it was asked, and as they would be asked it.
  if (d.final) return 'the model says that it cannot simply be taken back'
  if (cannotBeUndone(d) || cannotBeUndone({ ...d, question: questionsIn(d.spoken) || d.spoken })) return 'it cannot be taken back'
  return undefined
}
/** Their own model would take it, as surely as those that it had nine in ten right of, and it is what the agent proposes. */
const isSure = (d: Decision): boolean => d.by === 'own' && d.enough === true
const isProposed = (d: Decision): boolean => d.proposed !== undefined && d.proposed >= 0 && d.pick === d.proposed

/** How many Chief took for [agent] since the person's own last word to it. */
export function inARow(agent: ChiefAgent, all: readonly Decision[]): number {
  const since = Date.parse(agent.personAt) || 0
  return all.filter((d) => d.how === 'auto' && d.agent === agent.id && Date.parse(d.called ?? d.t) > since).length
}

/** Why [d] is the person's to decide, or undefined where Chief may take it, by the rules of the page in their order. */
export function theirs(d: Decision, { mode, agent, all }: { mode: Mode; agent: ChiefAgent | undefined; all: readonly Decision[] }): string | undefined {
  if (mode !== 'auto') return 'the mode is not Auto'
  if (d.how !== undefined) return d.how === 'later' ? 'they put it off' : 'it is over'
  if (d.call !== undefined || d.sent?.length) return 'they have answered it'
  if (!agent || agent.state !== 'idle') return 'its agent does not stand still'
  if (!d.message || agent.answered > d.message) return 'somebody has written to its agent since'
  if (!isSure(d)) return 'their own model is not sure of it'
  if (!isProposed(d)) return 'it is not what the agent itself proposes'
  const no = never(d)
  if (no) return no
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

export function openAuto({ reader, decisions, devices, modes, isHere, isTalking, still, small, trace, log, now = Date.now }: {
  reader: Reader
  decisions: Decisions
  devices: Pick<Devices, 'send' | 'take'>
  modes: Pick<Modes, 'get'>
  /** Whether the Chief that thinks is the one of this computer: no other answers. */
  isHere: () => boolean
  /** They talk with Chief, here or at another computer: what is open may be before them. */
  isTalking: () => boolean
  /** Whether its agent still waits, by what was written since. */
  still: (id: string, ms: number) => Promise<boolean>
  /** Whether it is a small thing that can be made the other way tomorrow, by the model (final.ts): with no answer it is none. */
  small: (d: Decision) => Promise<boolean>
  trace: Trace
  log: Log
  now?: () => number
}): Auto {
  const taking = new Map<string, Promise<void>>(), failed = new Set<string>()
  let isOver = false
  const why = (id: string): string | undefined => {
    const d = decisions.get(id)
    if (!d) return 'it is gone'
    if (isOver || !isHere()) return 'another computer thinks'
    if (failed.has(id)) return 'its agent did not take it'
    if (isTalking()) return 'they are talking with Chief'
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
      if (!await devices.take(id)) return
      const no = why(id), d = decisions.get(id)
      if (no || !d) return
      const text = autoText(d, d.pick), who = handles(reader.agents()).get(d.agent) ?? 'its agent', machine = reader.agent(d.agent)?.machine
      const step = trace({ kind: 'sent', title: `Chief takes it for them: ${who}`, agent: d.agent, decision: id, in: text, code: ['the mode is Auto, and their own model is as sure of it as of those that it had nine in ten right of', 'it is what the agent itself proposes, and can be taken back', `the ${inARow(reader.agent(d.agent)!, decisions.all()) + 1}. for that agent since their own last word to it`] })
      decisions.sending(d.agent, text)
      const answer = await devices.send({ agentId: d.agent, text, ...(machine && { machine }), decision: id }).catch((error: unknown) => ({ ok: false, reason: errorKind(error), held: undefined }))
      if (!answer.ok) failed.add(id)
      trace({ id: step, title: answer.ok ? `${who} has it, as Chief took it for them` : `${who} did not take it, so it is theirs`, ...(!answer.ok && { code: [`nothing is sent again by itself${answer.reason ? `: ${answer.reason}` : ''}`] }) })
      if (answer.ok) decisions.took(id, d.pick, [{ agent: d.agent, ok: true, ...(answer.held && { held: true }) }])
    } finally { release() }
  }
  /** One after the other: the third in a row is counted before the fourth. */
  let work: Promise<void> = Promise.resolve()
  return {
    weighs(d) {
      if (modes.get() !== 'auto' || !isOpen(d) || d.how !== undefined || d.call !== undefined || d.sent?.length || failed.has(d.id)) return 0
      const left = Date.parse(d.t) + WEIGHS_MS - now(), isKnown = d.by === 'own' && !(isSure(d) && isProposed(d))
      // Nothing to wait for where their model never was sure enough of one.
      return left > 0 && !isKnown && never(d) === undefined && decisions.all().some((one) => one.enough) ? left : 0
    },
    look(id) {
      for (const one of id === undefined ? decisions.all().filter(isOpen).map((d) => d.id) : [id]) {
        if (taking.has(one) || why(one)) continue
        const run = work = work.then(() => take(one)).catch((error: unknown) => { failed.add(one); log(`auto: one could not be taken: ${errorKind(error)}`) }).finally(() => { taking.delete(one) })
        taking.set(one, run)
      }
    },
    async close() {
      isOver = true
      await work
    },
  }
}

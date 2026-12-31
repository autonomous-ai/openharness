/**
 * What goes on behind a decision that is open already, so that its light waits for none of it: its words said better when no
 * look said them as a person would (sound.ts), what it is about, for when they ask (about.ts), what comes of it where it cannot be taken back
 * (comes.ts), and Chief's own pick, made with
 * what the person chose before (recall.ts).
 */
import { errorKind } from '../../lib/log.js'
import type { Decision, Log, Reader, Step, Trace } from '../types.js'
import { aboutText, readAbout } from './about.js'
import { comesText, lastingOption, readComes } from './comes.js'
import { invented, isIdea, isOpen, unspeakable, yesAndNo } from './check.js'
import type { Decisions } from './decisions.js'
import { shown } from './describe.js'
import { ABOUT_PROMPT, COMES_PROMPT, SAY_PROMPT, type Asking } from './look.js'
import { stamp } from './page.js'
import { failureOf } from './reason.js'
import type { OwnPick } from '../decide/own.js'
import type { Better } from '../decide/recall.js'
import { isOtherPart, tongueOf, type Tongue } from './heard.js'
import { readSaid, reasonOf, sayText, stiff, type Heard } from './sound.js'

/** What its numbers are held to: so many messages of its agent's, up to the one it came from. */
const NEAR = 80
/** The log of the odds from which on a sentence in another tongue is borne out, as in passing.ts. */
const SURE = 2
/** Of that one, for the call that says it better. */
const SAID_CHARS = 2_500

/** Chief's pick for a decision that is open, with the person's own past calls beside it. */
export type Recall = (d: Decision, all: Decision[], signal: AbortSignal) => Promise<Better | undefined>
/** The pick of the model of their own (own.ts): undefined at once where there is none, and later where it gives none. */
export type OwnAsk = (d: Decision, all: readonly Decision[], signal: AbortSignal) => Promise<OwnPick | undefined> | undefined
/** Which option the agent itself proposes (proposes.ts). */
export type Proposes = (asked: { said: string; question: string; options: string[] }, signal: AbortSignal) => Promise<number | undefined>
/** `by` of what the model of their own picked. */
const OWN = 'own'

/** What is known of its words: `isSaid`, they say how it differs from one that was settled, and stay; `first`, what code says before them. */
export type AsHeard = Pick<Heard, 'theirs' | 'tongue'> & { isSaid?: boolean; first?: string }

/** The language that [d] is asked in: its question tells, or else its answers. Said anew in the one of the last they wrote to its agent, the line was in English and all they can choose in Vietnamese (2026-12-31). */
function itsTongue({ question, options, screen }: Decision): Tongue | undefined {
  // What is open on a screen is in the language of that program.
  for (const words of screen === undefined ? [question, options.join(' ')] : []) for (const [its, other] of [['vi', 'en'], ['en', 'vi']] as const) if (isOtherPart(words, other)) return its
  return undefined
}

export function openBetter({ reader, decisions, ask, recall, own, proposes, picked, trace, log, signal }: {
  reader: Reader
  decisions: Decisions
  ask: Asking
  /** Without these the look's pick stands. */
  recall?: Recall
  own?: OwnAsk
  proposes?: Proposes
  /** Of one the last that was asked has picked, or failed: nobody picks another any more. */
  picked?: (id: string) => void
  trace: Trace
  log: Log
  signal: AbortSignal
}) {
  const later = new Set<Promise<void>>(), picking = new Map<string, boolean>()
  const meanwhile = (work: Promise<void>): void => {
    const one = work.catch((error: unknown) => { if (!signal.aborted) log(`[chief] think: a decision could not be said or picked better (${errorKind(error)})`) }).finally(() => { later.delete(one) })
    later.add(one)
  }

  /** No look said it as a person would: it is asked for once more, and stays as it is when that is no better. */
  const sayBetter = async (d: Decision, cause: string | undefined, { isSaid, first, ...heard }: AsHeard): Promise<void> => {
    if (isSaid) return
    const held = { ...heard, options: d.options, topic: d.topic }
    const isFirst = first !== undefined && d.spoken.startsWith(`${first} `), bare = isFirst ? { ...d, spoken: d.spoken.slice(first.length + 1) } : d
    const why = stiff(bare.spoken, held)
    if (!why) return
    const near = await reader.read(d.agent, { before: d.message + 1, limit: NEAR })
    const text = sayText({ decision: bare, why, asked: near.at(-1)?.n === d.message ? shown(near.at(-1)!, SAID_CHARS) : undefined, tongue: heard.tongue })
    const step = trace({ kind: 'check', title: `Saying ${d.id} better`, agent: d.agent, decision: d.id, ...(cause && { from: [cause] }), in: text, prompt: SAY_PROMPT, code: [`It could be said better: ${why}.`] })
    const began = Date.now()
    try {
      const { text: out, ...run } = await ask.say(text, signal, trace.words?.(step))
      const said = readSaid(out)
      const texts = [...near.map((m) => `${m.text} ${stamp(m.at)}`), d.question, ...d.options, ...d.facts]
      const unknown = said && invented(said.spoken, texts)
      const bad = !said ? 'It gave nothing that can be read.' : unknown ? `It says ${unknown}, which no message says.` : unspeakable(said.spoken) ?? stiff(said.spoken, held)
      const all = said && (isFirst ? `${first} ${said.spoken}` : said.spoken)
      const kept = said && !bad ? decisions.better(d.id, { spoken: all, ...yesAndNo(said, said.spoken, d.options) }) : undefined
      const is = kept !== undefined && kept.spoken === all
      trace({
        id: step, title: is ? `Said better: ${all}` : `${d.id} is said as it was`, ms: Date.now() - began, runs: [{ ...run, out, ...(!said && { failed: 'unreadable' }) }],
        code: [`It could be said better: ${why}.`, is ? `They hear: "${all}"` : bad ? `Not kept: ${bad}` : 'They have heard it already, or it is over, so its words stay.'],
      })
    } catch (error) {
      if (signal.aborted) return
      const failed = failureOf(error)
      trace({ id: step, title: `${d.id} is said as it was`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed }] })
    }
  }

  /** What it is about is asked for twice at most; with neither good, the model says it when they ask. */
  const tellAbout = async (d: Decision, cause: string | undefined, { tongue = tongueOf(d.spoken) }: AsHeard): Promise<void> => {
    const near = await reader.read(d.agent, { before: d.message + 1, limit: NEAR })
    const text = aboutText(d, near, tongue), known = [...near.map((m) => `${m.text} ${stamp(m.at)}`), d.question, ...d.options, ...d.facts, d.spoken]
    const step = trace({ kind: 'check', title: `Writing down what ${d.id} is about`, agent: d.agent, decision: d.id, ...(cause && { from: [cause] }), in: text, prompt: ABOUT_PROMPT, code: ['It is for when they ask what that is, or what it is for.'] })
    const began = Date.now(), code: string[] = [], runs: NonNullable<Step['runs']> = []
    const end = (title: string): void => { trace({ id: step, title, ms: Date.now() - began, runs, code: ['It is for when they ask what that is, or what it is for.', ...code] }) }
    for (let tries = 1; tries <= 2; tries++) {
      try {
        const { text: out, ...run } = await ask.about(text, signal, trace.words?.(step))
        const read = readAbout(out, known, d.spoken, tongue, Date.now())
        runs.push({ ...run, out, ...('bad' in read && { failed: 'unreadable' as const }) })
        if ('about' in read) {
          if (decisions.better(d.id, { about: read.about })) code.push(`They hear: "${read.about}"`)
          else code.push('It is over by now.')
          return end(`What ${d.id} is about: ${read.about}`)
        }
        code.push(`Not kept: ${read.bad}.`)
      } catch (error) {
        if (signal.aborted) return
        runs.push({ out: '', ms: Date.now() - began, failed: failureOf(error) })
      }
    }
    end(`What ${d.id} is about is said by the model, should they ask`)
  }

  /** What comes of it once they choose what cannot be taken back, for the question before their second yes. With none told that is asked without it. */
  const tellComes = async (d: Decision, cause: string | undefined, { tongue = tongueOf(d.spoken) }: AsHeard): Promise<void> => {
    const option = isIdea(d) ? undefined : lastingOption(d, reader.agents().map(({ name }) => name))
    const at = option === undefined ? undefined : (await reader.read(d.agent, { before: d.message + 1, limit: 1 })).at(-1)
    if (option === undefined || at?.n !== d.message || at.from !== 'agent') return
    const told = { wrote: at.text, question: d.question, tongue }, text = comesText({ ...told, option: d.options[option]! }), began = Date.now()
    const its = { kind: 'check' as const, agent: d.agent, decision: d.id, ...(cause && { from: [cause] }), in: text, prompt: COMES_PROMPT }, none = `Its agent does not say what comes of ${d.id}`
    try {
      const { text: out, ...run } = await ask.comes(text, signal), read = readComes(out, { ...told, now: Date.now() })
      const isBorne = 'comes' in read && (!read.isOther || await ask.borne(`${text}\n\nThe sentence: "${read.comes}"`, signal) >= SURE)
      const kept = isBorne && decisions.better(d.id, { comes: { option, said: read.comes } })
      trace({ ...its, title: kept ? `What comes of ${d.id}: ${read.comes}` : none, ms: Date.now() - began, runs: [{ ...run, out }], code: [kept ? 'It is said with the question before their second yes.' : 'bad' in read ? `Not kept: ${read.bad}.` : isBorne ? 'It is over by now.' : 'Not kept: its agent\'s words do not bear it out for sure.'] })
    } catch (error) {
      if (!signal.aborted) trace({ ...its, title: none, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed: failureOf(error) }] })
    }
  }

  /** What the agent itself proposes, from the message that [d] came from. Undefined where that is not here, or nobody could say. */
  const itsProposal = async (d: Decision, until: AbortSignal): Promise<number | undefined> => {
    const at = proposes && (await reader.read(d.agent, { before: d.message + 1, limit: 1 })).at(-1)
    return at && at.n === d.message && at.from === 'agent' ? await proposes({ said: at.text, question: d.question, options: d.options }, until) : undefined
  }

  /** Chief's own pick, written down before they answer: by the model of their own where there is one, else by Chief's, both with what they chose before beside the
   *  question. The looks never see a past call: what someone tends to choose is no reason to ask them less. */
  const pickBetter = async (d: Decision, cause: string | undefined, over: () => void): Promise<void> => {
    if (!recall && !own) return
    // Once they have answered, nobody asks what Chief would have picked.
    const answered = new AbortController(), until = AbortSignal.any([signal, answered.signal])
    const unfollow = decisions.follow(() => { const now = decisions.get(d.id); if (!now || !isOpen(now)) answered.abort() })
    const ofLooks = { pick: d.pick, why: d.why }, named = (option: number): string => `"${d.options[option]}"`, tongue = tongueOf(d.spoken)
    const beside = ({ beside: n }: Better): string => (n === 1 ? 'one of their own past calls' : `${n} of their own past calls`)
    const ofLook = (pick: number): string => (ofLooks.pick < 0 ? 'No look picked one.' : pick === ofLooks.pick ? 'The look would have picked the same.' : `The look would have picked ${named(ofLooks.pick)}.`)
    let step: string | undefined
    const show = (pick: number, code: string[]): void => {
      step = trace({ ...(step && { id: step }), kind: 'decision', title: `Chief would choose ${named(pick)} for ${d.id}`, agent: d.agent, decision: d.id, ...(cause && { from: [cause] }), code })
    }
    try {
      const proposed = await itsProposal(d, until), asked = proposed === undefined ? d : { ...d, proposed }
      if (proposed !== undefined) decisions.better(d.id, { proposed })
      const first = proposed === undefined ? [] : [proposed < 0 ? 'The agent itself proposes none of them.' : `The agent itself proposes ${named(proposed)}.`]
      const recalling = recall?.(asked, decisions.all(), until) ?? Promise.resolve(undefined)
      const asking = own?.(asked, decisions.all(), until)
      // A model of their own may take seconds, or give nothing in the end: what recalling picks stands until then. Where that fails it does so below.
      let isWaited = asking !== undefined
      recalling.then((found) => { if (found && isWaited && !signal.aborted) decisions.better(d.id, { pick: found.pick, why: found.pick === ofLooks.pick ? ofLooks.why : '', beside: found.beside, other: found.isOther || undefined }) }, () => {})
      const theirs = await asking
      isWaited = false
      if (theirs && !signal.aborted) {
        // The why is that of whoever picks the same: a model of theirs gives none.
        const ofLook_ = theirs.pick === ofLooks.pick ? ofLooks.why : ''
        const sure = Math.round(theirs.sure * 100) / 100
        const lines = (why: string, found?: Better): string[] => [
          ...first, `Their own model would take ${named(theirs.pick)}, ${Math.round(sure * 100)}% sure${theirs.isOther ? ', and finds it likelier that they want something else' : ''}.`,
          ...(found ? [`With ${beside(found)} beside the question Chief's model would take ${found.pick === theirs.pick ? 'the same' : named(found.pick)}.`] : []), ofLook(theirs.pick),
          `${why ? `Why: ${why}` : 'There is no why: a model of theirs gives none.'} They hear it only when they ask.`,
        ]
        // At once: who answers within seconds is told by it too, which of the two was right.
        if (!decisions.better(d.id, { pick: theirs.pick, by: OWN, sure, other: theirs.isOther || undefined, why: ofLook_, beside: undefined })) return
        over()
        show(theirs.pick, lines(ofLook_))
        const found = await recalling
        if (!found || signal.aborted || !decisions.better(d.id, { recalled: found.pick })) return
        const why = found.pick === theirs.pick && !ofLook_ ? reasonOf([await found.why()], 'pick', tongue) : ofLook_
        if (!signal.aborted && (why === ofLook_ || decisions.better(d.id, { why }))) show(theirs.pick, lines(why, found))
        return
      }
      const found = await recalling
      if (!found || signal.aborted) return
      const isSame = found.pick === ofLooks.pick, lines = (last: string): string[] => [
        ...first, ...(asking ? ['Their own model gave none.'] : []), `It read ${beside(found)} beside the question. They hear it only when they ask.`, ofLook(found.pick), last,
      ]
      // The pick at once, and its why once that is there: they hear neither before they ask.
      if (!decisions.better(d.id, { pick: found.pick, why: isSame ? ofLooks.why : '', beside: found.beside, other: found.isOther || undefined })) return show(found.pick, lines('They had answered it by then, so the look\'s pick stays on record.'))
      over()
      const why = isSame ? ofLooks.why : reasonOf([await found.why()], 'pick', tongue)
      if (signal.aborted) return
      if (!isSame) decisions.better(d.id, { why })
      show(found.pick, lines(`Why: ${why}`))
    } finally { unfollow() }
  }

  return {
    /** [d] was just opened, in the step [cause]. [heard]: what the person wrote of it, and in which language. */
    begin(d: Decision, cause?: string, asked: AsHeard = {}): void {
      // What code says before it is in the language they wrote in.
      const tongue = (asked.first === undefined ? itsTongue(d) : undefined) ?? asked.tongue, heard = { ...asked, ...(tongue && { tongue }) }
      meanwhile(sayBetter(d, cause, heard))
      meanwhile(tellAbout(d, cause, heard))
      meanwhile(tellComes(d, cause, heard))
      picking.set(d.id, true)
      // Its why is asked for behind that, and is no part of it.
      const over = (): void => {
        if (!picking.get(d.id)) return
        picking.set(d.id, false)
        if (!signal.aborted) picked?.(d.id)
      }
      meanwhile(pickBetter(d, cause, over).finally(over))
    },
    /** Whether somebody may still pick another: recalling, or behind it a model of their own, which may take seconds. Undefined where none was asked here. */
    isPicking: (id: string): boolean | undefined => picking.get(id),
    /** What was open before Chief started, or before there was such a thing, has nothing written down of what it is about. */
    fill(): void {
      for (const d of decisions.all()) if (isOpen(d) && !d.about) meanwhile(tellAbout(d, undefined, {}))
    },
    /** Once all of it is over. */
    done: async (): Promise<void> => { await Promise.all(later) },
  }
}

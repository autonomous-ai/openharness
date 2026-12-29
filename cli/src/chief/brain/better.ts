/**
 * What goes on behind a decision that is open already, so that its light waits for none of it: its words said better when no
 * look said them as a person would (sound.ts), what it is about, for when they ask (about.ts), and Chief's own pick, made with
 * what the person chose before (recall.ts).
 */
import { errorKind } from '../../lib/log.js'
import type { Decision, Log, Reader, Step, Trace } from '../types.js'
import { aboutText, readAbout } from './about.js'
import { invented, isOpen, unspeakable, yesAndNo } from './check.js'
import type { Decisions } from './decisions.js'
import { shown } from './describe.js'
import { ABOUT_PROMPT, SAY_PROMPT, type Asking } from './look.js'
import { stamp } from './page.js'
import { failureOf } from './reason.js'
import type { Better } from './recall.js'
import { tongueOf } from './heard.js'
import { readSaid, reasonOf, sayText, stiff, type Heard } from './sound.js'

/** What its numbers are held to: so many messages of its agent's, up to the one it came from. */
const NEAR = 80
/** Of that one, for the call that says it better. */
const SAID_CHARS = 2_500

/** Chief's pick for a decision that is open, with the person's own past calls beside it. */
export type Recall = (d: Decision, all: Decision[], signal: AbortSignal) => Promise<Better | undefined>

/** What is known of its words: `isSaid`, they say how it differs from one that was settled, and stay; `first`, what code says before them. */
export type AsHeard = Pick<Heard, 'theirs' | 'tongue'> & { isSaid?: boolean; first?: string }

export function openBetter({ reader, decisions, ask, recall, trace, log, signal }: {
  reader: Reader
  decisions: Decisions
  ask: Asking
  /** Without it the look's pick stands. */
  recall?: Recall
  trace: Trace
  log: Log
  signal: AbortSignal
}) {
  const later = new Set<Promise<void>>()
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
    const near = (await reader.read(d.agent, { before: d.message + 1, limit: NEAR })).filter((m) => m.from !== 'tool')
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
    const near = (await reader.read(d.agent, { before: d.message + 1, limit: NEAR })).filter((m) => m.from !== 'tool')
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

  /** Chief's own pick, made with what they chose before beside the question and written down before they answer. The looks
   *  never see a past call: what someone tends to choose is no reason to ask them less. */
  const pickBetter = async (d: Decision, cause?: string): Promise<void> => {
    if (!recall) return
    // Once they have answered, nobody asks what Chief would have picked.
    const over = new AbortController()
    const unfollow = decisions.follow(() => { const now = decisions.get(d.id); if (!now || !isOpen(now)) over.abort() })
    const found = await recall(d, decisions.all(), AbortSignal.any([signal, over.signal])).finally(unfollow)
    if (!found || signal.aborted) return
    const before = d.pick
    const calls = found.beside === 1 ? 'one of their own past calls' : `${found.beside} of their own past calls`
    const why = reasonOf([found.why, ...(found.pick === before ? [d.why] : [])], 'pick', tongueOf(d.spoken))
    const kept = decisions.better(d.id, { pick: found.pick, why, beside: found.beside })
    trace({
      kind: 'decision', title: `Chief would choose "${d.options[found.pick]}" for ${d.id}`, agent: d.agent, decision: d.id, ...(cause && { from: [cause] }),
      code: [
        `It thought about it with ${calls} beside the question. They hear it only when they ask.`,
        found.pick === before ? 'The look would have picked the same.' : `The look would have picked "${d.options[before]}".`,
        kept ? `Why: ${why}` : 'They had answered it by then, so the look\'s pick stays on record.',
      ],
    })
  }

  return {
    /** [d] was just opened, in the step [cause]. [heard]: what the person wrote of it, and in which language. */
    begin(d: Decision, cause?: string, heard: AsHeard = {}): void {
      meanwhile(sayBetter(d, cause, heard))
      meanwhile(tellAbout(d, cause, heard))
      meanwhile(pickBetter(d, cause))
    },
    /** What was open before Chief started, or before there was such a thing, has nothing written down of what it is about. */
    fill(): void {
      for (const d of decisions.all()) if (isOpen(d) && !d.about) meanwhile(tellAbout(d, undefined, {}))
    },
    /** Once all of it is over. */
    done: async (): Promise<void> => { await Promise.all(later) },
  }
}

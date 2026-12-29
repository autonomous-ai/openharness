/**
 * The second thought: behind a quick answer that needed more than Talk was given, the same question goes to one call that
 * reasons over the agents' own messages. What it finds is said once, in one sentence, while the person is still at it. It
 * finds nothing most of the time, and then nobody hears of it.
 *
 * It is apart from the answer: it begins once that is said, works on its own, and ends at the person's next word or touch.
 */
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Trace } from '../types.js'
import { alike } from './check.js'
import { content, within, wrongTongue, type Tongue } from './heard.js'
import { handles, mentioned, SURE } from './names.js'
import type { Notes } from './notes.js'
import { freshPage, stamp } from './page.js'
import { prompt } from './prompts.js'
import { LookFailed, type Reasoning } from './reason.js'
import { sayable, withoutClaims } from './speech.js'
import { untraced } from './steps.js'

/** From the quick answer on: later than this they are at something else. */
export const SECOND_MS = 20_000
const AGENTS = 4
const MESSAGES = 14
const MESSAGE_LETTERS = 1_200
/** About 10,000 tokens, of which the server reads the last in under two seconds. */
const LETTERS = 34_000
const PAGE_LETTERS = 3_000
const SAY_LETTERS = 170
/** From here on it says what they have just heard. */
const SAME = 0.75

/** A quick answer, as it was given. */
export interface Answered {
  heard: string
  answer: string
  /** The clip it was said in. */
  clip: number
  /** The microphone opened after it. */
  listen: boolean
  tongue: Tongue
  /** What they had just been asked. */
  asked?: Decision
  /** They asked what Chief would do. */
  view: boolean
  /** The step it was given in. */
  step: string
}

export interface Second {
  after(answered: Answered): void
  /** A clip came to its end, or was cut. */
  played(clip: number, whole: boolean): void
  /** They spoke, touched, went quiet or left: what is not said by now is not said. */
  drop(): void
}

const PREFIX = { adds: { en: 'One more thing:', vi: 'Thêm một điều:' }, changes: { en: 'I was wrong:', vi: 'Nói lại cho đúng:' } } as const

/** What the model found, as it can be said, or why it is not said: [why] is for whoever watches. */
export function readSecond(written: string, { answer, tongue, source }: { answer: string; tongue: Tongue; source: string }): { say: string } | { not: 'nothing' | 'unreadable' | 'unsayable' | 'said already'; why: string } {
  const not = (what: 'nothing' | 'unreadable' | 'unsayable' | 'said already', why: string): { not: typeof what; why: string } => ({ not: what, why })
  let found: { verdict?: unknown; say?: unknown }
  try { found = JSON.parse(written.slice(written.indexOf('{'), written.lastIndexOf('}') + 1)) as typeof found } catch { return not('unreadable', 'what it wrote is not in the form it was asked for') }
  if (found?.verdict === 'nothing') return not('nothing', 'it found nothing that changes the answer')
  if (found?.verdict !== 'adds' && found?.verdict !== 'changes') return not('unreadable', 'it did not say whether it adds or changes anything')
  const say = typeof found.say === 'string' ? sayable(found.say, SAY_LETTERS).replace(/^(?:one more thing|also|actually|correction|thêm một điều|à)[:,]?\s+/iu, '') : ''
  // One sentence of what was found: no question, no claim that something was done, no number that nobody wrote.
  if (!say || say.endsWith('…')) return not('unsayable', say ? 'held back: too long to say in one breath' : 'it gave no sentence to say')
  if (say.includes('?')) return not('unsayable', 'held back: it asks instead of telling')
  if (withoutClaims(say, { acting: true }).claimed) return not('unsayable', 'held back: it says that something was sent or done, and nothing was')
  if (wrongTongue(say, tongue)) return not('unsayable', 'held back: it is in the other language')
  const invented = (say.match(/\d+(?:[.,:]\d+)*/g) ?? []).find((n) => !source.includes(n))
  if (invented) return not('unsayable', `held back: it says ${invented}, which is in no message`)
  if (found.verdict === 'adds' && (alike(say, answer) >= SAME || within(say, answer))) return not('said already', 'held back: it is what they had just heard')
  return { say: `${PREFIX[found.verdict][tongue]} ${say}` }
}

/** One call to the model, with room to think. */
export type Reason = (options: { system: string; text: string; signal: AbortSignal; onWords?: (soFar: string) => void }) => Promise<Reasoning>
/** What it may think and write: half of its time, at the speed our server writes. */
export const SECOND_TOKENS = { thinking: 1_500, maxTokens: 2_200 }

export function openSecond({ reader, notes, reason, say, log, now = Date.now, trace = untraced }: {
  reader: Reader
  notes: Notes
  reason: Reason
  /** Says it, if the Pro takes it. [from]: the step it came of. */
  say: (text: string, listen: boolean, from: string) => Promise<boolean>
  log: Log
  now?: () => number
  trace?: Trace
}): Second {
  let current: { stop: AbortController; clip: number; over: (whole: boolean) => void } | undefined
  /** The last clip that ended: a short one may before this has begun. */
  let ended: { clip: number; whole: boolean } | undefined

  /** The agents this is about: those they were asked for, those they or Chief named, and where its words were written. */
  const about = async ({ heard, answer, asked }: Answered): Promise<ChiefAgent[]> => {
    const agents = reader.agents().filter((agent) => agent.state !== 'gone')
    const weight = new Map<string, number>()
    const add = (id: string, by: number): void => { weight.set(id, (weight.get(id) ?? 0) + by) }
    for (const id of asked ? [asked.agent, ...asked.also?.map((side) => side.agent) ?? []] : []) add(id, 6)
    for (const { agent, score } of mentioned(agents, heard)) add(agent.id, score >= SURE ? 5 : 1)
    for (const { agent, score } of mentioned(agents, answer)) add(agent.id, score >= SURE ? 3 : 1)
    const words = [...new Set(content(`${heard} ${answer}`))].sort((a, b) => b.length - a.length).slice(0, 5)
    for (const hits of await Promise.all(words.map((word) => reader.search(word, { limit: 8 })))) for (const { agent } of hits) add(agent.id, 1)
    const found = agents.filter((agent) => weight.has(agent.id)).sort((a, b) => weight.get(b.id)! - weight.get(a.id)! || (a.at < b.at ? 1 : -1))
    return (found.length ? found : agents.sort((a, b) => (a.at < b.at ? 1 : -1))).slice(0, AGENTS)
  }

  const line = (message: ChiefMessage): string => {
    const words = message.text.trim(), cut = words.length > MESSAGE_LETTERS ? `${words.slice(0, 500)} … ${words.slice(-(MESSAGE_LETTERS - 500))}` : words
    return `#${message.n} ${stamp(message.at)} ${{ person: 'THE PERSON', agent: 'the agent', other: 'another agent or a program', tool: 'ran', harness: 'notice' }[message.from]}: ${cut.replace(/\n+/g, '\n  ')}`
  }

  const compose = async (answered: Answered): Promise<string> => {
    const { heard, answer, asked, view, tongue } = answered
    const names = handles(reader.agents())
    const parts: string[] = []
    let room = LETTERS
    for (const agent of await about(answered)) {
      const head = `=== ${names.get(agent.id)} · ${agent.engine} on ${agent.machineName}, ${agent.state} since ${stamp(agent.at)}`
      const said = (await reader.read(agent.id, { limit: MESSAGES * 2 })).filter((message) => message.from !== 'tool').slice(-MESSAGES).map(line)
      const kept: string[] = []
      let left = Math.floor(room / 2) - head.length
      for (const one of said.toReversed()) {
        if ((left -= one.length + 1) < 0 && kept.length) break
        kept.unshift(one)
      }
      const part = [head, ...kept].join('\n')
      room -= part.length
      parts.push(part)
    }
    const rules = notes.rules()
    return [
      `It is ${stamp(now())}.`,
      `The page, Chief's own notes:\n${freshPage(notes.page(), now()).slice(0, PAGE_LETTERS) || 'nothing yet'}`,
      ...(rules.length ? [`How they want things done:\n${rules.map((rule) => `- ${rule}`).join('\n')}`] : []),
      `What the agents wrote:\n\n${parts.join('\n\n')}`,
      ...(asked ? [`They are deciding this: ${asked.question} Options: ${asked.options.join(' or ')}. They were told: "${asked.spoken}"${asked.facts.length ? ` Known: ${asked.facts.join('; ')}` : ''}`] : []),
      `They asked: "${heard}"\nThe quick answer they heard: "${answer}"\n${view ? 'They asked for your view.' : 'They did not ask for your view.'}\nWrite "say" in ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`,
    ].join('\n\n')
  }

  const think = async (answered: Answered, stop: AbortController, whole: Promise<boolean>): Promise<void> => {
    const since = now()
    const text = await compose(answered)
    const step = trace({ kind: 'talk', title: `Thinking on behind the answer: ${answered.heard}`, from: [answered.step], prompt: 'second', in: text, ...(answered.asked && { decision: answered.asked.id }) })
    const over = (title: string, code: string, runs?: Array<{ thought?: string; out: string; ms: number; tokens?: number; failed?: string }>): void => { trace({ id: step, title, ms: now() - since, code: [code], ...(runs && { runs }) }) }
    let written: Reasoning
    try {
      written = await reason({ system: prompt('second'), text, signal: stop.signal, onWords: trace.words?.(step) })
    } catch (error) {
      const failed = error instanceof LookFailed ? error.kind : errorKind(error)
      over('No second thought', stop.signal.aborted ? 'they had gone on, or 20 seconds were over' : `the model gave none: ${failed}`, [{ out: '', ms: now() - since, failed }])
      throw error
    }
    const { text: out, thought, ms, tokens } = written
    const runs = [{ ...(thought && { thought }), out, ms, ...(tokens && { tokens }) }]
    const read = readSecond(out, { ...answered, source: `${text} ${answered.heard}` })
    const took = now() - since
    if ('not' in read) {
      over('Thought on, and says nothing more', read.why, runs)
      return log(`second: ${read.not}, in ${took} ms`)
    }
    // Never over the answer it follows, and not at all when they cut that off.
    const heard = await whole
    if (!heard || stop.signal.aborted) {
      over(`Thought on, too late: ${read.say}`, 'held back: they had gone on, or cut the answer off', runs)
      return log(`second: found something in ${took} ms, and they had gone on`)
    }
    over(`Thought on: ${read.say}`, 'it changes or adds to the answer, and they are still there: said once', runs)
    log(await say(read.say, answered.listen, step) ? `second: said, in ${took} ms` : `second: found something in ${took} ms, and the Pro did not take it`)
  }

  const drop = (): void => {
    const was = current
    current = undefined
    was?.stop.abort()
    was?.over(false)
  }

  return {
    after(answered) {
      drop()
      const stop = new AbortController()
      let over: (whole: boolean) => void = () => {}
      const whole = new Promise<boolean>((done) => { over = done })
      const mine = current = { stop, clip: answered.clip, over }
      if (ended?.clip === answered.clip) over(ended.whole)
      const late = setTimeout(() => { if (current === mine) drop() }, SECOND_MS)
      think(answered, stop, whole)
        .catch((error) => { if (!stop.signal.aborted) log(`second: none came: ${error instanceof LookFailed ? error.kind : errorKind(error)}`) })
        .finally(() => {
          clearTimeout(late)
          if (current === mine) current = undefined
        })
    },
    played(clip, whole) {
      ended = { clip, whole }
      if (current?.clip === clip) current.over(whole)
    },
    drop,
  }
}

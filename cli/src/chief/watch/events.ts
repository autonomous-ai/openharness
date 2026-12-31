/**
 * Steps joined to what the person can follow: one thing that came in, and all that came of it (devices/harness-pro/docs/
 * chief.md, "Watching it"). An event begins with what came in: an agent stopped or asked, the person spoke, touched the Pro
 * or typed to an agent, Chief began a talk, news of several agents. What names a step of it in `from` is in it too.
 */
import { aloud } from '../brain/speech.js'
import type { Decision } from '../types.js'
import { lastOf, nearest, plain, pointOf, short } from './plain.js'
import type { Brief, ChiefEvent, Now } from './protocol.js'
import { partsOf, tookFrom } from './time.js'

/** What is said of an agent within this of its own words came of them, where it names nothing. */
const SOON_MS = 2 * 60_000
/** A message that is about to be looked at is being read for this long at most. */
const READING_MS = 15_000
const AGREE = 2
const LOOKS = 3

/** What a decision's step is of, by the titles Chief's parts give it (brain/steps.ts, brain/think.ts). */
type Act = 'opened' | 'typed' | 'decided' | 'later' | 'back' | 'closed' | 'refused' | 'outcome' | 'stays'
const ACTS: Array<[RegExp, Act]> = [
  [/^(?:Opened|An idea of its own)\b/, 'opened'], [/^They answered .* at the keyboard:/s, 'typed'], [/^They decided for\b/, 'decided'], [/^Put off\b/, 'later'], [/^Back after\b/, 'back'],
  [/^(?:No longer waits|Closed|Answered:)/, 'closed'], [/^(?:Not opened|Held back|Taken back|Took \S+ back)\b/, 'refused'], [/^What came of\b/, 'outcome'],
]
export const actOf = (title: string): Act => ACTS.find(([shape]) => shape.test(title))?.[1] ?? 'stays'
const after = (title: string): string => title.slice(title.indexOf(':') + 1).trim()
const unquoted = (text: string): string => text.replace(/^["“](.*)["”]$/s, '$1')
const listed = (names: string[], most = 3): { text: string; more: number } => {
  const shown = names.slice(0, most), more = names.length - shown.length
  return { more, text: more ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? 'your agents' }
}

/** "Later" is a goodbye, and a talk taken over at another Pro is lost to this one. */
const ENDS = { silence: 'silence', goodbye: 'goodbye', later: 'goodbye', touch: 'tap', lost: 'lost', elsewhere: 'lost' } as const satisfies Record<NonNullable<Brief['ended']>, ChiefEvent['talkEnds']>

/** What a middle is of, from how many it is one, and what a person feels of a wait. */
const LAST_SAID = 50
const ENOUGH = 4
const FELT_MS = 300
/** They open the page right after a talk. */
const JUST_MS = 2 * 60_000

export interface Known {
  brief(step: string): Brief | undefined
  decision(id: string): Decision | undefined
  name(agent: string): string
  /** Whether a step has begun and not landed. */
  isLive(step: Brief): boolean
  now(): number
}

export class Events {
  private readonly eventOf = new Map<string, string>()
  private readonly stepsOf = new Map<string, string[]>()
  /** By time, the oldest first. */
  private order: string[] = []
  /** The last event of each agent's own words, and of each decision's opening. */
  private readonly wrote = new Map<string, string>()
  private readonly opened = new Map<string, string>()
  /** Each writing of a project on the page, with the one before it: what changed is what it noted. */
  private readonly pages = new Map<string, string>()
  private readonly before = new Map<string, string>()
  /** The events of each talk, by time. */
  private readonly talks = new Map<string, string[]>()
  /** What Chief said, by time. */
  private said: string[] = []

  constructor(private readonly known: Known) {}

  clear(): void {
    for (const map of [this.eventOf, this.stepsOf, this.wrote, this.opened, this.pages, this.before, this.talks]) map.clear()
    this.said = []
    this.order = []
  }

  /** From all there is, by time: what a step came from may be in a file that was read after its own. */
  rebuild(steps: Iterable<Brief>): void {
    this.clear()
    for (const step of steps) this.add(step)
  }

  /** The event a step is in, new to it or added to. Undefined for one that is part of none. */
  add(step: Brief): string | undefined {
    const had = this.eventOf.get(step.id)
    // The words of a microphone that opened say only at their end which talk they are in.
    if (had !== undefined) { this.inTalk(step, had); return had }
    const id = this.place(step)
    if (id === undefined) return undefined
    this.eventOf.set(step.id, id)
    if (id === step.id) {
      this.stepsOf.set(id, [])
      const at = this.order.findLastIndex((one) => (this.known.brief(one)?.at ?? '') <= step.at) + 1
      this.order.splice(at, 0, id)
    }
    this.stepsOf.get(id)!.push(step.id)
    this.inTalk(step, id)
    if (step.kind === 'page') {
      const last = this.pages.get(step.title.toLowerCase())
      if (last !== undefined) this.before.set(step.id, last)
      this.pages.set(step.title.toLowerCase(), step.id)
    }
    if (step.kind === 'said') this.said.push(step.id)
    if (step.kind === 'message' && step.agent) this.wrote.set(step.agent, id)
    if (step.kind === 'decision' && step.decision && ['opened', 'back'].includes(actOf(step.title))) this.opened.set(step.decision, id)
    return id
  }

  /** Of the answer in [steps]: its parts, each beside the middle of the last answers but it. */
  private tookIn(steps: Brief[]): ChiefEvent['took'] {
    const partsIn = (said: Brief | undefined): ReturnType<typeof partsOf> => (said && !said.title.startsWith('Not said') ? partsOf(tookFrom(said, (id) => this.known.brief(id))) : undefined)
    const own = steps.find((step) => step.kind === 'said' && partsIn(step)), parts = partsIn(own)
    if (!parts) return undefined
    const others = this.said.slice(-LAST_SAID).flatMap((id) => (id === own!.id ? [] : partsIn(this.known.brief(id)) ?? []))
    return (['heard', 'thought', 'voice'] as const).map((what) => {
      const ms = parts[what], middle = others.map((one) => one[what]).sort((a, b) => a - b)[others.length >> 1] ?? 0
      return { what, ms, ...(others.length >= ENOUGH && ms > middle * 2 && ms - middle >= FELT_MS ? { slow: true as const } : {}) }
    })
  }

  /** The newest talk, while it is on under the Chief that runs [since], or for a while after; none in which they said nothing. */
  talk(since: string): Now['talk'] {
    const talk = [...this.talks.keys()].flatMap((id) => this.known.brief(id) ?? []).reduce<Brief | undefined>((last, one) => (!last || one.at > last.at ? one : last), undefined)
    if (!talk || (talk.ended === undefined ? talk.at < since : this.known.now() - Date.parse(talk.at) - (talk.ms ?? 0) > JUST_MS)) return undefined
    const steps = this.talks.get(talk.id)!.flatMap((event) => this.steps(event)).flatMap((step) => this.known.brief(step) ?? [])
    const turns = steps.filter((step) => step.kind === 'heard' && step.words !== undefined).length
    return turns ? { id: talk.id, at: talk.at, turns, sent: steps.filter((step) => step.kind === 'sent' && !/\bnot\b/.test(step.title)).length } : undefined
  }

  private inTalk(step: Brief, event: string): void {
    const talk = step.kind === 'conversation' ? step.id : step.talk
    if (!talk) return
    const its = this.talks.get(talk) ?? []
    if (its.includes(event)) return
    const at = (id: string): string => this.known.brief(id)?.at ?? ''
    this.talks.set(talk, [...its, event].sort((a, b) => at(a).localeCompare(at(b))))
  }

  /** The events that read differently for [step]: its own, and of a talk its first and its last. */
  changedBy(step: string): string[] {
    const own = this.eventOf.get(step), brief = this.known.brief(step), talk = brief?.kind === 'conversation' ? step : brief?.talk
    const its = (talk && this.talks.get(talk)) || []
    // One that came last takes the end from the one before it.
    return [...new Set([own, its[0], ...its.slice(-2)])].filter((id) => id !== undefined)
  }

  private place(step: Brief): string | undefined {
    const from = [...new Set((step.from ?? []).flatMap((id) => this.eventOf.get(id) ?? []))]
    const near = (): string => {
      const id = step.agent && this.wrote.get(step.agent), brief = id && this.known.brief(id)
      return brief && Date.parse(step.at) - Date.parse(brief.at) < SOON_MS ? brief.id : step.id
    }
    switch (step.kind) {
      case 'message': case 'heard': case 'touch': return step.id
      // The tap that began it is there by itself.
      case 'conversation': return step.began === 'chief' ? step.id : undefined
      case 'think': return from.length === 1 ? from[0] : step.id
      case 'held': return (step.decision && this.opened.get(step.decision)) || from[0]
      case 'decision': {
        const act = actOf(step.title)
        if (act === 'typed' || act === 'back') return step.id
        // Its own steps before it are no cause: what the agent wrote since is.
        const causes = (step.from ?? []).filter((id) => this.known.brief(id)?.kind !== 'decision').flatMap((id) => this.eventOf.get(id) ?? [])
        return causes[0] ?? (act === 'opened' && from[0] ? from[0] : near())
      }
      default: return from[0] ?? (step.decision && step.kind !== 'check' ? this.opened.get(step.decision) : undefined) ?? near()
    }
  }

  /** The newest first, from before [before]. */
  * newest(before?: string): Generator<string> {
    for (let i = before === undefined ? this.order.length - 1 : this.order.lastIndexOf(before) - 1; i >= 0; i -= 1) yield this.order[i]!
  }
  steps(event: string): string[] { return this.stepsOf.get(event) ?? [] }
  /** What brought a decision to them, while that is kept. */
  opener(decision: string): string | undefined { return this.opened.get(decision) }
  of(step: string): string | undefined { return this.eventOf.get(step) }

  /** All that was asked for a step. A look that asks the rest, or that still holds after a restart, does so in a step that names the
   *  one [before]: what gave no answer there was asked again. One that said yes with nothing to show for it did not count. */
  private asked(step: Brief, most = LOOKS): { runs: Array<NonNullable<Brief['runs']>[number] & { number: number }>; before?: Brief; ms: number } {
    const before = step.kind === 'look' && most > 0 ? step.from?.map((id) => this.known.brief(id)).find((one) => one?.kind === 'look') : undefined
    const had = before && this.asked(before, most - 1), kept = had?.runs.filter((run) => run.bring !== undefined) ?? []
    const left = Array.from({ length: LOOKS }, (_, i) => i + 1).filter((number) => !kept.some((run) => run.number === number)), doubted = step.kind === 'look' ? Number(/^Look (\d) says /.exec(step.first ?? '')?.[1]) : NaN
    const runs = [...kept, ...(step.runs ?? []).map((run, i) => { const number = left[i] ?? i + 1; return { ...run, number, ...(number === doubted && run.bring ? { bring: false } : {}) } })]
    return { runs, ms: (step.ms ?? 0) + (had?.ms ?? 0), ...(before ? { before } : {}) }
  }

  /** One as it is now; null for one with nothing to show, as a microphone that opened on silence. */
  get(id: string): ChiefEvent | null {
    const steps = this.steps(id).flatMap((step) => this.known.brief(step) ?? []), root = steps[0]
    if (!root) return null
    const question = (decision: string | undefined): string | undefined => (decision ? this.known.decision(decision)?.question : undefined)
    const say = (text: string, they = true): string => plain(text, { question, they })
    const asks = (step: Brief): string => question(step.decision) ?? unquoted(say(after(step.title)))
    const act = root.kind === 'decision' ? actOf(root.title) : undefined
    if (root.kind === 'heard' && root.words === undefined && root.ms !== undefined) return null

    const event: ChiefEvent = { id, at: root.at, in: { who: 'chief', text: '' }, thoughts: [], did: [], quiet: true, judged: id }
    const about = root.agent ? { agent: root.agent, name: this.known.name(root.agent) } : {}
    if (root.kind === 'message') event.in = { who: 'agent', ...about, text: root.gist || say(after(root.title)) }
    else if (root.kind === 'heard') event.in = { who: 'you', text: root.words ?? (root.title.startsWith('They paused') ? after(root.title) : '') }
    else if (act === 'typed') event.in = { who: 'you', ...about, text: short((root.decision && this.known.decision(root.decision)?.words) || unquoted(after(root.title))) }
    else if (/^(?:A|No) Pro is there$/.test(root.title)) event.in = { who: 'pro', text: root.title.startsWith('A') ? 'Your Pro is connected.' : 'Your Pro is away.' }
    else if (root.kind === 'touch') event.in = { who: 'pro', text: say(/^(?:Tapped|Touched|Set|Took|Swiped|Pressed)\b/.test(root.title) ? `You ${root.title[0]!.toLowerCase()}${root.title.slice(1)}` : root.title) }
    else if (root.kind === 'conversation') event.in = { who: 'chief', text: say(root.first ?? root.title) }
    else if (root.kind === 'think' && root.from?.length) {
      const names = [...new Set((root.from ?? []).flatMap((step) => this.known.brief(step)?.agent ?? []))].map((agent) => this.known.name(agent)), { text, more } = listed(names)
      event.in = { who: 'news', text, ...(more ? { more } : {}) }
    } else if (root.kind === 'think' && root.title.startsWith('Ideas')) event.in = { who: 'chief', text: 'Time to think up something new.' }
    else if (act === 'back') event.in = { who: 'chief', text: `Put off until now: ${asks(root)}` }
    else if (root.agent) event.in = { who: 'agent', ...about, text: root.decision && question(root.decision) ? `More was said since it asked: ${question(root.decision)}` : 'It wrote on.' }
    else event.in = { who: 'chief', text: root.kind === 'fault' ? 'Something went wrong.' : say(root.title) }

    // Of one that was brought, what made Chief bring it.
    const brought = root.kind === 'message' ? steps.find((step) => step.kind === 'decision' && actOf(step.title) === 'opened') : undefined
    if (brought && root.lines) {
      const decision = brought.decision ? this.known.decision(brought.decision) : undefined
      event.in.text = nearest(root.lines, `${decision?.question ?? after(brought.title)} ${decision?.spoken ?? ''}`) ?? event.in.text
    }

    const did = (what: ChiefEvent['did'][number]['what'], step: Brief, text: string, more: Partial<ChiefEvent['did'][number]> = {}): void => {
      if (text) event.did.push({ what, text, step: step.id, at: step.at, ...(step.agent ? { agent: this.known.name(step.agent) } : {}), ...more })
    }
    const choiceOf = (decision: Decision | undefined): Pick<ChiefEvent['did'][number], 'choice'> => {
      if (!decision?.options?.length) return {}
      const { options, pick, why } = decision
      return { choice: { options, ...(options[pick] !== undefined ? { pick } : {}), ...(why ? { why: say(why, false) } : {}) } }
    }
    const isSent = steps.some((step) => step.kind === 'sent')
    for (const step of steps) {
      const isLive = this.known.isLive(step)
      switch (step.kind) {
        case 'look': case 'check': case 'think': case 'talk': {
          if (step.early === 'dropped') break
          if (step.kind === 'think' && step.lines) {
            const [one, two, ...rest] = step.lines
            event.thoughts.push({ step: step.id, text: one ? [one, two].filter(Boolean).map((line) => say(line!, false)).join(' ') : 'Nothing new for you in this.', ...(rest.length ? { more: rest.length } : {}), ...(step.ms !== undefined ? { ms: step.ms } : {}), ...(step.runs?.every((run) => run.failed !== undefined) ? { failed: true } : {}) })
            break
          }
          const { runs, before, ms: all } = this.asked(step), ms = step.ms === undefined ? undefined : all
          if (before) event.thoughts = event.thoughts.filter((one) => one.step !== before.id)
          const said = runs.filter((run) => run.bring !== undefined), yes = said.filter((run) => run.bring).length
          const carried = said.find((run) => run.bring === yes >= AGREE && run.why) ?? said.find((run) => run.why)
          const text = say(carried?.why ?? step.gist ?? '', false) || (step.kind === 'talk' && step.runs?.some((run) => run.failed === undefined) ? 'It answered at once.' : '')
          const failed = !isLive && !!step.runs?.length && step.runs.every((run) => run.failed !== undefined)
          if (text || isLive || failed) event.thoughts.push({ step: step.id, text: text || (failed ? 'No answer came.' : ''), ...(ms !== undefined ? { ms } : {}), ...(said.length ? { bring: [yes, said.length] as [number, number], votes: runs.filter((run) => run.failed !== 'cancelled').map((run) => ({ ...(run.bring !== undefined ? { yes: run.bring } : {}), why: say(run.why ?? '', false) })) } : {}), ...(failed ? { failed } : {}) })
          break
        }
        // Answered with no model asked: the rule that held is the thought.
        case 'heard': if (step.first && !steps.some((one) => one.kind === 'talk') && step.words !== undefined) event.thoughts.push({ step: step.id, text: say(step.first), ms: 0 }); break
        case 'said': if (step.title.startsWith('Not said')) did('failed', step, `Could not say: ${step.words ?? after(step.title)}`); else did('said', step, step.words ?? after(step.title)); break
        case 'sent': did('sent', step, short((step.words ?? '').split(/\n\s*\n/)[0]!) || say(step.title), isLive || /\bbusy\b/.test(step.title) ? {} : { arrived: !/\bnot\b/.test(step.title) }); break
        case 'page': {
          const project = after(step.title).replace(/^./u, (letter) => letter.toUpperCase()), had = new Set(this.known.brief(this.before.get(step.id) ?? '')?.lines), fresh = (step.lines ?? []).filter((line) => !had.has(line))
          if (!step.lines?.length || step.words === '(taken off)') did('noted', step, `${project}: over, and off its notes.`)
          else if (fresh.length) did('noted', step, `${project}: ${say(fresh[0]!, false)}${fresh.length > 1 ? ` And ${fresh.length - 1} more.` : ''}`)
          break
        }
        case 'rule': did('noted', step, step.title.startsWith('Dropped') ? `Your rule is gone: ${unquoted(step.title.slice(step.title.indexOf('"')))}` : `Your rule: ${unquoted(step.title.slice(step.title.indexOf('"')))}`); break
        case 'held': did('waits', step, step.code ? `It did not speak up: ${say(step.code)}` : ''); break
        case 'fault': did('failed', step, say(step.title)); break
        case 'decision': {
          const decision = step.decision ? this.known.decision(step.decision) : undefined
          switch (actOf(step.title)) {
            case 'opened': case 'back': did('brought', step, decision?.spoken?.replace(/^\s*\[[a-z -]+\]\s*/i, '') || asks(step), choiceOf(decision)); break
            case 'typed': did('closed', step, `It no longer waits for you: ${asks(step)}`); break
            case 'decided': if (!isSent) did('closed', step, `You decided: ${unquoted(after(step.title))}`); break
            case 'later': did('waits', step, `Put off: ${asks(step)}`); break
            case 'closed': did('closed', step, `It no longer waits for you: ${asks(step)}`); break
            case 'refused': did('nothing', step, /^T/.test(step.title) ? `Taken back: ${say(after(step.title))}` : say(after(step.title).replace(/^./, (letter) => letter.toUpperCase()))); break
            case 'outcome': did('noted', step, say(after(step.title))); break
            case 'stays': did('waits', step, `It still waits for you: ${asks(step)}`); break
          }
        }
      }
      if (step.mark) event.mark = step.mark
    }
    const opening = steps.findLast((step) => step.kind === 'decision' && actOf(step.title) === 'opened')
    const led = opening && event.thoughts.findLast((one) => opening.from?.includes(one.step) && this.known.brief(one.step)?.kind !== 'check')
    if (led) led.led = true
    const live = steps.filter((step) => this.known.isLive(step))
    event.now = live.some((step) => step.kind === 'said') ? 'speaking' : live.some((step) => step.kind === 'sent') ? 'sending' : live.some((step) => step.kind !== 'heard') ? 'thinking'
      : live.length || (root.kind === 'message' && steps.length === 1 && /looked at (?:on its own )?now|is looked at on its own/.test(root.code ?? '') && this.known.now() - Date.parse(root.at) < READING_MS) ? 'reading' : undefined
    if (!event.now) delete event.now
    if (!event.did.length && !event.now && !/^(?:A|No) Pro is there$/.test(root.title)) {
      const looked = steps.findLast((step) => step.kind === 'look' || step.kind === 'think') ?? root
      const why = /wrote to it last/.test(root.code ?? '') ? 'Nothing: someone had answered it already.' : /is closed/.test(root.code ?? '') ? 'Nothing: it is closed.' : /reads its answer/.test(root.code ?? '') ? 'Nothing: another agent gave it this work and reads the answer.' : root.kind === 'heard' ? 'Nothing: it was not for Chief.' : 'Nothing you need to decide.'
      event.did.push({ what: 'nothing', text: why, step: looked.id, at: looked.at })
    }
    const spent = this.tookIn(steps)
    if (spent) event.took = spent
    const talk = root.kind === 'conversation' ? root.id : steps.find((step) => step.talk)?.talk
    if (talk) {
      event.talk = talk
      const its = this.talks.get(talk) ?? [], conversation = this.known.brief(talk)
      if (its[0] === id && conversation?.began) {
        event.talkBegan = conversation.began === 'chief' ? 'chief' : 'you'
        if (conversation.first) event.talkWhy = say(conversation.first)
      }
      if (its.at(-1) === id && conversation?.ended) event.talkEnds = ENDS[conversation.ended]
    }
    // Asked first, answered now: the row names what it answers.
    if (event.in.who === 'you' && root.decision) {
      const opener = this.opened.get(root.decision), text = question(root.decision)
      if (opener && opener !== id && text) event.answers = { id: opener, text }
    }
    const reached = event.did.some((one) => ['brought', 'said', 'sent', 'failed'].includes(one.what))
    event.quiet = !(reached || act === 'typed' || (event.in.who === 'you' && !!event.now))
    if (event.quiet) for (const thought of event.thoughts) delete thought.votes
    const last = (...kinds: Brief['kind'][]): string | undefined => steps.findLast((step) => kinds.includes(step.kind) && (step.kind !== 'decision' || ['opened', 'back'].includes(actOf(step.title))) && step.early !== 'dropped')?.id
    event.judged = last('said') ?? last('decision') ?? last('look') ?? last('talk', 'think') ?? id
    const mark = this.known.brief(event.judged)?.mark
    if (mark) event.mark = mark
    return event
  }
}

/** The last words of its own in what an agent's step holds, `#4 agent: …` one after the other (brain/watched.ts `wrote`). */
export function ownWords(told: string): string | undefined {
  const parts = told.split(/^#\d+ (?=(?:person|agent|other|tool|harness): )/m)
  return parts.length < 2 ? told : parts.findLast((one) => /^(?:agent|harness): /.test(one))?.replace(/^\w+: /, '')
}

/** What a step says in one sentence: of a message what the agent came to say, of the model's work what it came to. */
export function gistOf({ kind, in: told, runs }: { kind?: string; in?: string; runs?: Array<{ thought?: string; out?: string; isWords?: true }> }): string | undefined {
  if (kind === 'message' && told) {
    const own = ownWords(told)
    return own === undefined ? /^#\d+ tool: /m.test(told) ? 'It used tools and wrote nothing.' : 'It wrote nothing.' : pointOf(own)
  }
  const run = runs?.filter((one) => !one.isWords).at(-1)
  if (!run) return undefined
  const from = (run.out ?? '').indexOf('{')
  if (from >= 0) try { const { why, is } = JSON.parse(run.out!.slice(from, run.out!.lastIndexOf('}') + 1)) as { why?: unknown; is?: unknown }, said = why ?? is; if (typeof said === 'string') return short(said) } catch { /* no JSON: its thought says it */ }
  // Of an answer what it wrote outside <say> is its thought too.
  const thought = [run.thought, /<\s*say\s*>/i.test(run.out ?? '') ? aloud(run.out!).aside : ''].filter(Boolean).join('\n')
  return thought ? lastOf(thought) || undefined : undefined
}

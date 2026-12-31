/**
 * Which tiles on LIVE are green (devices/harness-pro/docs/live-talk.md, "What is news, and what is spoken"): an agent that they called has something for them, as what they said to
 * it last they said here; or one waits for their decision. That another is done with its work is no news here: with a hundred at work every tile would be green. By code alone.
 */
import { isSaw } from '../../shared/saw.js'
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision, Reader, Saw } from '../../types.js'
import { isIdea, isOpen } from '../check.js'
import { plain } from '../heard.js'
import { OWN, saysNothingYet, wantsLeave } from './says.js'

/** What is older is no news. */
const NEWS_MS = 4 * 60 * 60_000
/** So many tiles are green at once: one screen of them. */
const MOST = 9
/** By then what an agent asks on its screen is read. */
const SCREEN_MS = 3_000
/** So many of what they said to one in a row are known, as it may have them only once its turn is over. */
const CALLS = 10
/** So many are read at once as it starts. */
const LANES = 4
/** So many messages of an agent are told as one, the newest: a clip holds no more. */
const TOGETHER = 3

/** What it wrote, as far as whether they have heard it hangs on that. */
type Told = Pick<ChiefMessage, 'at' | 'text'> & { n?: number }
/** Something an agent has for them. [of]: the question on its screen, a message of its, or what it says itself of words that did not reach it. */
export interface New { agent: string; at: string; text: string; n: number; of: 'message' | 'screen' | 'own'; /** It waits for their answer. */ asks?: true; /** It stopped on this. */ failure?: string }

export type Heard = Pick<Saw, 'at'> & Partial<Saw> & { /** Its number: two that it wrote may have the same time. */ n?: number }

export interface NewsOf {
  /** What is new of [agent] for them, or undefined. */
  of(agent: string): New | undefined
  /** What it asks on its screen is new to them: no word of theirs is an answer to that yet. */
  asks(agent: string): boolean
  /** Those that have something new: who asks them first, then the newest, and no more than fit on one screen. The next is among them once they have heard one. */
  green(): string[]
  /** They said [words] to [agent] here, at [at]: what comes of them rings. They see nothing here of what it wrote before, so nothing is known by that. */
  called(agent: string, words: string, at: string): void
  /** What they said here last to [agent] stands in its conversation, or never will ([nowhere]): what a person writes there from then on they typed. Undefined: they
   *  did, or never said anything here. */
  stands(agent: string): boolean | undefined
  /** It answered a form on its screen with that, or it never got there. */
  nowhere(agent: string): void
  /** The newest that [agent] has written, whoever it was for. */
  last(agent: string): ChiefMessage | undefined
  /** They heard all of [agent]'s until then. With its words: at another computer of theirs, by the time that it has there. What it said itself of words that did not reach it is
   *  that alone: a question that they had not heard went as answered behind it, and what it wrote before was never told (2026-12-30). */
  heard(agent: string, until: Heard & Partial<Pick<New, 'of'>>): void
  /** Their words did not reach it, and it could not say so: [text] is that. Without it that is over. */
  lost(agent: string, text?: string): void
  hasHeard(agent: string, message: Told): boolean
  /** An agent of another app, which the reader does not know, ended a turn of theirs with [text], or on a failure. */
  apart(agent: string, its: { name: string; at: string; text: string; failed?: true }): void
  /** What such a one is called. */
  nameOf(agent: string): string | undefined
  /** The first that [agent] wrote after their words of LIVE that says something: it is for them, in the middle of a turn as well. */
  answers(agent: string, message: ChiefMessage): void
  change(change: ChiefChange): void
  /** What the agents wrote lately, read once at the start. */
  begin(): Promise<void>
}

export function openNews({ reader, decisions, now }: { reader: Pick<Reader, 'agents' | 'agent' | 'read'>; decisions: () => Decision[]; now: () => number }): NewsOf {
  /** Whom they called, and what they said to it since they last typed to it, and when that was. [stands]: the last of it is in its conversation. Of whom of those they know
   *  that it waits for their leave. */
  const calls = new Map<string, { words: string[]; at: string; typedAt: string | undefined; stands?: true }>(), knowsLeave = new Set<string>(), latest = new Map<string, ChiefMessage>(), notices = new Map<string, ChiefMessage>(), upTo = new Map<string, Heard>(), theirs = new Map<string, ChiefMessage[]>(), undelivered = new Map<string, New>(), screens = new Map<string, { asks?: string; at: string }>()
  /** What agents of other apps ended with last. */
  const others = new Map<string, { name: string; at: string; text: string; failed?: true; n: number }>()
  /** What a person wrote last in each. */
  const persons = new Map<string, ChiefMessage>()
  const put = (id: string, message: ChiefMessage): void => { if (message.from === 'harness') notices.set(id, message); if (message.from === 'person') persons.set(id, message); if (message.from === 'agent' && message.text.trim() && message.n > (latest.get(id)?.n ?? 0)) latest.set(id, message) }
  const isFresh = (at: string): boolean => now() - Date.parse(at) < NEWS_MS
  /** Of two of the same time the later one is not heard with the first: "Let me see." and its answer had one millisecond, and that was never said (2026-12-30). */
  const isBehind = (message: Told, until: Heard): boolean => message.at === until.at && message.n !== undefined && until.n !== undefined && message.n > until.n
  const hasHeard = (id: string, message: Told): boolean => { const until = upTo.get(id); return until !== undefined && ((until.at >= message.at && !isBehind(message, until)) || (until.text !== undefined && isSaw(message, until as Saw))) }
  /** They have heard it, or have typed to that agent since. */
  const isKnown = (agent: ChiefAgent, message: Told): boolean => hasHeard(agent.id, message) || (calls.get(agent.id)?.typedAt ?? agent.personAt) > message.at

  /** What stands on its screen, and since when: that is what they have heard of it or not. By its words, as a form is read in the conversation first, and a moment later
   *  from the screen under another id. */
  const see = ({ id, state, question }: ChiefAgent): { asks?: string; at: string } | undefined => {
    if (state !== 'asking') return void screens.delete(id)
    const was = screens.get(id), asks = question && plain([question.text, ...question.options].join(' '))
    if (was && was.asks === asks) return was
    const is = { ...(asks !== undefined && { asks }), at: new Date(now()).toISOString() }
    screens.set(id, is)
    return is
  }
  /** Their words stand in its conversation as they were sent, two that waited for the end of its turn one after the other, or in one. Whatever else comes after those they typed: they
   *  are at the computer with it, and see what it answers. What they had typed before may be read only now, with the time of the end of its turn, so what stands before their words
   *  tells nothing. [isAtStart]: its last message alone is known, and by its time. */
  const reads = (id: string, { from, text, at }: ChiefMessage, isAtStart = false): void => {
    const call = calls.get(id)
    if (!call || from !== 'person') return
    const its = plain(text), isCall = call.words.reduce((left, words) => ` ${left} `.replace(` ${plain(words)} `, ' '), its).trim() === ''
    if (isCall) { if (its.endsWith(plain(call.words.at(-1)!))) call.stands = true }
    else if (isAtStart ? at > call.at : call.stands) calls.delete(id)
  }
  /** It can be answered here: a question with its choices. Leave to do something is given at the computer alone. */
  const isForVoice = (agent: ChiefAgent): boolean => (agent.question?.options.length ?? 0) > 0 && !wantsLeave(agent)
  /** What it does now it does for them. */
  const isTheirs = (agent: ChiefAgent): boolean => calls.has(agent.id) && agent.person > 0 && agent.answered === agent.person
  /** Which agents have a question before them that is open: the first of several. Leave to run a command is a row of Chief's, and no word here gives it. */
  const waiting = (): Map<string, Decision> => { const all = new Map<string, Decision>(); for (const d of decisions()) if (isOpen(d) && !isIdea(d) && !d.isAtKeyboard && d.how === undefined && d.message > 0 && d.message < (all.get(d.agent)?.message ?? Infinity)) all.set(d.agent, d); return all }
  /** What stands on its screen is told here. One that they called says once that it waits for their leave. Of any other that is no news, as nothing they do here ends it: such a tile stayed
   *  green under their finger. */
  const isTold = (agent: ChiefAgent): boolean => agent.state === 'asking' && (isForVoice(agent) || (calls.has(agent.id) && !knowsLeave.has(agent.id)))
  /** That, where they have not heard it. */
  const onScreen = (agent: ChiefAgent): New | undefined => {
    const { at } = see(agent)!, text = agent.question?.text ?? ''
    // Its screen is read a moment after it stopped, and what it had written before that is not what it asks. Where nothing is read there it wants leave to do
    // something: no other question of an engine's has no words.
    if (!isFresh(agent.at) || (!agent.question && now() - Date.parse(at) < SCREEN_MS) || hasHeard(agent.id, { at, text })) return undefined
    return { agent: agent.id, at, text, n: agent.last, of: 'screen', asks: true }
  }
  const of = (id: string, waits = waiting()): New | undefined => {
    const own = undelivered.get(id), agent = reader.agent(id)
    if (own) return own
    if (!agent) {
      const its = others.get(id)
      return its && isFresh(its.at) && !hasHeard(id, its) && (its.failed || !saysNothingYet(its.text)) ? { agent: id, at: its.at, text: its.text, n: its.n, of: 'message', ...(its.failed && { failure: '' }) } : undefined
    }
    if (agent.state === 'gone') return undefined
    if (isTold(agent)) return onScreen(agent)
    const newest = latest.get(id), notice = notices.get(id)
    // It failed in what they had it do: that is news, whatever it wrote before.
    if (agent.state === 'failed' && isTheirs(agent)) {
      const isOf = notice !== undefined && notice.n > agent.person, since = newest !== undefined && newest.n > agent.person ? newest : undefined
      return isFresh(agent.at) && !isKnown(agent, { at: agent.at, text: since?.text ?? '' }) ? { agent: id, at: agent.at, text: since?.text ?? '', n: agent.last, of: 'message', failure: isOf ? notice.text : '' } : undefined
    }
    // What it asks them, or what was for them: that stays so while it works on something else since. It asks in the words that Chief has for it then: what it wrote
    // last is of its work.
    const asks = waits.get(id), its = theirsOf(id)
    const isSince = asks !== undefined && its !== undefined && its.n > asks.message
    const message = !asks || isSince ? its : newest && newest.n <= asks.message ? newest : { n: asks.message, at: asks.saw?.at ?? asks.t, text: asks.spoken }
    if (!message || !isFresh(message.at) || isKnown(agent, message) || saysNothingYet(message.text)) return undefined
    return { agent: id, at: message.at, text: message.text, n: message.n, of: 'message', ...(asks && !isSince && { asks: true }) }
  }
  /** What is for them and what they have not heard of it, as one message, the newest last: a side remark behind its answer took that answer's place (2026-12-31). */
  const theirsOf = (id: string): ChiefMessage | undefined => { const all = theirs.get(id)?.filter((one) => !hasHeard(id, one)); return all?.length ? { ...all.at(-1)!, text: all.map(({ text }) => text).join('\n\n') } : undefined }
  /** [message] is for them too, behind what came since their last word. What it told in passing gives way to what comes of it. */
  const adds = (agent: ChiefAgent, message: ChiefMessage): void => void theirs.set(agent.id, [...(theirs.get(agent.id) ?? []).filter(({ n, update }) => n > agent.person && n !== message.n && !update), message].sort((a, b) => a.n - b.n).slice(-TOGETHER))
  /** Its turn is over, and the last word to it was theirs: what it ended with is for them. */
  const ended = (agent: ChiefAgent): void => {
    const message = latest.get(agent.id)
    if (message && agent.state !== 'working' && agent.state !== 'asking' && isTheirs(agent) && message.n > agent.person) adds(agent, message)
  }
  return {
    of: (id) => of(id),
    asks: (id) => { const agent = reader.agent(id); return agent !== undefined && isTold(agent) && onScreen(agent) !== undefined },
    // One of another app is no agent that the reader knows.
    green: () => { const waits = waiting(); return [...new Set([...undelivered.keys(), ...others.keys(), ...reader.agents().map(({ id }) => id)])].flatMap((id) => of(id, waits) ?? []).sort((a, b) => Number(b.asks ?? false) - Number(a.asks ?? false) || (a.at > b.at ? -1 : 1)).slice(0, MOST).map(({ agent }) => agent) },
    called(id, words, at) {
      const was = calls.get(id), last = persons.get(id)
      if (at <= (was?.at ?? '')) return
      calls.set(id, { words: [...(was?.words ?? []), words].slice(-CALLS), at, typedAt: was?.typedAt ?? reader.agent(id)?.personAt })
      knowsLeave.delete(id)
      // They called it from another computer, and that is told here after the words themselves.
      if (last && last.at >= at) reads(id, last)
    },
    stands: (id) => { const call = calls.get(id); return call && call.stands === true },
    nowhere(id) { const call = calls.get(id); if (call) call.stands = true },
    last: (id) => latest.get(id),
    heard(id, { of: what, ...until }) {
      const agent = reader.agent(id)
      const own = undelivered.get(id)
      // Words that did not reach it as it waits for their leave: with that they know both.
      if (agent?.state === 'asking' && !isForVoice(agent) && (what !== 'own' || Object.values(OWN.permission).includes(own?.text ?? ''))) knowsLeave.add(id)
      if (what === 'own') { if (own?.at === until.at) undelivered.delete(id); return }
      const was = upTo.get(id)
      if (until.at > (was?.at ?? '') || (was && isBehind({ text: '', ...until }, was))) upTo.set(id, until)
      if ((undelivered.get(id)?.at ?? '') <= until.at) undelivered.delete(id)
      if (!theirsOf(id)) theirs.delete(id)
    },
    lost(id, text) { if (text === undefined) undelivered.delete(id); else undelivered.set(id, { agent: id, at: new Date(now()).toISOString(), text, n: reader.agent(id)?.last ?? 0, of: 'own' }) },
    hasHeard,
    apart(id, its) { others.set(id, { ...its, n: (others.get(id)?.n ?? 0) + 1 }) },
    nameOf: (id) => others.get(id)?.name,
    answers(id, message) { const agent = reader.agent(id); if (agent) adds(agent, message) },
    change({ agent, messages, older }) {
      if (older) return
      for (const message of messages) { put(agent.id, message); reads(agent.id, message) }
      ended(agent)
      see(agent)
    },
    async begin() {
      // A few at a time: a computer may have hundreds of them.
      const waits = waiting(), left = reader.agents().filter((agent) => agent.state !== 'gone' && (calls.has(agent.id) || waits.has(agent.id)) && isFresh(agent.at))
      await Promise.all(Array.from({ length: LANES }, async () => {
        for (let one = left.pop(); one; one = left.pop()) {
          for (const by of ['agent', 'person', ...(one.state === 'failed' ? ['harness'] as const : [])] as const) for (const message of await reader.read(one.id, { limit: 1, by })) { put(one.id, message); reads(one.id, message, true) }
          ended(reader.agent(one.id) ?? one)
        }
      }))
    },
  }
}

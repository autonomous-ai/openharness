/**
 * The third of Chief's minds. Think reads all that the agents write and keeps the notes, Talk speaks with the person, and this one thinks up what
 * nobody asked for: what has slipped through, and what is new and worth beginning. The owner had missed that, and
 * decided on three minds that share one set of notes (2026-12-30).
 *
 * It is a Claude Code of its own, on a smarter model (model.ts), and is there for one round of thought alone, once a day as they are about, and whenever they ask.
 * That model is paid for by the word and is not on our own servers. So it is given Think's notes, not the conversations, with every key masked, and
 * looks up only what it wants to be sure of. Chief's own model, given all there was on a real morning, thought of 16 things, and each was long
 * answered or in somebody's hands. It thinks first and looks after: told to do both at once it looked up 45 things and thought of nothing new.
 *
 * Each is then held against what was written of it in the last days, three times, by Chief's own model, which costs nothing: only what all three
 * call true and in nobody's hands is kept. The best is opened as a decision with an [order] (types.ts): on a yes its agent gets that, on a no nobody
 * hears anything. One waits at a time, and one a day comes by itself: that is the most, and a day with nothing worth it is silent.
 */
import { asksIn, outward } from './outward.js'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteJson, readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Tone, Trace } from '../types.js'
import { readAbout } from './about.js'
import { invented, isOpen, unspeakable } from './check.js'
import type { Decisions } from './decisions.js'
import { flat, since, today, tokens, withoutOrders } from './describe.js'
import { content, plain, wrongTongue, type Tongue } from './heard.js'
import { nearest, wordsIn, wordsOf, type Said } from './holds.js'
import type { Ideas } from './initiative.js'
import { IDEA_PROMPT, type Asking } from './look.js'
import { handles } from './names.js'
import type { Notes } from './notes.js'
import { freshPage, stamp } from './page.js'
import { failureOf, jsonIn } from './reason.js'
import { SessionFailed, type Run, type Session } from './session.js'
import { asSaid, COMPUTERS, IN, ownTopic, questionOf, topicFor } from './sound.js'
import { dayOf } from './toldChief.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
/** It looks so often whether it is time. */
const TICK_MS = 5 * MINUTE
/** Before this hour nothing comes by itself, though they are still at work: the day's round is for the morning. */
const MORNING = 5
/** Where they ask for an idea and none is ready it thinks at once, but not again so soon after the last time: then as soon as that is over. */
const ASKED_MS = 15 * MINUTE
/** Nobody is there to hear it: thought up in the night it would be over in the morning. So long they wait for one that they asked for, too. */
const AWAKE_MS = 2 * HOUR
/** One that waits, or is ready, is held against what was written since so often. One that nobody answered for a day is none any more. */
const AGAIN_MS = 30 * MINUTE
/** What the person wrote themselves tells what they want. */
const THEIRS_MS = 2 * DAY, THEIRS = 160, THEIRS_CHARS = 260, THEIRS_WORDS = 5
/** One line for each agent that wrote within three days, the newest first. */
const AGENTS = 120, LINE_CHARS = 160
/** With less than this there is nothing to think over yet. */
const LEAST_TOKENS = 1_500
/** So often it looks something up, once it has thought: each look is read again with every one after it, and paid for. */
const LOOKS = 14
/** Its room for thought, which took it up to 25,000 tokens; and the time for that and for its looks. */
export const IDEAS_THINKS = 32_000
const ROUND_MS = 20 * MINUTE
/** What was written of an idea: the likest over some days, those of the last hours, what followed what it quotes, and what its own agent wrote. */
const NEAR_MS = 3 * DAY, LATELY_MS = 12 * HOUR, NEAR = 12, LATELY = 6, AFTER = 3, OWN = 4, NEAR_CHARS = 700, QUOTE_LETTERS = 60
const VOTES = 3, AT_ONCE = 3
/** Kept for later, with those that nobody could judge yet, and so many that were dropped are named, so that they do not come again. */
const READY = 3, UNJUDGED = 5, DROPPED = 40
const FILE = 'ideas.json'

export const KINDS = ['forgotten', 'trouble', 'again', 'clash', 'product', 'day', 'join'] as const
type Kind = (typeof KINDS)[number]
export const TONE: Record<Kind, Tone> = { forgotten: 'curious', trouble: 'concerned', again: 'concerned', clash: 'curious', product: 'cheerful', day: 'cheerful', join: 'cheerful' }
/** An idea is new, or it is of what had slipped through: the tone it is kept with says which. */
export const isNew = ({ tone }: { tone?: Tone }): boolean => tone === 'cheerful'
const WAYS: Record<Tongue, [string, string]> = { en: ['Yes, do it', 'No, leave it'], vi: ['Ừ, làm đi', 'Không, để đó'] }

/** One that can be brought. [agent]: by its id. */
export interface Idea { kind: Kind; agent: string; seen: string; quotes: string[]; order: string; topic: string; spoken: string; because?: string; about?: string }
/** Held against all that was written at [at]: how it stands. No [is]: the model gave no word, and it is asked again. [step]: the round it came of. */
interface Good extends Idea { is?: string; at: string; step?: string }
interface Kept { /** When it last thought all over. */ at: string; /** When it last did so by itself, once a day. */ day?: string; /** That round gave nothing yet: it is on, or was cut off; or it had no answer, and is asked again after half an hour. */ none?: 'begun' | 'failed'; /** The best first. */ ready: Good[]; dropped: Array<{ said: string; why: string; at: string }> }

/** Asked to do it: "Delete the old ones", "and buy a second", "at 50 pause it". That something was paid, or is clear, asks for nothing. */
const told = (verbs: string): RegExp => new RegExp(`(?:^|[.;:,!?]\\s+|\\b(?:and|then|to|also|please|or)\\s+|\\b(?:at|above|past|over|after)\\s+\\$?\\d\\S*\\s+)(?:${verbs})(?![\\p{L}])`, 'iu')
/** What the person has to have heard, as it is done in their name: how an agent is asked for it, and how it is said. */
const GRAVE: Array<[string, RegExp, RegExp]> = [
  ['delete', told('delete|erase|wipe|purge|remove|clear out|throw away|xoá|xóa|gỡ'), /\b(?:delet|eras|wip|purg|remov|clear|throw)\w*\b|\bget rid\b|(?<!\p{L})(?:xoá|xóa|gỡ)(?!\p{L})/iu],
  ['pay', told('buy|pay|purchase|subscribe|rent|order (?:a|an|the|two|more|new)|mua|trả tiền|đặt mua|thuê'), /\b(?:buy|pay|purchas|subscri|rent|order|cost)\w*\b|(?<!\p{L})(?:mua|trả tiền|thuê)(?!\p{L})/iu],
  ['publish', told('publish|release|deploy|ship|post|tweet|go live|put (?:it|this|them) live|đăng|phát hành|công bố'), /\b(?:publish|releas|deploy|ship|post|tweet)\w*\b|\b(?:goes?|put|puts) (?:it )?live\b|(?<!\p{L})(?:đăng|phát hành|công bố)(?!\p{L})/iu],
  ['stop something', told('pause|stop|halt|block|shut (?:off|down)|turn off|switch off|disable|cancel|dừng|tắt|chặn|huỷ|hủy'), /\b(?:paus|stop|halt|block|shut|turn|switch|disabl|cancel)\w*\b|(?<!\p{L})(?:dừng|tắt|chặn|huỷ|hủy|ngưng)(?!\p{L})/iu],
  ['write to people', told('(?:write|send)[^.]*(?:e-?mail|message|letter|newsletter)s?|e-?mail|text|gửi (?:thư|mail|email|tin)'), /\b(?:write|writes|send|sends|tell|tells|e-?mail\w*|text)\b|(?<!\p{L})(?:gửi|báo|nhắn)(?!\p{L})/iu],
]
/** What [order] asks for and [spoken] does not say, in a word. */
export const unheardIn = ({ order, spoken }: Pick<Idea, 'order' | 'spoken'>): string | undefined => GRAVE.find(([, asked, said]) => asked.test(order) && !said.test(spoken))?.[0]

const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
/** At most so many words are heard out of nowhere, and nobody has to think what the question was. */
const SPOKEN_WORDS = 36, BECAUSE_LETTERS = 110

/** What it wrote down, each as it can be brought; or why not, for whoever watches. [agents]: those that run, by the name it was given. */
export function readIdeas(written: string, { agents, known, tongue, now }: { agents: Map<string, ChiefAgent>; known: string; tongue: Tongue; now: number }): { ideas: Idea[]; bad: string[] } | undefined {
  const all = jsonIn(written)?.ideas
  if (!Array.isArray(all)) return undefined
  const ideas: Idea[] = [], bad: string[] = []
  for (const one of all.slice(0, 5) as Array<Record<string, unknown>>) {
    const spoken = asSaid(text(one?.spoken)), order = text(one?.order), seen = text(one?.seen), agent = agents.get(plain(text(one?.agent))), kind = KINDS.find((is) => is === one?.kind)
    const no = (why: string): void => { bad.push(`${text(one?.topic) || spoken.slice(0, 40)}: ${why}`) }
    if (!kind || !order || !seen) { no('a part of it is missing'); continue }
    if (!agent) { no(`no agent of theirs is called ${text(one.agent) || 'so'}`); continue }
    const its = `${known}\n${seen}`, unknown = invented(spoken, [its]), hidden = unheardIn({ order, spoken })
    const why = unspeakable(spoken) ?? (spoken.split(' ').length > SPOKEN_WORDS ? 'it is too long to be heard' : wrongTongue(spoken, tongue) ? `it is not in ${IN[tongue]}` : unknown ? `it says ${unknown}, which nothing says` : hidden ? `its agent would ${hidden}, and they do not hear that` : undefined)
    if (why) { no(why); continue }
    const because = asSaid(text(one.because)), about = readAbout(JSON.stringify({ about: one.about }), [its, spoken], spoken, tongue, now)
    const isWhy = because && because.length <= BECAUSE_LETTERS && !because.includes('?') && !COMPUTERS.test(because) && !wrongTongue(because, tongue) && !invented(because, [its])
    ideas.push({
      kind, agent: agent.id, seen, order, spoken, topic: ownTopic([text(one.topic)], { question: questionOf(spoken), spoken }, [], agent.name),
      quotes: (Array.isArray(one.from) ? one.from as Array<{ quote?: unknown }> : []).map((from) => text(from?.quote)).filter(Boolean),
      ...(isWhy && { because }), ...('about' in about && { about: about.about }),
    })
  }
  return { ideas, bad }
}

export interface IdeasOptions {
  folder: string
  reader: Reader
  decisions: Decisions
  /** What Think keeps. */
  notes: Pick<Notes, 'page' | 'rules'>
  /** A Claude Code of its own for one round, closed after it. */
  open(): Session
  /** So often it may look something up from now on (tools.ts). */
  looks(most: number): void
  /** Chief's own model, which reads what was written of each. */
  ask: Pick<Asking, 'idea'>
  /** The languages they speak with Chief. */
  tongues?: () => Tongue[]
  /** A Pro is plugged in at one of their computers. */
  isPlugged: () => boolean
  /** Chief has just started, and still reads what was written before. */
  starting?: () => boolean
  trace: Trace
  log: Log
  now?: () => number
  /** When they last asked for one, before this was there (ms). */
  wished?: number
  /** Off in a test, which says itself when to look. */
  timed?: boolean
}

export interface IdeaMind extends Required<Ideas> {
  /** It may be time to think, to open the next, or to see whether the one that waits still holds. */
  look(): void
  done(): Promise<void>
  close(): Promise<void>
}

export function openIdeas({ folder, reader, decisions, notes, open: openMind, looks, ask, tongues = () => [], isPlugged, starting = () => false, trace, log, now = Date.now, wished: before, timed = true }: IdeasOptions): IdeaMind {
  const file = join(folder, FILE), found = readState(file, 'cache', (all) => JSON.parse(all) as Kept), stop = new AbortController(), { signal } = stop
  const kept: Kept = found.state === 'ok' && Array.isArray(found.value.ready) && Array.isArray(found.value.dropped) ? found.value : { at: '', ready: [], dropped: [] }
  const opened = now()
  let running: Promise<void> | undefined
  /** Of another computer whose clock is ahead: no later than it is here, or no round would ever be after it. */
  let wished = before === undefined ? undefined : Math.min(before, now())
  /** It thinks all over just now. */
  let isThinking = false
  let due: NodeJS.Timeout | undefined
  /** When the one that waits was last held against what was written. */
  const held = new Map<string, number>()

  const tongue = (): Tongue => tongues()[0] ?? 'en'
  /** When the last one was opened. */
  const last = (): number => Math.max(0, ...decisions.ideas().map((d) => Date.parse(d.t)))
  /** They asked for one, and since then none was opened, and no round held to its end. */
  const isAsked = (): boolean => wished !== undefined && now() - wished < AWAKE_MS && wished > Math.max(last(), kept.none ? 0 : Date.parse(kept.at) || 0)
  /** From when on the next round may be. */
  const begins = (): number => (Date.parse(kept.at) || 0) + (kept.none === 'failed' ? AGAIN_MS : ASKED_MS)
  const isToday = (t: string | undefined): boolean => t !== undefined && dayOf(Date.parse(t)) === dayOf(now())
  /** One came by itself today, from whichever computer thought then. */
  const hadOne = (): boolean => decisions.ideas().some((d) => d.brought !== 'asked' && isToday(d.t))
  const waits = (): Decision | undefined => decisions.ideas().find(isOpen)
  const save = (): void => {
    kept.dropped = kept.dropped.filter(({ at }) => now() - Date.parse(at) < 7 * DAY).slice(-DROPPED)
    try { atomicWriteJson(file, kept, 'cache', { mode: 0o600 }) } catch (error) { log(`[chief] ideas: they could not be kept (${errorKind(error)})`) }
  }
  /** They are about on this day, on this computer's clock: who went to bed late is not, in the morning. */
  const isAbout = (): boolean => {
    const { there, lastWord } = reader.presence(), at = Date.parse(lastWord), morning = new Date(now()).setHours(MORNING, 0, 0, 0)
    return now() >= morning && (there || (at >= morning && now() - at < AWAKE_MS))
  }
  /** The day's round is one, and right after a start it would know little: it comes once Chief has read what is there. Whoever asks for one does not wait for that. */
  const isEarly = (): boolean => (timed && now() - opened < TICK_MS) || starting()
  const runs = (agent: ChiefAgent): boolean => agent.state !== 'gone' && agent.state !== 'stopped'

  /** What Think has made of it all, and what the person wrote themselves: all that this mind is told. */
  const told = async (names: ReadonlyMap<string, string>): Promise<string> => {
    const at = now(), theirs: Array<{ message: ChiefMessage; to: string }> = [], lines: string[] = [], all = decisions.all(), rules = notes.rules()
    const STATE: Partial<Record<ChiefAgent['state'], string>> = { working: 'at work', idle: 'finished its turn, waits', asking: 'has a question on its screen', failed: 'stopped on a failure', stopped: 'closed' }
    for (const agent of [...reader.agents()].filter((one) => one.state !== 'gone' && at - Date.parse(one.at) < NEAR_MS).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, AGENTS)) {
      const name = names.get(agent.id) ?? agent.name
      if (at - Date.parse(agent.personAt) < THEIRS_MS) for (const message of await reader.read(agent.id, { limit: THEIRS, by: 'person' })) {
        if (at - Date.parse(message.at) < THEIRS_MS && message.text.split(/\s+/).length >= THEIRS_WORDS) theirs.push({ message, to: name })
      }
      const last = (await reader.read(agent.id, { limit: 20, by: 'agent' })).findLast((m) => !m.update)
      lines.push(`- ${name} · ${STATE[agent.state] ?? agent.state}, ${since(agent.at, at)} · on ${agent.machineName}${agent.startedBy ? ` · started by ${flat(agent.startedBy, 40)}` : ''}${last ? `\n  | ${outward(withoutOrders(last.text), { most: LINE_CHARS, asks: asksIn(last.text), flat: true })}` : ''}`)
    }
    const answer = (d: Decision): string => flat(d.words || d.options[d.call ?? -1] || 'an answer at the keyboard', 120)
    // What was kept before the mask knew a key's form still has it.
    return redact([
      today(at),
      ...(rules.length ? [`How the person wants things done, in their own words:\n${rules.map((rule) => `- ${rule}`).join('\n')}`] : []),
      `What the person wrote to their agents in the last two days, the oldest first:\n${theirs.sort((a, b) => (a.message.at < b.message.at ? -1 : 1)).slice(-THEIRS).map(({ message, to }) => `| ${stamp(message.at)}, to ${to}: ${outward(message.text, { most: THEIRS_CHARS, flat: true })}`).join('\n') || 'nothing'}`,
      `Where every project stands:\n${freshPage(notes.page(), at) || 'nothing yet'}`,
      `Every agent, and the beginning of what it wrote last:\n${lines.join('\n') || 'none'}`,
      `Waits for the person already:\n${all.filter(isOpen).map((d) => `- ${d.question}`).join('\n') || 'nothing'}`,
      `Decided by them of late:\n${all.filter((d) => d.how === 'said' || d.how === 'typed').slice(-25).map((d) => `- ${d.question} They said: "${answer(d)}"`).join('\n') || 'nothing'}`,
      `What you proposed before, and what they said to it:\n${decisions.ideas().slice(-20).map((d) => `- ${d.spoken} ${d.how === 'said' ? `They said: "${answer(d)}"` : isOpen(d) ? 'It waits for them.' : 'It was over before they answered.'}`).join('\n') || 'nothing yet'}`,
      ...(kept.dropped.length ? [`What you thought of before, and why it was not brought:\n${kept.dropped.map(({ said, why }) => `- ${said} But: ${why}`).join('\n')}`] : []),
    ].join('\n\n'))
  }

  const aboutOf = (idea: Idea): string => [idea.topic, idea.spoken, idea.seen, idea.order].join(' ')
  /** What the person said, and what every agent did, over some days, to hold [ideas] against. One agent after the other, and nothing from before: read
   *  at once and whole, it was 100 MB each time (2027-01-01). */
  const allSaid = async (ideas: readonly Idea[]): Promise<Said[]> => {
    const own = new Set(ideas.flatMap((idea) => wordsOf(aboutOf(idea)))), since = new Date(now() - NEAR_MS).toISOString(), all: Said[] = []
    for (const agent of reader.agents().filter((one) => one.state !== 'gone' && now() - Date.parse(one.at) < NEAR_MS)) {
      for (const message of await reader.read(agent.id, { limit: 4_000, since })) if (message.from === 'person' || message.from === 'agent' || message.from === 'other') all.push({ agent, message, at: Date.parse(message.at), words: wordsIn(message.text.slice(0, 5_000), own) })
      if (signal.aborted) break
    }
    return all
  }

  /** Whether it is so, and in nobody's hands ([no]: why not), and what its agent is asked for that they do not hear ([more]): undefined when the model
   *  gave no answer. */
  const hold = async (idea: Idea, said: readonly Said[], names: ReadonlyMap<string, string>, cause: string | undefined): Promise<{ is: string; no?: string; more?: string } | undefined> => {
    const about = aboutOf(idea), who = ({ agent, message }: Said): string => { const name = names.get(agent.id) ?? agent.name; return message.from === 'agent' ? name : `${message.from === 'person' ? 'THE PERSON' : 'another agent'} to ${name}` }
    const quotes = idea.quotes.map((quote) => plain(quote).slice(0, QUOTE_LETTERS)).filter((quote) => quote.length > 12)
    const seen = quotes.flatMap((quote) => said.findLast(({ message }) => plain(message.text).includes(quote)) ?? [])
    const after = seen.flatMap((one) => said.filter(({ agent, message, at }) => agent.id === one.agent.id && at > one.at && message.from !== 'other' && !message.update).slice(0, AFTER))
    const near = [...new Set([...seen, ...after, ...nearest(about, 0, said, NEAR), ...nearest(about, now() - LATELY_MS, said, LATELY), ...nearest(about, 0, said.filter(({ agent }) => agent.id === idea.agent), OWN)])].sort((a, b) => a.at - b.at)
    const asked = `${today(now())}\n\nThe idea (${idea.kind}):\nIt saw: ${idea.seen}\nIt would say: ${idea.spoken}\nAnd ask ${names.get(idea.agent) ?? 'an agent'}: ${idea.order}\n\nWhat was written about it, the oldest first:\n${near.map((one) => `| ${stamp(one.at)}, ${who(one)}: ${flat(one.message.from === 'person' ? one.message.text : withoutOrders(one.message.text), NEAR_CHARS)}`).join('\n')}`
    const vote = async (): Promise<Run> => {
      const began = Date.now()
      try { const { text: out, ...run } = await ask.idea(asked, signal); return { ...run, out, ...(!jsonIn(out) && { failed: 'unreadable' }) } } catch (error) { return { out: '', ms: Date.now() - began, failed: failureOf(error) } }
    }
    // One in eight thinks on until its room is used up, and says nothing: that one is asked once more.
    const votes = await Promise.all(Array.from({ length: VOTES }, async () => { const first = await vote(); return first.failed === 'unreadable' && !signal.aborted ? vote() : first }))
    const answers = votes.flatMap(({ out }): Array<Record<string, unknown>> => { const one = jsonIn(out); return one ? [one] : [] })
    if (signal.aborted) return undefined
    const step = { kind: 'check' as const, ...(cause && { from: [cause] }), agent: idea.agent, in: asked, prompt: IDEA_PROMPT, runs: votes }
    if (answers.length < VOTES) {
      log(`[chief] ideas: one could not be held against what was written (${votes.flatMap(({ failed }) => failed ?? []).join(', ')})`)
      trace({ ...step, title: `No answer: ${idea.topic}`, code: ['It is neither brought nor dropped, and asked again in half an hour.'] })
      return undefined
    }
    const not = answers.find((one) => one.true !== true), taken = answers.find((one) => one.taken !== false)
    const no = not ? `it is not so: ${flat(text(not.is), 200)}` : taken ? `it is in somebody's hands: ${flat(text(taken.by) || text(taken.is), 200)}` : undefined
    // One voice is enough that it is not so. How near the order is to the words is a matter of taste, and there most of them have it.
    const others = answers.filter((one) => one.same !== true), more = others.length * 2 > VOTES ? `its agent would be asked for more than they hear: ${flat(text(others[0]!.more), 200)}` : undefined, why = no ?? more
    trace({ ...step, title: why ? `Dropped: ${idea.topic}` : `Worth bringing: ${idea.topic}`, code: [why ? `It is not brought, as ${why}` : `All ${VOTES} call it true and in nobody's hands, and what they hear the very job.`] })
    return { is: flat(text(answers[0]!.is), 300), ...(no && { no }), ...(more && { more }) }
  }

  /** Of [some] those that hold are ready, in the order they came. One that the model could not judge now is judged the next time it looks. */
  const sift = async (some: Idea[], cause?: string): Promise<void> => {
    const names = handles(reader.agents()), said = await allSaid(some), good: Good[] = [], later: Good[] = [], at = new Date(now()).toISOString()
    for (let from = 0; from < some.length && good.length < READY && !signal.aborted; from += AT_ONCE) {
      const few = some.slice(from, from + AT_ONCE), answers = await Promise.all(few.map((idea) => hold(idea, said, names, cause)))
      few.forEach((idea, i) => {
        const its = answers[i], why = its?.no ?? its?.more
        if (why) kept.dropped.push({ said: idea.spoken, why, at })
        else (its ? good : later).push({ ...idea, is: its?.is, at, ...(cause && { step: cause }) })
      })
    }
    if (signal.aborted) return
    kept.ready = [...good.slice(0, READY), ...later.slice(0, UNJUDGED)]
    save()
  }

  /** One round: a mind of its own thinks over the notes, looks up what it wants to be sure of, and writes down the best. One that they [asked] for is not the day's. */
  const over = async (asked: boolean, all: string, names: ReadonlyMap<string, string>): Promise<void> => {
    const began = now()
    kept.at = new Date(began).toISOString()
    kept.none = 'begun'
    const { day } = kept
    if (!asked) kept.day = kept.at
    // Before the round, not after it: one that a restart cuts off was paid for, and is not begun again.
    save()
    const agents = new Map(reader.agents().filter(runs).map((agent) => [plain(names.get(agent.id) ?? agent.name), agent])), runsOf: Run[] = []
    const step = trace({ kind: 'think', title: 'Ideas: thinking for itself', in: all, prompt: 'ideas', code: ['Nobody asked: it looks for what has slipped through, and for what is new.'] }), mind = openMind()
    let read: ReturnType<typeof readIdeas>
    const say = async (words: string): Promise<string> => {
      const { text: out, run } = await mind.ask(words, { timeoutMs: ROUND_MS, signal })
      runsOf.push(run ?? { out, ms: now() - began })
      return out
    }
    try {
      // Told so alone, it looked up what was long mended, and wrote down three that were not new.
      looks(0)
      await say(`${all}\n\nStep one: think freely, from these notes alone, and write down ten ideas as plain lines.`)
      looks(LOOKS)
      let next = `Step two: make sure of the best, and write them down as the JSON object.${tongue() === 'en' ? '' : ` They speak ${IN[tongue()]} with you: topic, spoken, because and about are in ${IN[tongue()]}.`}`
      // Once more where it cannot be read, or where one of them cannot be brought as it is: a good one is not lost for a word.
      for (let left = 2; left; left--) {
        read = readIdeas(await say(next), { agents, known: all, tongue: tongue(), now: now() }) ?? read
        if (read && !read.bad.length) break
        next = `${read ? `These cannot be brought as they are:\n${read.bad.map((why) => `- ${why}`).join('\n')}\nMend them, or leave them out, and write` : 'Write down the best of it now:'} the whole JSON object${read ? ' once more' : ''}, and nothing else.`
      }
    } catch (error) {
      if (signal.aborted) return
      const failed = error instanceof SessionFailed ? error.kind : errorKind(error)
      runsOf.push({ ...(error instanceof SessionFailed && error.run), out: '', ms: now() - began, failed })
      log(`[chief] ideas: it could not think for itself (${failed})`)
    } finally { await mind.close() }
    const { ideas, bad } = read ?? { ideas: [], bad: [] }, before = kept.ready.filter((one) => !ideas.some((idea) => isSame(one, idea)))
    trace({
      id: step, title: read ? `Ideas: ${ideas.length ? ideas.map(({ topic }) => topic).join(', ') : 'nothing to bring'}` : 'Ideas: no answer', ms: now() - began, runs: runsOf,
      code: [read ? `${ideas.length} to be held against all that was written of them.` : 'It is asked again in half an hour.', ...bad.map((why) => `Not one to bring, ${why}.`)],
    })
    // With no answer it is asked again, and the day's round is still to come.
    if (!read) Object.assign(kept, { none: 'failed', day })
    if (ideas.length) {
      kept.ready = [...ideas.map((idea) => ({ ...idea, at: kept.at, step })), ...before]
      save()
    }
    await sift([...ideas, ...before], step)
    if (!signal.aborted) log(`[chief] ideas: ${ideas.length} thought of in ${Math.round((now() - began) / 1000)} s, ${kept.ready.filter(({ is }) => is !== undefined).length} worth bringing`)
  }

  /** The best that is ready is opened: from now on it waits for them as anything else does, behind what an agent waits for. One that they [asked] for is not the day's. */
  const open = (asked: boolean): Decision | undefined => {
    const idea = kept.ready.find(({ is }) => is !== undefined)
    if (!idea) return undefined
    kept.ready = kept.ready.filter((one) => one !== idea)
    save()
    const agent = reader.agent(idea.agent)
    if (!agent || !runs(agent)) return open(asked)
    const names = handles(reader.agents()), taken = decisions.open().map((d) => topicFor(d, names.get(d.agent) ?? '')), [yes, no] = WAYS[wrongTongue(idea.spoken, 'en') ? 'vi' : 'en'], question = questionOf(idea.spoken)
    const d = decisions.add({
      kind: 'idea', agent: idea.agent, message: 0, question, options: [yes, no], yes: 0, no: 1, pick: 0, why: idea.because ?? '', spoken: idea.spoken, order: idea.order, tone: TONE[idea.kind], brought: asked ? 'asked' : 'idea',
      topic: ownTopic([idea.topic], { question, spoken: idea.spoken }, taken, agent.name), facts: [`What did you see? ${flat(idea.seen, 300)}`, ...(idea.is ? [`How does it stand now? ${idea.is}`] : [])],
      ...(idea.because && { because: idea.because }), ...(idea.about && { about: idea.about }),
    })
    held.set(d.id, Date.parse(idea.at))
    trace({ kind: 'decision', title: `An idea of its own, ${d.id}: ${idea.topic}`, ...(idea.step && { from: [idea.step] }), agent: d.agent, decision: d.id, code: [`They hear, ${d.tone}: "${d.spoken}"`, `On a yes ${names.get(d.agent)} gets: "${d.order}"`] })
    return d
  }

  /** It waits, and more was written since: whether somebody took it up meanwhile. */
  const stands = async (d: Decision): Promise<void> => {
    if (decisions.busy(d.id)) return
    if (now() - Date.parse(d.t) > DAY) { decisions.close(d.id, 'moved_on', {}, 'nobody took it up for a day'); return }
    if (now() - (held.get(d.id) ?? 0) < AGAIN_MS) return
    held.set(d.id, now())
    const idea: Idea = { kind: 'trouble', agent: d.agent, seen: d.facts[0]?.replace(/^What did you see\? /, '') ?? '', quotes: [], order: d.order!, topic: d.topic ?? '', spoken: d.spoken }
    const its = await hold(idea, await allSaid([idea]), handles(reader.agents()), undefined)
    if (its?.no && !decisions.busy(d.id)) decisions.close(d.id, 'moved_on', { outcome: flat(its.no, 400) }, its.no)
  }

  const turn = async (): Promise<void> => {
    const waiting = waits()
    if (waiting) return stands(waiting)
    // Each round is paid for, and without a Pro there is nobody to tell it to.
    if (!isPlugged()) return
    const asked = isAsked(), isUnjudged = kept.ready.some(({ is }) => is === undefined)
    if (!asked && !isAbout()) return
    // What was paid for comes before another round: the one that is ready, and those that only have to be held against what was written.
    if (asked && open(asked)) return
    if (asked && isUnjudged && now() >= begins()) {
      await sift(kept.ready)
      if (signal.aborted || open(asked)) return
    }
    const isDue = asked || !hadOne()
    const mayThink = isDue && (asked || (!isToday(kept.day) && !isEarly())) && now() >= begins(), names = handles(reader.agents()), all = mayThink ? await told(names) : ''
    if (signal.aborted) return
    // Too little to think over is no round: who asks a minute later waits for none to be over.
    if (mayThink && tokens(all) >= LEAST_TOKENS) {
      isThinking = true
      try { await over(asked, all, names) } finally { isThinking = false }
      // Whoever asked while it thought has had this round.
      if (kept.none === 'begun' && !signal.aborted) { kept.at = new Date(now()).toISOString(); delete kept.none; save() }
    }
    // They may ask for one at any time: those that are ready are kept true.
    else if (kept.ready.some(({ at }) => now() - Date.parse(at) >= AGAIN_MS)) await sift(kept.ready)
    if (isDue && !signal.aborted) open(asked)
  }
  /** Where they wait for one, it looks at the very time that it may think. */
  const arm = (): void => {
    clearTimeout(due)
    if (timed && !signal.aborted && isAsked() && now() < begins()) due = setTimeout(look, begins() - now())
  }
  const look = (): void => {
    if (signal.aborted) return
    running ??= turn().catch((error: unknown) => { if (!signal.aborted) log(`[chief] ideas: it could not look (${errorKind(error)})`) }).finally(() => { running = undefined; arm() })
  }
  const wish = (at: number): void => {
    wished = Math.max(Math.min(at, now()), wished ?? 0)
    if (!isAsked()) return
    // What it does now was begun without knowing of that.
    if (running) void running.then(look)
    else look()
  }
  const ticks = timed ? setInterval(look, TICK_MS) : undefined
  arm()

  return {
    look,
    next: async () => {
      const one = waits() ?? open(true)
      if (!one) wish(now())
      return one
    },
    when: () => (!isThinking && isAsked() && now() < begins() ? begins() : undefined),
    wish,
    done: async () => { await running },
    close: async () => { clearInterval(ticks); clearTimeout(due); stop.abort(); await running },
  }
}

/** Two that are the same thing: most of the words of the shorter are in the other. */
export function isSame(a: Pick<Idea, 'topic' | 'spoken'>, b: Pick<Idea, 'topic' | 'spoken'>): boolean {
  const [one, other] = [a, b].map(({ topic, spoken }) => new Set(content(`${topic} ${spoken}`))), [few, many] = one!.size < other!.size ? [one!, other!] : [other!, one!]
  return [...few].filter((word) => many.has(word)).length >= few.size * 0.6
}

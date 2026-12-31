/**
 * What the fake model makes of Chief's words, for the stories: enough sense to open the decision a test expects when an
 * agent's words say so, and to answer the person as a test says. It reads what Chief really gave it, in the shape
 * brain/think.ts writes, so a batch that lost an agent's words brings no decision, and the story fails.
 */
import type { OpenInput } from '../../src/chief/brain/check.js'
import { told } from '../../src/chief/brain/testing/fakes.js'
import type { Answer, Look, Mind } from './chiefRelay.js'

export interface Message { n: number; who: string; text: string }
export interface Quoted extends Message { agent: string }

/** Each message quoted in [text], as brain/describe.ts writes it. */
const messagesIn = (text: string): Message[] => [...text.matchAll(/^#(\d+) · [^·\n]+ · ([^:\n]+):\n((?:\|.*(?:\n|$))+)/gm)]
  .map(([, n, who, lines]) => ({ n: Number(n), who, text: lines.split('\n').filter(Boolean).map((line) => line.replace(/^\| ?/, '')).join('\n') }))
/** Each message Think was given, by the agent whose part of the batch it stands in. */
export const quoted = (batch: string): Quoted[] =>
  batch.split(/^=== /m).slice(1).flatMap((part) => messagesIn(part).map((message) => ({ agent: part.slice(0, part.indexOf(' · ')), ...message })))

/** The fake engine says what it is given twice, `considering: …` as it begins and `answer 3: …` as it ends: no question of its own, whatever
 *  words are in it. An answer holds the question it is to, and by the first of these each came back as it was answered (2026-12-30). */
const isEcho = (text: string): boolean => /^(?:considering|answer \d+): /.test(text)

/** A decision the model sees in the first message of an agent's that holds [when]. */
export interface Brings { when: string; /** What it is about, written once it is open. */ about?: string; open: Partial<Omit<OpenInput, 'agent' | 'message'>> & Pick<OpenInput, 'question' | 'options' | 'spoken'> }
/** Words that settle what waits, by what they hold: the person's to the agent, or for `moot` the agent's own. Beside these, a
 *  plain "yes" or "no" of the person's does; nothing else. [question]: the one they are about, where an agent asks two. */
export interface Settles { when: string; is: 'answered' | 'moot'; option?: number; question?: string }
/** [goesOn]: it is asked again with what its tools answered, where a model is done with that otherwise. */
/** What came of an order that holds [when], by the agent's words since: as brain/prompts/report.md asks for it. */
export interface Comes { when: string; done: 'yes' | 'part' | 'cannot' | 'no'; said: string }
/** What Think puts on the page once an agent's message holds [when], and what is said of it aloud, [en]: one sentence, or that and more. */
export interface Writes { when: string; project: string; text: string; en: string | string[] }
export type Hears = { when: RegExp; answer: Answer | ((look: Look) => Answer); goesOn?: true }

/** The decision they were just asked, as Talk is told it; else the first that waits. */
export function asked(look: Look): string {
  const id = /^They were just asked (d[\w-]+):/m.exec(look.asked)?.[1] ?? [...look.text.matchAll(/^(d[\w-]+) · /gm)].at(-1)?.[1]
  if (!id) throw new Error('Talk was told of no decision')
  return id
}
/** What the person said, as Talk is told it; asked once more for its answer (shorter, or at once), what they said before that. */
export const said = (look: Look): string => {
  const words = (text: string) => [...text.matchAll(/^They said: "(.*)"$/gm)].at(-1)?.[1]
  return words(look.asked) ?? (/^They (?:touched|were just asked)/.test(look.asked) ? undefined : words(look.text)) ?? ''
}
/** What it does with an order for an agent that they call as its line begins: its `tell`. Whom any other order is for a story says itself. */
const orders = (look: Look): Answer | undefined => {
  const its = told(said(look), [...look.text.matchAll(/<agents>\n([^]*?)\n<\/agents>/g)].flatMap(([, lines]) => lines!.split('\n').map((line) => ({ name: line.split(' · ')[0]! }))))
  return its && [{ use: 'tell', input: its }]
}
/** Chief says that their words reached an agent, in any of its ways (brain/speech.ts WENT_TO). */
export const SAYS_SENT = /(?:^|[.!?]\s)(?:Sent\b|Done, it is with|It is with [^.!?]{1,80} now|On its way|Gửi cho|[^.!?]{1,40} (?:nhận được rồi|có rồi nhé))/i
/** Chief says that it lets them be for now (standby.ts `later`, `busy`). */
export const SAYS_LATER = /\b(?:later|I'll remind you|I won't disturb you)\b/i
/** What an agent said last, as Talk is told it: its newest line. */
export const lastWords = (look: Look, agent: string): string =>
  [...look.text.matchAll(new RegExp(`^${agent} · .* · said: "(.*)"$`, 'gm'))].at(-1)?.[1] ?? 'Nobody has said.'

/** Talk's words are heard only between <say> and </say>, so that is how it writes them; one that has the marks already is as it is. */
const aloud = (answer: Answer): Answer => Array.isArray(answer) ? answer.map((block) => typeof block === 'string' && block !== '-' && !block.includes('<say>') ? `<say>${block}</say>` : block) : answer

/** [text] has [when] in it, and not another number: "banner 2" is not in "banner 26". */
const holds = (text: string, when: string): boolean => { for (let at = text.indexOf(when); at >= 0; at = text.indexOf(when, at + 1)) if (!/\d$/.test(when) || !/\d/.test(text[at + when.length] ?? '')) return true; return false }

export class StoryMind {
  /** Decisions already opened, by `when`: the model brings one thing once. */
  private readonly brought = new Set<string>()
  /** What came of their orders. One that is not here is not done. */
  readonly comes: Comes[] = []
  readonly writes: Writes[] = []
  /** How an agent says a message of its on the phone (brain/line/says.ts), where that is too long to be read out: by what the message holds. */
  readonly phones: Array<{ when: string; said: string }> = []
  constructor(readonly brings: Brings[] = [], readonly hears: Hears[] = [], readonly settles: Settles[] = []) {}

  readonly mind: Mind = (look) => look.session === 'think' ? this.think(look) : look.session === 'talk' ? aloud(this.talk(look)) : look.session === 'look' ? this.look(look) : undefined

  /** One agent on its own: whether what it said last, or asks on its screen, is the person's. */
  private look(look: Look): Answer {
    const prompt = JSON.stringify(look.request.system ?? '')
    if (prompt.includes('is on the phone with you')) return [this.phones.find(({ when }) => look.asked.includes(when))?.said ?? 'It is done, and there is more, just ask.']
    if (/\bmoot\b/.test(prompt)) return this.still(look)
    // A name or a customer in a question is asked about once more (brain/private.ts checkNames): it is private where the story says so.
    if (prompt.includes('Judge whether all these words are safe to read aloud')) return [this.brings.some(({ open }) => open.isPrivate && look.asked.includes(open.question)) ? 'yes' : 'no']
    if (prompt.includes('{\\"done\\":')) {
      const { done, said } = this.comes.find(({ when }) => holds(look.asked, when)) ?? { done: 'no', said: '' }
      return [JSON.stringify({ done, said, isPrivate: false })]
    }
    // An idea of Chief's own, held against what was written before it is brought (brain/ideas.ts hold): in a story it is so, and nobody has it.
    if (prompt.includes('\\"taken\\"')) return [JSON.stringify({ is: 'It is so.', true: true, taken: false, by: '', same: true, more: '' })]
    if (prompt.includes('{\\"about\\":')) return [JSON.stringify({ about: this.brings.find(({ open }) => look.asked.includes(open.question))?.about ?? '' })]
    if (prompt.includes('{\\"en\\":')) return [JSON.stringify({ en: this.writes.find(({ text }) => look.asked.includes(text))?.en ?? 'It goes on as planned.' })]
    // Of the message it is to judge, as a model reads it: a newer one beside it is not this one's, however soon it came.
    const judge = /^The message to judge is #(\d+)\./m.exec(look.asked)?.[1], screen = /^The question open on its screen(?: \(its message is #(\d+)\))?:\n((?:\|.*(?:\n|$))+)/m.exec(look.asked)
    const onScreen = screen && (judge === undefined || screen[1] === judge) ? screen[2] : undefined, all = quoted(look.asked)
    const last = onScreen ?? (judge === undefined ? all.findLast(({ who }) => who === 'the agent') : all.find(({ n }) => n === Number(judge)))?.text ?? ''
    const it = isEcho(last) ? undefined : this.brings.find(({ when }) => holds(last, when))
    if (!it) return [JSON.stringify({ asks: '', if_silent: 'Nothing.', bring: false, why: 'A report.' })]
    const { question, options, spoken, topic, facts = [], pick = 0, why = 'It is ready.', kind = 'other', isPrivate = false } = it.open
    return [JSON.stringify({ asks: question, if_silent: 'It waits.', bring: true, why, question, options, pick, kind, spoken, topic, facts, isPrivate, ...(!isPrivate && { publicWhy: 'Only the work itself is named.' }) })]
  }

  /** Whether what waits was settled by what was said since (brain/still.ts, brain/prompts/think-still.md). */
  private still(look: Look): Answer {
    const since = messagesIn(look.asked.slice(look.asked.indexOf('What was said since')))
    const by = (whose: string, is: (text: string) => boolean) => since.findLast(({ who, text }) => who === whose && is(text))
    const open = [JSON.stringify({ is: 'open', message: null, option: null, why: 'They wrote about something else.' })]
    for (const { when, is, option = null, question } of this.settles) {
      const message = by(is === 'moot' ? 'the agent' : 'THE PERSON', (text) => holds(text, when))
      if (message) return question && !look.asked.includes(question) ? open : [JSON.stringify({ is, message: message.n, option, why: 'It is said here.' })]
    }
    // Chief says with their words which question they were to: another one of the same agent's is still open.
    const isElsewhere = (text: string): boolean => { const to = /That is my answer to "([^"]*)"/.exec(text)?.[1]; return to !== undefined && !this.brings.some(({ open: { question, spoken } }) => look.asked.includes(question) && to.includes(spoken)) }
    const plain = by('THE PERSON', (text) => /^(?:yes|no)\b/i.test(text) && !isElsewhere(text))
    return plain ? [JSON.stringify({ is: 'answered', message: plain.n, option: null, why: 'They said so.' })] : open
  }

  private think(look: Look): Answer {
    // What its tools answered is the end of this look: nothing is tried again.
    if (look.results.length) return ['Done.']
    const said = quoted(look.asked).filter(({ who, text }) => who === 'the agent' && !isEcho(text))
    const opens = this.brings.flatMap(({ when, open }) => {
      const at = this.brought.has(when) ? undefined : said.find(({ text }) => holds(text, when))
      if (!at) return []
      this.brought.add(when)
      return [{ use: 'open_decision', input: { agent: at.agent, message: at.n, kind: 'ship', facts: [], pick: 0, why: 'It is ready.', isPrivate: false, ...open } }]
    })
    const now = new Date(), clock = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
    const pages = this.writes.flatMap(({ when, project, text }) => {
      if (this.brought.has(`page: ${when}`) || !said.some((one) => holds(one.text, when))) return []
      this.brought.add(`page: ${when}`)
      return [{ use: 'write_page', input: { project, text: `${text} (${now.getDate()} ${now.toLocaleString('en', { month: 'short' })} ${clock})` } }]
    })
    return opens.length + pages.length ? [...pages, ...opens] : ['Nobody needs the person.']
  }

  private talk(look: Look): Answer {
    const heard = this.hears.find(({ when }) => when.test(said(look)))
    // Its tool has answered: what became of it is said by code, and nothing else was asked.
    if (look.results.length && !heard?.goesOn) return ['-']
    if (!heard) return orders(look) ?? ['I did not get that.']
    return typeof heard.answer === 'function' ? heard.answer(look) : heard.answer
  }
}

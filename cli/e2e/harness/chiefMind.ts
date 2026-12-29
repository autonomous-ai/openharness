/**
 * What the fake model makes of Chief's words, for the stories: enough sense to open the decision a test expects when an
 * agent's words say so, and to answer the person as a test says. It reads what Chief really gave it, in the shape
 * brain/think.ts writes, so a batch that lost an agent's words brings no decision, and the story fails.
 */
import type { OpenInput } from '../../src/chief/brain/check.js'
import type { Answer, Look, Mind } from './chiefRelay.js'

export interface Quoted { agent: string; n: number; who: string; text: string }

/** Each message Think was given, by the agent whose part of the batch it stands in. */
export function quoted(batch: string): Quoted[] {
  const found: Quoted[] = []
  for (const part of batch.split(/^=== /m).slice(1)) {
    const agent = part.slice(0, part.indexOf(' · '))
    for (const [, n, who, lines] of part.matchAll(/^#(\d+) · [^·\n]+ · ([^:\n]+):\n((?:\|.*(?:\n|$))+)/gm)) {
      found.push({ agent, n: Number(n), who, text: lines.split('\n').filter(Boolean).map((line) => line.replace(/^\| ?/, '')).join('\n') })
    }
  }
  return found
}

/** The fake engine answers what it is given with it, `answer 3: …`: no question of its own, whatever words are in it. */
const isEcho = (text: string): boolean => /^answer \d+: /.test(text)

/** A decision the model sees in the first message of an agent's that holds [when]. */
export interface Brings { when: string; open: Partial<Omit<OpenInput, 'agent' | 'message'>> & Pick<OpenInput, 'question' | 'options' | 'spoken'> }
/** Words of the person's to the agent that settle what waits, by what they hold. Any others settle nothing. */
export interface Settles { when: string; is: 'answered' | 'moot'; option?: string }
export type Hears = { when: RegExp; answer: Answer | ((look: Look) => Answer) }

/** The decision they were just asked, as Talk is told it; else the first that waits. */
export function asked(look: Look): string {
  const id = /^They were just asked (d[\w-]+):/m.exec(look.asked)?.[1] ?? [...look.text.matchAll(/^(d[\w-]+) · /gm)].at(-1)?.[1]
  if (!id) throw new Error('Talk was told of no decision')
  return id
}
/** What the person said, as Talk is told it. */
export const said = (look: Look): string => [...look.asked.matchAll(/^They said: "(.*)"$/gm)].at(-1)?.[1] ?? ''
/** What an agent said last, as Talk is told it: its newest line. */
export const lastWords = (look: Look, agent: string): string =>
  [...look.text.matchAll(new RegExp(`^${agent} · .* · said: "(.*)"$`, 'gm'))].at(-1)?.[1] ?? 'Nobody has said.'

/** Talk's words are heard only between <say> and </say>, so that is how it writes them; one that has the marks already is as it is. */
const aloud = (answer: Answer): Answer => Array.isArray(answer) ? answer.map((block) => typeof block === 'string' && block !== '-' && !block.includes('<say>') ? `<say>${block}</say>` : block) : answer

export class StoryMind {
  /** Decisions already opened, by `when`: the model brings one thing once. */
  private readonly brought = new Set<string>()
  constructor(readonly brings: Brings[] = [], readonly hears: Hears[] = [], readonly settles: Settles[] = []) {}

  readonly mind: Mind = (look) => look.session === 'think' ? this.think(look) : look.session === 'talk' ? aloud(this.talk(look)) : look.session === 'look' ? this.look(look) : undefined

  /** One agent on its own: whether what it said last, or asks on its screen, is the person's. */
  private look(look: Look): Answer {
    if (/\bmoot\b/.test(JSON.stringify(look.request.system ?? ''))) return this.still(look)
    const onScreen = /^The question open on its screen[^\n]*:\n((?:\|.*(?:\n|$))+)/m.exec(look.asked)?.[1]
    const last = onScreen ?? quoted(look.asked).findLast(({ who }) => who === 'the agent')?.text ?? ''
    const it = isEcho(last) ? undefined : this.brings.find(({ when }) => last.includes(when))
    if (!it) return [JSON.stringify({ asks: '', if_silent: 'Nothing.', bring: false, why: 'A report.' })]
    const { question, options, spoken, facts = [], pick = 0, why = 'It is ready.' } = it.open
    return [JSON.stringify({ asks: question, if_silent: 'It waits.', bring: true, why, question, options, pick, spoken, facts })]
  }

  /** Whether what waits was answered by what the person wrote to the agent since (brain/prompts/think-still.md). */
  private still(look: Look): Answer {
    const wrote = quoted(look.asked).filter(({ who }) => who === 'THE PERSON')
    for (const { when, is, option } of this.settles) {
      const message = wrote.findLast(({ text }) => text.includes(when))
      if (message) return [JSON.stringify({ is, message: message.n, ...(option === undefined ? {} : { option }), why: 'They said so.' })]
    }
    return [JSON.stringify({ is: 'open', why: 'They wrote about something else.' })]
  }

  private think(look: Look): Answer {
    // What its tools answered is the end of this look: nothing is tried again.
    if (look.results.length) return ['Done.']
    const said = quoted(look.asked).filter(({ who, text }) => who === 'the agent' && !isEcho(text))
    const opens = this.brings.flatMap(({ when, open }) => {
      const at = this.brought.has(when) ? undefined : said.find(({ text }) => text.includes(when))
      if (!at) return []
      this.brought.add(when)
      return [{ use: 'open_decision', input: { agent: at.agent, message: at.n, kind: 'ship', facts: [], pick: 0, why: 'It is ready.', ...open } }]
    })
    return opens.length ? opens : ['Nobody needs the person.']
  }

  private talk(look: Look): Answer {
    // Its tool has answered: what became of it is said by code, and nothing else was asked.
    if (look.results.length) return ['-']
    const heard = this.hears.find(({ when }) => when.test(said(look)))
    if (!heard) return ['I did not get that.']
    return typeof heard.answer === 'function' ? heard.answer(look) : heard.answer
  }
}

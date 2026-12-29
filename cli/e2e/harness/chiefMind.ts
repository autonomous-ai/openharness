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

/** A decision the model sees in the first message of an agent's that holds [when]. */
export interface Brings { when: string; open: Partial<Omit<OpenInput, 'agent' | 'message'>> & Pick<OpenInput, 'question' | 'options' | 'spoken'> }
export type Hears = { when: RegExp; answer: Answer | ((look: Look) => Answer) }

export class StoryMind {
  /** Decisions already opened, by `when`: the model brings one thing once. */
  private readonly brought = new Set<string>()
  constructor(readonly brings: Brings[] = [], readonly hears: Hears[] = []) {}

  readonly mind: Mind = (look) => look.session === 'think' ? this.think(look) : look.session === 'talk' ? this.talk(look) : undefined

  private think(look: Look): Answer {
    // What its tools answered is the end of this look: nothing is tried again.
    if (look.results.length) return ['Done.']
    const said = quoted(look.asked).filter(({ who }) => who === 'the agent')
    const opens = this.brings.flatMap(({ when, open }) => {
      const at = this.brought.has(when) ? undefined : said.find(({ text }) => text.includes(when))
      if (!at) return []
      this.brought.add(when)
      return [{ use: 'open_decision', input: { agent: at.agent, message: at.n, kind: 'ship', facts: [], pick: 0, why: 'It is ready.', ...open } }]
    })
    return opens.length ? opens : ['Nobody needs the person.']
  }

  private talk(look: Look): Answer {
    const asked = look.asked
    const heard = this.hears.find(({ when }) => when.test(asked))
    if (!heard) return ['I did not get that.']
    return typeof heard.answer === 'function' ? heard.answer(look) : heard.answer
  }
}

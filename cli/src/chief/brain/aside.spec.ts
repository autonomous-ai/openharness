/**
 * A model that writes what it thinks. It has no room to think in, so on a hard one it thought on paper: up to 1,000 tokens before
 * the first word of its answer, and all they heard was "Let me look." (2026-12-29). That a session stops it is session.spec.ts's.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { AskOptions, Session } from './session.js'
import { strays } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const THOUGHTS = 'The gate note is waiting for a decision. The person said that they would rather not do it by themselves. That could be a no to it, or a wish that somebody else does it. I should think about which of the tools fits. '.repeat(4)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, van: ChiefAgent, note: Decision
/** What the model writes, one after the other; a function for what it does first. */
let writes: Array<string | { looks: string[]; /** What each of these calls does, where it is no look. */ does?: () => Promise<unknown> } | (() => Promise<string>)>
let given: string[], steps: Step[], voices: number

/** As the real one does: what strays is stopped, it is told what to write, and a second time nothing comes of it. */
const session: Session = {
  async ask(text, { begins, onText }: AskOptions = {}) {
    given.push(text)
    const out: string[] = []
    for (let tries = 0; ; tries++) {
      const next = writes.shift() ?? '<say></say>'
      if (typeof next === 'object') {
        let no: string | undefined
        for (const tool of next.looks) {
          no = begins?.vain?.(tool)
          if (no !== undefined) break
          if (next.does) await next.does()
          else (talk.turn()!.looks ??= []).push(`${tool} ${talk.turn()!.looks!.length}`)
        }
        if (no === undefined) { tries--; continue }
        begins!.told?.('vain')
        given.push(no)
        continue
      }
      const all = typeof next === 'string' ? next : await next()
      let soFar = '', how: 'before' | 'after' | undefined
      for (const part of all.match(/[^]{1,9}/g) ?? []) { soFar += part; onText?.(soFar, false); how = begins?.strays(soFar); if (how) break }
      out.push(soFar)
      const isLost = how === 'before' && tries > 0
      if (how !== 'before' || isLost) return { text: isLost ? '' : soFar, tokens: 1, run: { out: out.join('\n'), ms: 1, ...(isLost && { strayed: true }) } }
      begins!.told?.('thoughts')
      given.push(begins!.else)
    }
  },
  close: async () => {},
}

beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, writes, given, steps, voices] = [new FakeReader(), new FakeDevices(), [], [], [], 0]
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, fits: async ({ message }) => (/shed/.test(message) ? 'more' : 'so') })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, trace: ({ id, ...more }) => {
    const was = steps.find((one) => one.id === id)
    if (was) return Object.assign(was, more).id
    steps.push({ ...more, id: `s${steps.length}`, at: '' } as Step)
    return steps.at(-1)!.id
  } })
  note = decisions.add({
    kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'The gate is stuck. I can write the painters a note. Should I?').n, question: 'Write the painters a note about the gate?', options: ['Yes, write it', 'No, I tell them'],
    facts: ['They come at nine'], spoken: 'The gate is stuck. Write the painters a note?', pick: 0, why: 'They would stand outside.', topic: 'Gate note', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: note.id })
  await devices.until(() => devices.clips.length === 1)
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string[]> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text)
}

it('is told once to answer, in the same turn, and nothing of its thoughts is heard', async () => {
  writes = [THOUGHTS, '<say>[calm] They come at nine, so soon. Write it?</say>']
  expect((await say('what happens if they stand in front of it')).join(' ')).toMatch(/^They come at nine, so soon\./)
  expect(given).toHaveLength(2)
  expect(given[1]).toBe('They hear none of that, and they are waiting. No more thoughts: call a tool if they decided or gave an order, else answer in English, as <say>[feeling] …</say>.')
  const step = steps.find((one) => one.prompt === 'talk' && one.runs)!
  expect(step.code).toContain('it wrote what it thought instead of an answer: it was stopped, and told to answer')
  // Whoever watches reads what it thought.
  expect(step.runs![0]!.thought).toMatch(/^The gate note is waiting/)
})

// "What is the score of the senses right now?": two looks found nothing, and it began the next as each was refused, for twelve seconds.
it('is told to answer as it goes on looking after its second look, and may still do what they want', async () => {
  writes = [{ looks: ['search', 'read_agent', 'search'] }, '<say>[calm] I have not seen a time for that. Do you mean the painters?</say>']
  expect((await say('when do they come to the back door on Friday')).join(' ')).toMatch(/Do you mean the painters\?/)
  expect(given).toHaveLength(2)
  expect(given[1]).toBe('They hear none of that, and they are waiting. Nothing more can be looked up: answer with what you have, in one sentence. If you did not find it, say so and ask which one they mean, in English, as <say>[feeling] …</say>.')
  expect(steps.find((one) => one.prompt === 'talk' && one.runs)!.code).toContain('it went on with a tool that was of no more use: it was stopped, and told to answer')
  writes = [{ looks: ['search', 'read_agent', 'decide'] }, '<say>[calm] They come at nine.</say>']
  expect((await say('and what if they come by the garden')).join(' ')).toMatch(/They come at nine\./)
  expect(given).toHaveLength(3)
})

// Refused four times it was told to call no tool, and it called the same one a thousand times more, for 25 seconds (chiefOrders.e2e.ts, 2026-12-31).
it.each(['tell', 'decide', 'search'])('is told to ask as it goes on after four refusals, with whatever tool: %s', async (tool) => {
  let tried = 0
  const does = async (): Promise<void> => { tried++; expect(await delivery.tell(talk.turn(), { agents: ['Shelf'], message: 'Paint the shed.', words: 'the wide one' })).toMatchObject({ ok: false }) }
  writes = [{ looks: ['tell', 'tell', 'tell', 'tell', tool, tool, tool], does }, '<say>[curious] What shall I tell Shelf?</say>']
  expect((await say('tell Shelf to take the wide one')).join(' ')).toMatch(/What shall I tell Shelf\?/)
  expect([tried, given.length, devices.sends]).toEqual([4, 2, []])
  expect(given[1]).toBe('They hear none of that, and they are waiting. Nothing was sent, and nothing will be now: ask them one short question, in English, as <say>[feeling] …</say>.')
  expect(steps.find((one) => one.prompt === 'talk' && one.runs)!.code).toContain('it went on with a tool that was of no more use: it was stopped, and told to answer')
})

it('still does what they want of it', async () => {
  const words = 'write it on the red paper, and in big letters'
  writes = [THOUGHTS, async () => { await delivery.decide(talk.turn(), { decision: note.id, words, clear: true }); return '<say></say>' }]
  await say(words)
  expect(given).toHaveLength(2)
  expect(devices.sends).toEqual([{ agentId: van.id, text: expect.stringMatching(/^write it on the red paper, and in big letters/i) }])
})

/** With no tool to choose from it begins with its answer, every time (door.ts). */
const isAsked = (text: string, plain: Array<boolean | undefined>) => async (): Promise<string> => { plain.push(talk.turn()?.isPlain); return text }
it.each(['what happens if they stand in front of it', 'can they come by the garden instead', 'should somebody open the back door'])('is asked once more with no tool to choose when it only thinks on: "%s" is answered', async (words) => {
  const plain: Array<boolean | undefined> = []
  writes = [isAsked(THOUGHTS, plain), isAsked(THOUGHTS, plain), isAsked('<say>[calm] They come at nine.</say>', plain)]
  expect((await say(words)).join(' ')).toMatch(/They come at nine\./)
  expect([plain.length, plain.at(-1), devices.sends]).toEqual([3, true, []])
  // Nor is what comes next.
  writes = [isAsked('<say>[calm] The back door is open.</say>', plain)]
  await say('write it on the red paper, and in big letters')
  expect(plain.at(-1)).not.toBe(true)
})
it('and so it is where it marked nothing, and then only thinks', async () => {
  const plain: Array<boolean | undefined> = []
  writes = ['They ask about the gate.', isAsked(THOUGHTS, plain), isAsked(THOUGHTS, plain), isAsked('<say>[calm] They come at nine.</say>', plain)]
  expect((await say('can they come by the garden instead')).join(' ')).toMatch(/They come at nine\./)
  expect(plain.at(-1)).toBe(true)
})
// "I couldn't make that out. Once more?" had them say it again, and it had been heard well (2026-12-30).
it('says that it has no answer when nothing but thoughts comes, and does not ask for their words again', async () => {
  writes = Array.from({ length: 12 }, () => THOUGHTS)
  const said = (await say('can they come by the garden instead')).join(' ')
  expect(said).toMatch(/I have no answer to that\.$/)
  expect(said).not.toMatch(/think|tools|gate note is waiting|once more/i)
  // The question stands before them as it did.
  writes = []
  await say('Yes, write it.')
  expect(decisions.get(note.id)!.call).toBe(0)
})
it('an order that it only thinks about is never made one with no tool', async () => {
  const plain: Array<boolean | undefined> = []
  writes = Array.from({ length: 6 }, () => isAsked(THOUGHTS, plain))
  await say('write it on the red paper, and in big letters')
  expect(plain).not.toContain(true)
  expect(devices.sends).toEqual([])
})

it('hears an answer in other brackets, and does not ask what they said', async () => {
  for (const wrote of ['[say][calm] They come at nine.[/say]', '[say][calm] They come at nine.', `${THOUGHTS.slice(0, 90)}\n(say)[calm] They come at nine.(/say)`]) {
    writes = [wrote]
    expect((await say('what happens if they stand in front of it')).join(' '), wrote).toMatch(/^They come at nine\./)
  }
})

it('knows an answer from thoughts', () => {
  for (const text of ['', 'Hm.', '<say>[calm] They come at nine.</say>', `<say>[calm] ${'They come at nine, and that is soon. '.repeat(8)}`, `[calm] ${'They come at nine. '.repeat(12)}`, 'It is about the gate. <say>[calm] At nine.</say>', '<say></say>', `${THOUGHTS.slice(0, 150)}<say>[calm] At`]) expect(strays(text), text).toBeUndefined()
  for (const text of [THOUGHTS.slice(0, 170), `The answer goes between <say> and </say>. ${THOUGHTS}`, `<say>${THOUGHTS}`]) expect(strays(text), text).toBe('before')
  for (const text of [`<say>[calm] At nine.</say>\n${THOUGHTS}`, `<say></say> ${THOUGHTS}`]) expect(strays(text), text).toBe('after')
})

/** They pause for half a second, and it may be all they say: it is thought about at once, and nothing else is done on it. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, dir: string, site: ChiefAgent
let steps: Map<string, Step>, asked: string[], stopped: number
/** The model writes when it is let to. */
let write: (words: string) => void
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
/** What the file of the talk holds: another Chief reads it. */
const kept = (): string[] => { const all: string[] = []; new Book(dir).news('talk', (line) => { all.push(`${String(line.heard)} / ${String(line.said)}`) }); return all }

beforeEach(async () => {
  dir = folder()
  const book = new Book(dir)
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  reader.add('Docs')
  steps = new Map()
  asked = []
  stopped = 0
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, trace })
  const session: Session = {
    ask: (text, { signal } = { timeoutMs: 1 }) => new Promise((done, failed) => {
      asked.push(text)
      write = (words) => done({ text: `<say>${words}</say>`, tokens: 1, run: { out: `<say>${words}</say>`, ms: 1 } })
      signal?.addEventListener('abort', () => { stopped++; failed(new SessionFailed('cancelled', true)) })
    }),
    close: async () => {},
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, trace })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const beta = (): Decision => decisions.add({
  kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: ['All 31 checks pass.'], spoken: 'The beta is ready. Open it tonight?', pick: 1, why: 'x', yes: 0, no: 1,
})
const tap = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await devices.says() }


it('G1 words that the recognizer doubts are doubted also where they had paused before they were done', async () => {
  const d = beta()
  await tap(d)
  talk.line({ perhaps: { id: 'v1', text: 'could you keep it closed', unsure: 'could you keep it closed'.split(' ') } } as never)
  await settle()
  // Thought about by now, and nothing goes on it.
  expect([asked.length, devices.sends]).toEqual([1, []])
  talk.line({ heard: { id: 'v1', text: 'could you keep it closed', unsure: 'could you keep it closed'.split(' ') } } as never)
  await settle()
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: false })
  expect(devices.sends).toEqual([])
})
it('G2 the same without a pause', async () => {
  const d = beta()
  await tap(d)
  talk.line({ heard: { id: 'v1', text: 'could you keep it closed', unsure: 'could you keep it closed'.split(' ') } } as never)
  await settle()
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: false })
  expect(devices.sends).toEqual([])
})
it('G3 what Chief says by itself while it thinks at a pause is kept, though they go on', async () => {
  // An agent's end of words that were held comes just then.
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  write('Site is live.')
  await settle()
  const before = kept().length
  talk.line({ heard: { id: 'v2', text: 'how is Site and Docs' } })
  await settle()
  write('Both are fine.')
  await settle()
  expect(kept().slice(before)).toEqual(['how is Site and Docs / Both are fine.'])
})

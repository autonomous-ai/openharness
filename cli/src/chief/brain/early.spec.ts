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

it('a question is asked of the model at once, its answer is made, and it is kept once it was all they said', async () => {
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  expect(asked).toHaveLength(1)
  write('Site is live since ten.')
  await settle()
  expect(devices.clips).toMatchObject([{ text: 'Site is live since ten.', answers: 'v1' }])
  expect(kept()).toEqual([])
  expect([...steps.values()].find((one) => one.kind === 'talk')).toMatchObject({ early: 'begun' })
  talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 300 } })
  await settle()
  expect(kept()).toEqual(['How is Site? / Site is live since ten.'])
  expect(asked).toHaveLength(1)
  expect(devices.clips).toHaveLength(1)
  expect([...steps.values()].find((one) => one.kind === 'talk')).toMatchObject({ early: 'stood' })
  expect([...steps.values()].map((one) => one.title)).toContain('They said: How is Site?')
})

it('also when they are done before the model is', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  talk.line({ heard: { id: 'v1', text: 'how is Site' } })
  await settle()
  write('Site is live since ten.')
  expect(await devices.says()).toMatchObject({ text: 'Site is live since ten.', answers: 'v1' })
  expect(asked).toHaveLength(1)
  await settle()
  expect(kept()).toEqual(['how is Site / Site is live since ten.'])
})

it('what they were asked is still what they were asked when they go on', async () => {
  const d = beta()
  await tap(d)
  const before = kept()
  for (const goesOn of [() => talk.line({ speaking: true }), () => talk.line({ heard: { id: 'v9', text: 'uh' } }), () => talk.line({ touch: 'stop' })]) {
    const was = stopped
    talk.line({ perhaps: { id: 'v2', text: 'how many checks did it pass' } })
    await settle()
    goesOn()
    await settle()
    expect(stopped).toBe(was + 1)
    expect(kept()).toEqual(before)
    expect([...steps.values()].findLast((one) => one.kind === 'talk')).toMatchObject({ early: 'dropped' })
  }
  talk.line({ heard: { id: 'v3', text: 'yes' } })
  await settle()
  expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(/^Yes, open it\n/) }])
})

it('"yes" at a pause is nothing yet: it may go on "but not in Europe"', async () => {
  await tap(beta())
  for (const words of ['yes', 'okay do that', 'tell Docs to wait', 'later', 'the docs one, use topics', "that's all"]) talk.line({ perhaps: { id: words, text: words } })
  await settle()
  expect([asked, devices.sends, decisions.open().length]).toEqual([[], [], 1])
  talk.line({ heard: { id: 'v1', text: 'yes, but not in Europe' } })
  await settle()
  expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^yes, but not in Europe\n/) }])
})

it('and a model that wants to send on it is refused', async () => {
  await tap(beta())
  talk.line({ perhaps: { id: 'v1', text: 'how many checks did it pass' } })
  await settle()
  expect(await delivery.decide(talk.turn(), { decision: decisions.open()[0].id, option: 'Yes, open it', words: 'how many checks did it pass' })).toMatchObject({ ok: false, why: expect.stringContaining('not finished') })
  expect(await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait.', words: 'how many checks did it pass' })).toMatchObject({ ok: false })
  expect(devices.sends).toEqual([])
})

it('what wants a tool at a pause is asked for anew once they are done: nothing of it is lost to the pause', async () => {
  const d = beta()
  await tap(d)
  talk.line({ perhaps: { id: 'v1', text: 'could you keep it closed' } })
  await settle()
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: false })
  await settle()
  expect([stopped, talk.turn()]).toEqual([1, undefined])
  talk.line({ heard: { id: 'v1', text: 'could you keep it closed' } })
  await settle()
  // The answer made on that refusal is not what they hear.
  expect(asked).toHaveLength(2)
  expect(devices.clips.filter((one) => one.answers === 'v1')).toEqual([])
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: true })
})

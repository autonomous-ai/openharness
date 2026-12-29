/** An hour without a model, as the person has it: from the first refusal to "I'm back.", and the first word of a new version. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk
let site: ChiefAgent, docs: ChiefAgent
let isOut: boolean, asked: string[], tries: number, voices: number
/** A text that the server refuses, with a good key. */
let refuses: RegExp | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 15, 0) })
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  isOut = false
  refuses = undefined
  asked = []
  tries = voices = 0
  // The model refuses each ask while it is out: known after 2.3 s, and to all of Chief.
  const session: Session = {
    close: async () => {},
    async ask(text) {
      asked.push(text)
      if (!isOut && !refuses?.test(text)) { const out = '<say>[cheerful] Two pages are live.</say>'; return { text: out, tokens: 1, run: { out, ms: 1 } } }
      await new Promise((done) => setTimeout(done, 2_300))
      if (isOut) went(true)
      throw new SessionFailed('refused', true)
    },
  }
  known = false
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, isOut: () => known, tryNow: () => { tries++ } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** As reach.ts tells it. */
let known: boolean
const went = (out: boolean): void => { if (known !== out) { known = out; talk.model(out) } }
/** The devices, once Chief has told them. */
const shown = (out: boolean, since: string): void => { talk.line(out ? { out: since } : { back: since }); talk.line({ pro: !out, quiet: false }) }
const say = async (text: string, ms = 50): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(ms); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }
const waits = (topic: string): Decision => decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes', 'No'], facts: [], spoken: `The ${topic} is ready. Take it?`, pick: 0, why: 'x', topic, yes: 0, no: 1 })
const heard = (): void => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }) }

it('is told in one sentence, the talk is over with it, and the Pro shows it once that was heard', async () => {
  isOut = true
  talk.line({ touch: 'talk' })
  expect(await say('what is new on the site', 2_400)).toBe("I can't think right now. I'll tell you once I'm back.")
  expect(devices.clips.at(-1)).toMatchObject({ ends: true })
  expect([asked.length, devices.outs]).toEqual([1, []])
  heard()
  await pass(10)
  expect(devices.outs).toEqual([true])
  shown(true, new Date().toISOString())
  // Nothing is asked of it by a touch, but whether it is there.
  talk.line({ seen: true })
  await pass(60_000)
  expect([tries, asked.length, devices.clips.length]).toEqual([1, 1, 1])
})

it('comes back by itself with the answer, once, and with nothing else', async () => {
  isOut = true
  talk.line({ touch: 'talk' })
  await say('what is new on the site', 2_400)
  heard()
  talk.line({ over: 'end' })
  const since = new Date().toISOString()
  shown(true, since)
  await pass(10 * 60_000)
  isOut = false
  went(false)
  expect(devices.outs).toEqual([true, false])
  await pass(10)
  shown(false, since)
  await pass(30_000)
  expect(devices.clips.slice(1).map((clip) => clip.text)).toEqual(["I'm back. You asked about Site: Two pages are live."])
  expect(asked[1]).toContain('They said: "what is new on the site"')
  // A hum to it is no answer to anything, and it is never said again.
  await say('mm-hmm')
  talk.line({ over: 'silence' })
  await pass(3 * 60 * 60_000)
  expect(devices.clips).toHaveLength(2)
})

it('says what waits in half a sentence where they had asked nothing, and a yes brings it', async () => {
  went(true)
  expect(devices.outs).toEqual([true])
  const since = new Date().toISOString()
  shown(true, since)
  const lamp = waits('porch lamp')
  waits('van colour')
  await pass(5 * 60_000)
  expect(devices.clips).toEqual([])
  went(false)
  shown(false, since)
  await pass(30_000)
  expect(devices.clips.map((clip) => clip.text)).toEqual(["I'm back. Two things wait, the porch lamp first."])
  expect(await say('yes')).toBe(lamp.spoken)
})

it('says nothing after a moment that nobody noticed, and "I\'m back." alone where they touched it and nothing waits', async () => {
  for (const [ms, touches, says] of [[20_000, false, []], [20_000, true, ["I'm back."]]] as const) {
    const from = devices.clips.length, since = new Date().toISOString()
    went(true)
    shown(true, since)
    if (touches) talk.line({ seen: true })
    await pass(ms)
    went(false)
    shown(false, since)
    await pass(60_000)
    expect(devices.clips.slice(from).map((clip) => clip.text)).toEqual(says)
  }
})

it('says nothing in the morning of ten minutes at night, whoever was there then', async () => {
  for (const isThere of [false, true]) {
    talk.line({ locked: true })
    reader.is = { ...reader.is, there: isThere, lastWord: isThere ? new Date().toISOString() : '' }
    const since = new Date().toISOString()
    went(true)
    shown(true, since)
    await pass(10 * 60_000)
    went(false)
    shown(false, since)
    await pass(8 * 60 * 60_000)
    reader.is = { ...reader.is, there: true, lastWord: new Date().toISOString() }
    talk.line({ locked: false })
    await pass(60_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual([])
  }
})

it('what the code can carry out goes, and an order that only the model could read is told as not sent', async () => {
  isOut = true
  went(true)
  expect(await say('tell Docs to stop')).toBe('Sent to Docs!')
  expect(devices.sends).toMatchObject([{ agentId: docs.id }])
  expect(await say('ask the one with the pages whether the second one could be a little shorter')).toMatch(/^That is not sent\. I can't think right now\.$|^I can't think right now\./)
  expect(asked).toEqual([])
})

it('one text of an agent that is refused, where all else is answered, is left out, and they have their answer', async () => {
  reader.write(docs, 'agent', 'The old rows went with drop table orders.')
  refuses = /drop table/
  expect(await say('what is new on the site', 2_400)).toMatch(/Two pages are live\.$/)
  expect([asked.length, asked[0].includes('drop table'), asked[1].includes('drop table')]).toEqual([2, true, false])
  expect(devices.outs).toEqual([])
  // Nor in what it is told next.
  expect(await say('how far along is the site', 2_400)).toBe('Two pages are live.')
  expect(asked).toHaveLength(3)
})

it('found by a look, in the middle of a talk between two turns, the Pro is told at once', async () => {
  talk.line({ touch: 'talk' })
  expect(await say('what is new on the site')).toBe('Two pages are live.')
  went(true)
  expect(devices.outs).toEqual([true])
})

it('a new version says so once it can think, and once, and the one after it as well', async () => {
  const kept: string[] = []
  for (const version of ['0.1.6-dev.aaa', '0.1.6-dev.bbb']) {
    talk.isNew(version, () => { kept.push(version) })
    await pass(30_000)
    talk.line({ over: 'silence' })
    await pass(2 * 60_000)
  }
  expect(devices.clips.map((clip) => clip.text)).toEqual(Array(2).fill('The new version is on. Ready when you are.'))
  expect(kept).toEqual(['0.1.6-dev.aaa', '0.1.6-dev.bbb'])
  void site
})

it('a new version brings what waits in the same breath, and a yes opens it', async () => {
  waits('van colour')
  const roof = waits('roof garden')
  talk.isNew('0.1.6-dev.aaa', () => {})
  await pass(21_000)
  expect(devices.clips.map((clip) => clip.text)).toEqual(['The new version is on. And two things need you, the van colour first. Got a minute?'])
  heard()
  expect(await say('yes')).toMatch(/^The van colour/)
  // Both were brought: nothing else is begun with them while they talk, or right after it.
  heard()
  talk.line({ over: 'silence' })
  await pass(9 * 60_000)
  expect(devices.clips).toHaveLength(2)
  expect(decisions.get(roof.id)?.how).toBeUndefined()
})

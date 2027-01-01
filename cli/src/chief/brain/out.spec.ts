/** An hour without a model, as the person has it: from the first refusal to "I'm back.", and the first word of a new version. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { ofItselfSaid } from './opening.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { usedUpSaid } from '../usedUp.js'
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
  until = undefined
  fails = 'refused'
  orders = undefined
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
      if (isOut) orders?.()
      throw new SessionFailed(fails, true)
    },
  }
  known = false
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: delivery = openDelivery({ reader, decisions, devices, fits: async () => { if (orders) await new Promise((done) => setTimeout(done, 5_000)); return 'so' } }), devices, session, log: () => {}, isOut: () => known, tryNow: () => { tries++ } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** As reach.ts tells it. */
let known: boolean
/** Until when its day is used up, and what Claude Code ends such a turn with. */
let until: number | undefined, fails: 'refused' | 'model'
/** An order that the model gave as its day ran out. */
let orders: (() => void) | undefined, delivery: ReturnType<typeof openDelivery>
const went = (out: boolean): void => { if (known !== out) { known = out; talk.model(out, until) } }
/** The devices, once Chief has told them. */
const shown = (out: boolean, since: string): void => { talk.line(out ? { out: since } : { back: since }); talk.line(out ? { pro: false, quiet: false } : { pro: true, quiet: false }) }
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

it('a stop by its name needs no model', async () => {
  isOut = true
  went(true)
  expect(await say('tell Docs to stop')).toBe('I told Docs to stop.')
  expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^Please stop what you are doing\./) }])
  expect(devices.stopping).toEqual([devices.sends[0]!.agentId])
})

it('an order, which only the model can read, is told as not sent', async () => {
  isOut = true
  went(true)
  expect(await say('tell Docs to wait')).toBe("That is not sent. I can't think right now.")
  expect(await say('ask the one with the pages whether the second one could be a little shorter')).toMatch(/^That is not sent either\.$|^I still can't think\.$/)
  expect(devices.sends).toEqual([])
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

// "The new version is on.", and everybody asks "What's new?": it told news of another agent's product (heard on the real model, 2026-12-30).
describe('what is new in a new version', () => {
  const NEW = ofItselfSaid('new', 'en').replace(/\[\w+\] /, ''), NEW_VI = ofItselfSaid('new', 'vi').replace(/\[\w+\] /, '')
  const comes = async (): Promise<void> => { talk.isNew('0.1.6-dev.aaa', () => {}); await pass(30_000); heard(); await pass(1_000) }
  const BARE = ["What's new?", 'what is new', "So what's new?", 'What changed?', "What's different?", 'Anything new?', 'What does it do?'], BARE_VI = ['Có gì mới?', 'có gì mới không', 'Khác gì vậy?']
  const NAMED = ["What's new in this version?", "What's new in the update?", 'What changed in the new version?', 'What did the update change?', "What's in the new version?", 'What has this version brought?', 'Tell me about the update.', "Okay, what's new with the latest version?"], NAMED_VI = ['Bản này có gì mới?', 'Bản mới có gì khác không?', 'Có gì mới trong bản này?', 'Bản cập nhật này thay đổi gì vậy?']
  const OWN = ['What did you change?', 'What have you improved?', "What's new with you?", 'What can you do now?'], OWN_VI = ['Em mới thay đổi gì vậy?']
  it.each([...BARE, ...NAMED, ...OWN].map((words) => [words, NEW]).concat([...BARE_VI, ...NAMED_VI, ...OWN_VI].map((words) => [words, NEW_VI])))('"%s" right after "The new version is on." has it, with no model', async (words, said) => {
    await comes()
    expect(devices.clips.at(-1)!.text).toBe('The new version is on. Ready when you are.')
    expect(await say(words!)).toBe(said)
    expect([asked, devices.sends]).toEqual([[], []])
  })
  it('also where they are slow, and tap for it a few minutes later: nothing else was said since', async () => {
    await comes()
    talk.line({ over: 'silence' })
    await pass(4 * 60_000)
    talk.line({ touch: 'talk' })
    expect(await say("What's new?")).toBe(NEW)
    // Asked once more it is how everything goes, as ever.
    expect(await say("What's new?")).not.toBe(NEW)
  })
  it('and where something else was said since a bare one is how everything goes', async () => {
    await comes()
    await say('how is Docs?')
    expect(await say("What's new?")).not.toBe(NEW)
  })
  it.each([...BARE, ...BARE_VI])('"%s" with no new version is not of Chief', async (words) => {
    talk.line({ touch: 'talk' })
    expect([NEW, NEW_VI]).not.toContain(await say(words))
  })
  it.each([...NAMED.map((words) => [words, NEW]), ...NAMED_VI.map((words) => [words, NEW_VI])])('"%s" is at any time, and a question before them stands', async (words, said) => {
    const d = waits('roof garden')
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(await say(words!)).toBe(said)
    expect([asked, devices.sends, decisions.get(d.id)!.how]).toEqual([[], [], undefined])
  })
  it.each(OWN)('"%s" with a question before them may be of that', async (words) => {
    const d = waits('roof garden')
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(await say(words)).not.toBe(NEW)
  })
  it.each(OWN)('"%s" where nothing else was spoken of is of Chief', async (words) => {
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe(NEW)
  })
  it('what waits still waits for their yes, where it came with that', async () => {
    waits('van colour')
    waits('roof garden')
    await comes()
    expect(devices.clips.at(-1)!.text).toBe('The new version is on. And two things need you, the van colour first. Got a minute?')
    expect(await say("What's new?")).toBe(NEW)
    expect(await say('yes')).toContain('The van colour')
  })
  it.each(['What is new in the shop?', "What's new with Docs?", 'What changed on the page?', 'What did Docs change?', 'Tell Docs to update the version.', 'Which version is the page on?', 'Docs có gì mới?', 'Trang này có gì mới?'])('"%s" is of their work, right after it too', async (words) => {
    await comes()
    expect([NEW, NEW_VI]).not.toContain(await say(words))
  })
})

describe('where its day is used up', () => {
  const usedUp = (kind: 'model' | 'refused'): void => { until = new Date(2026, 11, 30, 7, 0).getTime(); isOut = true; fails = kind }
  it.each(['model', 'refused'] as const)('they hear at once until when, for a question: Claude Code ends with "%s"', async (kind) => {
    usedUp(kind)
    talk.line({ touch: 'talk' })
    await say('what is new on the site', 2_400)
    // With its feeling: only what is said to the letter has a sound that is kept.
    expect(devices.felt.at(-1)).toBe(usedUpSaid('en', { until: until! }))
    expect(devices.clips).toHaveLength(1)
    // It is asked no second time, and the devices know the hour.
    expect(asked).toHaveLength(1)
    heard(); await pass(10)
    expect([devices.outs, devices.outUntil]).toEqual([[true], until])
  })
  it('an order is told as not sent, once, in the same sentence', async () => {
    usedUp('model')
    talk.line({ touch: 'talk' })
    orders = () => { const turn = talk.turn(); if (turn) void delivery.tell(turn, { agents: ['Docs'], message: 'Use the short title.', words: turn.heard }) }
    await say('Tell Docs to use the short title.', 2_400)
    expect(devices.felt.at(-1)).toBe(usedUpSaid('en', { until: until!, isUnsent: true }))
    await pass(30_000)
    expect([devices.clips.length, devices.sends]).toEqual([1, []])
  })
  it('the devices hear of another hour, and that there is none', async () => {
    usedUp('model')
    talk.line({ touch: 'talk' }); await say('what is new on the site', 2_400); heard(); await pass(10)
    until! += 86_400_000; talk.model(true, until)
    expect([devices.outs, devices.outUntil]).toEqual([[true, true], until])
    talk.model(true); talk.model(true)
    expect([devices.outs, devices.outUntil]).toEqual([[true, true, true], undefined])
  })
})

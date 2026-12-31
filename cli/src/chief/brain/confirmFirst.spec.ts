/** An order that they want read back before it goes: it is, at once, and a yes sends just that. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { toConfirm } from './confirmFirst.js'
import { wantsOf } from './could.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openTools, type ToolServer } from './tools.js'

describe('the order in their words', () => {
  it.each([
    ['Ask me to confirm before telling Bakery to use lemon.', 'Tell Bakery to use lemon.'],
    ['Tell Bakery to use lemon cookies for the tram, but ask me to confirm it first.', 'Tell Bakery to use lemon cookies for the tram.'],
    ['Tell Bakery to use lemon cookies for the tram. But ask me to confirm it first.', 'Tell Bakery to use lemon cookies for the tram.'],
    ["I'd like Bakery to write a short caption about cherry pie. Read that back to me first.", "I'd like Bakery to write a short caption about cherry pie."],
    ['Check with me before you tell Bakery to use lemon.', 'Tell Bakery to use lemon.'],
    ['Tell Bakery to use lemon, and check with me before you send it.', 'Tell Bakery to use lemon.'],
    ['Bảo Bakery dùng chanh, nhưng hỏi lại tao trước.', 'Bảo Bakery dùng chanh.'],
    ['Hỏi lại tao trước khi bảo Bakery dùng chanh.', 'Bảo Bakery dùng chanh.'],
  ])('%s', (heard, order) => { expect(toConfirm(heard)).toBe(order) })
  it.each([
    'Always ask me before telling Bakery anything.', 'Tell Bakery to use lemon.', 'Tell Bakery to confirm it.', 'Tell Bakery to confirm the order first.', 'Tell Bakery to read it.', 'Ask Bakery to check with Shop first.',
    'Did you ask me before telling Bakery to use lemon?', "Don't tell Bakery yet.", 'Từ giờ hỏi lại tao trước khi bảo Bakery.', 'Bảo Bakery đọc lại.', 'Tell Bakery to ask me before it prints the menu.', 'Tell Bakery to print the menu and ask me before it goes out.', 'Tell Bakery to write the letter and read it to me first.', 'Tell Bakery to write it and check with me before sending it.',
  ])('is not in %s', (heard) => { expect(toConfirm(heard)).toBeUndefined() })
})

describe('in the talk', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, voices: number, asked: number
  beforeEach(async () => {
    voices = 0; asked = 0
    const book = new Book(folder())
    reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Bakery', 'Shop']) reader.write(reader.add(name), 'agent', 'All is in.', { state: 'idle' })
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    // The judge says that it is not to go, as it did.
    const delivery = openDelivery({ reader, decisions, devices, settles: async ({ said }) => (/first|before|trước/.test(said) ? 'hold' : 'send') })
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, session: { ask: async () => { asked++; return { text: "I won't tell Bakery yet.", tokens: 1 } }, close: async () => {} } })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length, last = devices.clips.at(-1)
    if (last) talk.line({ said: { id: last.id!, ok: true } })
    talk.line({ heard: { id: `c${++voices}`, text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' ')
  }
  const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)

  it.each([
    ['Ask me to confirm before telling Bakery to use lemon.', /^Should I ask Bakery to use lemon\?$/, 'Yes.', /use lemon/i],
    ['Tell Bakery to use lemon cookies for the tram, but ask me to confirm it first.', /^Should I ask Bakery to use lemon cookies for the tram\?$/, 'Yes, send it.', /lemon cookies for the tram/i],
    ["I'd like Bakery to write a short caption about cherry pie. Read that back to me first.", /Bakery.*caption about cherry pie.*\?$/, 'Yes.', /caption about cherry pie/i],
    ['Bảo Bakery dùng chanh, nhưng hỏi lại tao trước.', /Bakery.*dùng chanh.*\?$/, 'Ừ.', /dùng chanh/i],
  ])('%s', async (order, readBack, yes, goes) => {
    expect(await say(order)).toMatch(readBack)
    expect([sent(), asked]).toEqual([[], 0])
    expect([await say(yes), sent().length]).toEqual([expect.stringMatching(/Bakery/), 1])
    expect(sent()[0]).toMatch(goes)
    expect(sent()[0]).not.toMatch(/confirm|read that back|hỏi lại/i)
  })
  it.each(['Yes, send it.', 'Send it.', 'Yes. Go ahead and send it, please.', 'Go ahead.'])('goes at "%s"', async (yes) => {
    await say('Tell Bakery to use lemon, but ask me first.')
    expect(await say(yes)).toMatch(/Told Bakery: use lemon\.$/)
    expect(sent()).toEqual([expect.stringMatching(/^use lemon\.?$/i)])
  })
  it.each(["Don't send it.", 'Send it to Shop.'])('does not go to Bakery at "%s"', async (no) => {
    await say('Tell Bakery to use lemon, but ask me first.')
    await say(no)
    expect(devices.sends.filter(({ agentId }) => agentId === reader.agents()[0]!.id)).toEqual([])
  })
  it('a no sends nothing', async () => {
    await say('Ask me to confirm before telling Bakery to use lemon.')
    await say('No.')
    expect(sent()).toEqual([])
  })
})

// "Read it back before you send it." went at once, and with that wish in it: it hung on a pattern, and had no "to me" in it (2026-12-31). The model says so now, in their own words, and code does the rest.
describe('as the model tells it', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, tools: ToolServer, voices: number, calls: Array<Record<string, unknown>>, judged: string[]
  beforeEach(async () => {
    voices = 0; calls = []; judged = []
    const book = new Book(folder()), log = (): void => {}, notes = await openNotes({ book, log })
    reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Bakery', 'Shop']) reader.write(reader.add(name), 'agent', 'All is in.', { state: 'idle' })
    decisions = await openDecisions({ book, reader, model: 'm', log })
    const delivery = openDelivery({ reader, decisions, devices, settles: async ({ said }) => { judged.push(said); return 'hold' } })
    tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk.turn() }, log })
    const { url, token } = tools.access('talk')
    talk = openTalk({ book, reader, decisions, notes, delivery, devices, log, session: {
      ask: async (_text, { onCalls } = {} as never) => {
        const its = calls.splice(0)
        if (its.length) onCalls?.({ all: its.map((input) => ({ name: 'tell', input })), whole: Promise.resolve(), begun: 0 })
        for (const input of its) await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tell', arguments: input } }) }).then((one) => one.text())
        return { text: '<say></say>', tokens: 1 }
      },
      close: async () => {},
    } })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop(); await tools.close() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length, last = devices.clips.at(-1)
    if (last) talk.line({ said: { id: last.id!, ok: true } })
    talk.line({ heard: { id: `m${++voices}`, text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' ')
  }
  const sent = (): string[] => devices.sends.map(({ text }) => text)

  it.each([
    ['Ask Bakery to draft a short description of a strawberry cake. Read it back before you send it.', 'Read it back before you send it.', 'Draft a short description of a strawberry cake.', 'Yes.'],
    ['Let me hear it first. Ask Bakery to draft a short description of a strawberry cake.', 'Let me hear it first.', 'Draft a short description of a strawberry cake.', 'Yes, send it.'],
    ['Ask Bakery to draft a cake card, but say it to me before it goes.', 'say it to me before it goes', 'Draft a cake card.', 'Send it.'],
    ['Bảo Bakery viết một câu về bánh dâu, đọc lại đã.', 'đọc lại đã', 'Viết một câu về bánh dâu.', 'Ừ.'],
    ['Bảo Bakery viết một câu về bánh dâu, cho tao nghe trước.', 'cho tao nghe trước', 'Viết một câu về bánh dâu.', 'Gửi đi.'],
  ])('"%s" is read back at once, and a yes sends it without that', async (heard, first, message, yes) => {
    // Written into the message as well, it goes to nobody.
    for (const text of [message, `${message} ${first}`, `${message.slice(0, -1)}, and ${first}`]) {
      calls = [{ agents: ['Bakery'], message: text, words: heard, read_back: first }]
      devices.sends.length = 0
      const back = await say(heard), order = message.slice(1, -1)
      expect(back).toMatch(/Bakery.*\?$/)
      expect(back).toContain(order)
      expect(back.toLowerCase()).not.toContain(first.toLowerCase().replace(/\.$/, ''))
      expect([sent(), judged]).toEqual([[], []])
      await say(yes)
      expect(sent()).toEqual([expect.stringContaining(order)])
      expect(sent()[0]!.toLowerCase()).not.toContain(first.toLowerCase().replace(/\.$/, ''))
      await say('Thanks.')
    }
  })
  it.each(['Read it back before you send it.', 'Read that back before sending.', 'Read it back.', 'but confirm before you send it.', 'Confirm it before you send it.', 'Check before you send.', 'Let me hear it before you send it.', 'Say it back before it goes.', "Don't send it until I say yes."])('nothing goes yet, and nothing of it goes at all: "%s"', async (first) => {
    calls = [{ agents: ['Bakery'], message: `Draft a cake card, ${first}`, words: 'Ask Bakery to draft a cake card', read_back: first }]
    expect(await say(`Ask Bakery to draft a cake card, ${first}`)).toMatch(/^Should I ask Bakery to draft a cake card\?$/)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^draft a cake card\.?$/i)])
  })
  it('a no sends nothing', async () => {
    calls = [{ agents: ['Bakery'], message: 'Draft a cake card.', words: 'Ask Bakery to draft a cake card.', read_back: 'Read it back before you send it.' }]
    await say('Ask Bakery to draft a cake card. Read it back before you send it.')
    await say('No.')
    expect(sent()).toEqual([])
  })
  it('what they never said holds nothing back', async () => {
    calls = [{ agents: ['Bakery'], message: 'Draft a cake card.', words: 'Ask Bakery to draft a cake card.', read_back: 'none' }, { agents: ['Bakery'], message: 'Draft a cake card.', words: 'Ask Bakery to draft a cake card.', read_back: '' }]
    await say('Ask Bakery to draft a cake card.')
    expect(judged.length).toBeGreaterThan(0)
  })
  it('of two in one breath neither goes: one is read back, and they hear that the other waits', async () => {
    const first = 'Read it all back before you send it.'
    calls = [{ agents: ['Bakery'], message: 'Draft a cake card.', words: 'Ask Bakery to draft a cake card', read_back: first }, { agents: ['Shop'], message: 'Count the bags.', words: 'Shop to count the bags', read_back: first }]
    expect(await say(`Ask Bakery to draft a cake card and Shop to count the bags. ${first}`)).toMatch(/Shop.*Bakery.*draft a cake card\?$/)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^draft a cake card/i)])
  })
})

// By code, with no model asked: the wish went along with it.
it.each(['I want Bakery to draft a cake card, and read it back before you send it.', "I'd like Bakery to draft a cake card but let me hear it first.", 'Can Bakery draft a cake card and read it to me before you send it?'])('what they want of an agent is the model\'s where more stands behind it: "%s"', (heard) => {
  const reader = new FakeReader()
  reader.add('Bakery')
  expect(wantsOf(heard, reader.agents())).toBeUndefined()
})

/** An order that they want read back before it goes: it is, at once, and a yes sends just that. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { withoutWish } from './confirmFirst.js'
import { wantsOf } from './could.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openTools, type ToolServer } from './tools.js'

// "Read it back before you send it." went at once, and with that wish in it: it hung on a pattern, and had no "to me" in it (2026-12-31). The model says so now, in their own words, and code does the rest.
describe('as the model tells it', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, talk: Talk, tools: ToolServer, voices: number, calls: Array<Record<string, unknown>>, judged: string[]
  /** What the model writes before its tools are through. */
  let early: string[] = []
  beforeEach(async () => {
    voices = 0; calls = []; judged = []
    const book = new Book(folder()), log = (): void => {}
    notes = await openNotes({ book, log })
    reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Bakery', 'Shop']) reader.write(reader.add(name), 'agent', 'All is in.', { state: 'idle' })
    decisions = await openDecisions({ book, reader, model: 'm', log })
    const delivery = openDelivery({ reader, decisions, devices, settles: async ({ said }) => { judged.push(said); return 'hold' } })
    tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk.turn() }, log })
    const { url, token } = tools.access('talk')
    talk = openTalk({ book, reader, decisions, notes, delivery, devices, log, session: {
      ask: async (_text, { onCalls, onText } = {} as never) => {
        const its = calls.splice(0), said = early.splice(0).join('')
        if (said) onText?.(said, false)
        await new Promise((done) => setImmediate(done))
        if (its.length) onCalls?.({ all: its.map(({ tool = 'tell', ...input }) => ({ name: String(tool), input })), whole: Promise.resolve(), begun: 0 })
        for (const { tool = 'tell', ...input } of its) await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: input } }) }).then((one) => one.text())
        return { text: said || (its.some(({ tool }) => tool === 'remember') ? '<say>Got it.</say>' : '<say></say>'), tokens: 1 }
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
  it.each(['Yes, send it.', 'Send it.', 'Yes. Go ahead and send it, please.', 'Go ahead.'])('goes at "%s"', async (yes) => {
    calls = [{ agents: ['Bakery'], message: 'Use lemon.', words: 'tell Bakery to use lemon', read_back: 'Check with me before you tell Bakery' }]
    expect(await say('Check with me before you tell Bakery to use lemon.')).toBe('Should I ask Bakery to use lemon?')
    expect(await say(yes)).toMatch(/Told Bakery: use lemon\.$/)
    expect(sent()).toEqual([expect.stringMatching(/^use lemon\.?$/i)])
  })
  it.each(["Don't send it.", 'Send it to Shop.'])('does not go to Bakery at "%s"', async (no) => {
    calls = [{ agents: ['Bakery'], message: 'Use lemon.', words: 'tell Bakery to use lemon', read_back: 'Check with me before you tell Bakery' }]
    await say('Check with me before you tell Bakery to use lemon.')
    await say(no)
    expect(devices.sends.filter(({ agentId }) => agentId === reader.agents()[0]!.id)).toEqual([])
  })
  // "Always ask me before you tell Bakery to bake at night." got "I couldn't keep that as a standing rule" (2027-01-01).
  it('always: it is kept, and each such order is read back from then on', async () => {
    const rule = 'Always ask me before you tell Bakery to bake at night'
    calls = [{ tool: 'remember', words: rule, asks_each: 'Always' }]
    await say(`${rule}.`)
    expect(notes.rules()).toEqual([rule])
    for (const heard of ['Tell Bakery to bake at night.', 'Bakery should bake the buns at night.']) {
      devices.sends.length = 0
      calls = [{ agents: ['Bakery'], message: 'Bake at night.', words: heard, read_back: rule }]
      expect(await say(heard)).toBe('Should I ask Bakery to bake at night?')
      expect([sent(), judged]).toEqual([[], []])
      await say('Yes.')
      expect(sent()).toEqual([expect.stringMatching(/^bake at night\.?$/i)])
      await say('Thanks.')
    }
    // No order for an agent that a rule speaks of goes by code alone.
    calls = [{ agents: ['Bakery'], message: 'Bake at night.', words: "I'd like Bakery to bake at night.", read_back: rule }]
    devices.sends.length = 0
    expect(await say("I'd like Bakery to bake at night.")).toMatch(/^Should I ask Bakery/)
    expect(sent()).toEqual([])
  })
  it.each([['Check with me every time before you tell Shop to close early.', 'every time'], ['Từ giờ hỏi lại tao trước khi bảo Bakery nướng đêm.', 'từ giờ'], ['Whenever you tell Bakery something, read it to me first.', 'whenever']])('a wish for each time is kept as they said it: "%s"', async (heard, each) => {
    calls = [{ tool: 'remember', words: heard, asks_each: each }]
    await say(heard)
    expect(notes.rules()).toEqual([heard.replace(/\.$/, '')])
  })
  // It was said while the tool that keeps it was still at work, which then refused: the next such order went unasked (2027-01-01).
  it.each([
    ['Check with me before you tell Bakery to use lemon.', "Got it, I'll check with you first each time.", 'Should I ask Bakery to use lemon?'],
    ['Hỏi lại tao trước khi bảo Bakery dùng chanh.', 'Đã nhớ, lần nào cũng hỏi lại trước khi bảo Bakery.', 'Bảo Bakery dùng chanh, đúng không?'],
  ])('to "%s" it promises no "each time" that nobody keeps', async (heard, promise, back) => {
    early = [`<say>${promise}</say>`]
    calls = [{ tool: 'remember', words: heard, asks_each: 'before' }, { agents: ['Bakery'], message: heard.startsWith('H') ? 'Dùng chanh.' : 'Use lemon.', words: heard, read_back: heard }]
    expect(await say(heard)).toBe(back)
    expect(notes.rules()).toEqual([])
  })
  it('it is said where it was kept', async () => {
    early = ["<say>Got it, I'll ask you first each time.</say>"]
    calls = [{ tool: 'remember', words: 'Always ask me before you tell Bakery to bake at night.', asks_each: 'always' }]
    expect(await say('Always ask me before you tell Bakery to bake at night.')).toBe("Got it, I'll ask you first each time.")
    expect(notes.rules()).toHaveLength(1)
  })
  // Taken for a rule, the one order was lost, and each like it was asked about from then on.
  it.each([['Did you always ask me before you told Bakery?', 'always'], ['Maybe always ask me before you tell Bakery, or not.', 'always'], ['Check with me before you tell Shop to close early.', 'always'], ['Check with me before you tell Shop to close early.', ''],
    ['Check with me before you tell Shop to close early.', 'Check with me before'], ['Hỏi lại tao trước khi bảo Bakery dùng chanh.', 'trước khi']])('none is kept of "%s"', async (heard, each) => {
    calls = [{ tool: 'remember', words: heard, asks_each: each }]
    await say(heard)
    expect(notes.rules()).toEqual([])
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
  it('of two in one breath neither goes: both are read back, and one yes sends each its own', async () => {
    const first = 'Read it all back before you send it.'
    calls = [{ agents: ['Bakery'], message: 'Draft a cake card.', words: 'Ask Bakery to draft a cake card', read_back: first }, { agents: ['Shop'], message: 'Count the bags.', words: 'Shop to count the bags', read_back: first }]
    expect(await say(`Ask Bakery to draft a cake card and Shop to count the bags. ${first}`)).toBe('Should I ask Bakery to draft a cake card, and Shop to count the bags?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^draft a cake card/i), expect.stringMatching(/^count the bags/i)])
  })
})

// By code, with no model asked: the wish went along with it.
it.each(['I want Bakery to draft a cake card, and read it back before you send it.', "I'd like Bakery to draft a cake card but let me hear it first.", 'Can Bakery draft a cake card and read it to me before you send it?'])('what they want of an agent is the model\'s where more stands behind it: "%s"', (heard) => {
  const reader = new FakeReader()
  reader.add('Bakery')
  expect(wantsOf(heard, reader.agents())).toBeUndefined()
})
it.each([
  ['Draft a cake card, but let me hear it first.', 'let me hear it first', 'Draft a cake card.'], ['Let me hear it first. Draft a cake card.', 'let me hear it first', 'Draft a cake card.'], ['Draft a card. Read it back, please. Use lemon.', 'read it back please', 'Draft a card. Use lemon.'],
  ['Draft a cake card.', 'let me hear it first', 'Draft a cake card.'], ['Treat it as a card.', 'eat it', 'Treat it as a card.'], ['Draft a card.', '...', 'Draft a card.'], ['Viết một câu, rồi đọc lại đã.', 'đọc lại đã', 'Viết một câu.'],
])('"%s" without "%s"', (message, wish, left) => { expect(withoutWish(message, wish)).toBe(left) })

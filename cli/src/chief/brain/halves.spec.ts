/** Orders for two in one breath: each gets its own, and what one did not get is said (deliver.ts, talk/byModel.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import type { Turn } from './deliver.js'
import { openTools } from './tools.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, clock: number, voices: number
/** What the model calls, one after the other, as long as it is asked; what each was answered; and what the reader of orders is given and says. */
let calls: Array<[to: string, message: string, words?: string]>, left: unknown[], reply: string, read: Array<{ agents: readonly string[]; heard: string }>, isOrder: boolean | undefined
beforeEach(async () => {
  clock = Date.now(); voices = 0; calls = []; left = []; reply = ''; read = []; isOrder = true
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['Docs', 'Shop', 'Lamp']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => false, fits: async () => 'so' })
  const ask = async (): Promise<{ text: string; tokens: number }> => {
    for (const [to, message, words] of calls.splice(0)) {
      const turn = talk.turn()
      if (!turn) break
      const its = await delivery.tell(turn, { agents: [to], message, words: words ?? turn.heard })
      left.push('left' in its ? its.left : its.ok)
    }
    return { text: `<say>${reply}</say>`, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now, whom: async () => 4, bears: async () => [], orders: async (its) => { read.push(its); return isOrder } })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const spokenOf = async (words: string, answer: string): Promise<void> => { reply = answer; await say(words); reply = ''; read = [] }
const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const EN: [string, string] = ['What are Docs and Shop working on?', 'Docs is on the guide, and Shop on the cart.'], VI: [string, string] = ['Docs với Shop đang làm gì?', 'Docs viết hướng dẫn, còn Shop làm giỏ hàng.']

describe('orders for two in one breath', () => {
  it.each<[[string, string], string, string | undefined, string, string]>([
    [EN, 'Tell Docs to take a break and the other one to go on.', 'Tell Docs to take a break', 'Take a break.', 'Go on.'],
    [EN, 'Tell Docs to take a break and the other one to go on.', undefined, 'Take a break.', 'Go on.'],
    [VI, 'Bảo Docs nghỉ chút, còn đứa kia làm tiếp đi.', undefined, 'Nghỉ chút đi.', 'Làm tiếp đi.'],
    [VI, 'Bảo Docs nghỉ chút, con còn lại thì làm tiếp.', undefined, 'Nghỉ chút đi.', 'Làm tiếp đi.'],
  ])('%s "%s" (%s): the model hears who got nothing, and has the time to tell it', async (before, heard, words, first, second) => {
    await spokenOf(...before)
    calls = [['Docs', first, words], ['Shop', second]]
    await say(heard)
    expect([left, sent()]).toEqual([[['Shop'], true], [`Docs: ${first}`, `Shop: ${second}`]])
  })
  it.each<[[string, string], string, string, string, string]>([
    [EN, 'Tell Docs to take a break and the other one to go on.', 'Take a break.', 'What should I tell Shop?', 'Tell Docs to take a break and Shop to go on.'],
    [VI, 'Bảo Docs nghỉ chút, còn đứa kia làm tiếp đi.', 'Nghỉ chút đi.', 'Nhắn gì cho Shop?', 'Bảo Docs nghỉ chút, còn Shop làm tiếp đi.'],
    [EN, 'Tell Docs to take a break. Remember to ask Shop for the numbers of last week.', 'Take a break.', 'What should I tell Shop?', 'Tell Docs to take a break. Remember to ask Shop for the numbers of last week.'],
  ])('%s "%s": where the model leaves one out, they hear that too', async (before, heard, message, asks, asked) => {
    await spokenOf(...before)
    calls = [['Docs', message]]
    const said = await say(heard)
    expect(said).toMatch(/Docs/)
    expect(said).toContain(asks)
    expect(sent()).toEqual([`Docs: ${message}`])
    expect(read.at(-1)).toEqual({ agents: ['Shop'], heard: asked, isBeside: true })
  })
  // "Well," was taken for somebody's name, and what stood behind it for words to them (2026-12-31).
  it.each([...['Well,', 'Oh,', 'Hey,', 'Right,', 'Okay,', 'Also,', 'Then,', 'Now,', 'Next,', 'Plus,', 'Alright,', 'Yes,', 'Good,', 'Great,', 'Please,', 'Second,', 'Finally,', 'Meanwhile,', 'Besides,', 'So', 'And', 'On second thought,'].map((word) => `${word} tell Shop to shorten theirs too.`), 'Oh, and tell Shop to shorten theirs too.', 'Rồi, bảo Shop rút ngắn luôn.', 'Xong, bảo Shop rút ngắn luôn.'])('however the second one begins: "%s"', async (second) => {
    calls = [['Docs', 'Shorten the title.', 'Tell Docs to shorten the title']]
    // The model let Shop's lie: it is everyday, and goes as they said it. They had been asked what it was once more.
    const said = await say(`Tell Docs to shorten the title. ${second}`)
    // "Then" may be "when that is done": it is read back whole, and nothing goes before their yes.
    if (/^(?:Then|Next|Rồi|Xong)/u.test(second)) return expect([said, /(?:ask Shop to shorten theirs too|Bảo Shop rút ngắn luôn)/u.test(said), sent()]).toEqual([said, true, ['Docs: Shorten the title.']])
    expect([said, /^(?:Sent to|Told) Docs and Shop|Docs và Shop/u.test(said), said.includes('?')]).toEqual([said, true, false])
    expect(sent().map((one) => one.toLowerCase())).toEqual(['docs: shorten the title.', expect.stringMatching(/^shop: (?:shorten theirs too|rút ngắn luôn)\.?$/)])
  })
  it('"À," may put the one before right: they are asked', async () => {
    calls = [['Docs', 'Shorten the title.', 'Tell Docs to shorten the title']]
    expect(await say('Tell Docs to shorten the title. À, bảo Shop rút ngắn luôn.')).toContain('Nhắn gì cho Shop?')
    expect(sent()).toEqual(['Docs: Shorten the title.'])
  })
  it('the first of two that is left out is as well', async () => {
    calls = [['Shop', 'Số của tuần trước là bao nhiêu?', 'Nhớ hỏi Shop số của tuần trước.']]
    await say('Bảo Docs kiểm tra tổng tiền. Nhớ hỏi Shop số của tuần trước.')
    expect(sent().map((one) => one.split(':')[0]).sort()).toEqual(['Docs', 'Shop'])
  })
  it.each([
    ['Docs is done, so tell Shop to go on.', 'Go on.', false],
    ['Tell Shop to go on, Docs is done.', 'Go on.', undefined],
  ])('"%s": nothing is asked where no order for the other is found', async (heard, message, says) => {
    calls = [['Shop', message]]; isOrder = says
    expect(await say(heard)).not.toContain('?')
    expect(sent()).toEqual([`Shop: ${message}`])
  })
  it.each([
    ['Tell Docs to delete this page and keep the other one.', 'Delete this page and keep the other one.'],
    ['Tell Docs to use the other color.', 'Use the other color.'],
    ['Tell Docs to wait for the other one.', 'Wait for Shop.'],
  ])('"%s": what the message speaks of is nobody left out', async (heard, message) => {
    await spokenOf(...EN)
    calls = [['Docs', message]]
    expect(await say(heard)).not.toContain('?')
    expect([left, sent()]).toEqual([[true], [`Docs: ${message}`]])
  })
  it('of three just spoken of nobody is guessed to be the other: they are asked whom they mean', async () => {
    await spokenOf('What are Docs, Shop and Lamp working on?', 'Docs is on the guide, Shop on the cart, and Lamp on the lists.')
    calls = [['Docs', 'Take a break.']]
    expect(await say('Tell Docs to take a break and the other one to go on.')).toMatch(/Docs.*(?:who|which).*\?/i)
    expect(sent()).toEqual(['Docs: Take a break.'])
  })
})

describe('what the model hears of one that got nothing', () => {
  /** The answers to its calls, of one message. */
  const told = async (heard: string, all: Array<[to: string, message: string]>): Promise<string[]> => {
    const its = all.map(([to, message]) => ({ agents: [to], message, words: heard }))
    const turn: Turn = {
      heard, before: EN[1], talk: [{ heard: EN[0], said: EN[1] }], signal: new AbortController().signal, sent: [], done: new Map(), step: '',
      calls: { all: its.map((input) => ({ name: 'tell', input })), whole: Promise.resolve(), begun: 0 },
    }
    const log = (): void => {}, tools = await openTools({ reader, decisions, notes: await openNotes({ book: new Book(folder()), log }), talk: { delivery, turn: () => turn }, log })
    try {
      const { url, token } = tools.access('talk'), answers: string[] = []
      for (const input of its) {
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tell', arguments: input } }) })
        answers.push(((await response.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text)
      }
      return answers
    } finally { await tools.close() }
  }
  it('who "the other one" is, so that it does not ask', async () => {
    expect((await told('Tell Docs to take a break and the other one to go on.', [['Docs', 'Take a break.']]))[0]).toContain('By "the other one" they mean Shop, which got nothing: do not ask who that is.')
  })
  it('the name of one that was named', async () => {
    expect((await told('Tell Docs to take a break. Remember to ask Shop for the numbers.', [['Docs', 'Take a break.']]))[0]).toContain('Shop was named too, and got nothing.')
  })
  it('nothing of one that another call of the same message is for', async () => {
    const answers = await told('Tell Docs to take a break and Shop to go on.', [['Docs', 'Take a break.'], ['Shop', 'Go on.']])
    expect(answers.join(' ')).not.toContain('got nothing')
    expect(sent()).toEqual(['Docs: Take a break.', 'Shop: Go on.'])
  })
})

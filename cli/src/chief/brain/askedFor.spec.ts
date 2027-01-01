/** "Is the demo ready?": what they asked each agent for about it, against what that agent has said since. Silence is told as silence. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { asksWhether } from './askedFor.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk
/** What Talk's model was asked, and what the model was that reads what came of an order. */
let talked: string[], read: string[]
/** What came of it, by a word of what the agent wrote. */
let came: Array<[RegExp, { done: string; said: string } | 'never']>
let site: ChiefAgent, docs: ChiefAgent, mail: ChiefAgent
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); talked = []; read = []; came = []
  ;[site, docs, mail] = ['Site', 'Docs', 'Mail'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {},
    session: { ask: async (text) => { talked.push(text); return { text: '<say>Tell me more.</say>', tokens: 1 } }, close: async () => {} },
    standing: ({ text }) => {
      read.push(text)
      const its = came.find(([word]) => word.test(text.split('It wrote since:')[1] ?? ''))?.[1]
      return !its || its === 'never' ? new Promise(() => {}) : Promise.resolve({ text: JSON.stringify(its), ms: 1 })
    },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const say = async (text: string, ms = 100): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `a${++voices}`, text } }); await pass(ms); return devices.clips.slice(from).map((clip) => clip.text.replace(/^\[\w+\] /, '')).join(' ') }
const asks = async (agent: ChiefAgent, text: string, ms = 5 * MINUTE): Promise<void> => { reader.write(agent, 'person', text, { state: 'working' }); await pass(ms) }
const tells = async (agent: ChiefAgent, text: string, ms = MINUTE): Promise<void> => { reader.write(agent, 'agent', text, { state: 'idle' }); await pass(ms) }
const quiet = async (agent: ChiefAgent): Promise<void> => { reader.change(agent, { state: 'idle' }); await pass(MINUTE) }
const taps = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(50) }
const three = async (): Promise<void> => {
  await asks(site, 'put the demo page up please'); await asks(docs, 'write the guide for the demo, with the prices'); await asks(mail, 'send the demo invitations')
  await tells(site, 'The page is up now.'); await tells(docs, 'The guide is written. The prices are missing.'); await quiet(mail)
  came = [[/page is up/, { done: 'yes', said: 'the page is up' }], [/prices are missing/, { done: 'part', said: 'the guide is written, but the prices are missing' }]]
}

describe('what they ask about', () => {
  it.each([
    ['Is the demo ready?', 'demo'], ['Is the demo done yet?', 'demo'], ['is my launch page finished', 'launch page'], ['Are the invitations ready?', 'invitations'], ['So, is everything ready for the demo?', 'demo'],
    ['Are we ready for the launch?', 'launch'], ['How far is the demo?', 'demo'], ['How far along are we with the demo?', 'demo'], ['Is the demo all set?', 'demo'],
    ['Is the shop open for orders yet?', 'shop'], ["How's the fair coming along?", 'fair'], ['Did the podcast get finished?', 'podcast'], ['Is the app ready to go out?', 'app'], ['Are the contracts sorted?', 'contracts'], ['Is the search working now?', 'search'], ['Did the survey go out?', 'survey'],
    ['Đám cưới chuẩn bị tới đâu rồi?', 'đám cưới'], ['Cửa hàng online mở được chưa?', 'cửa hàng online'], ['Căn hộ cho thuê chuẩn bị xong chưa?', 'căn hộ cho thuê'],
    ['Demo xong chưa?', 'demo'], ['Bản demo xong hết chưa em?', 'bản demo'], ['Buổi ra mắt sẵn sàng chưa?', 'buổi ra mắt'], ['Demo tới đâu rồi?', 'demo'],
  ])('"%s" is of %s', (heard, what) => expect(asksWhether(heard)).toBe(what))
  it.each(['Is it ready?', 'Are they done?', 'Is everything ready?', 'Xong chưa?', 'The demo is ready.', 'Is the demo at three?', 'Get the demo ready.', 'Is it ready then open it', 'Make sure the demo is ready.', 'Are you ready?', 'Are you done?', 'Tell Site the demo is ready.', 'Why is the demo not ready?', 'Is that done?'])('"%s" is not that question', (heard) => expect(asksWhether(heard)).toBeUndefined())
})

describe('"Is the demo ready?"', () => {
  it('tells one that is done, one that is half and one that is silent apart, and asks the silent one', async () => {
    await three(); await taps()
    expect(await say('Is the demo ready?')).toBe("Not all of it. Docs is partly done: the guide is written, but the prices are missing. I've heard nothing from Mail yet. Site is done: the page is up. I'm asking Mail.")
    expect([talked, read.length]).toEqual([[], 2])
    expect(devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]])).toEqual([[mail.id, 'Is the demo ready?']])
  })
  it('the same question goes to the same agent once in an hour: after that it is waited for', async () => {
    await three(); await taps(); await say('Is the demo ready?')
    expect(await say('Is the demo ready?')).toMatch(/I've asked Mail, and it has not answered yet\.$/)
    expect(devices.sends).toHaveLength(1)
    talk.line({ over: 'end' }); await pass(HOUR); await taps()
    expect(await say('Is the demo ready?')).toMatch(/I'm asking Mail\.$/)
    expect(devices.sends).toHaveLength(2)
  })
  it('a yes or a no behind it sends nothing more', async () => {
    await three(); await taps(); await say('Is the demo ready?'); await say('Yes.'); await say('No.')
    expect(devices.sends).toHaveLength(1)
  })
  it('where it is not taken they hear that', async () => {
    devices.taking = async () => ({ ok: false, reason: 'closed' })
    await three(); await taps()
    expect(await say('Is the demo ready?')).toMatch(/did not reach Mail/)
  })
  it('more than three are asked with a yes alone', async () => {
    for (const name of ['Shop', 'Print', 'Hall', 'Stage']) { const one = reader.add(name); await asks(one, `do the ${name.toLowerCase()} part of the demo`); await quiet(one) }
    await taps()
    expect(await say('Is the demo ready?')).toMatch(/Shall I ask them\?$/)
    expect(devices.sends).toEqual([])
  })
  it('never calls it done because all that spoke are done', async () => {
    await asks(site, 'put the demo page up please'); await tells(site, 'The page is up now.'); await asks(mail, 'send the demo invitations'); await quiet(mail)
    came = [[/page is up/, { done: 'yes', said: 'the page is up' }]]
    await taps()
    const said = await say('Is the demo ready?')
    expect(said).toBe("I can't say so yet. I've heard nothing from Mail yet. Site is done: the page is up. I'm asking Mail.")
    expect(said).not.toMatch(/not done|^Yes/)
  })
  it('says yes where each has said so', async () => {
    await asks(site, 'put the demo page up please'); await tells(site, 'The page is up now.'); await asks(docs, 'write the guide for the demo'); await tells(docs, 'The guide is written.')
    came = [[/page is up/, { done: 'yes', said: 'the page is up' }], [/guide is written/, { done: 'yes', said: 'the guide is written' }]]
    await taps()
    expect(await say('Is the demo ready?')).toBe('All of it is done. Docs is done: the guide is written. Site is done: the page is up.')
  })
  it('goes by the newest word: done, and broken again since', async () => {
    await asks(site, 'put the demo page up please'); await tells(site, 'The page is up now.'); await tells(site, 'The page is down again, the server is full.')
    came = [[/down again/, { done: 'cannot', said: 'the server is full' }], [/page is up/, { done: 'yes', said: 'the page is up' }]]
    await taps()
    expect(await say('Is the demo ready?')).toBe('Site could not do it: the server is full.')
  })
  it('and by the newest thing they asked for: done, and asked for anew', async () => {
    await asks(site, 'put the demo page up please'); await tells(site, 'The page is up now.'); await asks(site, 'make the demo page blue'); await quiet(site)
    await taps()
    expect(await say('Is the demo ready?')).toBe("I've heard nothing from Site yet. I'm asking Site.")
    expect(read).toEqual([])
  })
  it('one that is at it is no silent one, and is not asked', async () => {
    await asks(mail, 'send the demo invitations'); await taps()
    expect(await say('Is the demo ready?')).toBe('Mail is still at it.')
  })
  it('nor is one that has just said "not yet"', async () => {
    await asks(docs, 'write the guide for the demo'); await tells(docs, 'I wait for the prices.'); came = [[/wait for the prices/, { done: 'no', said: '' }]]; await taps()
    expect(await say('Is the demo ready?')).toBe('Docs says it is not done.')
  })
  it('one that waits for them is told as that', async () => {
    await asks(docs, 'write the guide for the demo'); const { n } = reader.write(docs, 'agent', 'Euros or dollars?', { state: 'asking' })
    decisions.add({ kind: 'other', agent: docs.id, message: n, question: 'Euros or dollars?', options: ['Euros', 'Dollars'], facts: [], spoken: 'Euros or dollars?', pick: 0, why: '' } as unknown as Decision)
    await taps(); await pass(5 * MINUTE)
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Is the demo ready?')).toBe('Docs needs to know: euros or dollars?')
  })
  // "Hey, what is going on with the rain map?" was "Radar waits for your answer.", and not what for (2027-01-01).
  const TILES = { topic: 'Rain map', question: 'Shrink the tiles, or load them later?', spoken: 'The rain map is slow. Shrink the tiles, or load them later?', options: ['Shrink the tiles', 'Load them later'] }
  const rain = async (more: object = {}): Promise<void> => {
    await asks(docs, 'draw the rain map'); const { n } = reader.write(docs, 'agent', 'Shrink the tiles, or load them later?', { state: 'asking' })
    decisions.add({ kind: 'design', agent: docs.id, message: n, facts: [], pick: 0, why: '', ...TILES, ...more } as unknown as Decision)
    await taps(); await pass(5 * MINUTE); talk.line({ touch: 'talk' }); await pass(50)
  }
  it.each(['Hey, what is going on with the rain map?', 'Is the rain map ready?'])('and with what it asks: "%s", and their answer goes to it', async (words) => {
    await rain()
    expect(await say(words)).toBe('Docs needs to know: shrink the tiles, or load them later?')
    await say('Yes.'); expect(devices.sends).toEqual([])
    await say('Load them later.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[docs.id, expect.stringMatching(/load them later/i)]])
  })
  it.each([['a password', { question: 'Keep the wifi password, or a new one?', spoken: 'Keep the wifi password, or a new one?', topic: 'Guest network', about: 'the guest network' }], ['one that is longer than a sentence holds', { spoken: `Shrink the tiles ${'and the roads and the rivers '.repeat(6)}, or load them later?`, topic: 'Map tiles', about: 'map tiles' }]])('of %s only what it is about', async (_, { about, ...more }) => {
    await rain(more)
    expect(await say('Is the rain map ready?')).toBe(`Docs waits for your answer about ${about}.`)
  })
  it('with our model away it says who was asked for what, and when', async () => {
    await three(); came = [[/./, 'never']]; await taps()
    const said = await say('Is the demo ready?', 9_000)
    expect(said).toContain("I can't read their answers now. You asked Docs today at 2:05: write the guide for the demo. I've heard nothing from Mail yet. There is more from Site. I'm asking Mail.")
    expect(devices.sends).toHaveLength(1)
  })
  it('more than three are told by number', async () => {
    for (const name of ['Shop', 'Print', 'Hall', 'Stage']) { const one = reader.add(name); await asks(one, `do the ${name.toLowerCase()} part of the demo`); await tells(one, 'All is there now.') }
    await asks(docs, 'write the guide for the demo'); await tells(docs, 'The prices are missing.')
    came = [[/All is there/, { done: 'yes', said: 'their part is there' }], [/prices are missing/, { done: 'part', said: 'the prices are missing' }]]
    await taps()
    expect(await say('Is the demo ready?')).toMatch(/^Not all of it\. Docs is partly done: the prices are missing\. .* And two more are done\.$/)
  })
  it('asks the model again only where there is something new', async () => {
    await three(); await taps(); await say('Is the demo ready?'); expect(read).toHaveLength(2)
    await tells(docs, 'The guide has its prices now.'); came.unshift([/has its prices/, { done: 'yes', said: 'the guide has its prices' }])
    await taps(); expect(await say('Is the demo ready?')).toContain('Docs is done: the guide has its prices.')
    expect(read).toHaveLength(3)
  })
  it('two that are silent are one sentence, and both are asked, and nobody else', async () => {
    await three(); await asks(site, 'make the demo page blue'); await quiet(site); await taps()
    expect(await say('Is the demo ready?')).toBe("Not all of it. Docs is partly done: the guide is written, but the prices are missing. I've heard nothing from Site and Mail yet. I'm asking Site and Mail.")
    expect(devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]]).sort()).toEqual([[mail.id, 'Is the demo ready?'], [site.id, 'Is the demo ready?']])
  })
  it('one that wrote only of something else is told as that', async () => {
    await asks(docs, 'write the guide for the demo'); await tells(docs, 'The menu has its colours.'); came = [[/menu/, { done: 'nothing', said: '' }]]; await taps()
    expect(await say('Is the demo ready?')).toBe("Docs said nothing about it. I'm asking Docs.")
  })
  it('a "go on" after it changes nothing: it is still at it', async () => {
    await asks(mail, 'send the demo invitations'); await asks(mail, 'yes, go on'); await taps()
    expect(await say('Is the demo ready?')).toBe('Mail is still at it.')
  })
  it('finds what was asked in the singular, by a shorter name, and in words that end as a question may', async () => {
    await asks(mail, 'write the demo invitation'); await taps(); expect(await say('Are the invitations ready?')).toBe('Mail is still at it.')
    await asks(docs, 'soạn sổ tay cho nhân viên mới'); await taps(); expect(await say('Sổ tay hướng dẫn xong chưa?')).toBe('Docs vẫn đang làm.')
    await asks(site, 'in thử thực đơn xem có đẹp không'); await taps(); expect(await say('Thực đơn xong chưa?')).toBe('Site vẫn đang làm.')
  })
  it('that something is missing is told without a sentence for it, and that it is done is not', async () => {
    await asks(docs, 'write the guide for the demo'); await tells(docs, 'The guide is written, prices.md is missing.')
    came = [[/missing/, { done: 'part', said: 'prices.md is missing' }]]; await taps(); expect(await say('Is the demo ready?')).toBe('Docs is partly done.')
    await tells(docs, 'All of prices.md is there.'); came = [[/All of/, { done: 'yes', said: 'prices.md is there' }]]; await taps()
    expect(await say('Is the demo ready?')).toBe("Docs has written since, and I can't tell from it yet.")
  })
  it('in Vietnamese', async () => {
    await asks(site, 'đưa trang demo lên nhé'); await tells(site, 'Trang đã lên rồi.'); await asks(mail, 'gửi thư mời buổi demo'); await quiet(mail)
    came = [[/Trang đã lên/, { done: 'yes', said: 'trang đã lên' }]]; await taps()
    expect(await say('Demo xong chưa?')).toBe('Chưa nói chắc được. Mail chưa báo gì. Site xong rồi: trang đã lên. Để hỏi Mail.')
  })
})

describe('it is left to what answers it today', () => {
  it.each([['a thing nobody was asked for', 'Is the garden ready?'], ["an agent's own name", 'Is Docs ready?']])('%s', async (_, words) => {
    await three(); await taps(); expect(await say(words)).not.toMatch(/heard nothing|Not all/)
  })
  it('what they asked long ago, a yes of theirs, and a question of theirs are no order', async () => {
    await asks(site, 'put the demo page up please', 15 * 24 * HOUR); await asks(docs, 'yes, the demo'); await asks(mail, 'is the demo on Friday?'); await taps()
    expect(await say('Is the demo ready?')).not.toMatch(/heard nothing|still at it/)
  })
})

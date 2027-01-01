/** A yes counts by itself, and with its agent's name in it, whoever else is about (byName.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { obeys, FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, clock: number, voices: number, odds: number | undefined, reply: string
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; reply = 'I see.'
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async (_, options) => { const text = `<say>${reply}</say>`; options?.onText?.(text, false); return { text, tokens: 1 } }), close: async () => {} }, log: () => {}, whom: async () => odds, now })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Shop')
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** Chief's last word is out, and so long after it they have said this. */
const say = async (text: string, after = 2_000, isOut = true, isPaused = false): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (isOut && last) talk.line({ said: { id: last.id!, ok: true } })
  clock += after
  if (isPaused) {
    const from = devices.readies.length
    talk.line({ perhaps: { id: `t${voices + 1}`, text, loud: -20 } })
    await devices.until(() => devices.readies.length > from)
    for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
  }
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const people = async (): Promise<void> => { odds = -5; for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one)).toBe(''); odds = 4; talk.line({ over: 'silence' }) }
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options: ['Print it now', 'Wait with it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0])
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const VI = { options: ['In luôn', 'Khoan đã'] }, DEAR = { options: ['Yes', 'No'] }

describe('alone, a yes is a yes', () => {
  it.each([['Yes.', 'Print it now'], ['No.', 'Wait with it'], ['Yes, Shop.', 'Print it now']])('"%s" goes at once', async (yes, goes) => {
    await ask('The poster is ready. Print it?'); await say(yes)
    expect(sent()).toEqual([goes])
  })
})

describe('nobody knows whether their words got there', () => {
  const lost = async (): Promise<void> => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' }); await say('Tell Shop to add the logo.')
    talk.line({ sent: { id: 'h1', agentId: shop.id, ok: false, unknown: true } }); await devices.until(() => devices.clips.at(-1)!.text === "I can't tell whether Shop got your message.")
    devices.taking = async () => ({ ok: true })
  }
  it('at home a yes sends them once more', async () => { await lost(); await say('Yes.'); expect(sent()).toEqual(['Add the logo.', 'Add the logo.']) })
  it.each(['Yes.', 'Yes, Shop.'])('where people are about "%s" sends it once more', async (yes) => {
    await people(); talk.line({ touch: 'talk' }); await lost(); expect(sent()).toEqual(['Add the logo.'])
    await say(yes); expect(sent()).toEqual(['Add the logo.', 'Add the logo.'])
  })
})
it.each([['Yes, tomorrow.', ['Print it now', 'Wait with it']], ['Ừ, mai nhé.', ['In luôn', 'Khoan đã']]])('nor does "%s" go as a bare yes at home', async (heard, options) => {
  const isVi = options[0] === 'In luôn'
  await ask(isVi ? 'Xong tấm áp phích rồi. In luôn nhé?' : 'The poster is ready. Print it?', { options }); await say(heard)
  if (!sent().length) await say(isVi ? 'Ừ.' : 'Yes.')
  expect(sent()).toEqual([expect.stringMatching(/tomorrow|mai/)])
})

describe('where others are about it is one too, with the name and without', () => {
  beforeEach(people)
  it.each([['Yes.', 'Print it now'], ['No.', 'Wait with it'], ['Go ahead.', 'Print it now'], ['Yes, Shop.', 'Print it now'], ['Yep, that one is for Shop.', 'Print it now'], ['Yes, tell Shop.', 'Print it now'], ['Sure, Shop can go.', 'Print it now'], ['Yes, Shop, print it.', 'Print it now'], ['Yes, Shop can print it.', 'Print it now'], ['Yeah, print it now, Shop.', 'Print it now']])('"%s" goes at once', async (yes, goes) => {
    await ask('The poster is ready. Print it?')
    expect(devices.clips.at(-1)!.text).toBe('The poster is ready. Print it?')
    expect(await say(yes)).not.toContain('?')
    expect(sent()).toEqual([goes])
  })
  it.each(['Ừ.', 'Đúng rồi gửi cho shop đi', 'Ừ, để Shop làm đi em.', 'Ừ, Shop in đi.'])('"%s" too', async (yes) => {
    await ask('Xong tấm áp phích rồi. In luôn nhé?', VI); await say(yes)
    expect(sent()).toEqual(['In luôn'])
  })
  it('after they had asked something about it, and others had spoken', async () => {
    await ask('The poster is ready. Print it?')
    reply = 'Forty a month.'; expect(await say('What does it cost?')).toBe(reply)
    odds = -5; expect(await say('the desk was heavy')).toBe(''); odds = 4
    await say('Yes.')
    expect(sent()).toEqual(['Print it now'])
  })
  it.each(['Yes, but not before Monday.', 'Yes, Shop, but only the small one.', 'Yes, after lunch.', 'Yes, tomorrow.', 'Yes, twice.', 'Yes, but Shop should wait until Monday.'])('a yes with a limit, "%s", never goes without it', async (heard) => {
    await ask('The poster is ready. Print it?')
    const limit = heard.replace(/^\w+, (?:Shop, )?(?:but )?(?:Shop should )?|\.$/g, '')
    await say(heard)
    if (!sent().length) await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(new RegExp(limit, 'i'))])
  })
  it('it answers what was read back as well: their own words go', async () => {
    expect([await say('Tell Shop to delete the May photos.'), sent()]).toEqual(['Should I ask Shop to delete the May photos?', []])
    await say('Yep, that one is for Shop.')
    expect(sent()).toEqual([expect.stringMatching(/delete the May photos/i)])
  })
  // The microphone waits for a plain yes for 1.05 s. "Yes, Shop." had 1.95 (2027-01-02).
  it.each([['Yes, Shop.', true], ['Shop, yes.', true], ['Ừ, Shop.', true], ['Yes.', true], ['Yes, Docs.', false], ['Yes, Shop, but not the first one.', false], ['Yes, Shop and Docs.', false], ['Shop.', false], ['No, Shop.', false]])('to what was just read back for Shop "%s" is a plain yes at the pause: %s', async (heard, isPlain) => {
    await say('Tell Shop to delete the May photos.')
    talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); clock += 2_000; devices.readies.length = 0
    talk.line({ perhaps: { id: 'p1', text: heard, loud: -20 } })
    for (let n = 0; n < 40; n++) await new Promise((done) => setImmediate(done))
    expect([devices.readies.some(([, is]) => is), sent()]).toEqual([isPlain, []])
  })
  it('nor is it one where Shop only asks, and nothing of it was read back', async () => {
    await ask('The poster is ready. Print it?')
    talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); clock += 2_000; devices.readies.length = 0
    talk.line({ perhaps: { id: 'p1', text: 'Yes, Shop.', loud: -20 } })
    for (let n = 0; n < 40; n++) await new Promise((done) => setImmediate(done))
    expect(devices.readies.some(([, is]) => is)).toBe(false)
  })
  it('what cannot be taken back is asked aloud once, and goes with their yes to that', async () => {
    await ask('Delete the old branch?', DEAR)
    expect([await say('Yes.'), sent()]).toEqual(['Should I ask Shop to delete the old branch?', []])
    await say('Yes.')
    expect(sent()).toHaveLength(1)
  })
  it.each(['No.', 'No, wait with it.', "Don't.", 'Không.'])('"%s", to what was read back, has nothing deleted', async (no) => {
    await ask('Delete the old branch?', DEAR); await say('Yes, Shop.')
    await say(no)
    expect(sent().join()).not.toMatch(/delete|yes/i)
  })
  it('an order with a yes before it stays an order', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, and tell Docs to wait for Mina.')
    expect(sent().filter((one) => one !== 'Print it now')).toEqual([expect.stringMatching(/wait for Mina/i)])
  })
  it('one that names another agent is no yes to this one', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, Docs.')
    expect(sent()).toEqual([])
  })
  it.each(['Yes, Shop is open till six.', "Shop? Yeah, I'll call them.", 'Yes, the shop closes at ten.'])('"%s", which the judge gives to the room, sends nothing', async (said) => {
    await ask('The poster is ready. Print it?'); odds = -5
    expect([await say(said), sent()]).toEqual(['', []])
  })
  // They go on before that yes has gone.
  it('a yes with the name, and a question a second later: it goes once', async () => {
    const takes = devices.take.bind(devices)
    let took = (): void => {}
    devices.take = async (id) => { await new Promise<void>((done) => { took = done }); return await takes(id) }
    await ask('The poster is ready. Print it?')
    clock += 2_000
    talk.line({ heard: { id: 'one', text: 'Yes, Shop.', ms: 100, loud: -20 } })
    for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
    clock += 1_000
    devices.take = takes
    talk.line({ heard: { id: 'two', text: 'How many orders came in?', ms: 100, loud: -20 } })
    took()
    await devices.until(() => devices.sends.length > 0)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(sent()).toEqual(['Print it now'])
  })
})

// Its topic and its words were kept from them, and they were asked whether they wanted to hear it (2026-12-31).
describe('a question about somebody, or money, where others are about', () => {
  beforeEach(people)
  const OUT = 'Raise his pay?', OF = { topic: 'Pay review for Omar', options: ['Raise it', 'Leave it'] }
  it.each(['What is waiting?', 'What needs me?', 'Có gì cần quyết không?'])('is read out to "%s", and their yes to it goes', async (words) => {
    await ask(OUT, OF); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    expect(await say(words)).toContain(OUT)
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Raise it'])
  })
  it('is one of those that wait, by its topic', async () => {
    await ask(OUT, OF); await ask('Send the list?', { topic: 'Order list' }); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    expect(await say('What is waiting?')).toMatch(/pay review for Omar.*order list|order list.*pay review for Omar/i)
    expect(await say('The pay review for Omar.')).toContain(OUT)
    expect(sent()).toEqual([])
  })
})

// "Shop, go with the second option." was asked back though both had been read out twice (2026-12-31).
describe('its agent by name and a place in the list of its one open question', () => {
  const TICKETS = { options: ['Copper tokens', 'Blue paper tickets'], spoken: 'Craft fair booth: copper tokens or blue paper tickets for entry?', topic: 'Craft fair booth' }, TWO = { options: ['Đồng xu', 'Vé giấy xanh'], spoken: 'Gian hàng: đồng xu hay vé giấy xanh?', topic: 'Gian hàng' }
  const open = async (of: Partial<Decision>, first: string): Promise<void> => {
    await ask('Which one for the booth?', { yes: undefined, no: undefined, ...of } as Partial<Decision>); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    reply = 'Shop needs your pick for the booth.'; await say(first); reply = 'It is a warm day.'; await say('how is the weather out there')
    reply = "Shop's second option is the other one. Is that what you meant?"
  }
  it.each([
    ['Shop, go with the second option.', 'Blue paper tickets'], ['Shop, the second one.', 'Blue paper tickets'], ['Go with the second option for Shop.', 'Blue paper tickets'], ['Tell Shop the first one.', 'Copper tokens'], ['Shop, option two.', 'Blue paper tickets'], ['Shop, option one.', 'Copper tokens'], ['Shop, number one please.', 'Copper tokens'], ['For Shop, the last one.', 'Blue paper tickets'],
  ])('"%s" goes at once, and is said with what it is', async (heard, goes) => {
    await open(TICKETS, "read me Shop's question")
    expect([await say(heard), sent()]).toEqual([`${goes}, sent to Shop.`, [goes]])
  })
  it.each([['Shop, chọn phương án thứ hai đi.', 'Vé giấy xanh'], ['Shop lấy cái đầu tiên nha.', 'Đồng xu']])('"%s" too', async (heard, goes) => {
    await open(TWO, 'đọc câu hỏi của Shop đi')
    await say(heard)
    expect(sent()).toEqual([goes])
  })
  it.each(['Shop, what was the second option?', 'Shop, not the second option.', 'Docs, go with the second option.', 'Shop, go with the third option.', 'Shop, the second one looks odd.', 'Shop, maybe the second one.'])('and "%s" sends nothing', async (heard) => {
    await open(TICKETS, "read me Shop's question")
    await say(heard)
    expect(sent()).toEqual([])
  })
  it('and so it does right after it was read out', async () => {
    await ask('Which one for the booth?', { yes: undefined, no: undefined, ...TICKETS } as Partial<Decision>)
    expect([await say('Shop, go with the second option.'), sent()]).toEqual(['Blue paper tickets, sent to Shop.', ['Blue paper tickets']])
  })
  it('and by the order in which they heard them', async () => {
    await open({ ...TICKETS, spoken: 'Craft fair booth: blue paper tickets or copper tokens for entry?' }, "read me Shop's question")
    await say('Shop, go with the second option.')
    expect(sent()).toEqual(['Copper tokens'])
  })
  it('and where two of its questions wait it is asked', async () => {
    await ask('Which sign?', { yes: undefined, no: undefined, options: ['Red', 'Green'], spoken: 'The sign: red or green?', topic: 'Sign' } as Partial<Decision>)
    await open(TICKETS, "read me Shop's question")
    await say('Shop, go with the second option.')
    expect(sent()).toEqual([])
  })
})

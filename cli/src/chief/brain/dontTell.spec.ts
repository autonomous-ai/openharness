/** What they choose, lean to or order goes to an agent only where they want it told now. Each case says what the judge finds (settled.ts); made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'
import type { Reading } from './reads.js'
import type { Settled, Wanting } from './settled.js'
import type { Overheard } from './toWhom.js'

const NEAR = -20
let delivery: Delivery, reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, attic: ChiefAgent, clock: number, voices: number, odds: number | undefined, overheard: Overheard[], asked: Wanting[], settles: (one: Wanting) => Settled, reading: Reading | undefined, late: number
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 5; overheard = []; asked = []; settles = () => 'send'; reading = undefined; late = 0
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[attic] = ['Attic', 'Kettle'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, settles: async (one) => { asked.push(one); return settles(one) } })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: '<say>I see.</say>', tokens: 1 })), close: async () => {} }, log: () => {}, whom: async (what) => { overheard.push(what); return odds }, now, reads: async () => (late-- > 0 ? undefined : reading), claims: readsSent((one) => one === 'I see.') })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  asked = []
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, is: number | undefined = odds, loud = NEAR, isOut = true): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  odds = is
  if (isOut && last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const ask = async (tongue: 'en' | 'vi' = 'en'): Promise<Decision> => {
  const question = tongue === 'vi' ? 'Huy hiệu hình tròn hay hình vuông?' : 'Circles or squares for the badges?', options = tongue === 'vi' ? ['Hình tròn', 'Hình vuông'] : ['Circles', 'Squares']
  const d = decisions.add({ kind: 'design', agent: attic.id, message: reader.write(attic, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', isPrivate: false } as Parameters<Decisions['add']>[0])
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const isOpen = (d: Decision): boolean => decisions.get(d.id)!.how === undefined
const ways = { own: 0, later: 0, over: 0, else: 0 }, own: Reading = { options: [0, 0], ways: { ...ways, own: 1 } }, first: Reading = { options: [1, 0], ways }

describe('an answer that its agent is not to hear yet', () => {
  it.each([
    ['their own words', "I'm leaning towards circles, but don't tell Attic yet.", own], ['an option', "Circles, but don't tell Attic yet.", first], ['a yes to what it would take', "Yes, circles, but keep that between us.", first],
  ])('stays here, read as %s, and the question stays open', async (_, words, is) => {
    const d = await ask()
    reading = is; settles = () => 'hold'
    expect(await say(words)).toBe("I won't tell Attic yet.")
    expect([sent(), isOpen(d)]).toEqual([[], true])
    // The judge has the question, whose it is and all that they said.
    expect(asked.at(-1)).toMatchObject({ to: 'Attic', said: words, asks: { question: d.question, options: ['Circles', 'Squares'] } })
    // And it is still theirs to answer.
    settles = () => 'send'; reading = first
    await say('Circles.')
    expect([sent(), isOpen(d)]).toEqual([['Circles'], false])
  })
  it('in Vietnamese too', async () => {
    const d = await ask('vi')
    reading = first; settles = () => 'hold'
    expect(await say('Hình tròn, nhưng khoan nói với Attic.')).toBe('Chưa nói gì với Attic.')
    expect([sent(), isOpen(d)]).toEqual([[], true])
  })
})
// An order for another beside an open question, and what nobody could tell in the pause, waited for that behind the shut microphone (2026-12-31).
describe('whether it is to be told now is asked while they pause', () => {
  const pause = async (text: string): Promise<void> => {
    talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); clock += 2_000
    talk.line({ perhaps: { id: `t${voices + 1}`, text, loud: NEAR } })
    await expect.poll(() => asked.filter((one) => one.asks).length).toBe(1)
  }
  it('of an order for another too, which is no answer to what stands before them', async () => {
    const d = await ask()
    await pause('Tell Kettle to wait for the paper.')
    await say('Tell Kettle to wait for the paper.', 5, NEAR, false)
    expect([isOpen(d), asked.filter((one) => one.asks).length]).toEqual([true, 1])
  })
  it('and once more where nobody could tell by then', async () => {
    const d = await ask()
    reading = own; settles = () => 'unsure'
    await pause('Something with corners.')
    settles = () => 'send'
    await say('Something with corners.', 5, NEAR, false)
    expect([sent().length, isOpen(d), asked.length]).toEqual([1, false, 2])
  })
})
describe('what only one reader takes for a no', () => {
  const no: Reading = { options: [0, 1], ways }
  const print = async (): Promise<Decision> => {
    const spoken = 'The new menu is done. Print it tomorrow?', d = decisions.add({ kind: 'other', agent: attic.id, message: reader.write(attic, 'agent', spoken).n, question: 'Print the new menu tomorrow?', options: ['Yes, print it', 'No, wait with it'], facts: [], spoken, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0]), from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    return d
  }
  // Read wrong, and surely, it had gone as "No, wait with it" (2026-12-31).
  // An honest no may sound so too: "That is far too late." is asked back, and not let fall.
  it.each([['That was my phone, sorry.', 'open'], ['That is far too late.', 'open'], ['Mum would be cross with me.', 'unsure']] as const)('is asked back once, short, where the other does not see it: "%s"', async (words, how) => {
    const d = await print()
    reading = no; settles = () => how
    expect(await say(words)).toMatch(/wait with it.*\?$/i)
    expect([sent(), isOpen(d)]).toEqual([[], true])
    await say('Yes.')
    expect([sent(), isOpen(d)]).toEqual([['No, wait with it'], false])
  })
  it.each(['No.', 'No, leave it.', 'Not yet, please.', "Don't print it.", 'Wait with it.', 'Hold it back.'])('and a no that code reads too goes at once, whatever that judge says: "%s"', async (words) => {
    await print()
    reading = no; settles = () => 'open'
    await say(words)
    expect(sent()).toEqual(['No, wait with it'])
  })
  it.each(['send', 'hold', 'later'] as const)('one that the other takes for a no or a wait goes as well: %s', async (how) => {
    await print()
    reading = no; settles = () => how
    await say('The cook is still ill.')
    expect(sent()).toEqual(['No, wait with it'])
  })
})
describe('an answer that is not settled', () => {
  it('is talked on about, and nothing goes', async () => {
    const d = await ask()
    reading = own; settles = () => 'open'
    expect(await say("I'm leaning towards circles.")).not.toMatch(/sent|gửi/i)
    expect([sent(), isOpen(d)]).toEqual([[], true])
  })
  it('is asked once where nobody can tell, and their yes sends it', async () => {
    const d = await ask()
    reading = first; settles = () => 'unsure'
    expect(await say('Circles, I suppose, sort of.')).toBe('Send circles to Attic?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect([sent(), isOpen(d)]).toEqual([['Circles'], false])
  })
  it('and in words of their own', async () => {
    const d = await ask()
    reading = own; settles = () => 'unsure'
    expect(await say('Triangles, I suppose, sort of.')).toMatch(/Attic.*riangles.*\?$/)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect([sent().join().toLowerCase(), isOpen(d)]).toEqual([expect.stringContaining('triangles'), false])
  })
  it('a judge that fails sends nothing', async () => {
    await ask()
    reading = first; settles = () => { throw new Error('no answer') }
    expect(await say('Circles, please, for the badges.')).toBe('Send circles to Attic?')
    expect(sent()).toEqual([])
  })
})
describe('a yes to what Chief offered', () => {
  const yes: Reading = { options: [1, 0], ways }
  /** Chief offers it in its own words, as it does where nobody can tell. */
  const offered = async (): Promise<void> => {
    settles = () => 'later'
    expect(await say('Tell Attic to print the poster.')).toBe('Tell Attic now: print the poster?')
    expect(sent()).toEqual([])
  }
  it.each([['hold', "Yes, but don't tell Attic yet.", yes], ['hold', "Yeah, it should. I'll tell Attic myself.", own], ['later', 'Do it, but not before I have seen it.', yes]] as const)('and %s: "%s" sends nothing, and is not read back', async (how, words, is) => {
    await offered()
    settles = () => how; reading = is
    expect(await say(words)).toBe("I won't tell Attic yet.")
    expect(sent()).toEqual([])
    // What they say to that is no yes to the offer.
    settles = () => 'send'
    await say('Okay.')
    expect(sent()).toEqual([])
  })
  it('that is not settled sends nothing', async () => {
    await offered()
    settles = () => 'open'; reading = yes
    await say('Yes, at some point.')
    expect(sent()).toEqual([])
  })
  it('sends it where it is one, with more behind it too', async () => {
    await offered()
    settles = () => 'send'; reading = yes
    await say('Yes.')
    expect(sent().join()).toContain('rint the poster')
  })
})
describe('what is to go goes as before', () => {
  it.each(['Circles.', 'circles'])('"%s" is an option and nothing beside it: nobody is asked', async (words) => {
    await ask()
    reading = first; settles = () => 'hold'
    await say(words)
    expect([sent(), asked]).toEqual([['Circles'], []])
  })
  it.each(['Not now, wait with it.', 'No, leave it for the week.'])('"%s", a wait that is one of its ways, is the answer', async (words) => {
    const d = decisions.add({ kind: 'ship', agent: attic.id, message: reader.write(attic, 'agent', 'Print it?').n, question: 'Print it?', options: ['Print it now', 'Wait with it'], facts: [], spoken: 'Print it?', pick: 0, why: '', isPrivate: false, yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    reading = { options: [0, 1], ways }; settles = () => 'hold'
    await say(words)
    expect([sent().length, isOpen(d)]).toEqual([1, false])
  })
  it.each([["Don't wait, go with circles.", first], ['Not circles, triangles.', own]] as const)('"%s" goes at once', async (words, is) => {
    await ask()
    reading = is
    await say(words)
    expect([sent().length, asked.length]).toEqual([1, 1])
  })
})
describe('where its agent is not listed any more', () => {
  it('they are not met with silence', async () => {
    await ask()
    reader.agents = () => []; reader.agent = () => undefined
    reading = own
    expect(await say('Triangles would be good.')).not.toBe('')
  })
})
describe('where the reader of answers was late to an offer', () => {
  it.each([['send', 1], ['hold', 0], ['open', 0]] as const)('and says the second time that it is a wish of theirs, by the judge %s', async (how, goes) => {
    settles = () => 'later'
    expect(await say('Tell Attic to print the poster.')).toBe('Tell Attic now: print the poster?')
    settles = () => how
    late = 2; reading = own
    const said = await say('Twice as big, I would say.')
    if (goes) expect(said).not.toMatch(/only got part|whole message again/)
    expect(sent().length).toBe(goes)
  })
})
describe('a yes with more, of which nobody can tell whether it is to be told', () => {
  it('has the offer asked once more, and a plain yes to that sends it', async () => {
    settles = () => 'later'
    expect(await say('Tell Attic to print the poster.')).toBe('Tell Attic now: print the poster?')
    settles = () => 'unsure'; reading = { options: [1, 0], ways }
    expect(await say('In blue would be good. Keep it to yourself for now.')).toBe('Tell Attic now: print the poster?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent().join()).toContain('rint the poster')
  })
})
describe('an idea of Chief\'s, and words of their own to it', () => {
  const idea = async (): Promise<Decision> => {
    const d = decisions.add({ kind: 'idea', agent: attic.id, message: 0, question: 'Shall Attic sort the photos?', options: ['Yes, do it', 'No, leave it'], facts: [], spoken: 'The photos are in no order. Shall I have Attic sort them?', order: 'Sort the photos.', because: 'It is your album.', about: 'The photos are in no order.', yes: 0, no: 1, pick: 0, why: '', isPrivate: false } as unknown as Parameters<Decisions['add']>[0])
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    return d
  }
  // Whatever its reader makes of them, and whoever is asked first or a second time.
  it.each((['unsure', 'open', 'hold', 'later', 'none'] as const).flatMap((how) => ([['own', own], ['yes', { options: [1, 0], ways }], ['else', { options: [0, 0], ways: { ...ways, else: 1 } }], ['nobody', undefined]] as const).map(([name, is]) => [how, name, is] as const)))('by the judge %s, by the reader %s: nothing goes', async (how, _name, is) => {
    const d = await idea()
    reading = is as Reading | undefined; settles = () => { if (how === 'none') throw new Error('no answer'); return how }
    await say('Yes, by date maybe, but not a word to Attic yet.')
    expect([sent(), isOpen(d)]).toEqual([[], true])
  })
  it('and a sure one goes', async () => {
    await idea()
    reading = own; settles = () => 'send'
    await say('Yes, by date, please.')
    expect(sent()).toHaveLength(1)
  })
})
describe('an order in which they put a word right', () => {
  const told = async (heard: string, message: string): Promise<unknown> => {
    await say('Hello.')
    return await delivery.tell({ heard, before: '', step: '', since: Date.now(), signal: new AbortController().signal, sent: [], done: new Map() } as unknown as Turn, { agents: ['Attic'], message, words: heard })
  }
  // The model wrote both in one message, and by the question in it nothing was decided: the order went to nobody, one time of five (2026-12-31).
  it.each([
    ['Have Attic use the old letters again. What were they called?', 'Use the old letters again. What were they called?', 'Use the old letters again.'],
    ['Cho Attic dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ nhé. Phông đó tên gì?', 'Dùng lại phông cũ nhé.'],
  ])('an order with a question behind it is judged by the order, and both go: "%s"', async (heard, message, order) => {
    settles = ({ message: is }) => (is!.includes('?') ? 'open' : 'send')
    expect([await told(heard, message), asked.map((one) => one.message), sent()]).toEqual([expect.objectContaining({ ok: true }), expect.arrayContaining([order]), [message]])
  })
  it.each([
    ['Tell Attic to draft an invitation for ten. Sorry. Eleven in the morning.', 'Draft an invitation for ten. Sorry — eleven in the morning.'],
    // One of the two pairs code puts right by itself, and the other stands there still.
    ['Tell Attic to draft the card for ten, sorry, eleven, and use blue, I mean green.', 'Draft the card for ten, sorry, eleven, and use blue, I mean green.'],
    ['Tell Attic to use blue, I mean green.', 'Use blue, I mean green.'],
    // The ear often writes no commas.
    ['tell attic to print 20 no wait 30 copies', 'Print 20 no wait 30 copies.'],
    ['bảo attic đặt bàn mười giờ à không mười một giờ', 'Đặt bàn mười giờ à không mười một giờ.'],
    ['Bảo Attic đặt bàn mười giờ, à không, mười một giờ.', 'Đặt bàn mười giờ, à không, mười một giờ.'],
  ])('is written again with the last of it alone: "%s"', async (heard, message) => {
    expect([await told(heard, message), sent()]).toEqual([expect.objectContaining({ ok: false, why: expect.stringContaining('right in the same breath') }), []])
  })
  // A number for a number, or a day for a day, needs no second writing, which cost a second or more: code leaves the first one out, and it goes at once (2027-01-01).
  it.each([
    ['Tell Attic to draft an invitation for ten, sorry, eleven.', 'Draft an invitation for ten, sorry, eleven.', 'Draft an invitation for eleven.'],
    ['tell attic to draft an invitation for ten sorry eleven in the morning', 'Draft an invitation for ten sorry eleven in the morning.', 'Draft an invitation for eleven in the morning.'],
    ['tell attic to open on monday i mean tuesday', 'Open on Monday I mean Tuesday.', 'Open on Tuesday.'],
  ])('goes at once with the last number or day alone: "%s"', async (heard, message, now) => {
    expect([await told(heard, message), sent().map((one) => one.split('\n')[0])]).toEqual([expect.objectContaining({ ok: true }), [now]])
  })
  it.each([
    ['Tell Attic to draft an invitation for ten. Sorry. Eleven in the morning.', 'Draft an invitation for eleven in the morning.'],
    ['Tell Attic to write that we are late, sorry, and will call.', 'Write that we are late, sorry, and will call.'],
    ['Tell Attic to say sorry to the guests.', 'Say sorry to the guests.'], ['tell attic to tell the ten sorry guests at eleven', 'Tell the ten sorry guests at eleven.'],
    ['Tell Attic to write: we open at ten, sorry for the wait.', 'Write: we open at ten, sorry for the wait.'],
    ['Tell Attic to close with: thanks, and sorry for the wait.', 'Close with: thanks, and sorry for the wait.'],
  ])('and what holds no such word goes: "%s"', async (heard, message) => {
    expect([await told(heard, message), sent().length]).toEqual([expect.objectContaining({ ok: true }), 1])
  })
})
describe('a yes or a no that ends as a question', () => {
  it.each([['No?', 1, 'No.', 'No, wait'], ['Yes?', 0, 'Yes.', 'Yes, open it'], ['Okay?', 0, 'Yes.', 'Yes, open it'], ['Nope?', 1, 'No.', 'No, wait']] as const)('"%s" is asked back, whatever the reader makes of it, and goes once it is said', async (words, is, then, goes) => {
    const question = 'Open the sale tonight?', options = ['Yes, open it', 'No, wait']
    const d = decisions.add({ kind: 'ship', agent: attic.id, message: reader.write(attic, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', isPrivate: false } as Parameters<Decisions['add']>[0])
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    reading = { options: options.map((_, at) => (at === is ? 1 : 0)), ways }; settles = () => 'send'
    const said = await say(words)
    expect([said, sent(), isOpen(d)]).toEqual([expect.stringMatching(/\?$/), [], true])
    await say(then)
    expect(sent().join()).toContain(goes)
  })
})
describe('a wait of the thing itself', () => {
  it.each([['send', 1], ['open', 0]] as const)('read as wanting time, and by the judge as %s', async (how, goes) => {
    const d = await ask()
    reading = { options: [0, 0], ways: { ...ways, later: 1 } }; settles = () => how
    await say("Don't draw them yet, finish the text first.")
    expect([sent().length, decisions.get(d.id)!.how === 'later']).toEqual([goes, goes === 0])
  })
  it.each(['Hold it until the frames are in.', 'Khoan vẽ, viết cho xong đã.'])('goes, where it is for some work: "%s"', async (words) => {
    await ask()
    reading = { options: [0, 0], ways: { ...ways, later: 1 } }; settles = () => 'send'
    await say(words)
    expect(sent()).toHaveLength(1)
  })
  // Whatever the judge says: that is said to Chief.
  it.each(['Remind me at 4.', 'Ask me again later.', 'Not now.', 'Later.', 'Let me think about it.', 'Let me look at them first.', 'I need to see it first.', 'Not until tonight.', 'Give me a minute first.', 'Wait until I am home.', 'Ask me first thing tomorrow.', 'Để anh coi đã.', 'Nhắc anh lúc 4 giờ.', 'Để sau đi.', 'Chờ anh về tới nhà đã.', 'Anh đang bận, để xong đã.'])('and a putting off to Chief never does: "%s"', async (words) => {
    await ask()
    reading = { options: [0, 0], ways: { ...ways, later: 1 } }; settles = () => 'send'
    await say(words)
    expect(sent()).toEqual([])
  })
})
describe('an order', () => {
  it('that its agent is not to hear yet stays here', async () => {
    settles = () => 'hold'
    expect(await say('Tell Attic to print the poster, but not yet, keep it for now.')).toBe("I won't tell Attic yet.")
    expect([sent(), asked.at(-1)!.message !== undefined]).toEqual([[], true])
  })
  it('goes where they want it', async () => {
    await say('Tell Attic to print the poster.')
    expect(sent().join()).toContain('rint the poster')
  })
})
describe('there is one door, and each way to an agent goes through it', () => {
  const words = "Circles, but don't tell them yet."
  const turnOf = (more: Partial<Turn> = {}): Turn => ({ heard: words, before: 'Circles or squares for the badges?', step: '', since: Date.now(), signal: new AbortController().signal, sent: [], done: new Map(), ...more }) as Turn
  const d = (more: Partial<Decision> = {}): Decision => { const question = 'Circles or squares for the badges?'; return decisions.add({ kind: 'design', agent: attic.id, message: reader.write(attic, 'agent', question).n, question, options: ['Circles', 'Squares'], facts: [], spoken: question, pick: 0, why: '', isPrivate: false, ...more } as Parameters<Decisions['add']>[0]) }
  const WAYS: Record<string, () => Promise<{ ok: boolean }>> = {
    choose: () => delivery.choose(turnOf({ table: d().id }), 0),
    'decide, an option': () => { const { id } = d(); return delivery.decide(turnOf({ table: id }), { decision: id, option: 'Circles', words, clear: true }) },
    'decide, their own words': () => { const { id } = d(); return delivery.decide(turnOf({ table: id, isOffered: true, earlier: 'Triangles.' }), { decision: id, words: 'Triangles.' }) },
    change: () => { const { id } = d({ pick: 1 }); decisions.took(id, 1, [{ agent: attic.id, ok: true }]); return delivery.change(turnOf(), id, { option: 0 }) },
    handOver: () => { const { id } = d(); return delivery.handOver(turnOf({ table: id }), id) },
    entrust: () => { const { id } = d({ kind: 'idea', order: 'Draw circles.', yes: 0, no: 1 }); return delivery.entrust(turnOf({ table: id }), id, reader.agents()[1]!.id) },
    'handOver, an idea': () => { const { id } = d({ kind: 'idea', message: 0, order: 'Draw circles.', yes: 0, no: 1 } as Partial<Decision>); return delivery.handOver(turnOf({ table: id }), id) },
    'choose, an idea': () => { const { id } = d({ kind: 'idea', message: 0, order: 'Draw circles.', yes: 0, no: 1 } as Partial<Decision>); return delivery.choose(turnOf({ table: id }), 0) },
    'decide, an idea in their own words': () => { const { id } = d({ kind: 'idea', message: 0, order: 'Draw circles.', yes: 0, no: 1 } as Partial<Decision>); return delivery.decide(turnOf({ table: id }), { decision: id, words }) },
    'decide, an idea that was offered': () => { const { id } = d({ kind: 'idea', message: 0, order: 'Draw circles.', yes: 0, no: 1 } as Partial<Decision>); return delivery.decide(turnOf({ table: id, isOffered: true, earlier: 'Draw circles.' }), { decision: id, words: 'Draw circles.' }) },
    'tell, a plan': () => delivery.tell(turnOf({ isOffered: true, earlier: 'Draw circles.', currentFact: () => true }), { agents: ['Attic'], message: 'Draw circles.', words }),
    'tell, a warning': () => { const { id } = d(); return delivery.tell(turnOf({ isOffered: true, earlier: 'Draw circles.' }), { agents: ['Attic'], message: 'Draw circles.', words, warning: id }) },
    tell: () => delivery.tell(turnOf(), { agents: ['Attic'], message: 'Circles.', words }),
    'tell, offered': () => delivery.tell(turnOf({ isOffered: true, earlier: 'Draw circles.' }), { agents: ['Attic'], message: 'Draw circles.', words }),
    'tell, several': () => delivery.tell(turnOf({ isOffered: true, earlier: 'Draw circles.' }), { agents: ['Attic', 'Kettle'], message: 'Draw circles.', words, isSure: true }),
  }
  it.each(Object.keys(WAYS))('%s', async (way) => {
    for (const how of ['hold', 'later', 'open', 'unsure'] as const) {
      settles = () => how
      expect([how, (await WAYS[way]!()).ok, sent()]).toEqual([how, false, []])
    }
    settles = () => { throw new Error('no answer') }
    expect([(await WAYS[way]!()).ok, sent()]).toEqual([false, []])
    expect(asked.length).toBeGreaterThan(0)
  })
})

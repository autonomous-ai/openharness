/**
 * A yes in words that code does not know costs one more question, and never two: what stands before them is put once more as it was, or the whole of
 * it at once. Of 38 such yeses 20 took two questions or never arrived (2026-12-30). Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { tellAsked, tellSaid } from './speech.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Heard, Reading, Way } from './reads.js'
import { leavesOut, wholeSaid } from './second.js'
import { openTalk, type Talk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, asked: string[], read: Heard[]
/** What the one-word reader makes of these words, by the way it takes: an option by its place, or one of the others. */
let takes: Record<string, number | Way>
/** What Talk's model does with what is left to it. */
let mind: () => Promise<string> | string
const reading = (is: number | Way, n: number): Reading => {
  const ways = { own: 0, later: 0, over: 0, else: 0 }
  if (typeof is !== 'number') ways[is] = 0.9
  return { options: Array.from({ length: n }, (_, i) => (i === is ? 0.9 : 0)), ways }
}
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, asked, read, takes] = [new FakeReader(), new FakeDevices(), 0, [], [], {}]
  mind = () => '<say>[calm] I see.</say>'
  for (const name of ['Docs', 'Shop', 'Mail', 'Timer', 'Numbers', 'App']) reader.add(name)
  for (const place of ['garden', 'bakery']) reader.add('web', { id: `web-${place}`, folder: `/work/${place}` })
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async (text) => { asked.push(text); return { text: coded(await mind(), text), tokens: 1 } }, close: async () => {} }, log: () => {},
    reads: async (one) => { read.push(one); const is = takes[one.heard]; return is === undefined ? undefined : reading(is, one.d.options.length) },
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/^\[\w+\] /, '')).join(' ')
}
const sent = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId.startsWith('web-') ? agentId : reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
const put = async (more: Partial<Decision>): Promise<Decision> => {
  const docs = reader.agents()[0]!, d = decisions.add({ kind: 'ship', agent: docs.id, message: more.kind === 'idea' ? 0 : reader.write(docs, 'agent', more.question!).n, question: '', options: ['Yes', 'No'], facts: [], spoken: more.question!, pick: 0, why: '', yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length > from)
  return d
}
const IDEA = (): Partial<Decision> => ({ kind: 'idea', agent: reader.agents().find((one) => one.name === 'Timer')!.id, message: 0, order: 'Make each reminder come within two seconds.', question: 'Shall Timer make the reminders faster?', options: ['Yes, do it', 'No, leave it'], spoken: 'The reminders come late. Shall I have Timer end that?', because: 'It is your lamp.', about: 'The lamp is late.', topic: 'Reminders', brought: 'idea' })
const LETTER = 'Should I ask Docs to send the letter to all guests?'

describe('a question of Chief\'s own, answered in words code does not know', () => {
  it.each([
    ['tell Docs to send the letter to all guests', LETTER, ['Docs: Send the letter to all guests.']],
    ['tell Docs, Shop and Mail to use the short title', 'All three, use the short title?', ['Docs: Use the short title.', 'Shop: Use the short title.', 'Mail: Use the short title.']],
  ])('after "%s" the same question comes once more, unchanged, and their plain yes to it sends just that', async (order, question, went) => {
    expect(await say(order)).toBe(question)
    takes['off it goes, my dear'] = 0
    expect(await say('off it goes, my dear')).toBe(question)
    expect([sent(), asked]).toEqual([[], []])
    expect(read.at(-1)!.d).toMatchObject({ question, options: ['Yes', 'No'] })
    await say('Yes.')
    expect(sent()).toEqual(went)
  })
  it('not a third time: then it is as before, the model\'s', async () => {
    await say('tell Docs to send the letter to all guests')
    for (const words of ['off it goes, my dear', 'gone with the wind, that one']) takes[words] = 0
    await say('off it goes, my dear')
    expect(await say('gone with the wind, that one')).not.toBe(LETTER)
    expect([sent(), asked.length > 0]).toEqual([[], true])
  })
  it('a no to it: nothing goes, nothing stands, and a yes after it sends nothing', async () => {
    await say('tell Docs to send the letter to all guests')
    takes['they had enough post from us this month'] = 1
    expect(await say('they had enough post from us this month')).toBe("I won't send that to Docs.")
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('something of their own: they are asked for all of it, and no yes sends the old one', async () => {
    await say('tell Docs to send the letter to all guests')
    takes['the Saturday people had theirs'] = 'own'
    expect(await say('the Saturday people had theirs')).toMatch(/^I only got part of that\./)
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('time for it: they have it, and no yes sends it', async () => {
    await say('tell Docs to send the letter to all guests')
    takes['it is a bit of a harsh letter, tomorrow I will know'] = 'later'
    expect(await say('it is a bit of a harsh letter, tomorrow I will know')).toBe('Noted.')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it.each(['else', 'over', undefined] as const)('what the reader takes for none of these is the model\'s, as before: %s', async (is) => {
    await say('tell Docs to send the letter to all guests')
    if (is) takes['where did I put my glasses'] = is
    await say('where did I put my glasses')
    expect([sent(), asked.length]).toEqual([[], 1])
  })
  it('a plain yes, a plain no and an order of their own wait for no reader', async () => {
    await say('tell Docs to send the letter to all guests')
    read = []
    await say('tell Shop to wait')
    await say('tell Docs to send the letter to all guests')
    await say('Yes.')
    expect(read.filter(({ heard }) => heard === 'Yes.')).toEqual([])
    expect(sent()).toEqual(['Shop: Wait.', 'Docs: Send the letter to all guests.'])
  })
})
describe('which of them', () => {
  const WHICH = 'Which one, web in garden or web in bakery?'
  it('one of them in other words: the order is said back with its name, and goes there at their yes', async () => {
    expect(await say('tell web to use the short title')).toBe(WHICH)
    takes['the one with the bread'] = 1
    expect(await say('the one with the bread')).toBe('Shall I tell web in bakery: use the short title?')
    expect(read.at(-1)!.d.options).toEqual(['web in garden', 'web in bakery', 'Both of them', 'None of them'])
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual(['web-bakery: Use the short title.'])
  })
  it('both: said back for both', async () => {
    await say('tell web to use the short title')
    takes['the pair of them, so they match'] = 2
    expect(await say('the pair of them, so they match')).toBe('Both, use the short title?')
    await say('Yes.')
    expect(sent().sort()).toEqual(['web-bakery: Use the short title.', 'web-garden: Use the short title.'])
  })
  it('none', async () => {
    await say('tell web to use the short title')
    takes['the long one grew on me'] = 3
    expect(await say('the long one grew on me')).toBe('Noted.')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
})
describe('what needs the whole of it is asked whole at once', () => {
  const PAGE = { question: 'Publish the price page tonight?', options: ['Yes, put it up', 'No, wait'] }, WHOLE = 'Should I ask Docs to publish the price page tonight, put it up?'
  it('where the model would send it for words that are no clear yes', async () => {
    const d = await put(PAGE)
    mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, put it up', words: talk.turn()!.heard, clear: false }); return '<say></say>' }
    expect(await say('the page has waited a whole week')).toBe(WHOLE)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual(['Docs: Yes, put it up'])
  })
  it('and where the model only puts the question again', async () => {
    await put(PAGE)
    mind = () => '<say>[curious] Publish the price page tonight?</say>'
    takes["fire away, Docs, you've earned it"] = 0
    expect(await say("fire away, Docs, you've earned it")).toBe(WHOLE)
    await say('Yes.')
    expect(sent()).toEqual(['Docs: Yes, put it up'])
  })
  it('or speaks as if it were done: what the reader takes for an option is asked back', async () => {
    await put({ question: 'Which colour for the page, blue or green?', options: ['Blue', 'Green'], yes: undefined, no: undefined })
    mind = () => '<say>[calm] The colour of grass it is.</say>'
    takes['like the lawn, nice and fresh'] = 1
    expect(await say('like the lawn, nice and fresh')).toBe('Green?')
    await say('Yes.')
    expect(sent()).toEqual(['Docs: Green'])
  })
  it('to a question of theirs the model answers, and nothing is asked in its place', async () => {
    await put(PAGE)
    mind = () => '<say>[calm] It has four prices.</say>'
    takes['how many prices does it have?'] = 0
    expect(await say('how many prices does it have?')).toBe('It has four prices.')
  })
  it('an idea is put again as the order that goes, with whom it goes to', async () => {
    await put(IDEA())
    takes['you read my mind'] = 0
    mind = async () => { await delivery.decide(talk.turn(), { decision: decisions.open()[0]!.id, option: 'Yes, do it', words: talk.turn()!.heard, clear: true }); return '<say></say>' }
    expect(await say('you read my mind')).toBe('Should I ask Timer to make each reminder come within two seconds?')
    await say('Yes.')
    expect(sent()).toEqual(['Timer: Make each reminder come within two seconds.'])
  })
})
describe('a question that the model asked in its own words', () => {
  it.each([
    ['', 'Add the ginger cake to the menu now', 'Should I tell Shop to add the ginger cake to the menu now?', 'Yes.'],
    ['Nothing of that yet.', 'Add the ginger cake to the menu', 'Nothing of that yet. Should I tell Shop to add the ginger cake to the menu?', 'Yes.'],
    ['', 'Thêm bánh gừng vào thực đơn', 'Bảo Shop thêm bánh gừng vào thực đơn nhé?', 'Ừ.'],
  ])('"%s", and it offers "%s": code asks "%s", and a plain yes sends just that', async (told, words, question, yes) => {
    const went = [`Shop: ${words}`]
    mind = () => `<say>${told && `[calm] ${told}`}</say><offer to="Shop">${words}</offer>`
    expect(await say(yes === 'Yes.' ? 'the cake with the ginger is so good, Chief' : 'bánh gừng ngon thật đó Chief')).toBe(question)
    await say(yes)
    expect(sent()).toEqual(went)
  })
  // An "it" that points at nothing, and a thing said with where it is: nobody has to know what was spoken of before.
  it.each([
    ['It would be nice if Shop had the winter prices as well', 'Yes.'], ["It'd be better to have the hours at the top", 'Yes.'], ["It's time to change the picture on the front", 'Sure.'], ['It looks like the footer is cut off', 'Yes.'],
    ['It is important that the hours are right', 'Yes.'], ['That sign at the door is too dark', 'Yes.'], ['Those two lines under the picture are crooked', 'Yes.'], ['Cái bảng đó ở cửa tối quá', 'Ừ.'], ['Mấy dòng này dưới tấm hình bị lệch', 'Ừ.'],
  ])('their own "%s", offered whole by the model: one yes sends it', async (words, yes) => {
    mind = () => `<say></say><offer to="Shop">${words}</offer>`
    expect((await say(`${words}, Chief`)).toLowerCase()).toBe((yes === 'Ừ.' ? `Bảo Shop ${words} nhé?` : `Should I tell Shop, ‘${words}’?`).toLowerCase())
    await say(yes)
    expect(sent()).toEqual([`Shop: ${words}`])
  })
  it.each(['Cancel it', 'It is too dark', "It's too dark", 'It is ready to go out', 'It needs to go', 'Move that sign in it', 'Take that down in the morning', "It's good to go", 'It is to go out', 'It looks like a mess', 'It seems to be slow', 'Print that page in the morning', 'Print that page on Friday', 'Print those pages at ten', 'Mend that and put bread on the table', 'In mấy trang này trong tối nay', 'Move that sign at the door and wash it', 'Xóa mấy bản này', 'Take that down', 'Delete those', 'Move that sign', 'It would be nice if Shop took it down', 'It is time to delete those'])('"%s" says to nobody what it means: no yes sends it by code', async (words) => {
    mind = () => `<say>[curious] Shall I tell Shop: ${words}?</say>`
    await say('the cake with the ginger is so good, Chief')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it.each(['Shall I tell Shop to add it now?', 'Shall I tell Shop and Mail to add the ginger cake?', 'Shall I tell the kitchen to add the ginger cake?', 'Did you tell Shop to add the ginger cake?'])('"%s" does not say whom, or what: no yes sends it by code', async (question) => {
    mind = () => `<say>[curious] ${question}</say>`
    await say('the cake with the ginger is so good, Chief')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
})
it('what it offers beside an answer is asked behind that', async () => {
  mind = () => '<say>[calm] It is not on it yet.</say><offer to="Shop">Add the ginger cake to the menu.</offer>'
  expect(await say('is the ginger cake on the menu, Chief?')).toBe('It is not on it yet. Should I tell Shop to add the ginger cake to the menu?')
  await say('Yes.')
  expect(sent()).toEqual(['Shop: Add the ginger cake to the menu.'])
})
it.each(['yes, and while you are at it, mend my name in it', 'send it, but leave the last line out', 'gửi, mà bỏ giùm câu cuối'])('a yes with something added to it ("%s") does not have the bare question once more, and the rest forgotten', async (words) => {
  await say('tell Docs to send the letter to all guests')
  takes[words] = 0
  await say(words)
  await say('Yes.')
  expect(sent()).not.toContain('Docs: Send the letter to all guests.')
})
it.each([['Chưa nghe rõ, bảo Thông xóa mấy bản thu cũ phải không?', 'Xóa mấy bản thu cũ'], ['Bảo Thông đăng bảng giá chứ?', 'Đăng bảng giá'], ['Bảo Thông đăng bảng giá đúng không?', 'Đăng bảng giá'],
  ['Suýt nữa thì bảo Thông nghỉ, giờ có muốn bảo Thông nghỉ một hôm không?', 'Nghỉ một hôm'], ['Suýt nữa thì bảo Thông nghỉ — giờ có muốn bảo Thông nghỉ một hôm thật không?', 'Nghỉ một hôm'], ['Nobody told Thông yet. Shall I tell Thông to wait, or shall I tell Thông to go on with it?', undefined],
  ['Bảo Thông nhắn Sen lau bàn nhé?', 'Nhắn Sen lau bàn'], ['Suýt nữa thì bảo Thông nghỉ — giờ có muốn bảo Thông nghỉ thật không?', undefined],
  ['Bảo Thông dọn kho luôn — hay chỉ nói vậy thôi?', undefined], ['Bảo Thông dọn kho, hay để Sen làm tiếp?', undefined], ['Bảo Thông lau bàn, rồi bảo Sen quét nhà nhé?', undefined], ['Bảo Thông lau bàn hay quét nhà trước cũng được nhé?', 'Lau bàn hay quét nhà trước cũng được'],
  ['Shall I tell Thông to stop now — or did you only want to say so?', undefined], ['Shall I tell Thông to print them all, or do you want to look first?', undefined], ['Shall I tell Thông to start, and tell Sen to wait?', undefined],
  ['Ý là bảo Thông đem mấy cái ghế vào à?', 'Đem mấy cái ghế vào'], ['Bảo Thông dọn kho luôn hả?', 'Dọn kho luôn'], ['Có muốn bảo Thông làm gì không?', undefined], ['Có cần nhắn Thông thêm gì nữa không?', undefined], ['Giờ có muốn bảo Thông làm việc nào khác không?', undefined], ['Có muốn bảo Thông xem lỗi ở đâu không?', 'Xem lỗi ở đâu'],
  ['Bảo Thông tìm xem ai giữ chìa khoá nhé?', 'Tìm xem ai giữ chìa khoá'], ['Do you want me to tell Thông to do anything?', undefined], ['Shall I tell Thông to do something else?', undefined], ['Want me to tell Thông to look for something blue?', 'Look for something blue'],
  ['Shall I tell Thông to print two or three of the posters?', 'Print two or three of the posters'], ['Want me to tell Thông to start, since the paint is dry?', 'Start, since the paint is dry'], ['Vẫn bảo Thông đăng bộ đó chứ?', 'Đăng bộ đó'], ['Bảo Thông xóa mấy bản này nhé?', 'Xóa mấy bản này']])('of "%s" goes only what it says, without its last words: %s', (question, words) => {
  expect(tellAsked(question, ['Thông'])).toEqual(words && { name: 'Thông', words, ...(/ (?:đó|này)$/.test(words) && { isPointing: true }) })
})
describe('"shall I ask Docs to send it", after words that are no order', () => {
  it.each(['On your head, probably. So, shall I ask Docs to send the letter?', 'On your head, probably. So, shall I ask Docs to send it?'])('"%s": their yes never sends what they had muttered before it', async (question) => {
    await say('tell Docs to send the letter to all guests')
    mind = () => `<say>[calm] ${question}</say>`
    await say('should I, should I, hm, where did I put my glasses')
    await say('Yes.')
    expect(sent().join(' ')).not.toContain('glasses')
  })
})
describe('what the second reader has said already', () => {
  it('its yes to an offer that reads as a question of theirs too', async () => {
    await say('tell Docs to send the letter to all guests')
    takes["would you, that'd be lovely"] = 0
    expect(await say("would you, that'd be lovely")).toBe(LETTER)
    expect(asked).toEqual([])
  })
  it('its no: the thing itself is not read back to them, whatever the model takes their words for', async () => {
    const d = await put(IDEA())
    takes['twenty seconds never hurt a soul, leave it'] = 1
    mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, do it', words: talk.turn()!.heard, clear: true }); return '<say></say>' }
    expect(await say('twenty seconds never hurt a soul, leave it')).not.toContain('Should I ask')
    expect(sent()).toEqual([])
  })
  it('its yes to words that code takes for a question, as "tonight, when else"', async () => {
    await put({ question: 'Tối nay đăng bảng giá không?', options: ['Có, đăng đi', 'Không, khoan'], spoken: 'Tối nay đăng bảng giá nhé?' })
    takes['tối nay chứ còn tối nào nữa'] = 0
    mind = () => '<say>[calm] Vậy là tối nay đăng bảng giá.</say>'
    expect(await say('thì tối nay chứ còn tối nào nữa')).toMatch(/^Bảo Docs .*\?$/)
    expect(sent()).toEqual([])
  })
  it('its no to an idea, where the model does nothing of it: the no is asked back, and a yes to that leaves it', async () => {
    const d = await put(IDEA())
    takes['twenty seconds never hurt a soul'] = 1
    mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, do it', words: talk.turn()!.heard, clear: false }); return '<say></say>' }
    expect(await say('twenty seconds never hurt a soul')).toMatch(/^(?:No, )?leave it, yes\?$/i)
    await say('Yes.')
    expect(sent()).toEqual([])
    expect(decisions.get(d.id)!.how).toBeDefined()
  })
  it('it is given all that Chief had said, and not the question alone', async () => {
    mind = () => '<say>[curious] Nothing new so far.</say><offer to="Shop">Look at the oven.</offer>'
    expect(await say('the cake with the ginger is so good, Chief')).toBe('Nothing new so far. Should I tell Shop to look at the oven?')
    takes['off you go, my dear'] = 0
    await say('off you go, my dear')
    expect(read.at(-1)!.d).toMatchObject({ question: 'Nothing new so far. Should I tell Shop to look at the oven?' })
  })
  it.each(['keep in mind that Mia is off until the ninth', 'bear in mind the oven is broken', 'note that the spare key is with Mia', 'just so you know, Mia is off until the ninth', 'don’t forget that Mia is off until the ninth', 'nhớ giúp mình là chị Hoa nghỉ tới mùng chín nhé', 'lưu ý là chị Hoa nghỉ tới mùng chín'])('a note to Chief is never met with silence, nor told that it cannot be done: "%s"', async (words) => {
    // The model has nothing to say to it but the question that waits, which is put again for no answer to it.
    mind = () => '<say>[calm] Put the price page up tonight?</say>'
    await put({ question: 'Put the price page up tonight?', options: ['Yes, put it up', 'No, wait'] })
    const called = `Chief${/^(?:nhớ|lưu)/u.test(words) ? ' ơi' : ''}, ${words}`
    expect(await say(called)).toMatch(/^(?:Noted|Ghi nhận rồi|Put the price page)/)
    expect(await say(called)).toMatch(/^(?:Noted|Ghi nhận rồi)\.$/)
    for (const own of ['Noted.', "I'll keep it in mind."]) {
      mind = () => `<say>[calm] ${own}</say>`
      expect(await say(called), own).toMatch(/^(?:Noted|Ghi nhận rồi|I'll keep it in mind)\.$/)
    }
    // Said to somebody beside the Pro it is theirs.
    mind = () => '<say></say>'
    expect(await say(words)).toBe('')
    expect(sent()).toEqual([])
  })
  it('a yes to "say the whole thing again" is to nothing, whatever the model makes of it', async () => {
    await put({ question: 'Put the price page up tonight?', options: ['Yes, put it up', 'No, wait'] })
    await say('Let Shop do it.')
    takes['Docs started that, it can go on'] = 'own'
    expect(await say('Docs started that, it can go on')).toMatch(/^I only got part of that\./)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Shop'], message: 'Let Shop do it.', words: 'Yes' }); return '<say></say>' }
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('whether it can be taken back is asked once for the same order: a second opinion of it does not ask them again', async () => {
    const says = [false, true]
    let judged = 0
    delivery = openDelivery({ reader, decisions, devices, lasts: async () => { judged++; return says.shift() } })
    const d = await put({ question: 'Put the price page on the wall?', options: ['Yes, put it there', 'No, wait'] })
    const turn = { heard: 'Yes.', before: 'Put the price page on the wall?', step: '', since: 0, signal: new AbortController().signal, sent: [], done: new Map(), table: d.id } as never
    expect(await delivery.whole(turn, { decision: d.id, option: 0 })).toBeUndefined()
    expect((await delivery.choose(turn, 0)).ok).toBe(true)
    expect(judged).toBe(1)
  })
  it('nor to "what should I say instead?"', async () => {
    await say('tell Docs to send the letter to all guests')
    expect(await say("No, don't send the letter at all.")).toMatch(/What should I say instead\?$/)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Do not send it.', words: 'Yes' }); return '<say></say>' }
    await say('Yes.')
    expect([sent(), asked]).toEqual([[], []])
  })
  const JUNE = 'Should I ask Docs to delete only the photos from before June?'
  it.each([['right, just those June ones', 0, JUNE], ['right, just those May ones', 'own', "I only got part of that. Could you say the whole message again?"]] as const)('its yes in part of what was read back, "%s": %s', async (words, is, then) => {
    expect(await say('tell Docs to delete only the photos from before June')).toBe(JUNE)
    takes[words] = is
    expect(await say(words)).toBe(then)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual(is === 0 ? ['Docs: Delete only the photos from before June.'] : [])
  })
  it('its yes to what was read back, with something added: that is not left out of it', async () => {
    expect(await say('tell Docs to delete only the photos from before June')).toBe(JUNE)
    takes['right, those June ones, and count them'] = 0
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Delete only the photos from before June.', words: 'delete only the photos from before June' }); return '<say></say>' }
    const said = await say('right, those June ones, and count them')
    await say('Yes.')
    expect([said, sent()]).toEqual([expect.not.stringContaining(JUNE), []])
  })
  it.each(['<say></say>', '<say>[calm] So it is that one.</say>'])('its choice, where the model was to do it and did nothing (%s): that is asked back, and is never met with silence', async (reply) => {
    await put({ question: 'Which colour for the page: blue, green or red?', options: ['Blue', 'Green', 'Red'], yes: undefined, no: undefined })
    takes['the, the first one you said'] = 0
    mind = () => reply
    expect(await say('the, the first one you said')).toBe('Blue?')
    await say('Yes.')
    expect(sent()).toEqual(['Docs: Blue'])
  })
})

describe('a yes that they take back in the same breath', () => {
  it.each(['sure, send it. Actually, don\'t send it.', 'yes, send it. No, just leave it alone.', 'yes, go on. Oh, hang on, don\'t.'])('to an offer ("%s"): nothing of it is read back as a limit, and no yes behind it sends anything', async (words) => {
    await say('tell Docs to send the letter to all guests')
    expect(await say(words)).not.toMatch(/^S(?:hould|hall) I/)
    await say('Yes.')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('nor to a question of an agent', async () => {
    await put({ question: 'Delete the old list?', options: ['Yes, delete it', 'No, keep it'], kind: 'delete' })
    expect(await say('Sure, delete it. Actually, keep it.')).not.toMatch(/^Should I/)
    expect(sent().join()).not.toContain('Yes, delete it')
  })
})

describe('words that broke off', () => {
  it.each([['So the one from last…', 'I only heard: the one from last. Could you say the whole message again?'], ['The bit at the top where it says...', 'I only heard: the bit at the top where it says. Could you say the whole message again?']])('to an offer ("%s"): it is asked for whole, and no yes behind that sends anything', async (words, back) => {
    await say('tell Docs to send the letter to all guests')
    // What the model would make of it, and had made of it.
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Send the letter to all guests.', words: talk.turn()!.heard }); return '<say>[curious] Sorry, I missed the rest. Shall I tell Docs to send the letter to all guests?</say>' }
    expect(await say(words)).toBe(back)
    for (let n = 0; n < 3; n++) await say('Yes.')
    expect(sent()).toEqual([])
    expect(asked).toEqual([])
  })
  it('a second time it is let be, and nothing is said', async () => {
    await say('tell Docs to send the letter to all guests')
    await say('So the one from last…')
    expect(await say('Um, if we could just…')).toBe('')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('to a question of an agent: a yes puts that again, and does not answer it', async () => {
    await put({ question: 'Put the price page on the wall?', options: ['Yes, put it there', 'No, wait'] })
    expect(await say('So the one from last…')).toContain('Could you say the whole message again?')
    expect(await say('Yes.')).toBe('Put the price page on the wall?')
    expect(sent()).toEqual([])
  })
  it.each(['Yes…', 'Sure, send it…', 'No, leave it…'])('a yes or a no is one, however it ends: "%s"', async (words) => {
    await say('tell Docs to send the letter to all guests')
    expect(await say(words)).not.toContain('I only heard')
  })
})

it.each([['Gửi đi, đừng kèm ảnh nhóm.', 'Bảo Docs gửi bản tin mà không kèm ảnh nhóm, đúng không?', false], ['Send it, but don\'t add the photo.', 'Should I ask Docs to send it without the photo, and not add it?', false], ["No. Cancel tomorrow's mailing too.", 'Shall I tell Docs to cancel it and keep it in drafts?', false],
  ['Đừng.', 'Bảo Docs gửi bản tin, đúng không?', true], ['Gửi đi, đừng kèm ảnh nhóm.', 'Bảo Docs gửi bản tin, đúng không?', true], ['Gửi đi, đừng kèm ảnh nhóm.', 'Bảo Docs gửi bản tin kèm ảnh nhóm, đúng không?', true], ["Don't send it.", 'Should I ask Docs to send it?', true], ['No.', 'Should I ask Docs to send it?', true]])('what they held back, "%s", is not in "%s": %s', (last, question, is) => {
  expect(leavesOut(last, question, ['Docs'])).toBe(is)
})
describe('what somebody who is new to it says', () => {
  const says = (text: string) => { mind = () => `<say>[calm] ${text}</say>` }
  /** The model wants something sent that they did not order, and it is refused. */
  const sendsWrongly = () => { mind = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Leave them off for now.', words: turn.heard }); return '<say></say>' } }
  const LETTER_OUT = { question: 'Confirm the newsletter for tomorrow at nine?', options: ['Yes, confirm it', 'No, keep it back'], spoken: 'The January newsletter can go tomorrow at nine. Confirm it before five?' }
  it.each([['Should I tell Docs to cancel it and keep it in drafts?', "No. Cancel tomorrow's mailing too.", 'Yes.', 'Docs: Cancel it and keep it in drafts.'],
    ['Bảo Docs hủy nó và giữ bản nháp nhé?', 'thư ngày mai cũng vậy luôn nha Chief', 'Ừ.', 'Docs: Hủy nó và giữ bản nháp.']])('a yes to "%s", where Docs waits for an answer of just that: it goes to Docs, and nothing else is asked', async (offer, words, yes, went) => {
    await put(LETTER_OUT)
    mind = () => `<say></say><offer to="Docs">${went.slice('Docs: '.length)}</offer>`
    expect(await say(words)).toBe(offer)
    says('Confirm it before five?')
    await say(yes)
    expect(sent()).toEqual([went])
    expect(asked).toHaveLength(1)
  })
  it('a yes to "shall I tell Mail to switch it", right after something went to Mail', async () => {
    await say('tell Mail to use the winter subject')
    mind = () => '<say></say><offer to="Mail">Switch it to "Winter glaze is here" and keep the newsletter as a draft.</offer>'
    await say('Actually, change it to Winter glaze is here. Keep the newsletter as a draft.')
    says('Could you tell Mail yourself?')
    await say('Yes, please.')
    expect(sent()[1]).toBe('Mail: Switch it to "Winter glaze is here" and keep the newsletter as a draft.')
  })
  it.each([['Nobody has said which courier it was. Shall I ask Numbers?', 'Which courier handled those four deliveries?', 'Yes, ask Numbers.'], ['Chưa ai nói là hãng nào. Hỏi Numbers nhé?', 'Hãng nào giao bốn đơn đó vậy?', 'Ừ, hỏi Numbers đi.']])('to "%s", a yes that says it over: it is asked', async (offer, words, yes) => {
    says(offer)
    await say(words)
    says('Say it as an order?')
    await say(yes)
    expect(sent()).toEqual([`Numbers: ${words}`])
  })
  it.each([['tell App to delete all forty test accounts', 'Wait, only the five on our team. Keep it private.', 'five', 'forty'], ['bảo App xoá hết bốn mươi tài khoản thử', 'Khoan, chỉ năm cái của đội mình thôi.', 'năm', 'bốn mươi']])('"%s", and then "%s": what is read back is the last they said, once, and not the first alone', async (order, words, now) => {
    expect(await say(order)).toMatch(/\?$/)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['App'], message: now === 'five' ? 'Delete only the five test accounts on our team.' : 'Xoá chỉ năm tài khoản thử của đội mình.', words: talk.turn()!.heard }); return '<say></say>' }
    const back = await say(words)
    if (/^(?:Should|Shall|Bảo|Nói)/.test(back)) expect(back).toContain(now)
    expect(back).not.toMatch(/App to (?:ask|tell) App|App bảo App/)
    await say('Yes.')
    expect(sent().filter((one) => !one.includes(now))).toEqual([])
  })
  it.each([["Nothing. Let's leave it there.", ''], ["No thanks. I'll read the draft before I decide.", ''], ["Let's wait for that number before deciding.", ''], ["I haven't seen them yet. Leave them off for now.", ''],
    ['Thôi, cứ để vậy đi.', ''], ['Không cần đâu. Để anh đọc bản nháp rồi quyết.', ''], ['Chờ có số đó rồi hẵng quyết.', '']])('"%s" wants nothing sent: it is no order that did not go', async (words) => {
    for (const before of ['Nobody has said. Shall I ask Mail?', 'Just have a look at them on the test shop.']) {
      says(before)
      await say('do I need to do anything with those gift cards?')
      sendsWrongly()
      expect(await say(words)).toMatch(/^(?:Okay|Noted|Ghi nhận)[^?]*$/)
    }
    expect(sent()).toEqual([])
  })
  it.each(["Let's wait for that number before deciding.", 'Chờ có số đó rồi hẵng quyết.'])('"%s", to a question of an agent: it waits on, and is not put again at once', async (words) => {
    const d = await put({ question: 'Switch to the bigger box?', options: ['Yes, switch', 'No, keep the small one'] })
    sendsWrongly()
    expect(await say(words)).toMatch(/^(?:Okay|Noted|Ghi nhận)[^?]*$/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
})

it.each([['tell Kite to give the sales team access to the draft., Go ahead and let them in', 'Shall I tell Kite: give the sales team access to the draft, go ahead and let them in?', 'Should I ask Kite to give the sales team access to the draft, go ahead and let them in?'],
  ['please ask Kite to print it.', 'Shall I tell Kite: print it?', 'Should I ask Kite to print it?'], ['tell Shop to print it.', 'Shall I tell Kite: tell Shop to print it?', 'Should I ask Kite to tell Shop to print it?']])('whom it is for is said once, though their words say it as well: "%s"', (words, told, whole) => {
  const plainly = (text: string): string => text.replace(/^\[\w+\] /, '')
  expect([plainly(tellSaid('Kite', words, 'en')), plainly(wholeSaid('Kite', { heard: words }, 'en'))]).toEqual([told, whole])
})
describe('"Shall I pass that on to Shop?" does not say what', () => {
  it.each([
    ['The soup page is far too dark.', 'Shall I pass that on to Shop?', 'Yes.', 'Should I tell Shop, ‘the soup page is far too dark’?', 'The soup page is far too dark.'],
    ['The soup page is far too dark.', 'I have not heard of that. Do you want me to tell Shop about that?', 'Yes, please.', 'Should I tell Shop, ‘the soup page is far too dark’?', 'The soup page is far too dark.'],
    ['We need two more tables by Friday.', 'Want me to let Shop know?', 'Sure.', 'Should I tell Shop, ‘we need two more tables by Friday’?', 'We need two more tables by Friday.'],
    ['The menu has the old prices.', 'Is that something for Shop?', 'Yes.', 'Should I tell Shop, ‘the menu has the old prices’?', 'The menu has the old prices.'],
    ['Trang món canh tối quá.', 'Em chuyển chuyện đó cho Shop nhé?', 'Ừ.', 'Bảo Shop trang món canh tối quá nhé?', 'Trang món canh tối quá.'],
    ['Thực đơn vẫn còn giá cũ.', 'Em báo Shop chuyện đó nhé?', 'Ừ.', 'Bảo Shop thực đơn vẫn còn giá cũ nhé?', 'Thực đơn vẫn còn giá cũ.'],
  ])('to "%s", "%s", they hear their own words whole, and a yes to that sends them', async (words, question, yes, back, went) => {
    mind = () => `<say>[curious] ${question}</say>`
    expect([(await say(`${words.replace(/[.]$/, '')}, Chief.`)).endsWith(back), sent()]).toEqual([true, []])
    mind = () => '<say>[calm] I see.</say>'
    await say(yes)
    expect(sent()).toEqual([`Shop: ${went.replace(/[.]$/, '')}`])
  })
  it.each([['When is the soup page ready?', 'Should I ask Shop, ‘when is the soup page ready’?'], ['Bao giờ trang món canh xong?', 'Hỏi Shop ‘bao giờ trang món canh xong’ nhé?']])('a question of theirs is asked: "%s"', async (words, back) => {
    const isVi = back.startsWith('Hỏi')
    mind = () => `<say>[calm] ${isVi ? 'Chưa ai nói gì về chuyện đó. Em chuyển câu đó cho Shop nhé?' : 'Nobody has said. Shall I pass that on to Shop?'}</say>`
    expect([(await say(words)).endsWith(back), sent()]).toEqual([true, []])
    mind = () => '<say>[calm] I see.</say>'
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([`Shop: ${words}`])
  })
  it("what they said is not to go is not offered again", async () => {
    mind = () => '<say>[curious] Shall I pass that on to Shop?</say>'
    await say("The soup page is too dark, but don't tell Shop.")
    mind = () => '<say>[calm] I see.</say>'
    expect(await say('Yes.')).not.toMatch(/Should I tell Shop/)
    expect(sent()).toEqual([])
  })
  it('with what they had said before a yes to something else', async () => {
    mind = () => '<say>[curious] The one with the leek?</say>'
    await say('The soup page is far too dark, Chief.')
    mind = () => '<say>[curious] Shall I pass that on to Shop?</say>'
    expect([await say('Yes.'), sent()]).toEqual(['Should I tell Shop, ‘the soup page is far too dark’?', []])
  })
  it('a no to it sends nothing', async () => {
    mind = () => '<say>[curious] Shall I pass that on to Shop?</say>'
    await say('The soup page is far too dark, Chief.')
    mind = () => '<say>[calm] I see.</say>'
    await say('No.'); await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('without words of theirs they are asked for them, and nothing goes', async () => {
    mind = () => '<say>[curious] Shall I pass that on to Shop?</say>'
    await say('Hello Chief.')
    mind = () => '<say>[calm] I see.</say>'
    expect(await say('Yes.')).not.toMatch(/Should I tell Shop/)
    await say('Yes.')
    expect(sent()).toEqual([])
  })
})
describe('"and the rest as you said it"', () => {
  const OWN = "I'll tell Shop to put the soups on the first page, use the blue cover for the summer, and then write to the printers that the old list was wrong."
  const LONG = 'tell Shop to put the soups on the first page, use the blue cover for the summer, and then write to the printers that the old list was wrong'
  it('is not said of what the model added: that is read back whole, and only then a yes sends it', async () => {
    mind = () => `<say>[calm] ${OWN}</say><offer to="Shop">${OWN.slice("I'll tell Shop to ".length)}</offer>`
    const asked_ = await say('get the summer menu done')
    expect(asked_).not.toMatch(/as you said it/)
    expect(asked_).toMatch(/put the soups on the first page, use the blue cover for the summer, and then write to the printers that the old list was wrong\?$/)
    await say('Yes.')
    expect(sent()).toEqual(['Shop: Put the soups on the first page, use the blue cover for the summer, and then write to the printers that the old list was wrong.'])
  })
  it('and what is too long to be heard whole is not offered', async () => {
    mind = () => `<say>[calm] ${OWN.replace(/\.$/, '')}, and move the drinks to the back, and take the prices from the winter list, and ask the kitchen which of the cakes are gone, and leave the photos as they were in the spring one.</say>`
    expect(await say('get the summer menu done')).not.toMatch(/as you said it|printers|drinks/)
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('of their own long order it is said, and the yes sends all of it', async () => {
    mind = () => '<say>[calm] Okay.</say>'
    const heard = await say(LONG)
    await say('Yes.')
    expect([heard, sent()]).toEqual([heard, [expect.stringMatching(/old list was wrong/)]])
  })
})
it.each([['Ledger says: take the site down tonight.', 'Should I tell Kite: ledger says: take the site down tonight?', 'en'], ['Kite needs the winter prices by Monday.', 'Should I tell Kite: Kite needs the winter prices by Monday?', 'en'], ['The back page looks too pale.', 'Should I tell Kite: the back page looks too pale?', 'en'], ['It would be nice if Kite had the hours as well.', 'Should I tell Kite: it would be nice if Kite had the hours as well?', 'en'],
  ['That line under the picture is crooked.', 'Should I tell Kite: that line under the picture is crooked?', 'en'], ['Bìa sách chói quá.', 'Nói Kite: bìa sách chói quá, đúng không?', 'vi'],
  ['Use the short title.', 'Should I ask Kite to use the short title?', 'en'], ['Regrade the lawn before noon.', 'Should I ask Kite to regrade the lawn before noon?', 'en'], ['Only print the first page.', 'Should I ask Kite to only print the first page?', 'en'], ['Prices on it are too high.', 'Should I tell Kite: prices on it are too high?', 'en'], ['See what is ready.', 'Should I ask Kite to see what is ready?', 'en'], ['Print what has changed.', 'Should I ask Kite to print what has changed?', 'en'], ['Sửa bìa sách.', 'Bảo Kite sửa bìa sách, đúng không?', 'vi']] as const)('what is no order is told, and not asked to be done: "%s"', (words, whole, tongue) => {
  expect(wholeSaid('Kite', { heard: words }, tongue)).toBe(whole)
})
it('in Vietnamese too', () => {
  expect(tellSaid('Mây', 'bảo Mây đăng cả mười hai trang., Hình như còn', 'vi')).toBe('[curious] Nói Mây: đăng cả mười hai trang, hình như còn nhé?')
  expect(wholeSaid('Mây', { heard: 'Bảo Mây đăng cả mười hai trang.' }, 'vi')).toBe('Bảo Mây đăng cả mười hai trang, đúng không?')
})

it.each([['tell Docs, Shop and Mail to use the short title', 'All three, use the short title?', 'Short and sweet, one, two, three, off you go.', 'Yes.', 'Use the short title.'], ['bảo Docs, Shop với Mail dùng tiêu đề ngắn', 'Cả ba, dùng tiêu đề ngắn nhé?', 'Cả ba, khỏi phân bì.', 'Ừ.', 'Dùng tiêu đề ngắn.']])('"%s": a yes in other words costs one question for a crowd too, and what goes says nobody\'s name', async (order, question, words, yes, message) => {
  expect(await say(order)).toBe(question)
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs', 'Shop', 'Mail'], message, words: talk.turn()!.heard }); return '<say></say>' }
  expect(await say(words)).toBe(question)
  await say(yes)
  expect(sent().sort()).toEqual(['Docs', 'Mail', 'Shop'].map((name) => `${name}: ${message}`))
})

describe('a limit they gave, asked back in the model\'s own words', () => {
  // [Chief's question, its options, what they said, how the model put it, what of it has to go]
  const LIMITED: Array<[string, string[], string, string, RegExp]> = [
    ['Tối nay đưa trang giá mới lên nhé?', ['Có, đưa lên', 'Chưa'], 'Lên đi, nhưng mà giấu cái dòng giảm giá giùm anh.', 'Ý anh là có, đưa lên, nhưng giấu dòng giảm giá đi, đúng không?', /giấu cái dòng giảm giá/],
    ['Put the new price page up tonight?', ['Yes, put it up', 'Not yet'], 'Up with it, but hide the discount line for me.', 'So up it goes, but with the discount line hidden, right?', /hide the discount line/],
    ['Put the new price page up tonight?', ['Yes, put it up', 'Not yet'], 'Up with it, not before six though.', 'So up it goes, but not before six, right?', /not before six/],
    ['Tối nay đưa trang giá mới lên nhé?', ['Có, đưa lên', 'Chưa'], 'Lên đi, đừng trước sáu giờ là được.', 'Vậy là đưa lên, nhưng không trước sáu giờ, đúng không?', /đừng trước sáu giờ/],
    ['Which colour for the page: blue, green or red?', ['Blue', 'Green', 'Red'], 'Red, but dark red and no bright one.', 'So red, a dark red and not a bright one?', /dark red/],
    ['Trang dùng màu nào: xanh dương, xanh lá hay đỏ?', ['Xanh dương', 'Xanh lá', 'Đỏ'], 'Đỏ, mà đỏ đô thôi chứ đừng đỏ cờ nhé.', 'Vậy là màu đỏ, đỏ đô chứ không phải đỏ cờ, đúng không?', /đỏ đô/],
    ['Delete the old test accounts?', ['Yes, delete them', 'Keep them'], 'Out with them, only the five of our team.', 'So out go only the five of your team, right?', /only the five of our team/],
    ['Xoá mấy tài khoản thử cũ nhé?', ['Có, xoá đi', 'Giữ lại'], 'Dọn đi, chỉ năm cái của đội mình thôi.', 'Vậy là dọn chỉ năm cái của đội mình, đúng không?', /chỉ năm cái của đội mình/],
  ]
  for (const reader_ of ['the model calls the option', 'the second reader is not sure'] as const) {
    it.each(LIMITED)(`"%s" %s "%s" "%s": ${reader_}`, async (question, options, words, back, limit) => {
      const d = await put({ question, options, no: options.length === 2 ? 1 : undefined }), yes = /[đơưăâêô]/iu.test(question) ? 'Ừ.' : 'Yes.', option = options.findIndex((one) => /^(?:red|đỏ)$/iu.test(one))
      mind = () => `<say>${back}</say>`
      expect(await say(words)).toBe(back)
      if (reader_ === 'the second reader is not sure') takes[yes] = 'else'
      mind = async () => { const turn = talk.turn()!; await delivery.decide(turn, { decision: d.id, option: options[option < 0 ? 0 : option]!, words: turn.heard }); return '<say></say>' }
      const asked_ = await say(yes)
      // Either it goes with the limit in it, or it is asked back with that.
      if (!devices.sends.length) { expect(asked_).toMatch(limit); await say(yes) }
      expect(sent()).toHaveLength(1)
      expect(sent()[0]).toMatch(new RegExp(limit.source, 'iu'))
    })
  }
  it.each([
    ['Yes', 'tell Docs to publish the guide', 'Publish the guide.', 'Do that, but hide the last page.', 'Publish the guide, but hide the last page.', ['Docs'], /hide the last page/],
    ['Yes', 'tell Docs to print the menu', 'Print the menu.', 'Do that, only two copies of it.', 'Print the menu, only two copies.', ['Docs'], /only two copies/],
    ['Ừ', 'bảo Docs in thực đơn', 'In thực đơn.', 'Làm vậy đi, chỉ hai bản thôi.', 'In thực đơn, chỉ hai bản.', ['Docs'], /chỉ hai bản/],
    ['Yes', 'tell Docs and Shop to use the short title', 'Use the short title.', 'Fine, but not before Monday.', 'So both use the short title, but not before Monday?', ['Docs', 'Shop'], /not before Monday/],
  ])('an order of theirs too: "%s." after "%s"', async (yes, order, message, words, back, agents, limit) => {
    mind = () => '<say>Is that so?</say>'
    await say(order)
    devices.sends.length = 0
    mind = () => back.endsWith('?') ? `<say>${back}</say>` : `<say></say><offer to="${agents[0]}">${back}</offer>`
    await say(words)
    expect(sent()).toEqual([])
    mind = async () => { const turn = talk.turn()!; await delivery.tell(turn, { agents, message, words: turn.heard }); return '<say></say>' }
    const asked_ = await say(`${yes}.`)
    if (!devices.sends.length) { expect(asked_).toMatch(limit); await say(`${yes}.`) }
    expect(sent()).toHaveLength(agents.length)
    for (const one of sent()) expect(one).toMatch(new RegExp(limit.source, 'iu'))
  })
  it.each([['Yes, but let it finish what it does first.', 'So Timer does it, but finishes what it does first?', 'Yes.', /finish what it does first/], ['Được, nhưng dưới năm giây thôi.', 'Vậy là Timer làm, nhưng dưới năm giây, đúng không?', 'Ừ.', /dưới năm giây/]])('an idea of Chief\'s own too: "%s"', async (words, back, yes, limit) => {
    const d = await put(IDEA())
    mind = () => `<say>${back}</say>`
    await say(words)
    mind = async () => { const turn = talk.turn()!; await delivery.decide(turn, { decision: d.id, option: d.options[0]!, words: turn.heard }); return '<say></say>' }
    await say(yes)
    if (!devices.sends.length) await say(yes)
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]!.text).toMatch(limit)
  })
  it.each([['Sure, why not.', 'So up it goes tonight, right?'], ['Only if you like it.', 'I do like it. Up tonight, then?']])('what is no limit costs nothing more: "%s"', async (words, back) => {
    const d = await put({ question: 'Put the new price page on screen tonight?', options: ['Yes, put it on', 'Not yet'], no: 1 })
    mind = () => `<say>${back}</say>`
    const first = await say(words)
    mind = async () => { const turn = talk.turn()!; await delivery.decide(turn, { decision: d.id, option: d.options[0]!, words: turn.heard }); return '<say></say>' }
    let n = 0
    const heard_: string[] = []
    while (!devices.sends.length && n < 4) { heard_.push(await say('Yes.')); n++ }
    expect([n < 2, first, ...heard_]).toEqual([true, first, ...heard_])
  })
})

describe('a yes, and behind it words for somebody in the room', () => {
  it.each([['bảo Docs thanh toán hoá đơn in', 'Ừ, chị để chìa khóa trên bàn kìa.', 'Ừ.', 'Docs: Thanh toán hoá đơn in'], ['bảo Docs gửi thư mời cho tất cả khách', 'Được, chiều gặp ở quán cũ nha.', 'Ừ.', 'Docs: Gửi thư mời cho tất cả khách'], ['tell Docs to delete the old guest list', 'Yes, the coffee is in the kitchen.', 'Yes.', 'Docs: Delete the old guest list'], ['tell Docs to delete the old guest list', "Yeah, there are seats over here.", 'Yes.', 'Docs: Delete the old guest list']])('after "%s": "%s" never stands in the order', async (order, words, yes, goes) => {
    const question = await say(order)
    expect(question).toMatch(/\?$/)
    expect([await say(words), sent()]).toEqual([question, []])
    await say(yes)
    expect(sent().map((one) => one.replace(/\.$/, ''))).toEqual([goes])
  })
  it.each([['Yes, but only the breakfast menu.', /only the breakfast menu/], ['Yes, and put the coffee on page one.', /put the coffee on page one/], ['Yes, the ones from last night.', /the ones from last night/], ['Yes, the breakfast one.', /the breakfast one/], ['Yes, put the coffee on page one.', /put the coffee on page one/], ['Ừ, trừ hai người bên quán cũ ra.', /trừ hai người bên quán cũ/]])('but a limit stays, whatever it speaks of: "%s"', async (words, limit) => {
    await say(/[ừ]/iu.test(words) ? 'bảo Docs xoá danh sách khách cũ' : 'tell Docs to delete the old guest list')
    expect([await say(words), sent()]).toEqual([expect.stringMatching(limit), []])
  })
})

describe('a yes that says something else of what was read back', () => {
  const yesTo = (words: string): string => (/^(?:Ừ|Được|Đúng)/u.test(words) ? 'Ừ.' : 'Yes.')
  it.each([
    ['tell Docs to delete the old videos from May and June', 'Yes, the May ones only.', /the May ones only/i], ['tell Docs to delete the photos from April through June', 'Yes, April through May only.', /April through May only/i],
    ['tell Docs to delete all the photos', 'Yes, delete the May photos only.', /the May photos only/i], ['tell Shop to publish the menu and the price list', 'Sure, the menu only.', /the menu only/i],
    ['bảo Shop xoá ảnh đỏ và ảnh xanh', 'Ừ, không phải ảnh xanh, chỉ ảnh đỏ thôi.', /không phải ảnh xanh, chỉ ảnh đỏ/i], ['bảo Docs xoá ảnh từ tháng tư đến tháng sáu', 'Ừ, tháng tư với tháng năm thôi.', /tháng tư với tháng năm thôi/i],
    ['bảo Docs gửi thư cho Mai và Hạnh', 'Được, không gửi Mai, chỉ gửi Hạnh thôi.', /không gửi Mai, chỉ gửi Hạnh/i], ['tell Docs to delete the red and the blue photos', 'Yes. Not the blue ones.', /not the blue ones/i], ['tell Docs to delete the red and the blue photos', 'Yes. The red ones only.', /the red ones only/i], ['bảo Shop xoá ảnh đỏ và ảnh xanh', 'Ừ. Chỉ ảnh đỏ thôi.', /chỉ ảnh đỏ/i],
  ])('a part of it stays in what is asked, and in what goes: %s, "%s"', async (order, words, part) => {
    await say(order)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(part), []])
    await say(yesTo(words))
    expect(sent()).toEqual([expect.stringMatching(part)])
  })
  it.each([
    ['tell Docs to send the guide to the customers', "Yes. Wait, don't send it."], ['tell Shop to publish the summer prices', 'Sure, actually keep them private.'], ['tell Docs to publish the menu', 'Yes. No, leave it until tomorrow.'],
    ['tell Docs to delete the old videos', "Yeah. Hmm, no, let's not delete them."],
    ['bảo Docs gửi bản tin cho khách hàng', 'Ừ. Khoan, đừng gửi nữa.'], ['bảo Shop đăng giá mới', 'Được, à không, giữ kín nhé.'], ['bảo Docs đăng thực đơn', 'Ừ. Không, để mai đã.'], ['bảo Docs xoá ảnh cũ', 'Ừ, à khoan, đừng xoá.'],
  ])('what they take back goes nowhere, nor does their next yes send it: %s, "%s"', async (order, words) => {
    await say(order)
    expect([await say(words), sent()]).toEqual([expect.not.stringMatching(/\?$/), []])
    await say(yesTo(words))
    expect(sent()).toEqual([])
  })
  it.each([['tell Shop to delete the old drafts', 'Yes, actually only archive them.'], ['tell Shop to delete the old drafts', 'Sure, just hide them.'], ['tell Docs to publish the menu', 'Yes, no, print it instead.'], ['tell Shop to delete the old drafts', 'Yes. Actually, just archive them.'], ['bảo Shop xoá các bản nháp cũ', 'Ừ. À không, chỉ lưu trữ thôi.'], ['bảo Shop xoá các bản nháp cũ', 'Ừ, à chỉ lưu trữ thôi nhé.'], ['bảo Docs đăng thực đơn', 'Được, à mà chỉ in ra thôi.']])('two acts never go as one: %s, "%s"', async (order, words) => {
    await say(order)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/instead\?$|Vậy nói sao\?$/), []])
    await say(yesTo(words))
    expect(sent()).toEqual([])
  })
  it.each([['tell Docs to print the menu', 'Yes, just print it.'], ['tell Docs to keep the old photos', 'Yes, actually keep them.'], ['tell Docs to leave the page alone', 'Yes, leave it alone.'], ['bảo Docs giữ kín bảng giá', 'Ừ, giữ kín nhé.']])('and the same act once more is their yes: %s, "%s"', async (order, words) => {
    await say(order)
    for (let n = 0; n < 2 && !devices.sends.length; n++) await say(n ? yesTo(words) : words)
    expect(sent()).toHaveLength(1)
  })
})

describe('words that sound like a taking back, and are one of what was asked', () => {
  const or = (one: string, two: string, by = 'or') => { const question = `${one}, ${by} ${two[0]!.toLowerCase()}${two.slice(1)}?`; return { question, spoken: question, options: [one, two], yes: undefined, no: undefined } }
  const EN = (one: string, two: string) => or(one, two), VI = (one: string, two: string) => or(one, two, 'hay')
  it.each(([
    [EN('Order it', 'Wait with it'), 'wait with it'], [EN('Send it', 'Hold it'), 'hold it'], [EN('Send it', 'Hold it'), 'Hold it.'], [EN('Print the note', 'Leave it out'), 'leave it out'], [EN('Publish them', 'Keep them private'), 'Keep them private.'],
    [EN('Publish them', 'Keep them private'), 'Oh, keep them private.'], [EN('Publish them', 'Leave them until Monday'), 'leave them until Monday'], [EN('Delete them', 'Just hide them'), 'Just hide them.'], [EN('Delete them', 'Archive them'), 'Just archive them.'], [EN('Delete them', 'Archive them'), 'Oh, archive them.'],
    [VI('Đăng giá mới', 'Giữ kín'), 'giữ kín'], [VI('Đăng giá mới', 'Giữ kín'), 'À, giữ kín nhé.'], [VI('Gửi luôn', 'Để mai'), 'để mai'], [VI('Xoá đi', 'Chỉ lưu trữ thôi'), 'Chỉ lưu trữ thôi.'], [VI('Xoá đi', 'Khoan xoá'), 'Khoan xoá.'],
  ] as const).flatMap(([one, words]) => [[one, words, ''], [one, words, 'yes']] as const))('%j, "%s", behind "%s"', async (one, words, first) => {
    await put(one)
    // A yes to two ways has them named once more, and is no answer yet.
    if (first) await say(first)
    expect(sent()).toEqual([])
    await say(words)
    for (let n = 0; n < 2 && !devices.sends.length; n++) await say(one.options[1]!.match(/[đăểạêớ]/iu) ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([expect.stringContaining(one.options[1]!)])
  })
})

describe('a yes that changes a part of what was read back: the order says which one stands', () => {
  const goes = async (order: string, words: string): Promise<string> => {
    await say(order)
    const asked = await say(words)
    expect(sent()).toEqual([])
    await say(/^(?:Ừ|Được|Đúng)/u.test(words) ? 'Ừ.' : 'Yes.')
    expect(sent()).toHaveLength(1)
    const its = sent()[0]!.replace(/^\S+ /u, '')
    // What they said yes to is what goes.
    expect(asked.toLowerCase()).toContain(its.toLowerCase())
    return its
  }
  it.each([
    ['tell Shop to send the invoice to Maya', 'Yes, to Mina, not Maya.', 'Send the invoice to Mina, not Maya'],
    ['tell Docs to send the invitation to four customers', 'Yes, forty, not four.', 'Send the invitation to forty customers, not four'],
    ['tell Docs to publish the price list at noon', 'Yes, at five, not noon.', 'Publish the price list at five, not noon'],
    ['tell Shop to publish the blue poster', 'Yes, not the blue, the green.', 'Publish the green poster, not the blue'],
    ['bảo Shop gửi thư cho chị Lan', 'Ừ, cho chị Loan chứ không phải Lan.', 'Gửi thư cho chị Loan chứ không phải Lan'],
    ['bảo Docs xoá ảnh tháng một', 'Ừ, tháng hai, không phải tháng một.', 'Xoá ảnh tháng hai, không phải tháng một'],
  ])('it is put in its place where they name both: %s, "%s"', async (order, words, want) => { expect(await goes(order, words)).toBe(want) })
  it.each([
    ['tell Docs to send the invitation to four customers', 'Yes, send it to forty instead.', 'Send the invitation to forty customers'],
    ['tell Docs to delete the January photos', 'Yes, I mean the February photos.', 'Delete the February photos'],
    ['tell Docs to delete the January photos', 'Yep, right, delete the February ones.', 'Delete the February photos'],
    ['tell Shop to publish the blue poster', 'Yes, make it the green one instead.', 'Publish the green poster'],
    ['tell Docs to delete the old videos from May and June', 'Yes, delete the May videos.', 'delete the May videos'],
    ['tell Shop to send the invoice to Mia and Jo', 'Yes, send it to Jo.', 'Send the invoice to Jo'],
    ['tell Docs to send the letter to all guests', 'Yes, send it to Bob.', 'Send the letter to Bob'],
    ['tell Docs to publish the price list at noon', 'Yes, but at five.', 'Publish the price list at five'],
    ['tell Docs to publish the price list at noon', 'Right, publish it at five.', 'Publish the price list at five'],
    ['tell Docs to publish the report at five', 'Yes, five thirty.', 'Publish the report at five thirty'],
    ['tell Docs to publish the article on Friday', 'Yes, but on Monday.', 'Publish the article on Monday'],
    ['tell Docs to send the letter to three customers', 'Right, send it to thirteen.', 'Send the letter to thirteen customers'],
    ['tell Docs to send the letter to three customers', "That's right, send it to thirteen customers.", 'Send the letter to thirteen customers'],
    ['tell Docs to send the letter to three customers', 'Okay, and make it thirteen.', 'Send the letter to thirteen customers'],
    ['tell Docs to send the letter to three customers', "Yes, that's right, send it to Bob.", 'Send the letter to Bob'],
    ['tell Docs to send the letter to three customers', 'Perfect, send it to all of them.', 'Send the letter to all of them'],
    ['tell Docs to send the letter to three customers', 'Yes, to thirteen.', 'Send the letter to thirteen customers'],
    ['tell Docs to send the letter to three customers', 'Yes, thirteen customers.', 'Send the letter to thirteen customers'],
    ['tell Docs to send the letter to three customers', 'Yes, but to five customers and Bob.', 'Send the letter to five customers and Bob'],
    ['tell Docs to send 50 letters from the shop to the guests', 'Yes, send them to the staff.', 'Send 50 letters from the shop to the staff'],
    ['tell Docs to send 50 letters from the shop to the guests', 'Yes, 40 letters.', 'Send 40 letters from the shop to the guests'],
    ['bảo Docs gửi hai bảng giá cho khách lúc ba giờ', 'Ừ, chỉ gửi cho anh Nam thôi.', 'Chỉ gửi hai bảng giá cho anh Nam lúc ba giờ'],
    ['bảo Docs gửi hai bảng giá cho khách lúc ba giờ', 'Ừ, ba bảng giá nhé.', 'Gửi ba bảng giá cho khách lúc ba giờ'],
    ['tell Docs to send the letter to three customers', 'Yes, change it to Bob.', 'Send the letter to Bob'],
    ['tell Docs to publish the blue poster in the two stores at noon', 'Yes, the green one.', 'Publish the green poster in the two stores at noon'],
    ['tell Docs to publish the blue poster in the two stores at noon', 'Yes, in three stores.', 'Publish the blue poster in the three stores at noon'],
    ['tell Docs to publish the blue poster in the two stores at noon', 'Yes, publish it at five, not noon.', 'Publish the blue poster in the two stores at five, not noon'],
    ['tell Docs to publish the blue poster in the two stores at noon', 'Yes, before noon.', 'Publish the blue poster in the two stores before noon'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Ừ, mười ba khách nhé.', 'Gửi thư cho mười ba khách hàng'],
    ['bảo Docs xoá ảnh tháng một', 'Ừ, ý mình là ảnh tháng hai.', 'Xoá ảnh tháng hai'],
    ['bảo Shop đăng áp phích màu xanh', 'Ừ, đổi sang cái màu vàng nhé.', 'Đăng áp phích màu vàng'],
    ['bảo Docs gửi thông báo cho khách hàng', 'Ừ, à nhầm, chỉ gửi cho nhân viên thôi.', 'Chỉ gửi thông báo cho nhân viên'],
    ['bảo Docs đăng bảng giá lúc chín giờ', 'Ừ, nhưng để mười giờ nhé.', 'Đăng bảng giá lúc mười giờ'],
    ['bảo Docs đăng bảng giá lúc chín giờ', 'Đúng rồi, đăng lúc mười giờ nhé.', 'Đăng bảng giá lúc mười giờ'],
    ['bảo Docs gửi thư cho năm khách', 'Ừ, gửi thư cho ba khách.', 'Gửi thư cho ba khách'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Đúng rồi, gửi cho mười ba khách nhé.', 'Gửi thư cho mười ba khách hàng'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Ừ đúng, gửi cho mười ba khách nhé.', 'Gửi thư cho mười ba khách hàng'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Chuẩn, gửi cho mười ba khách.', 'Gửi thư cho mười ba khách hàng'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Ừ, gửi mười ba khách.', 'Gửi thư cho mười ba khách hàng'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Phải rồi, gửi cho Hạnh nhé.', 'Gửi thư cho Hạnh'],
  ])('and else the order they have now is asked back, and no word of the old one or of their yes: %s, "%s"', async (order, words, want) => { expect((await goes(order, words)).toLowerCase()).toBe(want.toLowerCase()) })
  it.each([
    ['tell Docs to send the notice to all customers', 'Yes, sorry, I meant just the staff.'], ['tell Docs to delete the old scans', 'Yes, have Shop do it instead.'], ['tell Docs to delete the old videos from May and June on Friday', 'Yes, delete the May videos.'],
    ['tell Docs to publish the blue poster in the two stores at noon', 'Yes, make it three.'], ['tell Docs to publish the blue poster in the two stores', 'Yes, I mean the long one from Bob.'],
    ['tell Docs to delete the photos from before June', 'Yes, delete the videos.'], ['tell Docs to delete the photos from before June', 'Yes, from before May.'], ['tell Docs to delete the photos from before June', 'Yes, delete the ones from May.'],
    ['bảo Docs xoá mấy bản nháp cũ', 'Ừ, để Shop làm thay nhé.'],
  ])('where that is not clear from their words the whole is asked for: %s, "%s"', async (order, words) => {
    await say(order)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/say the whole message again|Say it once more|Nói lại cả câu/), []])
    await say(/^Ừ/u.test(words) ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([])
  })
  it.each([
    ['tell Shop to delete the red and blue photos', 'Yes, not blue, just red.', 'Delete the red and blue photos, not blue, just red'],
    ['tell Docs to publish the guide tomorrow', 'Yes, tomorrow morning, not afternoon.', 'Publish the guide tomorrow, tomorrow morning, not afternoon'],
    ['tell Docs to publish the guide tomorrow', 'Yes, at nine.', 'Publish the guide tomorrow, at nine'],
    ['tell Shop to publish the guide in Europe', 'Yes, publish it in Asia too.', 'Publish the guide in Europe, in Asia too'],
    ['tell Docs to delete the old backups', 'Yes, except the one from May.', 'Delete the old backups, except the one from May'],
    ['tell Docs to send the letter to all guests', 'Yes, send it with a picture.', 'Send the letter to all guests, with a picture'],
    ['tell Docs to send the letter to all guests', 'Yes, send the letter on Monday.', 'Send the letter to all guests, on Monday'],
    ['tell Docs to send the letter to three customers', 'Yes, make it quick.', 'Send the letter to three customers, make it quick'],
    ['tell Docs to delete the last two backups', 'Yes, only the most recent one.', 'Delete the last two backups, only the most recent one'],
    ['bảo Shop xoá ảnh cũ và video', 'Ừ, xoá ảnh trước, để video sau.', 'Xoá ảnh cũ và video, xoá ảnh trước, để video sau'],
    ['bảo Docs gửi thư cho Mai và Hạnh', 'Đúng, chỉ gửi Hạnh thôi.', 'Gửi thư cho Mai và Hạnh, chỉ gửi Hạnh thôi'],
    ['bảo Docs gửi thư cho ba khách hàng', 'Ừ, nhưng thêm Hạnh nữa.', 'Gửi thư cho ba khách hàng, nhưng thêm Hạnh nữa'],
    ['tell Docs to delete the last two pages', 'Yes, two, not three.', 'Delete the last two pages, two, not three'],
    ['bảo Docs gửi thư cho khách', 'Ừ, gửi thư kèm ảnh nhé.', 'Gửi thư cho khách, kèm ảnh'],
    ['bảo Docs xoá hết tệp cũ', 'Ừ, xoá năm tệp cũ nhất trước.', 'Xoá hết tệp cũ, xoá năm tệp cũ nhất trước'],
  ])('a limit, or something more, stands beside it as before: %s, "%s"', async (order, words, want) => { expect(await goes(order, words)).toBe(want) })
  it.each([['tell Docs to send the letter to three customers', 'Yep, send it.'], ['bảo Docs gửi thư cho ba khách hàng', 'Đúng rồi, gửi đi.']])('the same once more is no second thing to do: %s, "%s"', async (order, words) => {
    await say(order)
    for (let n = 0; n < 2 && !devices.sends.length; n++) await say(n ? (/^Đ/u.test(words) ? 'Ừ.' : 'Yes.') : words)
    expect(sent()).toEqual([expect.stringMatching(/^Docs: (?:Send the letter to three customers|Gửi thư cho ba khách hàng)\.?$/)])
  })
  it.each(['Right, no.', 'Right, Mia, come here.', "Right, let's eat.", 'Fine, whatever.', "Right, I'm off for lunch."])('and what follows a "right" and is no order stands in none: "%s"', async (words) => {
    await say('tell Docs to send the letter to three customers')
    const back = await say(words)
    expect([back, sent()]).toEqual([expect.not.stringMatching(/customers,/), []])
  })
})

describe('a yes with another thing than what was read back, where it cannot be taken back', () => {
  const yesTo = (order: string): string => (/^bảo/u.test(order) ? 'Ừ.' : 'Yes.')
  it.each([
    ['tell Docs to delete the photos', 'Yes, the videos.', 'The photos, or the videos?'], ['tell Docs to delete the photos from before June', 'Yes, videos.', 'The photos, or videos?'], ['tell Shop to publish the price list tonight', 'Right, the menu.', 'The price list, or the menu?'],
    ['tell Docs to pay the printing bill', 'Yes, the phone bill.', 'The printing bill, or the phone bill?'], ['tell Docs to send the letter to all guests', 'Yes, the invoice.', 'The letter, or the invoice?'], ['tell Docs to send the letter to all guests', 'Yes, the staff.', 'All guests, or the staff?'],
    ['tell Docs to delete the photos', 'Yes, the entire folder.', 'The photos, or the entire folder?'],
    ['bảo Docs xoá ảnh', 'Ừ, video.', 'Ảnh hay video?'], ['bảo Shop đăng bảng giá', 'Ừ, thực đơn nhé.', 'Bảng giá hay thực đơn?'], ['bảo Docs gửi thư cho khách', 'Đúng rồi, hoá đơn.', 'Thư hay hoá đơn?'],
  ])('%s, "%s": %s', async (order, words, which) => {
    await say(order)
    expect([await say(words), sent()]).toEqual([which, []])
    // A yes to two things is none to either.
    expect([await say(yesTo(order)), sent()]).toEqual([which, []])
  })
  it.each([
    ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'The videos.', 'Delete the videos from before June'], ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'videos', 'Delete the videos from before June'],
    ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'The photos.', 'Delete the photos from before June'], ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'The second one.', 'Delete the videos from before June'],
    ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'Both.', 'Delete the photos and the videos from before June'], ['tell Docs to delete the photos from before June', 'Yes, the videos.', 'No, the videos.', 'Delete the videos from before June'],
    ['tell Docs to send the letter to all guests', 'Yes, the staff.', 'The staff.', 'Send the letter to the staff'],
    ['bảo Docs xoá ảnh', 'Ừ, video.', 'Video.', 'Xoá video'], ['bảo Docs xoá ảnh', 'Ừ, video.', 'Ảnh.', 'Xoá ảnh'], ['bảo Docs xoá ảnh', 'Ừ, video.', 'Cả hai.', 'Xoá ảnh và video'],
  ])('only the answer goes, read back whole: %s, "%s" "%s"', async (order, words, answer, want) => {
    await say(order)
    await say(words)
    const back = await say(answer)
    expect([back.toLowerCase(), sent()]).toEqual([expect.stringContaining(want.toLowerCase()), []])
    await say(yesTo(order))
    expect(sent().map((one) => one.replace(/^\S+ |\.$/gu, ''))).toEqual([want])
  })
  it.each([['Neither.'], ['No.'], ['Forget it.'], ['Hmm, the old ones, but not the last.']])('and else nothing goes, nor with the next yes: "%s"', async (answer) => {
    await say('tell Docs to delete the photos')
    await say('Yes, the videos.')
    await say(answer)
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it.each([
    ['tell Docs to delete the photos', 'Yes, the whole lot.'], ['tell Docs to delete the photos', 'Yes, all of them.'], ['tell Docs to delete the photos', 'Yes, the works.'], ['tell Docs to delete the photos', 'Yes, every last one.'], ['tell Docs to delete the photos', 'Yes, the photos.'], ['tell Docs to delete the photos', 'Yes, those photos.'], ['tell Docs to send the letter to all guests', 'Yes, the whole letter.'], ['bảo Docs xoá ảnh tháng một', 'Ừ, ảnh đó.'], ['tell Docs to delete the old photos', 'Yes, the old ones.'],
    ['tell Docs to send the letter to all guests', 'Yes, the whole gang.'], ['bảo Docs xoá ảnh', 'Ừ, cả lũ.'], ['bảo Docs xoá ảnh', 'Ừ, hết luôn.'], ['bảo Docs xoá ảnh', 'Ừ, tất cả.'], ['bảo Docs gửi thư cho khách', 'Ừ, cả đám.'],
  ])('all of it is no other thing: %s, "%s"', async (order, words) => {
    await say(order)
    for (let n = 0; n < 2 && !devices.sends.length; n++) expect(await say(n ? yesTo(order) : words)).not.toMatch(/, or | hay /)
    expect(sent()).toHaveLength(1)
  })
  it('and an order that can be taken back stays as it was', async () => {
    await say('tell Docs to archive the photos, but only the ones from May')
    expect(await say('Yes, the videos.')).not.toMatch(/, or /)
  })
  it('nor is one more thing the other of two', async () => {
    await say('tell Docs to delete the photos')
    expect(await say('Yes, the videos too.')).toBe('Should I ask Docs to delete the photos, the videos too?')
  })
})

describe('an idea of Chief\'s own, that they change with their yes', () => {
  it.each([
    ['Yes, five seconds instead.', 'Make each reminder come within five seconds'], ['Yes, make it five seconds.', 'Make each reminder come within five seconds'], ['Yes, within five seconds.', 'Make each reminder come within five seconds'],
    ['Yes, but under five seconds is fine.', 'Make each reminder come under five seconds'], ['Yes, but five seconds, not two.', 'Make each reminder come within five seconds, not two'],
  ])('only the order it has become is asked back and goes: "%s"', async (words, want) => {
    await put(IDEA())
    expect([(await say(words)).toLowerCase(), sent()]).toEqual([`should i ask timer to ${want.toLowerCase()}?`, []])
    await say('Yes.')
    expect(sent()).toEqual([`Timer: ${want}.`])
    // The old one stands nowhere in it, and it says no second time what they changed.
    expect(devices.sends[0]!.text).not.toMatch(/within two|counts with it/)
  })
  it.each([
    ['Ừ, năm giây thôi.', 'Cho mỗi lời nhắc đến trong vòng năm giây'], ['Ừ, đổi thành năm giây nhé.', 'Cho mỗi lời nhắc đến trong vòng năm giây'], ['Được, nhưng dưới năm giây là ổn rồi.', 'Cho mỗi lời nhắc đến dưới năm giây'],
  ])('the same in Vietnamese: "%s"', async (words, want) => {
    await put({ ...IDEA(), order: 'Cho mỗi lời nhắc đến trong vòng hai giây.', question: 'Cho Timer nhắc nhanh hơn nhé?', options: ['Ừ, làm đi', 'Thôi, để đó'], spoken: 'Lời nhắc tới trễ. Bảo Timer làm nhanh hơn nhé?' })
    expect([(await say(words)).toLowerCase(), sent()]).toEqual([`bảo timer ${want.toLowerCase()}, đúng không?`, []])
    await say('Ừ.')
    expect(sent()).toEqual([`Timer: ${want}.`])
    expect(devices.sends[0]!.text).not.toMatch(/hai giây|counts with it/)
  })
  it.each([['Yes, but only the morning ones.', 'only the morning ones'], ['Yes, but let it finish first.', 'let it finish first']])('a limit stands beside it as before: "%s"', async (words, limit) => {
    await put(IDEA())
    expect(await say(words)).toBe(`Should I ask Timer to make each reminder come within two seconds, but ${limit}?`)
    await say('Yes.')
    expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining(`Make each reminder come within two seconds.\n\nAnd this from me counts with it: ${limit}.`)])
  })
  it('and where it is not clear what it has become, nothing goes, nor with the next yes', async () => {
    await put(IDEA())
    expect(await say('Yes, I mean the loud ones from Bob.')).toMatch(/say the whole message again/)
    await say('Yes.')
    expect(sent()).toEqual([])
  })
})


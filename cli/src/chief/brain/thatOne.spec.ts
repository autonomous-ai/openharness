/** "Why that one?" "And the other one?" "Why?": of what Chief has just said, and never of another question that waits, or of one long settled. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { withRest, takesOne, picksOf } from './thatOne.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, asks: string[], voices = 0
let garden: ChiefAgent, bakery: ChiefAgent, shop: ChiefAgent, delivery: ReturnType<typeof openDelivery>
const ORDERS = /^(?:Tell|Bảo) shop (.+)$/u
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); gives = '<say></say>'; asks = []
  ;[bakery, garden, shop] = ['bakery', 'garden', 'shop'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: delivery = openDelivery({ reader, decisions, devices }), devices, log: () => {}, reads: async ({ d, heard }) => { const at = / second(?: one)?\./.test(heard) ? 1 : d.options.findIndex((one) => heard.toLowerCase().includes(one.toLowerCase())); return { options: d.options.map((_, i) => (i === at ? 0.95 : 0.01)), ways: { own: 0.01, later: 0.01, over: 0.01, else: at < 0 ? 0.95 : 0.01 } } },
    session: { ask: async (text) => { asks.push(text); const turn = talk.turn(), order = ORDERS.exec(turn?.heard ?? ''); if (order && !turn!.sent.length) await delivery.tell(turn!, { agents: ['shop'], message: order[1]!, words: turn!.heard }); return { text: gives, tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const heardAll = (): void => { const clip = devices.clips.at(-1); if (clip) { talk.line({ speaks: { id: clip.id, voice: 1, began: 1 } }); talk.line({ said: { id: clip.id, ok: true } }) } }
const say = async (text: string, answer = ''): Promise<string> => {
  gives = `<say>${answer}</say>`
  const from = devices.clips.length; // An order is thought about once it is theirs alone.
  if (!ORDERS.test(text)) { talk.line({ perhaps: { id: `o${voices + 1}`, text } }); await pass(700) }
  talk.line({ heard: { id: `o${++voices}`, text } }); await pass(3_000)
  const said = devices.clips.slice(from).map((one) => one.text).join(' '); heardAll(); await pass(500)
  return said
}
const asked = (agent: ChiefAgent, question: string, options: string[], spoken: string, topic: string, more: Partial<Decision> = {}): Decision =>
  decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options, facts: [], spoken, topic, pick: 0, why: 'It is lighter.', yes: 0, ...more } as Parameters<Decisions['add']>[0])
/** One long settled, and three that wait: the first is before them. */
const scene = async (tongue: 'en' | 'vi' = 'en'): Promise<{ tea: Decision; card: Decision; coats: Decision }> => {
  const is = <T,>(en: T, vi_: T): T => (tongue === 'en' ? en : vi_)
  const old = asked(shop, is('Circles or squares for the museum pass?', 'Vé bảo tàng dùng hình tròn hay hình vuông?'), is(['Circles', 'Squares'], ['Hình tròn', 'Hình vuông']), is('Circles or squares for the museum pass?', 'Vé bảo tàng dùng hình tròn hay hình vuông?'), is('museum pass', 'vé bảo tàng'))
  decisions.close(old.id, 'typed', { call: 1 })
  const tea = asked(bakery, is('Mint tea or lemon tea for the stand?', 'Quầy trà dùng trà bạc hà hay trà chanh?'), is(['Mint tea', 'Lemon tea'], ['Trà bạc hà', 'Trà chanh']), is('The tea stand draft is ready. Mint tea or lemon tea?', 'Bản nháp quầy trà xong rồi. Trà bạc hà hay trà chanh?'), is('tea stand', 'quầy trà'))
  const card = asked(garden, is('White orchid close-up or wide garden view for the botanical club postcard?', 'Bưu thiếp dùng ảnh cận hoa lan hay ảnh toàn khu vườn?'), is(['White orchid close-up', 'Wide garden view'], ['Ảnh cận hoa lan', 'Ảnh toàn khu vườn']), is('The botanical club postcard needs a picture: the white orchid close-up or the wide garden view?', 'Bưu thiếp cần một tấm hình: ảnh cận hoa lan hay ảnh toàn khu vườn?'), is('botanical club postcard', 'bưu thiếp'))
  const coats = asked(shop, is('Circles or squares for the museum coat checks?', 'Thẻ gửi áo dùng hình tròn hay hình vuông?'), is(['Circles', 'Squares'], ['Hình tròn', 'Hình vuông']), is('Museum coat checks: circles look friendlier, squares fit more names. Which?', 'Thẻ gửi áo: hình tròn thân thiện hơn, hình vuông ghi được nhiều tên hơn. Chọn cái nào?'), is('coat checks', 'thẻ gửi áo'), { because: is('You already chose squares for the museum pass.', 'Anh đã chọn hình vuông cho vé bảo tàng rồi.'), why: is('More room for names.', 'Ghi được nhiều tên hơn.'), pick: 1 })
  talk.changed()
  talk.line({ touch: 'next', decision: tea.id }); await pass(3_000); heardAll(); await pass(500)
  return { tea, card, coats }
}
const CARD = '[calm] Garden needs your pick for the botanical club postcard: the white orchid close-up or the wide garden view.'

describe('what they point at is what Chief said last, beside an old choice and others that wait', () => {
  it('"Why that one?" and "And the other one?" are of what it has just told, and it asks which where it may be either', async () => {
    const { card } = await scene()
    expect(await say('What does garden need from me?', CARD)).toContain('white orchid close-up')
    expect(await say('Why that one?')).toBe('Do you mean the white orchid close-up, or the wide garden view?')
    // Asked of, it is chosen by nobody, whatever the model makes of it.
    expect(await say('The wide garden view?', '[calm] It shows all four ponds.')).toBe('It shows all four ponds.')
    expect(asks.at(-1)).toMatch(/With this they mean "Wide garden view", of d3-/)
    expect(await say('And the other one?', '[calm] It is the calmer picture.')).toBe('It is the calmer picture.')
    expect(asks.at(-1)).toMatch(/With this they mean "White orchid close-up", of d3-/)
    expect([devices.sends, decisions.get(card.id)?.how]).toEqual([[], undefined])
  })
  // Chief had just said itself which it would take, and asked back which of the two they meant (2026-12-31).
  it.each([
    ["I'd say white orchid close-up.", 'Why that one?', 'White orchid close-up'], ["I'd go with the orchid.", 'Why that one?', 'White orchid close-up'], ['I would pick the wide garden view.', 'Why this one?', 'Wide garden view'],
    ['I recommend the wide garden view.', 'So why that one?', 'Wide garden view'], ['My pick is the wide garden view.', 'Why that one?', 'Wide garden view'],
    ["I'd say white orchid close-up.", 'And the other one?', 'Wide garden view'], ["I'd say white orchid close-up.", 'What about the other one?', 'Wide garden view'],
  ])('the one is the one it has just put forward: "%s" "%s"', async (pick, words, is) => {
    await scene()
    await say('What does garden need from me?', `${CARD} ${pick}`)
    expect(await say(words, '[calm] It is easy to see from far.')).toBe('It is easy to see from far.')
    expect(asks.at(-1)).toMatch(new RegExp(`With this they mean "${is}", of d3-`))
    expect(devices.sends).toEqual([])
  })
  it.each([['Chief chọn ảnh cận hoa lan.', 'Sao lại cái đó?', 'Ảnh cận hoa lan'], ['Nên dùng ảnh toàn khu vườn.', 'Sao cái đó?', 'Ảnh toàn khu vườn']])('and in Vietnamese: "%s" "%s"', async (pick, words, is) => {
    await scene('vi')
    await say('Garden cần gì ở mình?', `[calm] Garden cần chọn ảnh cho bưu thiếp: ảnh cận hoa lan hay ảnh toàn khu vườn. ${pick}`)
    await say(words, '[calm] Nhìn từ xa vẫn rõ.')
    expect(asks.at(-1)).toMatch(new RegExp(`With this they mean "${is}", of d3-`))
  })
  it.each(["I'd not pick the wide garden view.", 'Garden would say the white orchid close-up.', "I'd say either works."])('but what puts neither forward leaves it open: "%s"', async (one) => {
    await scene()
    await say('What does garden need from me?', `${CARD} ${one}`)
    expect(await say('Why that one?')).toMatch(/^Do you mean the white orchid close-up, or the wide garden view\?$/)
  })
  // Asked which they mean, "So the wide garden view." was only told of, and nobody could choose any more (2026-12-31).
  it.each([['So the wide garden view.', 1], ['Then the wide garden view.', 1], ['So, the wide garden view?', 0], ['And the wide garden view?', 0], ['The wide garden view.', 1], ['Not the wide garden view.', 0]])('and asked which they mean, "%s" chooses: %s', async (words, n) => {
    await scene()
    await say('What does garden need from me?', CARD); await say('Why that one?')
    await say(words, '[calm] It shows all four ponds.')
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual(n ? ['garden: Wide garden view'] : [])
  })
  // Chief had said "I'd load them after the rain.", did not know which the other one was, and the choice behind its own question was told of and lost (2027-01-01).
  const tiles = async (said: string): Promise<Decision> => {
    const d = asked(garden, 'Should I shrink the background tiles, or load them after the rain?', ['Shrink the tiles', 'Load them after the rain'], 'Should I shrink the background tiles, or load them after the rain?', 'rain map', { pick: 1 })
    talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500)
    await say('Which is quicker?', `[calm] ${said}`)
    return d
  }
  it.each([["I'd load them after the rain.", 'Shrink the tiles'], ["I'd just shrink the tiles.", 'Load them after the rain'], ['I would rather load them after the rain.', 'Shrink the tiles']])('what it would do is what it would take: "%s"', async (pick, other) => {
    await tiles(pick)
    expect(await say('And why not the other one?', '[calm] It is more work.')).toBe('It is more work.')
    expect(asks.at(-1)).toMatch(new RegExp(`With this they mean "${other}", of d`))
    expect(devices.sends).toEqual([])
  })
  it.each(["I'd not load them after the rain, and shrink the tiles is no better.", "I'd hate to shrink the tiles, and the rain is slow to load."])('but not what it would rather not: "%s"', async (one) => {
    await tiles(one)
    expect(await say('Why that one?')).toBe('Do you mean shrink the tiles, or load them after the rain?')
  })
  it.each([
    ["Okay, let's load them after the rain.", 'Load them after the rain'], ['Okay, let us load them after the rain.', 'Load them after the rain'], ["Let's shrink the tiles.", 'Shrink the tiles'], ['Go with shrink the tiles.', 'Shrink the tiles'],
    ['Then the second.', 'Load them after the rain'], ['Okay, load them after the rain.', 'Load them after the rain'], ["I'll take the second one.", 'Load them after the rain'], ['Alright, we shrink the tiles then.', 'Shrink the tiles'],
    ['Please load them after the rain.', 'Load them after the rain'], ["Chief, let's load them after the rain.", 'Load them after the rain'], ['Yes please, shrink the tiles.', 'Shrink the tiles'], ['Just load them after the rain.', 'Load them after the rain'], ["I'd go with the second one.", 'Load them after the rain'],
    ['Fine, the rain one.', 'Load them after the rain'], ['Load them after the rain.', 'Load them after the rain'], ['Sorry, load them after the rain.', 'Load them after the rain'], ['Yes, load them after the rain.', 'Load them after the rain'],
    ['I would say load them after the rain.', undefined], ['I want to know more of load them after the rain.', undefined],
    ['I mean load them after the rain.', undefined], ['No, load them after the rain.', undefined], ['Maybe load them after the rain.', undefined], ["Okay, let's load them after the rain?", undefined], ["Let's not shrink the tiles.", undefined],
  ])('and asked which they mean, "%s" sends: %s', async (words, sent) => {
    const d = await tiles('To shrink the tiles is less work, and to load them after the rain shows it sooner.')
    await say('Why that one?')
    await say(words, '[calm] The rain is there in under a second.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(sent ? [sent] : [])
    expect(decisions.get(d.id)?.how === undefined).toBe(sent === undefined)
  })
  // `within` passes over "not": that had sent "Shrink the tiles" for "Let's not shrink the tiles.".
  it.each([
    ['Shrink the tiles.', true], ['OK, shrink the tiles then.', true], ['Ừ, shrink the tiles nhé.', true], ['I mean shrink the tiles.', false], ['Maybe shrink the tiles.', false], ['No, shrink the tiles.', false],
    ["Let's not shrink the tiles.", undefined], ["Don't shrink the tiles.", undefined], ['Never shrink the tiles.', undefined], ['Shrink the tiles, no.', undefined], ['Đừng shrink the tiles.', undefined], ['Show me more of shrink the tiles.', undefined], ['Shrink the tiles?', undefined], ['Shrink the tiles was nice.', undefined], ['Shrink the tiles sounds like fun.', undefined],
  ])('a pick is the name and what may stand beside it: "%s" %s', (words, isSure) => {
    expect(picksOf({ options: ['Shrink the tiles', 'Load them after the rain'] }, { heard: words, all: words }, 'garden')).toEqual(isSure === undefined ? undefined : { option: 0, isSure })
  })
  it.each<[string, string[], boolean | undefined]>([
    ['Wait.', ['Wait until Friday', 'Ship it now'], false], ['Oh, wait.', ['Wait until Friday', 'Ship it now'], false], ['Wait until Friday.', ['Wait until Friday', 'Ship it now'], true], ['Hold it.', ['Hold the launch', 'Go ahead'], undefined], ['Hold the launch.', ['Hold the launch', 'Go ahead'], true],
    ['Khoan.', ['Khoan gửi', 'Gửi luôn'], false], ['Chờ.', ['Chờ tới thứ sáu', 'Gửi luôn'], false], ['Chờ tới thứ sáu đi.', ['Chờ tới thứ sáu', 'Gửi luôn'], true],
    ['Not the mint.', ['Mint, not too sweet', 'Lemon'], undefined], ['The mint.', ['Mint, not too sweet', 'Lemon'], true], ['Do not leave it.', ['Leave it, do not repaint', 'Paint it blue'], undefined], ['Leave it.', ['Leave it, do not repaint', 'Paint it blue'], true],
    ['Không để nguyên.', ['Để nguyên, không sơn lại', 'Sơn xanh'], undefined], ['Để nguyên đi.', ['Để nguyên, không sơn lại', 'Sơn xanh'], true],
    ['Let the cloth pouch go.', ['Cloth pouch', 'Wooden case'], false], ['Just one cloth pouch.', ['Cloth pouch', 'Wooden case'], false], ['The cloth pouch is good.', ['Cloth pouch', 'Wooden case'], undefined], ['Will the cloth pouch go with it.', ['Cloth pouch', 'Wooden case'], undefined],
    ['No cloth pouch.', ['Cloth pouch', 'Wooden case'], undefined], ['No, the cloth pouch.', ['Cloth pouch', 'Wooden case'], false], ['The cloth pouch it is.', ['Cloth pouch', 'Wooden case'], true], ['Just the cloth pouch, thanks.', ['Cloth pouch', 'Wooden case'], true],
    ['Không lấy túi vải.', ['Túi vải', 'Hộp gỗ'], undefined], ['Túi vải ạ.', ['Túi vải', 'Hộp gỗ'], true], ['Dạ, lấy túi vải nha em.', ['Túi vải', 'Hộp gỗ'], true],
  ])('and of an option with such words in it: "%s" %j %s', (words, options, isSure) => {
    const is = picksOf({ options }, { heard: words, all: words }, 'garden')
    expect(is?.isSure).toBe(isSure); if (is) expect(is.option).toBe(0)
  })
  it('of the one it has just spoken of the other is known, and nothing is asked', async () => {
    await scene()
    await say('What does garden need from me?', CARD)
    await say("What's good about garden's wide view?", '[calm] The wide view shows all four ponds, which the close-up does not.')
    expect(await say('And the other one?', '[calm] It is easy to see from far.')).toBe('It is easy to see from far.')
    expect(asks.at(-1)).toMatch(/With this they mean "White orchid close-up", of d3-/)
    expect(asks.at(-1)).not.toMatch(/They were just asked d2-|tea stand draft is ready\. Mint tea or lemon tea\?"\nThey/)
  })
  // "Why that one?" was answered with both of them in it, and then nobody knew which the other was: they were asked which agent they meant (2026-12-31).
  it.each(['And the other one?', 'the other one?', 'What about the other?'])('behind a why whose answer compared the two: "%s"', async (words) => {
    const card = asked(garden, 'White orchid close-up or wide garden view for the botanical club postcard?', ['White orchid close-up', 'Wide garden view'], 'Club postcard: use the white orchid close-up?', 'club postcard')
    talk.changed(); talk.line({ touch: 'next', decision: card.id }); await pass(3_000); heardAll(); await pass(500)
    expect(await say('Why that one?', '[calm] The close-up is easier to see from far, and the wide view is the calmer of the two.')).toMatch(/easier to see/)
    expect(asks.at(-1)).toMatch(/With this they mean "White orchid close-up", of d1-/)
    expect(await say(words, '[calm] It shows all four ponds.')).toBe('It shows all four ponds.')
    expect(asks.at(-1)).toMatch(/With this they mean "Wide garden view", of d1-/)
    // And back again.
    expect(await say(words, '[calm] It is one orchid, very near.')).toBe('It is one orchid, very near.')
    expect(asks.at(-1)).toMatch(/With this they mean "White orchid close-up", of d1-/)
    expect(devices.sends).toEqual([])
  })
  // "the other one?" reads as a choice too: it was thought about only once the microphone was shut, a second after "Why that one?" (2026-12-31).
  it.each(['Why that one?', 'And the other one?', 'the other one?', 'other one?', 'What about the other?'])('and it is thought about since their pause: "%s"', async (words) => {
    await scene()
    await say('What does garden need from me?', CARD)
    await say("What's good about garden's wide view?", '[calm] The wide view shows all four ponds, which the close-up does not.')
    const before = asks.length, clips = devices.clips.length; gives = '<say>[calm] It is easy to see from far.</say>'
    talk.line({ perhaps: { id: `o${voices + 1}`, text: words } }); await pass(700)
    expect(asks.length - before).toBe(1)
    talk.line({ heard: { id: `o${++voices}`, text: words } }); await pass(3_000)
    expect([asks.length - before, devices.clips.slice(clips).map((one) => one.text), devices.sends]).toEqual([1, ['It is easy to see from far.'], []])
  })
  // More waited behind that question, and the list of it all was read out (2026-12-31).
  it.each(['And the other one?', 'the other one?', 'other one?', 'What of the other one?', 'What about the other?'])('while others are still to come: "%s"', async (words) => {
    await scene()
    asked(garden, 'Use the close-up lily for the night poster?', ['The close-up of one scarlet lily', 'The wide view of six flower beds'], 'Night garden poster: use the close-up lily?', 'night garden poster')
    asked(garden, 'A map or a list for the seaside guide?', ['A trail map', 'A packing list'], 'Seaside guide: a map shows the route, a list is cheaper. Which?', 'seaside guide')
    talk.changed()
    await say('What is waiting for me?')
    expect(await say('The night garden poster and the seaside guide.')).toContain('use the close-up lily?')
    await say('Why that one?', '[calm] Garden says the close-up is easier to see from across the street.')
    expect(await say(words, '[calm] It shows six different flower beds.')).toBe('It shows six different flower beds.')
    expect(asks.at(-1)).toMatch(/With this they mean "The wide view of six flower beds"/)
    expect(devices.sends).toEqual([])
  })
  it('asked which, they only point again: they hear of each, and not that question once more', async () => {
    await scene()
    await say('What does garden need from me?', CARD); await say('Why that one?')
    expect(await say('And the other one?', '[calm] One is calmer, the other shows more.')).toBe('One is calmer, the other shows more.')
    expect(asks.at(-1)).toMatch(/They ask of each of these "White orchid close-up" and "Wide garden view"/)
  })
  it('and what they do choose behind that still goes', async () => {
    await scene()
    await say('What does garden need from me?', CARD); await say('Why that one?'); await say('The wide garden view.', '[calm] It shows all four ponds.')
    // "Garden" is an agent's name as well: it is said back, and goes with their yes.
    await say('Okay, take the wide garden view.'); await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: garden.id }])
  })
  it('nor is the tea chosen by a word that is of the picture', async () => {
    const { tea } = await scene()
    await say('What does garden need from me?', CARD); await say('Yes.', '')
    expect([devices.sends, decisions.get(tea.id)?.how]).toEqual([[], undefined])
  })
  it('in Vietnamese too', async () => {
    await scene('vi')
    await say('Garden cần gì ở mình?', '[calm] Garden cần chọn hình cho bưu thiếp: ảnh cận hoa lan hay ảnh toàn khu vườn.')
    expect(await say('Sao lại cái đó?')).toBe('Ý là ảnh cận hoa lan, hay ảnh toàn khu vườn?')
    expect(await say('Còn cái kia thì sao?', '[calm] Một cái nhìn êm hơn, cái còn lại thấy được nhiều hơn.')).toBe('Một cái nhìn êm hơn, cái còn lại thấy được nhiều hơn.')
    expect(devices.sends).toEqual([])
  })
})

it.each([['Repaint.', 'Leave it, do not repaint', false], ['Too sweet.', 'Mint, not too sweet', false], ['Send the newsletter.', "Don't send the newsletter", false], ['Gửi thư.', 'Đừng gửi thư', false], ['Leave it.', 'Leave it, do not repaint', true], ['Mint.', 'Mint, not too sweet', true], ["Don't send the newsletter.", "Don't send the newsletter", true]] as const)('"%s", of "%s", is sure only where it is not its opposite: %s', (words, option, isSure) => {
  expect(picksOf({ options: [option, 'Plum'] }, { heard: words, all: words }, 'garden')?.isSure).toBe(isSure)
})
describe('"Why?" behind an order that went', () => {
  const ORDER = 'Tell shop to draft a two-word sign for our Saturday market.'
  it.each(['before them', 'not before them'])('is why that went, and never why an old question was theirs: the shop question is %s', async (how) => {
    const { coats } = await scene()
    if (how === 'before them') { talk.line({ touch: 'next', decision: coats.id }); await pass(3_000); heardAll(); await pass(500) }
    await say(ORDER)
    expect(devices.sends).toHaveLength(1)
    const said = [await say('Why is that so?', '[calm] That is all I know of it.'), await say('Why?', '[calm] That is all I know of it.')]
    expect(said).toEqual(['Because you asked me to tell shop that.', 'That is all I know of it.'])
    expect(asks.at(-1)).toMatch(/With this they point at what you said last, and at nothing else: "[^"]*Because you asked me to tell shop that\./)
    expect(asks.at(-1)).not.toContain('They were just asked')
  })
  it('in Vietnamese too', async () => {
    await scene('vi'); await say('Bảo shop vẽ thử bảng hiệu hai chữ cho phiên chợ thứ bảy.')
    expect(devices.sends).toHaveLength(1)
    expect(await say('Sao vậy?')).toBe('Vì vừa được nhờ nói với shop như vậy.')
  })
  it('of a question that is before them it is why that is theirs, and not in the same words again', async () => {
    const { coats } = await scene()
    talk.line({ touch: 'next', decision: coats.id }); await pass(3_000); heardAll(); await pass(500)
    const first = await say('Why?', '[calm] That is all I know.'), then = await say('Why?', '[calm] That is all I know.')
    expect(first).not.toBe(''); expect(then).not.toBe(first)
  })
})

describe('the reason of an order of theirs', () => {
  const ORDER = 'Tell shop to move the lunch to one.', NONE = 'You asked for it yourself, and you did not say why.'
  it.each(['What was the reason for that change?', "What's the reason for that?", 'Why that change?', 'What was that change for?', 'Why did I want that?', 'What did I want with that?', 'Why did I move the lunch?', 'What was my reason for that?'])('"%s" goes to no agent', async (words) => {
    await scene(); await say(ORDER)
    expect(await say(words, "[calm] Shop hasn't said why.")).toBe(NONE)
    expect(devices.sends).toHaveLength(1)
  })
  it('also where they asked of that very order in between', async () => {
    await scene(); await say(ORDER); await say('What did you just tell shop?')
    expect(await say('What was the reason for that change?')).toBe(NONE)
    expect(devices.sends).toHaveLength(1)
  })
  it.each([
    ['Tell shop to move the lunch to one, because the hall is booked at noon.', 'You said why: "because the hall is booked at noon".'],
    ['Tell shop to move the lunch to one. The hall is booked at noon.', 'All you said was: "Tell shop to move the lunch to one. The hall is booked at noon".'],
  ])('is what they said it was: "%s"', async (order, is) => {
    await scene(); await say(order)
    expect(await say('What was the reason for that change?')).toBe(is)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Why was the lunch moved to one?', 'Why is the lunch at one?', 'How come the lunch was moved?'])('in words of that order: "%s"', async (words) => {
    await scene(); await say(ORDER); await say('What is garden doing?', '[calm] Garden waters the roses.')
    expect(await say(words, "[calm] Shop hasn't said why.")).toBe(NONE)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Why is the total wrong?', 'Why is the lunch so late?', "Why hasn't shop moved the lunch?"])('while anything else goes on to the agent: "%s"', async (words) => {
    await scene(); await say(ORDER)
    expect(await say(words, "[calm] Shop hasn't said why.")).toMatch(/I'm asking shop\.$/)
    expect(devices.sends).toHaveLength(2)
  })
  it('of two orders it is the last one', async () => {
    await scene(); await say(ORDER); await say('Tell shop to paint the fence green, so that the guests find it.')
    expect(await say('What was the reason for that change?')).toBe('You said why: "so that the guests find it".')
  })
  it('but of a change that an agent made it is still that agent\'s to say', async () => {
    await scene(); await say(ORDER)
    await say('What is garden doing?', '[calm] Garden changed the roses to tulips this morning.')
    expect(await say('What was the reason for that change?', "[calm] Garden hasn't said why.")).toMatch(/I'm asking garden\.$/)
    expect(devices.sends.at(-1)).toMatchObject({ agentId: garden.id })
  })
  it.each(['Sao lại đổi vậy?', 'Lý do của thay đổi đó là gì?', 'Sao mình lại muốn vậy?'])('in Vietnamese too: "%s"', async (words) => {
    await scene('vi'); await say('Bảo shop dời bữa trưa sang một giờ.')
    expect(await say(words)).toBe('Việc đó là được nhờ làm, và chưa nghe nói lý do.')
    expect(devices.sends).toHaveLength(1)
  })
})

// "It's at 88 percent now, and it's still working on the logs.", to who had just heard how much was freed: that is how it stands, and not how it was done (2 of 5, 2026-12-31).
describe('how something was done is not how it stands now', () => {
  const TOLD = 'They ask how that was done'
  const isTold = async (heard: string, before: string, first = 'How much of the disk was freed?'): Promise<boolean> => {
    reader.write(garden, 'agent', 'I freed 21 GB of old build files. The disk is at 88 percent now.')
    await say(first, before)
    const from = asks.length
    await say(heard, before)
    return asks.slice(from).some((one) => one.includes(TOLD))
  }
  it.each(['And how?', 'How?', 'How did it do that?', 'How was that done?'])('"%s"', async (heard) => {
    expect(await isTold(heard, 'It freed 21 GB of old build files.')).toBe(true)
  })
  it('in Vietnamese too', async () => {
    expect(await isTold('Bằng cách nào?', 'Đã dọn được 21 GB file build cũ.', 'Dọn được bao nhiêu ổ đĩa rồi?')).toBe(true)
  })
  it.each(['How is it now?', 'How is it?', 'How did it go?', 'How is it done?', 'Làm cách nào để xoá ảnh?', 'And how much?', 'Since when?'])('and "%s" is no such question', async (heard) => {
    expect(await isTold(heard, 'It freed 21 GB of old build files.')).toBe(false)
  })
  it('nor is it, where Chief has only asked them something', async () => {
    expect(await isTold('How?', 'Do you mean the big disk or the small one?', 'Is the disk full?')).toBe(false)
  })
})
it.each([
  ['Tell Shop to use the paper cones.', ['Paper cones, 12 cents each', 'Waffle cones, 30 cents each'], 0], ['Tell Shop to use the paper cones.', ['Waffle cones (30 cents)', 'Paper cones (12 cents)'], 1], ['Tell Shop to take the harbor.', ['The lighthouse', 'The harbor'], 1],
  ['Tell Shop to use the family ticket.', ['A: one family ticket covering five guests', 'B: five single tickets'], 0], ['Tell Shop to use the single tickets.', ['1. The family ticket for five guests', '2. Single tickets for each guest'], 1], ['Bảo Shop lấy vé gia đình.', ['Vé gia đình cho năm khách', 'Năm vé lẻ'], 0],
  ['Tell Shop to use the paper cones.', ['Paper cones with nuts', 'Paper cones with sprinkles'], undefined],
  ['Tell Shop to use the cones.', ['Paper cones, 12 cents each', 'Waffle cones, 30 cents each'], undefined], ['Tell Shop to use the harbor.', ['Skip the harbor', 'Keep both'], undefined], ['Tell Shop to use the old ones.', ['Delete the old ones', 'Keep them'], undefined],
  ['Tell Shop to use the harbor.', ['The harbor goes', 'The harbor stays'], undefined], ['Tell Shop to take it.', ['It can wait', 'Now'], undefined], ['Tell Shop not to use the paper cones.', ['Paper cones, 12 cents each', 'Waffle cones'], undefined],
])('an order to take one of its options: "%s" of %j is %s', (said, options, one) => { expect(takesOne(options, said, 'Shop')).toBe(one) })
describe('a half and its rest', () => {
  it.each([
    ['Tell Kite to sell the old.', 'The new stays.', 'Tell Kite to sell the old. The new stays.'], ['Tell Kite to take the big', 'The small one is mine.', 'Tell Kite to take the big The small one is mine.'],
    ['I think that the door is red.', 'The lamp is blue.', 'I think that the door is red. The lamp is blue.'], ['Let me look at them first.', 'The map.', 'Let me look at them first. The map.'],
    ['Tell Kite to print the big.', 'map.', 'Tell Kite to print the big map.'], ['Tell Kite to print the', 'The map.', 'Tell Kite to print the map.'], ['Tell Kite to print my', 'My map.', 'Tell Kite to print my map.'], ['What is the state of', 'The garden?', 'What is the state of the garden?'],
    ['No, the big', 'The big kettle.', 'No, the big kettle.'], ['No, the other.', 'The other door.', 'No, the other door.'], ['No, the blue.', 'Kettle.', 'No, the blue Kettle.'], ['Bảo Kite in cái', 'Cái bản đồ.', 'Bảo Kite in cái bản đồ.'], ['Không, cái ấm màu', 'Màu xanh.', 'Không, cái ấm màu xanh.'],
  ])('"%s" "%s"', (half, rest, all) => { expect(withRest(half, rest)).toBe(all) })
})

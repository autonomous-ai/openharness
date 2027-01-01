/** While a matter is talked of, "the other one", "which one" and "it" are of that: with its card or without one, and whatever Chief put in behind an answer. No agent is asked for then. Made-up words only. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, asks: string[], later: string[] = [], base = 0, voices = 0
let garden: ChiefAgent, bakery: ChiefAgent, shop: ChiefAgent, delivery: ReturnType<typeof openDelivery>
/** What the reader of claims takes for something said as done. */
let takesOut: RegExp | undefined
/** What a bare yes is to, for the reader of answers. */
let yesTo: number | undefined
const ORDERS = /^(?:Tell|Bảo) shop (.+)$/u
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) }); yesTo = undefined
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); gives = '<say></say>'; asks = []; later = []
  ;[bakery, garden, shop] = ['bakery', 'garden', 'shop'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: delivery = openDelivery({ reader, decisions, devices }), devices, ...(takesOut && { claims: async ({ sentences }: { sentences: readonly string[] }) => sentences.filter((one) => !takesOut!.test(one)) }), log: () => {}, reads: async ({ d, heard }) => { const at = heard === 'Yes.' && yesTo !== undefined ? yesTo : d.options.findIndex((one) => heard.toLowerCase().includes(one.toLowerCase())); return { options: d.options.map((_, i) => (i === at ? 0.95 : 0.01)), ways: { own: 0.01, later: 0.01, over: 0.01, else: at < 0 ? 0.95 : 0.01 } } },
    session: { ask: async (text) => { asks.push(text); if (later.length) gives = asks.length > base ? later.shift()! : gives; const turn = talk.turn(), order = ORDERS.exec(turn?.heard ?? ''); if (order && !turn!.sent.length) await delivery.tell(turn!, { agents: ['shop'], message: order[1]!, words: turn!.heard }); return { text: gives, tokens: 1 } }, close: async () => {} },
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
  decisions.add({ kind: 'design', agent: agent.id, message: more.message ?? reader.write(agent, 'agent', question).n, question, options, facts: [], spoken, topic, pick: 0, why: 'It is lighter.', yes: 0, ...more } as Parameters<Decisions['add']>[0])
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


/** What the model says to it at first, and what as it is asked once more. */
const sayAnew = async (text: string, first: string, then: string): Promise<string> => { base = asks.length + 1; later = [`<say>${then}</say>`]; return await say(text, first) }

describe('while a matter is talked of', () => {
  it.each(['the other one?', 'And the other one?'])('"%s" is of the two that were told, though others wait', async (words) => {
    const { card } = await scene()
    await say('What does garden need from me?', CARD)
    await say('Why that one?')
    const said = await say(words, '[calm] The close-up is easy to see from far, and the wide view is calmer.')
    expect(said).toBe('The close-up is easy to see from far, and the wide view is calmer.')
    expect(asks.at(-1)).toContain(`"White orchid close-up" and "Wide garden view", of ${card.id}`)
  })
  it('"the other one?" is of it too where Chief put another question in behind the answer', async () => {
    const { card } = await scene()
    await say("What's good about garden's wide view?", '[calm] The wide view shows all four ponds.')
    expect(await say('the other one?', '[calm] It is easy to see from far.')).toBe('It is easy to see from far.')
    expect(asks.at(-1)).toContain(`"White orchid close-up", of ${card.id}`)
  })
  it.each([
    ["Read me bakery's note on the cookies.", '[calm] Cinnamon cookies travel better, and vanilla cookies cost less.', 'Which one did you recommend earlier?', 'Bakery, shop, or garden?', 'I did not pick one yet. Cinnamon travels better.'],
    ["Read me bakery's note on the cookies.", '[calm] Cinnamon cookies travel better, and vanilla cookies cost less.', 'Which one did you recommend earlier?', 'Which one? Bakery, shop, or garden?', 'I did not pick one yet. Cinnamon travels better.'],
    ['Đọc ghi chú của bakery về bánh đi.', '[calm] Bánh quế dễ mang đi, còn bánh vani rẻ hơn.', 'Lúc nãy em khuyên cái nào?', 'Bakery, shop hay garden?', 'Chưa chọn cái nào. Bánh quế dễ mang đi hơn.'],
  ])('no agent is asked for, with no card of it either: "%s" "%s" "%s" "%s"', async (first, answer, words, asksWhom, then) => {
    await say(first, answer)
    expect(await sayAnew(words, `[curious] ${asksWhom}`, `[calm] ${then}`)).toBe(then)
    expect(asks.at(-2)).toMatch(/talking of bakery's/)
    expect(devices.sends).toEqual([])
  })
  it('and it is asked for where nothing was spoken of, or for an order', async () => {
    expect(await say('Which one did you recommend earlier?', '[curious] Bakery, shop, or garden?')).toBe('Bakery, shop, or garden?')
  })
})

describe('what the agent that is talked of wrote last is before the model whole', () => {
  const NOTE = 'For the harbor fair I looked at two kinds of biscuits and at what both of them need. Ginger biscuits keep longer in a bag and look darker on the plate. Oat biscuits cost less. Which should I bake?'
  const biscuits = async (): Promise<void> => { const ASKS = 'Harbor fair: ginger biscuits, or oat biscuits?', d = asked(bakery, ASKS, ['Ginger biscuits', 'Oat biscuits'], ASKS, 'harbor fair biscuits', { message: reader.write(bakery, 'agent', NOTE).n }); talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500) }
  it.each(['Which ones cost less?', 'What is the difference?', 'Which ones does bakery say cost less?', 'Loại nào rẻ hơn?'])('"%s"', async (words) => {
    await biscuits(); await say(words, '[calm] The oat biscuits.')
    expect(asks.at(-1)).toContain('Oat biscuits cost less.')
  })
  it('also behind words of another, once they come back to it', async () => {
    await biscuits(); await say('What does shop do now?', '[calm] Shop sorts the coats.'); await say('Back to the biscuits. Which ones cost less?', '[calm] The oat biscuits.')
    expect(asks.at(-1)).toContain('Oat biscuits cost less.')
  })
  it('and of no other agent, nor beside an order', async () => {
    await biscuits(); await say('What does shop do now?', '[calm] Shop sorts the coats.')
    expect(asks.at(-1)).not.toContain('Oat biscuits cost less.')
    await say('Tell shop to stop.'); expect(asks.at(-1)).not.toContain('Oat biscuits cost less.')
  })
})

describe('nobody is said not to have told it before code has looked in what they wrote', () => {
  const OLD = 'Ginger biscuits keep longer. Oat biscuits cost less.'
  const talkOf = async (isVi: boolean): Promise<void> => {
    reader.write(bakery, 'agent', OLD)
    for (const one of ['The tins are washed.', 'The stand is booked.']) reader.write(bakery, 'agent', one)
    talk.changed(); await say(isVi ? 'Bakery đang làm gì vậy?' : 'What does bakery do now?', isVi ? '[calm] Bakery giữ quầy rồi.' : '[calm] Bakery booked the stand.')
  }
  it.each([
    ['Which ones cost less?', "Bakery hasn't said which costs less.", 'The oat biscuits cost less.'], ['Which ones cost less?', "I don't know which costs less.", 'The oat biscuits cost less.'], ['Which ones cost less?', 'Nobody has said which costs less.', 'The oat biscuits cost less.'],
    ['Which ones cost less?', "Bakery booked the stand, but it hasn't said which costs less.", 'The oat biscuits cost less.'], ['Which ones cost less?', "Bakery booked the stand. It isn't known which costs less.", 'The oat biscuits cost less.'],
    ['Loại nào rẻ hơn?', 'Bakery chưa nói loại nào rẻ hơn.', 'Bánh yến mạch rẻ hơn.'], ['Loại nào rẻ hơn?', 'Chưa rõ loại nào rẻ hơn.', 'Bánh yến mạch rẻ hơn.'],
  ])('"%s" "%s" "%s"', async (words, first, then) => {
    await talkOf(/nào/u.test(words)); const said = await sayAnew(words, `[calm] ${first}`, `[calm] ${then}`)
    expect(asks.at(-1)).toContain('Oat biscuits cost less.')
    expect(said).toContain(then); expect(said).not.toContain(first)
  })
  it('and where nothing more is there, it is said at once, with no second look by the model', async () => {
    await say('What does bakery do now?', '[calm] Nothing yet.'); const n = asks.length
    expect(await say('Which ones cost less?', "[calm] Bakery hasn't said which costs less.")).toContain("Bakery hasn't said which costs less.")
    expect(asks.length).toBe(n + 1)
  })
})

// "Which tea should it have?" "And the other one?" "Nothing else. Only this one: which tea should it have?" (2026-12-31).
describe('"And the other one?" to a question that has not said what there is to choose', () => {
  const tea = (is: 'en' | 'vi' = 'en'): Decision => (is === 'en' ? asked(bakery, 'Which tea for the stand?', ['Mint tea', 'Lemon tea'], 'The tea stand draft is ready. Which tea should it have?', 'tea stand', { yes: undefined })
    : asked(bakery, 'Quầy trà dùng trà nào?', ['Trà bạc hà', 'Trà chanh'], 'Bản nháp quầy trà xong rồi. Dùng trà nào?', 'quầy trà', { yes: undefined }))
  const card = (): Decision => asked(garden, 'Close-up or wide view?', ['Close-up', 'Wide view'], 'The postcard needs a picture: the close-up or the wide view?', 'postcard', { yes: undefined })
  const put = async (d: Decision): Promise<void> => { talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500) }
  const TWO = '[calm] Mint is cheaper, and lemon keeps longer.'
  it.each([['And the other one?', false], ['the other one?', false], ['What about the other one?', false], ['And the other one', false], ['And the other one?', true], ['What about the other one?', true]])('is of its options, and of no other question: "%s", with another that waits: %s', async (words, isMore) => {
    const its = tea(); if (isMore) card()
    await put(its)
    expect(await say(words, TWO)).toBe(TWO.replace('[calm] ', ''))
    expect(asks.at(-1)).toContain(`"Mint tea" and "Lemon tea", of ${its.id}`)
    expect(devices.sends).toEqual([])
  })
  it.each(['Còn cái kia?', 'Thế còn cái kia thì sao?'])('in Vietnamese: "%s"', async (words) => {
    const its = tea('vi'); await put(its)
    await say(words, '[calm] Bạc hà rẻ hơn, chanh để được lâu.')
    expect(asks.at(-1)).toContain(`"Trà bạc hà" and "Trà chanh", of ${its.id}`)
  })
  it('and where they were hearing of one question after another, it is the next', async () => {
    const first = asked(shop, 'Circles or squares?', ['Circles', 'Squares'], 'The coat checks are ready. Circles or squares?', 'coat checks', { yes: undefined })
    const its = tea(); card()
    await put(first); await say('Circles.'); await put(its)
    expect(await say('And the other one?')).toMatch(/postcard/i)
  })
  it.each(['What else?', 'And the others?'])('and "%s" still asks what else waits', async (words) => { await put(tea()); expect(await say(words)).toMatch(/^Nothing else\./) })
})

describe('what is asked of one option is told of that one', () => {
  const put = async (d: Decision): Promise<void> => { talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500) }
  const menu = (is: 'en' | 'vi' = 'en'): Decision => (is === 'en' ? asked(shop, 'Folded or flat?', ['Folded', 'Flat'], 'Menu card: folded or flat?', 'menu card', { yes: undefined }) : asked(shop, 'Gấp đôi hay để phẳng?', ['Gấp đôi', 'Để phẳng'], 'Thực đơn: gấp đôi hay để phẳng?', 'thực đơn', { yes: undefined }))
  // "The flat one is the other option, so is that your pick?": they had asked what there is to it (2026-12-31).
  it.each(['And the flat one?', 'What about the flat one?', 'And flat?', 'How about the flat one?', 'So the flat one?'])('"%s" is no choice, and the model is told which one', async (words) => {
    const d = menu(); await put(d)
    expect(await say(words, '[calm] It needs no crease.')).toBe('It needs no crease.')
    expect(asks.at(-1)).toContain(`With this they mean "Flat", of ${d.id}`)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it.each([['The flat one is the other option, so is that your pick for the menu card?', 'Nobody has said anything of it.'], ['So, flat?', 'Nobody has said anything of it.'], ['It needs no crease. Is that your pick?', 'It needs no crease.']])('and is not asked back whether they choose it: "%s"', async (answer, is) => {
    const d = menu(); await put(d)
    expect(await say('And the flat one?', `[calm] ${answer}`)).toBe(is)
    expect(devices.sends).toEqual([])
    // It still waits, and is chosen as before.
    await say('The flat one.'); expect(devices.sends).toHaveLength(1)
  })
  // The reader of claims took that out as said done, twice, and they heard "I have no answer to that."
  describe('that nobody has said anything of it', () => {
    beforeAll(() => { takesOut = /^(?:Nobody has said|It is folded)/ }); afterAll(() => { takesOut = undefined })
    it.each([['Nobody has said anything about the flat one.', "Nobody has said anything about the flat one. I'm asking shop."], ['It is folded now.', 'Nobody has said anything of it.']])('is heard: "%s"', async (answer, is) => { await put(menu()); expect((await say('And the flat one?', `[calm] ${answer}`)).replace('Let me look that up. ', '')).toBe(is) })
  })
  it('in Vietnamese', async () => {
    const d = menu('vi'); await put(d)
    expect(await say('Còn để phẳng thì sao?', '[calm] Vậy chọn để phẳng hả?')).toBe('Chưa ai nói gì về cái đó.')
    expect(asks.at(-1)).toContain(`With this they mean "Để phẳng", of ${d.id}`)
  })
})
describe('"And the other one?" is of what was just told, and never of what is settled', () => {
  const seeds = (): Decision => {
    const old = asked(garden, 'Bee or butterfly for the sign?', ['Bee', 'Butterfly'], 'Garden sign: bee or butterfly?', 'garden sign'); decisions.close(old.id, 'typed', { call: 1 })
    asked(shop, 'Oak or steel?', ['Oak', 'Steel'], 'Shop sign: oak or steel?', 'shop sign')
    const d = asked(garden, 'Sweet peas or marigolds?', ['Sweet peas', 'Marigolds'], 'School greenhouse seeds: sweet peas or marigolds?', 'greenhouse seeds', { yes: undefined }); talk.changed()
    return d
  }
  it.each([['And the other one?', /^Do you mean the sweet peas, or the marigolds\?$/], ['the other one?', /^Do you mean the sweet peas, or the marigolds\?$/]])('"%s" behind the two that wait', async (words, back) => {
    const d = seeds()
    await say('So what are the two choices for garden?', '[calm] Sweet peas or marigolds for the school greenhouse seed packet, and garden needs your pick before 12:32.')
    expect(await say(words, '[calm] The other one is bee or butterfly.')).toMatch(back)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    // "What about the marigolds?" asks of them; their name alone is the pick.
    expect(await say('The marigolds?', '[calm] They flower longer.')).toBe('They flower longer.')
    expect(asks.at(-1)).toContain(`With this they mean "Marigolds", of ${d.id}`); expect(devices.sends).toEqual([])
    await say('The marigolds.'); expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[garden.id, 'Marigolds']])
  })
  // Garden had only written of them, and no question of its was open: the model went back to a sign that was settled (2026-12-31).
  it.each([
    ['Sweet peas or marigolds for the school greenhouse seed packet, and garden needs your pick before 12:32.', 'Do you mean the sweet peas, or the marigolds?'],
    ['Garden asks: sweet peas or marigolds?', 'Do you mean the sweet peas, or the marigolds?'],
    ['It is about the seed packet: sweet peas, or marigolds.', 'Do you mean the sweet peas, or the marigolds?'],
  ])('and where nothing of it is open, of the two in what it said: "%s"', async (told, back) => {
    decisions.close(asked(garden, 'Bee or butterfly for the sign?', ['Bee', 'Butterfly'], 'Garden sign: bee or butterfly?', 'garden sign').id, 'typed', { call: 1 })
    reader.write(garden, 'agent', 'Sweet peas or marigolds for the seed packet?'); talk.changed()
    await say('So what are the two choices for garden?', `[calm] ${told}`)
    expect(await say('And the other one?', '[calm] The other one is bee or butterfly, for the old choice. Which did you mean?')).toBe(back)
    // No question of an agent's is open that it could answer: they are asked whom it is for, and it goes with their yes.
    expect(await say('The marigolds, then.', '[calm] They flower longer.')).toBe('The marigolds: should I tell garden?')
    yesTo = 0; expect(devices.sends).toEqual([]); await say('Yes.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[garden.id, 'The marigolds']])
  })
  // "Do you mean the garden's sign was bee, or the butterfly?" (2027-01-01)
  it.each(["Garden's packet is sweet peas or marigolds.", 'You pick sweet peas or marigolds.', 'Garden needs sweet peas or marigolds.'])('and what only leads up to them is no part of the first: "%s"', async (told) => {
    await say('So what are the two choices for garden?', `[calm] ${told}`)
    expect(await say('And the other one?', '[calm] Which did you mean?')).toBe('Do you mean the sweet peas, or the marigolds?')
  })
  it.each(['Bee or butterfly for the sign, and you picked butterfly.', "Garden's sign was bee or butterfly, and you chose butterfly."])('where one of them is picked the other one is no riddle, and the model tells of it: "%s"', async (told) => {
    await say('So what are the two choices for garden?', `[calm] ${told}`)
    expect(await say('And the other one?', '[calm] The other one was the bee.')).toBe('The other one was the bee.')
  })
  const two = async (q: string, told: string, other = 'And the other one?'): Promise<void> => { reader.write(garden, 'agent', 'Sweet peas or marigolds for the seed packet?'); talk.changed(); await say(q, told); await say(other, '[calm] Which did you mean?') }
  it('a no to it sends nothing, and it is not asked again', async () => {
    await two('So what are the two choices for garden?', '[calm] Sweet peas or marigolds for the seed packet.')
    await say('The marigolds.'); yesTo = 1; expect(await say('No.')).not.toMatch(/should I tell/); expect(devices.sends).toEqual([])
  })
  it.each(['The marigolds?', 'The marigolds were nice.', 'Not the marigolds.'])('and a question, a remark or a no is no pick of one: "%s"', async (words) => {
    await two('So what are the two choices for garden?', '[calm] Sweet peas or marigolds for the seed packet.')
    expect(await say(words, '[calm] They flower longer.')).toBe('They flower longer.'); expect(devices.sends).toEqual([])
  })
  it('in Vietnamese too', async () => {
    await two('Garden có hai lựa chọn nào?', '[calm] Đậu thơm hay cúc vạn thọ cho gói hạt.', 'Còn cái kia thì sao?')
    expect(await say('Cúc vạn thọ đi.', '[calm] Nó nở lâu hơn.')).toBe('Cúc vạn thọ: nhắn garden nhé?'); expect(devices.sends).toEqual([])
  })
  it('and where nobody was named, whom it is for is asked', async () => {
    await two('What goes with the blue pot?', '[calm] Sweet peas or marigolds.')
    expect(await say('The marigolds.', '[calm] They flower longer.')).toBe('The marigolds: who should I tell?'); expect(devices.sends).toEqual([])
  })
  it.each(['Garden.', 'Tell garden.', 'Ask garden, please.', "It's for garden."])('and "%s" to that has it go there', async (words) => {
    await two('What goes with the blue pot?', '[calm] Sweet peas or marigolds.'); await say('The marigolds.')
    await say(words)
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[garden.id, 'The marigolds']])
  })
  // What came behind it nobody had heard, and the marigolds were gone (the review, 2027-01-01).
  it.each(['Tell garden to…', 'Tell garden to', 'Ask garden for the', 'Garden is', 'Tell garden to send this.', 'Ask garden for it.', 'Bảo garden gửi cho em.', 'Nhắn garden nói với em.'])('"%s" is more than whom, and sends nothing of the marigolds', async (words) => {
    await two('What goes with the blue pot?', '[calm] Sweet peas or marigolds.'); await say('The marigolds.')
    await say(words); expect(devices.sends.filter(({ text }) => /marigolds/iu.test(text))).toEqual([])
  })
  it('nor where its name is not sure', async () => {
    await two('What goes with the blue pot?', '[calm] Sweet peas or marigolds.'); await say('The marigolds.')
    talk.line({ heard: { id: 'shaky', text: 'Tell garden.', unsure: ['garden'] } }); await pass(1_000); expect(devices.sends).toEqual([])
  })
  it('and so in Vietnamese', async () => {
    await two('So what are the two choices for garden?', '[calm] Sweet peas or marigolds for the seed packet.'); await say('The marigolds.')
    expect(await say('Không, cái kia.')).toBe('Sweet peas: nhắn garden nhé?'); expect(devices.sends).toEqual([])
  })
  it('so in Vietnamese', async () => {
    await two('Chậu xanh hợp với gì?', '[calm] Đậu thơm hay cúc vạn thọ.', 'Còn cái kia thì sao?')
    expect(await say('Cúc vạn thọ đi.')).toBe('Cúc vạn thọ: nhắn cho ai đây?'); await say('Nhắn garden đi.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[garden.id, 'Cúc vạn thọ']])
  })
  it('but what has more in it is no such answer', async () => {
    await two('What goes with the blue pot?', '[calm] Sweet peas or marigolds.'); await say('The marigolds.')
    await say('What is garden doing?', '[calm] It is at the packet.'); expect(devices.sends).toEqual([])
  })
  it.each(['No, the sweet peas.', 'The sweet peas.', 'Actually, the sweet peas.', 'No, the other one.', 'The other one.', 'Not the marigolds, the sweet peas.'])('and "%s" to the one offered has the other one offered', async (words) => {
    await two('So what are the two choices for garden?', '[calm] Sweet peas or marigolds for the seed packet.'); await say('The marigolds.')
    expect(await say(words)).toBe('The sweet peas: should I tell garden?'); expect(devices.sends).toEqual([])
    yesTo = 0; await say('Yes.'); expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['The sweet peas'])
  })
  it('what tells of no two is the model\'s to answer', async () => {
    await say('What is garden doing?', '[calm] Garden is at the seed packet, and whether it rains or not it goes on.')
    expect(await say('And the other one?', '[calm] There is only the packet.')).toBe('There is only the packet.')
  })
})

// "Do you mean the cloth pouch at five, or the wooden case at nine?", "The cloth pouch, then.": they heard advice, nothing went, and nobody told them (real Pro, 2027-01-01).
describe('behind "Do you mean A, or B?" the name of one is the pick', () => {
  const put = async (d: Decision): Promise<void> => { talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500) }
  const which = async (isVi = false, more: object = {}): Promise<Decision> => {
    const [q, options, topic] = isVi ? ['Hộp diều dùng túi vải hay hộp gỗ?', ['Túi vải', 'Hộp gỗ'], 'hộp diều'] as const : ['Kite kit packaging: cloth pouch, or wooden case?', ['Cloth pouch', 'Wooden case'], 'kite kit packaging'] as const
    const d = asked(shop, q, [...options], q, topic, { yes: undefined, ...more }); await put(d)
    await say(isVi ? 'Cái nào dễ mang hơn?' : 'Which would be easier for a child to carry?', isVi ? '[calm] Túi vải nhẹ hơn hộp gỗ.' : '[calm] The cloth pouch, lighter than the wooden case.')
    expect(await say(isVi ? 'Còn cái kia thì sao?' : 'What about the other one?', '[calm] Which did you mean?')).toMatch(isVi ? /túi vải.*hộp gỗ/iu : /^Do you mean the cloth pouch, or the wooden case\?$/)
    return d
  }
  it.each([['The cloth pouch, then.', 'Cloth pouch'], ["Let's go with the cloth pouch.", 'Cloth pouch'], ['OK, the cloth pouch.', 'Cloth pouch'], ['The cloth pouch.', 'Cloth pouch'], ['Wooden case.', 'Wooden case'], ['Then the wooden case, please.', 'Wooden case'],
    ['Túi vải đi.', 'Túi vải'], ['Vậy túi vải nhé.', 'Túi vải'], ['Hộp gỗ.', 'Hộp gỗ'], ['Ừ, túi vải.', 'Túi vải']])('"%s" goes', async (words, option) => {
    await which(/[^\u0000-\u024f]/u.test(option) || option.startsWith('Túi'))
    const said = await say(words, '[calm] It fits the budget.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[shop.id, expect.stringContaining(option)]])
    expect(said).not.toContain('It fits the budget')
  })
  it.each(['I mean the cloth pouch.', 'I meant the cloth pouch, sorry.', 'The cloth pouch, I mean.', 'Maybe the cloth pouch.', 'No, the cloth pouch.'])('"%s" is asked back once, and a yes sends it', async (words) => {
    await which()
    expect(await say(words, '[calm] It fits the budget.')).toMatch(/cloth pouch.*to Shop\?$/i)
    yesTo = 0; expect(devices.sends).toEqual([]); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['The wooden case?', 'And the wooden case?', 'Not the wooden case.'])('"%s" still asks of it, and chooses nothing', async (words) => {
    await which()
    expect(await say(words, '[calm] It is sturdier.')).toBe('It is sturdier.')
    expect(devices.sends).toEqual([])
  })
  it.each(['The cloth pouch, then.', 'I mean the cloth pouch.'])('one that buys is read back once, and goes at their yes: "%s"', async (words) => {
    const q = 'Kite kit samples: buy the cloth pouch at $5, or the wooden case at $9?'
    const d = asked(shop, q, ['Buy the cloth pouch at $5', 'Buy the wooden case at $9'], q, 'kite kit samples', { yes: undefined, kind: 'spend' }); await put(d)
    await say('Which would be easier for a child to carry?', '[calm] The cloth pouch, lighter than the wooden case.'); await say('What about the other one?', '[calm] Which did you mean?')
    expect(await say(words, '[calm] It fits the budget.')).toMatch(/cloth pouch at \$5.*\?$/i)
    yesTo = 0; expect(devices.sends).toEqual([]); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('what was only read back has not gone, in the same talk as an order that did', async () => {
    await say('Tell shop to reserve the red trailer.'); expect(devices.sends).toHaveLength(1)
    await which(); await say('I mean the cloth pouch.', '[calm] It fits the budget.')
    expect(await say('Did Shop get that?')).toMatch(/^shop doesn't have that yet\. Cloth pouch.*to shop\?$/i); expect(devices.sends).toHaveLength(1)
    yesTo = 0; await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0]).slice(1)).toEqual([expect.stringContaining('Cloth pouch')])
  })
  // "Did Shop get that?", "Shop has it.": what Shop had was an order of twelve minutes before, in another talk.
  it('"Did Shop get that?" is of this talk, where nothing went in it: they are asked whether it is to go', async () => {
    await say('Tell shop to reserve the red trailer.'); expect(devices.sends).toHaveLength(1)
    talk.line({ over: 'silence' }); await pass(12 * 60_000); talk.line({ touch: 'talk' }); await pass(50)
    await which(); await say('The cloth pouch?', '[calm] It fits the budget.')
    const said = await say('Did Shop get that?')
    expect(said).toMatch(/^shop doesn't have that yet\. Cloth pouch for.*to shop\?$/)
  })
})
// Shop had just got "Hare", and "Which animal was the other one?" got the turtle of an older question (real Pro, 2027-01-01).
describe('right behind a pick "the other one" is the other way of that question', () => {
  const flag = async (isVi = false): Promise<Decision> => {
    const badge = asked(shop, 'Turtle or crab for the coral reef badge?', ['Turtle', 'Crab'], 'Coral reef badge: turtle or crab?', 'coral reef badge'); decisions.close(badge.id, 'typed', { call: 1 })
    const d = isVi ? asked(shop, 'Cờ dùng hình cáo hay hình thỏ?', ['Hình cáo', 'Hình thỏ'], 'Cờ quầy cần một hình. Cáo hay thỏ?', 'cờ quầy', { yes: undefined }) : asked(shop, 'Fox or hare for the stall flag?', ['Fox', 'Hare'], 'The stall flag needs a symbol. Fox, or hare?', 'stall flag', { yes: undefined })
    talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500)
    await say(isVi ? 'Hình thỏ.' : 'Hare.'); expect(devices.sends).toHaveLength(1)
    return d
  }
  it.each(['Which animal was the other one?', 'What was the other one?', 'And which one was the other?', 'What was the other option again?', "What's the other choice?"])('"%s" is told by code', async (words) => {
    await flag()
    expect(await say(words, '[calm] The turtle, for the coral reef badge.')).toBe('Fox. You picked hare.')
    expect(devices.sends).toHaveLength(1)
  })
  it('also with a question about what went in between, and in Vietnamese', async () => {
    await flag(); await say('What did you just tell Shop?')
    expect(await say('Which animal was the other one?', '[calm] The turtle.')).toBe('Fox. You picked hare.')
  })
  it.each(['Cái kia là gì?', 'Còn hình kia là hình gì?', 'Lựa chọn còn lại là gì vậy?'])('"%s" too', async (words) => {
    await flag(true)
    expect(await say(words, '[calm] Rùa.')).toBe('Hình cáo. Vừa chọn hình thỏ.')
  })
  it.each([['Which trams go to the harbor?', 'Two do. The green one is the faster.'], ['What does garden do?', 'It draws the sign, and one more is done.']])('but not once they had asked of something else: "%s"', async (words, told) => {
    await flag(); await say(words, `[calm] ${told}`)
    expect(await say("What's the other one?", '[calm] The red one.')).toBe('The red one.')
  })
  it.each(["What's good about the other one?", 'Why not the other one?', 'Would the other one be cheaper?', 'And the other one?', 'Is that easy to draw?', 'Why did it ask me?'])('"%s" is the model\'s, and it is told which that is', async (words) => {
    await flag(); await say(words, '[calm] It is easier to draw.')
    expect(asks.at(-1)).toContain('"The other one" is "Fox"'); expect(devices.sends).toHaveLength(1)
  })
  it.each(['Which agent is the other one?', 'What is the other one doing?', 'What time is it?'])('but "%s" is not', async (words) => {
    await flag()
    expect(await say(words, '[calm] No idea.')).not.toMatch(/^Fox/)
  })
  it('and once another question is before them, it is of that one', async () => {
    await flag()
    const d = asked(garden, 'Oak or steel?', ['Oak', 'Steel'], 'Garden sign: oak or steel?', 'garden sign', { yes: undefined }); talk.changed(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500)
    expect(await say('Which was the other one?', '[calm] Oak or steel.')).not.toMatch(/^Fox/)
  })
})
describe('a question that Chief told of in its own words, while they talk of it, is the one they answer', () => {
  const TOLD = '[calm] Garden wants to know which picture for the postcard: the white orchid close-up or the wide garden view.', WHAT = 'Okay, what does garden want?'
  const alone = async (isVi = false): Promise<Decision> => {
    const spoken = isVi ? 'Bưu thiếp dùng ảnh cận hoa lan hay ảnh toàn khu vườn?' : 'Which picture for the postcard, the white orchid close-up or the wide garden view?'
    const d = asked(garden, spoken, isVi ? ['Ảnh cận hoa lan', 'Ảnh toàn khu vườn'] : ['White orchid close-up', 'Wide garden view'], spoken, isVi ? 'ảnh bưu thiếp' : 'postcard picture', isVi ? { why: 'Nhìn nhẹ mắt hơn.' } : {})
    talk.changed(); await pass(500)
    return d
  }
  it.each([['The close-up then.', 'The close-up it is.'], ['The close-up then.', 'Going with the close-up.'], ['The wide view, then.', 'Okay, the wide view.'], ["Let's take the close-up.", 'Great, the close-up then.']])('"%s": it is before the model, and "%s" with nothing sent is not said', async (words, claim) => {
    const d = await alone()
    await say(WHAT, TOLD); await say('And why does it ask?', '[calm] The printer needs one picture.')
    const from = asks.length, said = await say(words, `[calm] ${claim}`)
    expect(asks[from]).toContain(`They were just asked ${d.id}`)
    expect([said.includes(claim), said.startsWith('Shall I tell garden:'), devices.sends]).toEqual([false, true, []])
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('and in Vietnamese', async () => {
    const d = await alone(true)
    await say('Garden cần gì vậy?', '[calm] Garden hỏi bưu thiếp dùng ảnh nào: cận hoa lan hay toàn khu vườn.'); await say('Sao vậy?', '[calm] Nhà in chỉ cần một ảnh.')
    const from = asks.length, said = await say('Vậy ảnh cận hoa lan đi.', '[calm] Vậy là ảnh cận hoa lan nhé.')
    expect(asks[from]).toContain(`They were just asked ${d.id}`)
    expect(said).not.toContain('Vậy là')
  })
  it.each(['The second one.', 'The other one then.', 'The first.'])('"%s" is none of it by itself, where two things were told', async (words) => {
    const d = await alone()
    await say(WHAT, '[calm] The close-up or the wide view for the postcard, and glossy or matte for the paper.')
    const from = asks.length; await say(words, '[curious] Which one?')
    expect(asks.slice(from).join()).not.toContain(`They were just asked ${d.id}`)
    expect(devices.sends).toEqual([])
  })
  it.each(['So what do you suggest?', 'Any suggestions?', 'What do you think?', 'What would you recommend?', 'Any ideas?', 'And what is your suggestion?'])('"%s" asks for the one that Chief would take, with its reason', async (words) => {
    await alone(); await say(WHAT, TOLD); await say('And why does it ask?', '[calm] The printer needs one picture.')
    expect(await say(words, '[calm] Hm.')).toMatch(/white orchid close-up.*lighter/i)
  })
  it.each(['Em đề xuất gì?', 'Có gợi ý gì không?', 'Em nghĩ sao?', 'Em chọn cái nào?', 'Theo em thì sao?'])('so does "%s"', async (words) => {
    await alone(true); await say('Garden cần gì vậy?', '[calm] Garden hỏi bưu thiếp dùng ảnh nào: cận hoa lan hay toàn khu vườn.')
    expect(await say(words, '[calm] Hừm.')).toMatch(/cận hoa lan/i)
  })
  it('"Em đã chọn cái nào rồi?" is of what Chief took for them', async () => {
    await alone(true); await say('Garden cần gì vậy?', '[calm] Garden hỏi bưu thiếp dùng ảnh nào: cận hoa lan hay toàn khu vườn.')
    expect(await say('Em đã chọn cái nào rồi?')).toBe('Chưa tự quyết gì cả.')
  })
  describe('a question of theirs about it gets its answer, and the question is not read out for it', () => {
    const OWN = '[calm] It needs your pick by noon — the white orchid close-up, pale and soft, or the wide garden view, more colour.', CARD_ = 'Which picture for the postcard, the white orchid close-up or the wide garden view?'
    const VI = 'Bưu thiếp dùng ảnh cận hoa lan hay ảnh toàn khu vườn?', OWN_VI = '[calm] Garden cần chọn ảnh trước trưa: ảnh cận hoa lan thì nhẹ, hay ảnh toàn khu vườn thì nhiều màu.'
    it.each([
      ['Which picture has more colour?', 'The wide garden view, though small print is hard to read on it.'],
      ['Is the close-up sharp enough?', 'Yes, the close-up is sharp at that size.'],
      ['How big is the postcard?', 'The postcard is six inches wide.'],
    ])('told in words of its own, "%s": what the model answers is heard, and ends there', async (words, answer) => {
      await alone(); await say(WHAT, OWN)
      expect(await say(words, `[calm] ${answer}`)).toBe(answer)
      expect(devices.sends).toEqual([])
    })
    it.each(['What did it ask?', 'What did garden ask?', 'What was the question again?', 'What does it want?', 'What does garden want to know?', 'Who asks that?', 'What is it asking about?'])('"%s" is of the question itself, and that is its answer: nobody is asked', async (words) => {
      const d = await alone(); await say(WHAT, OWN)
      const said = await say(words, '[calm] The white orchid close-up, or the wide garden view?')
      expect([said, devices.sends.length, decisions.get(d.id)?.how]).toEqual([expect.stringMatching(/the white orchid close-up,? or the wide garden view\?$/i), 0, undefined])
    })
    it.each(['Nó hỏi gì vậy?', 'Câu hỏi là gì?', 'Garden muốn biết gì?'])('and in Vietnamese: "%s"', async (words) => {
      await alone(true); await say('Garden cần gì vậy?', OWN_VI)
      expect([await say(words, `[calm] ${VI}`), devices.sends.length]).toEqual([expect.stringMatching(/ảnh cận hoa lan hay ảnh toàn khu vườn\?$/), 0])
    })
    it.each(['What do you mean?', 'So, the close-up?'])('"%s", asked back by the model, is not that question: nobody is asked', async (back) => {
      await alone(); await say(WHAT, OWN); await say('Which picture is sharper?', `[curious] ${back}`)
      expect(devices.sends).toEqual([])
    })
    it.each(['What time does the library open?', 'Which market is open on Sunday?'])('"%s" is of something else, and goes to no agent', async (words) => {
      await alone(); await say(WHAT, OWN); await say(words, `[curious] ${CARD_}`)
      expect(devices.sends).toEqual([])
    })
    it('so it is in Vietnamese', async () => {
      await alone(true); await say('Garden cần gì vậy?', OWN_VI)
      expect(await say('Ảnh nào nhiều màu hơn?', '[calm] Ảnh toàn khu vườn nhiều màu hơn.')).toBe('Ảnh toàn khu vườn nhiều màu hơn.')
    })
    it.each([true, false])('where the model only reads the question again, its agent is asked at once (read out before: %s)', async (isRead) => {
      const d = await alone()
      if (isRead) { talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500) } else await say(WHAT, OWN)
      const said = await say('Which picture is sharper?', `[curious] ${CARD_}`)
      expect(said).toMatch(/I'm asking garden\.$/i)
      expect(said).not.toContain('?')
      expect(devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]])).toEqual([[garden.id, 'Which picture is sharper?']])
      expect(decisions.get(d.id)?.how).toBeUndefined()
    })
    it('in Vietnamese as well', async () => {
      await alone(true); await say('Garden cần gì vậy?', OWN_VI)
      const said = await say('Ảnh nào nét hơn?', `[curious] ${VI}`)
      expect([said.endsWith('Để hỏi garden.'), said.includes('?'), devices.sends.length]).toEqual([true, false, 1])
    })
    it('what garden wrote of it before is looked for first, and no agent is asked where it tells that', async () => {
      await alone(); reader.write(garden, 'agent', 'The close-up picture is the sharper one, 600 dots to the inch.')
      await say(WHAT, OWN)
      const said = await sayAnew('Which picture is sharper?', `[curious] ${CARD_}`, '[calm] The close-up is sharper.')
      expect([said.endsWith('The close-up is sharper.'), said.includes('?'), devices.sends]).toEqual([true, false, []])
    })
    it.each(['Read me the question again.', 'What was the question?', 'What are the options?', 'Say that again?', 'What does garden want from me?'])('only where they ask for it is it read: "%s"', async (words) => {
      const d = await alone(); talk.line({ touch: 'next', decision: d.id }); await pass(3_000); heardAll(); await pass(500)
      expect(await say(words, `[curious] ${CARD_}`)).toMatch(/close-up.*wide garden view/i)
      expect(devices.sends).toEqual([])
    })
    it('of one that they have not heard yet the question still comes behind the answer', async () => {
      await alone()
      expect(await say('Is the postcard picture sharp enough?', '[calm] The postcard picture is sharp enough.')).toContain(CARD_)
    })
  })
  it.each(['So what do you suggest?', 'Any ideas?'])('"%s" is a wish for an idea where no question is talked of', async (words) => {
    await alone(); expect(await say(words)).toMatch(/^Nothing good enough yet/)
    await say(WHAT, TOLD); await say('What does shop do now?', '[calm] Shop sorts the coats.'); expect(await say(words)).toMatch(/^Nothing good enough yet/)
  })
  it.each(['What should we do next?', 'Any other ideas?', 'Give me a new idea.'])('and "%s" always is', async (words) => {
    await alone(); await say(WHAT, TOLD)
    expect(await say(words)).toMatch(/^Nothing good enough yet/)
  })
  it('"The other one then." is of it behind the one that Chief would take', async () => {
    const d = await alone()
    await say(WHAT, TOLD); await say('Which one would you take?')
    const from = asks.length; await say('The other one then.', '[calm] The wide view it is.')
    expect(asks.slice(from).join()).toContain(`They were just asked ${d.id}`)
  })
  it('"Okay, I will wait." settles nothing, though to wait is one of the two', async () => {
    asked(garden, 'Print the map now, or wait for the new one?', ['Print it now', 'Wait for the new one'], 'Print the map now, or wait for the new one?', 'harbor map'); talk.changed(); await pass(500)
    expect(await say('I need a second to think.', '[calm] Okay, then I wait.')).toBe('Then I wait.')
  })
  it('what Chief would take is asked of that one, though another is before them', async () => {
    await scene()
    await say('What did garden write last?', '[calm] Garden wants to know which picture goes on the postcard.')
    expect(await say('Which would you take, and why?')).toContain('white orchid close-up')
  })
  it('it goes as they turn to another agent, and then nothing is said as done either', async () => {
    const d = await alone()
    await say(WHAT, TOLD); await say('What does shop do now?', '[calm] Shop sorts the coats.')
    const from = asks.length, said = await say('The close-up then.', '[calm] The close-up it is.')
    expect(asks[from]).not.toContain(`They were just asked ${d.id}`)
    expect([said.includes('it is'), devices.sends]).toEqual([false, []])
  })
})

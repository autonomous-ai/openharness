/** An order that names nobody goes to nobody (which.ts). Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { isOpenWhich, type Picked } from './which.js'

describe('the question to the model', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let given: string[], open: number, status: number
  beforeEach(() => {
    [given, open, status] = [[], 0.9, 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      given.push(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'open', logprob: Math.log(open) }, { token: 'shown', logprob: Math.log(1 - open) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (more: Partial<Picked> = {}) => isOpenWhich({ past: [{ heard: 'What time is it?', said: '[calm] Ten.' }], said: 'Tell them to stop.', to: 'Cleaner', wrote: 'Sort the\nshelves.', told: 'x'.repeat(300), others: Array.from({ length: 20 }, (_, i) => `Agent ${i}`), ...more }, model, new AbortController().signal)

  it('tells the talk, what they say, the agent picked with what was said last, and the names of fourteen others', async () => {
    await ask()
    expect(given[0]).toBe(['They said: "What time is it?"', 'Chief said: "Ten."', 'They say now: "Tell them to stop."', `Picked: Cleaner. They wrote to it last: "Sort the shelves.". It said last: "${'x'.repeat(200)}…"`, `Others: ${Array.from({ length: 14 }, (_, i) => `Agent ${i}`).join(', ')}`].join('\n'))
    await ask({ wrote: undefined, told: undefined })
    expect(given[1]).toContain('\nPicked: Cleaner\nOthers: ')
  })
  it('is open from 0.8 on, and not with no word in time', async () => {
    expect(await ask()).toBe(true)
    open = 0.79
    expect(await ask()).toBe(false)
    ;[open, status] = [0.99, 500]
    expect(await ask()).toBe(false)
  })
})

describe('in a talk', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, picked: Picked[], isOpen: boolean
  let mind: (text: string) => Promise<string>
  beforeEach(async () => {
    const book = new Book(folder())
    ;[reader, devices, voices, picked, isOpen] = [new FakeReader(), new FakeDevices(), 0, [], true]
    mind = async () => '<say></say>'
    for (const name of ['Cleaner', 'Docs', 'Shop']) reader.add(name)
    reader.write(reader.agents()[0]!, 'person', 'Sort the shelves.')
    reader.write(reader.agents()[0]!, 'agent', 'Half of them are sorted.')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    delivery = openDelivery({ reader, decisions, devices, isOpen: async (one) => { picked.push(one); return isOpen } })
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async (text) => ({ text: await mind(text), tokens: 1 }), close: async () => {} }, log: () => {} })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: `v${++voices}`, text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  const tells = (agents: string[], message = 'Stop.') => async (): Promise<string> => { await delivery.tell(talk.turn(), { agents, message, words: talk.turn()!.heard }); return '<say></say>' }
  const went = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)

  it('one that names nobody goes to nobody: they are asked which one, once, and it goes to that', async () => {
    mind = tells(['Cleaner'], 'Leave the top shelves.')
    expect(await say('Tell it to leave the top shelves.')).toBe('Who should I tell?')
    expect(went()).toEqual([])
    expect(picked).toEqual([{ past: [], said: 'Tell it to leave the top shelves.', to: 'Cleaner', wrote: 'Sort the shelves.', told: 'Half of them are sorted.', others: ['Docs', 'Shop'] }])
    mind = tells(['Shop'], 'Leave the top shelves.')
    expect(await say('Shop.')).toMatch(/^Sent to Shop!|Shop/)
    expect(went()).toEqual(['Shop: Leave the top shelves.'])
    expect(picked).toHaveLength(1)
  })
  it.each([['Tell it to go on.', 'Go on.', 'Who should I tell?'], ['Bảo nó dừng lại đi.', 'Dừng lại đi.', 'Nhắn ai dừng lại đây?'], ['Bảo nó làm tiếp đi.', 'Làm tiếp đi.', 'Nhắn cho ai đây?']])('"%s": what they want is in the question where it is a stop', async (words, message, asks) => {
    mind = tells(['Cleaner'], message)
    expect([await say(words), went()]).toEqual([asks, []])
  })
  it('where something shows whom they mean it goes at once', async () => {
    isOpen = false; mind = tells(['Cleaner'], 'Leave the top shelves.')
    expect(await say('Tell it to leave the top shelves.')).toContain('Cleaner')
    expect(went()).toEqual(['Cleaner: Leave the top shelves.'])
  })
  // "Bảo nó nghỉ tay đi.", as the first that was said, went to one that the model had picked: its judge had found something in that that showed whom (2027-01-01).
  it.each([['Tell it to stop.', 'Stop.', 'Who should I tell to stop?'], ['Tell it to take a break.', 'Take a break.', 'Who should I tell?'], ['Ask it how far it is.', 'How far are you?', 'Who should I tell?'], ['Bảo nó nghỉ tay đi.', 'Nghỉ tay đi.', 'Nhắn cho ai đây?']])('where nothing at all shows it, no model has a say: "%s"', async (words, message, asks) => {
    isOpen = false; mind = tells(['Cleaner'], message)
    expect([await say(words), went(), picked]).toEqual([asks, [], []])
    mind = tells(['Shop'], message)
    await say('Shop.')
    expect(went()).toEqual([`Shop: ${message}`])
  })
  it.each(['How is Docs?', 'Tell Docs to draw a door.'])('and with one spoken of, "%s", it is that one', async (first) => {
    isOpen = false; mind = first.startsWith('How') ? async () => '<say>Docs is at the doors.</say>' : tells(['Docs'], 'Draw a door.')
    await say(first); const from = went().length
    mind = tells(['Docs'], 'Take a break.')
    await say('Tell it to take a break.')
    expect(went().slice(from)).toEqual(['Docs: Take a break.'])
  })
  it('"them", with nobody just spoken of, needs no model to say so; with one just spoken of it is that one', async () => {
    isOpen = false; mind = tells(['Cleaner'])
    expect(await say('Tell them to stop.')).toBe('Who should I tell to stop?')
    expect([went(), picked]).toEqual([[], []])
    mind = tells(['Shop'])
    await say('Shop.')
    mind = tells(['Shop'], 'Start again.')
    await say('Tell them to start again.')
    expect(went()).toEqual(['Shop: Stop.', 'Shop: Start again.'])
  })
  it.each([
    ['Docs and Shop still have the old colours.', 'Tell them to take the new ones.'], ['Docs với Shop còn để màu cũ.', 'Kêu tụi nó lấy màu mới đi.'], ['Docs and Shop still have the old colours.', 'Tell both to take the new ones.'],
  ])('after "%s" whom they mean with "%s" is known: told one by one both get it, and nobody is asked which', async (first, order) => {
    await say(first)
    mind = async () => { for (const agent of ['Docs', 'Shop']) await delivery.tell(talk.turn(), { agents: [agent], message: 'Take the new ones.', words: talk.turn()!.heard }); return '<say></say>' }
    expect(await say(order)).not.toMatch(/Which one|agent nào|\?/u)
    expect([went(), picked]).toEqual([['Docs: Take the new ones.', 'Shop: Take the new ones.'], []])
  })
  it.each([['Tell Docs and Shop to sort the list.', 'Tell them to rest at noon.'], ['Nói Docs và Shop xếp lại danh sách.', 'Bảo tụi nó trưa thì nghỉ.']])('and so it is behind an order that went to both: "%s", "%s"', async (first, order) => {
    isOpen = false; mind = tells(['Docs', 'Shop'], 'Sort the list.')
    await say(first)
    isOpen = true; mind = async () => { for (const agent of ['Docs', 'Shop']) await delivery.tell(talk.turn(), { agents: [agent], message: 'Rest now.', words: talk.turn()!.heard }); return '<say></say>' }
    picked = []
    await say(order)
    expect([went().slice(2), picked]).toEqual([['Docs: Rest now.', 'Shop: Rest now.'], []])
  })
  it('where the model tells one of the two alone, it hears who the other is', async () => {
    let told: unknown
    await say('Docs and Shop still have the old colours.')
    mind = async () => { told = await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Take the new ones.', words: talk.turn()!.heard }); return '<say></say>' }
    await say('Tell them to take the new ones.')
    expect(told).toMatchObject({ ok: true, left: ['Shop'], leftAs: 'them' })
    expect(went()).toEqual(['Docs: Take the new ones.'])
  })
  it.each([['How is Shop?', 'Ask them how long it takes.'], ['How is Shop?', 'Tell it to go on.'], ['Shop sao rồi?', 'Hỏi nó bao lâu nữa xong.']])('after "%s", and nobody else in the last that was said, "%s" is for that one, whatever the model says', async (first, order) => {
    mind = async () => '<say>Shop has the list.</say>'
    await say(first)
    mind = tells(['Shop'], 'How long does it take?'); picked = []
    expect(await say(order)).not.toMatch(/Who should I tell|Nhắn cho ai/u)
    expect([went(), picked]).toEqual([['Shop: How long does it take?'], []])
  })
  // They had named two, or Chief's words held one that is also a name, and 9 of 24 such orders were asked "Who should I tell?" (2027-01-01).
  const LATER: Array<[string, string, string]> = [
    ['Did Docs get it from Shop?', 'Shop has sent it.', 'they named two, Chief one'], ['Is Docs done?', 'Not yet. Shop has the list now.', 'they named one, Chief another'],
    ['How is Shop?', 'Shop has the new docs ready.', 'a word that is a name too'], ['Shop gửi cho Docs chưa?', 'Shop gửi rồi.', 'in Vietnamese'],
  ]
  it.each(LATER.flatMap(([first, last, why]) => ['Tell it to add the prices.', 'Ask it how long it takes.', 'Have it add the prices.', 'Let it know the hall is free.', 'Bảo nó thêm giá vào.'].map((order) => [why, order, first, last] as const)))('a name left out is the agent of what Chief said last (%s): "%s"', async (_, order, first, last) => {
    mind = async () => `<say>${last}</say>`
    await say(first)
    let told = ''
    mind = async (text) => { told = text; return tells(['Shop'], 'Do as they said.')() }; picked = []
    expect(await say(order)).not.toMatch(/\?/u)
    expect([went(), picked]).toEqual([['Shop: Do as they said.'], []])
    expect(told).toContain('are Shop, the one that was just spoken of: do not ask which.')
  })
  it.each(['Shop waits for Docs.', 'Shop has the list. Docs wants to know the colour.'])('and they are asked where that names two: "%s"', async (last) => {
    mind = async () => `<say>${last}</say>`
    await say('How is Shop?')
    mind = tells(['Shop'], 'Add the prices.')
    expect(await say('Tell it to add the prices.')).toMatch(/\?$/u)
    expect(went()).toEqual([])
  })
  // The question stood there without its agent's name, and the model asked whom "it" was (2027-01-01).
  it.each(['Tell it to draw a pear.', 'Ask it for a line about a rug.', 'Tell them to draw a pear.', 'Bảo nó vẽ trái lê.'])('behind a question that names nobody it is the agent that asks: "%s"', async (order) => {
    const shop = reader.agents().find(({ name }) => name === 'Shop')!, asks = reader.write(shop, 'agent', 'Should the lamps be round?')
    decisions.add({ kind: 'yesno', agent: shop.id, message: asks.n, question: 'Should the lamps be round?', spoken: 'Should the lamps be round?', options: ['Yes, round', 'No, square'], pick: -1, why: '', facts: [] } as never)
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
    await devices.until(() => devices.clips.some(({ text }) => text.includes('lamps be round')))
    let told = ''
    mind = async (text) => { told = text; return tells(['Shop'], 'Draw a pear.')() }
    await say(order)
    expect(told).toContain('are Shop, the one that was just spoken of: do not ask which.')
    expect([went(), picked]).toEqual([['Shop: Draw a pear.'], []])
  })
  // Its question was open still, and others had come up since: "Tell it to stop." went to the one that had asked (2027-01-01).
  it.each([
    ['How are Cleaner and Docs?', 'Both are at work, and neither is through.', 'Tell it to stop.', true], ['How are Cleaner and Docs?', 'Both are at work, and neither is through.', 'Tell it to stop.', false],
    ['How are the other two?', 'Both are at work.', 'Ask it how long it takes.', true], ['Cleaner với Docs sao rồi?', 'Cả hai vẫn đang làm.', 'Bảo nó dừng lại.', true],
  ])('but not once others came up behind its question: "%s" "%s" "%s"', async (first, last, order, judged) => {
    const shop = reader.agents().find(({ name }) => name === 'Shop')!, asks = reader.write(shop, 'agent', 'Should the lamps be round?')
    decisions.add({ kind: 'yesno', agent: shop.id, message: asks.n, question: 'Should the lamps be round?', spoken: 'Should the lamps be round?', options: ['Yes, round', 'No, square'], pick: -1, why: '', facts: [] } as never)
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
    await devices.until(() => devices.clips.some(({ text }) => text.includes('lamps be round')))
    mind = async () => `<say>${last}</say>`
    await say(first)
    let told = ''; isOpen = judged
    mind = async (text) => { told = text; return tells(['Shop'], 'Stop.')() }
    expect(await say(order)).toMatch(/\?$/u)
    expect(told).not.toContain('the one that was just spoken of')
    expect(went()).toEqual([])
  })
  it('one that came up behind it, and is not named in the answer, is the one', async () => {
    const shop = reader.agents().find(({ name }) => name === 'Shop')!, asks = reader.write(shop, 'agent', 'Should the lamps be round?')
    decisions.add({ kind: 'yesno', agent: shop.id, message: asks.n, question: 'Should the lamps be round?', spoken: 'Should the lamps be round?', options: ['Yes, round', 'No, square'], pick: -1, why: '', facts: [] } as never)
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
    await devices.until(() => devices.clips.some(({ text }) => text.includes('lamps be round')))
    mind = async () => '<say>It is at work.</say>'
    await say('How is Docs?')
    mind = tells(['Docs'], 'Stop.')
    await say('Tell it to stop.')
    expect(went()).toEqual(['Docs: Stop.'])
  })
  // "How is Walnut?" of the day before made two of the one that was just spoken of: it heard both, and asked which.
  it('what was said the day before is not what was just spoken of', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-01-04T08:00:00Z') })
    try {
      mind = async () => '<say>All is well there.</say>'
      await say('How is Docs?')
      talk.line({ over: 'tap' }); vi.setSystemTime(Date.parse('2027-01-05T07:00:00Z')); talk.line({ touch: 'talk' })
      mind = async () => '<say>Shop has the list.</say>'
      await say('Who has the list?')
      let told = ''
      mind = async (text) => { told = text; return tells(['Shop'], 'Write down the hours.')() }
      await say('Tell them to write down the hours.')
      expect(told).toContain('are Shop, the one that was just spoken of: do not ask which.')
      expect(told).not.toContain('Those whom they mean')
      expect(went()).toEqual(['Shop: Write down the hours.'])
    } finally { vi.useRealTimers() }
  })
  it('"them" are still the two that they named, whatever Chief said of one', async () => {
    mind = async () => '<say>Docs is done.</say>'
    await say('How are Docs and Shop?')
    mind = async () => { for (const agent of ['Docs', 'Shop']) await delivery.tell(talk.turn(), { agents: [agent], message: 'Rest now.', words: talk.turn()!.heard }); return '<say></say>' }
    await say('Tell them to rest now.')
    expect(went()).toEqual(['Docs: Rest now.', 'Shop: Rest now.'])
  })
  it.each(['Which of the two is further along?', 'Can the first one go on by itself?', 'Do either of them need anything?', 'Is the other one done?'])('"%s": the model hears whom the talk was about, in order', async (words) => {
    let told = ''
    mind = async () => '<say>Shop has the list.</say>'; await say('How is Shop?')
    mind = async () => '<say>Docs has two pages.</say>'; await say('And Docs?')
    mind = async (text) => { told ||= text; return '<say>Shop is.</say>' }
    await say(words)
    expect(told).toContain('in the order they came up: Shop, Docs.')
  })
  it.each(['What would you look after first?', 'Where should I start?', "What's most urgent?", 'What comes first, Chief?'])('"%s": what waits is an answer to that, and is not left out', async (words) => {
    const d = reader.agents()[2]!
    reader.write(d, 'agent', 'Should the bread come in paper bags or in cloth bags?')
    decisions.add({ kind: 'ship', agent: d.id, message: reader.agent(d.id)!.last, question: 'Paper bags or cloth bags for the bread?', topic: 'Bread bags', spoken: 'Should the bread come in paper bags or in cloth bags?', options: ['Paper bags', 'Cloth bags'], facts: [], pick: 0, why: '', isPrivate: false } as Parameters<Decisions['add']>[0])
    mind = async () => '<say>The bread bags, paper or cloth: Shop waits for that.</say>'
    expect(await say(words)).toMatch(/bread bags/)
  })
  it.each([['Ask the first one whether it can go on by itself.', 'Ask Shop whether it can go on by itself.'], ['Tell the other one to wait for the rain.', 'Tell Shop to wait for the rain.'], ['And ask the second one if it needs anything.', 'And ask Docs if it needs anything.'], ['Ask that one if it can go on.', 'Ask Docs if it can go on.'], ['The first one — ask it whether it can go on by itself.', 'Ask Shop whether it can go on by itself.'], ['The second one, ask them if they need anything.', 'Ask Docs if they need anything.']])('"%s" is heard as "%s"', async (words, as) => {
    let told = ''
    mind = async () => '<say>Shop has the list.</say>'; await say('How is Shop?')
    mind = async () => '<say>Docs has two pages.</say>'; await say('And Docs?')
    mind = async (text) => { told ||= text; return '<say>Okay.</say>' }
    await say(words)
    expect(told).toContain(as)
  })
  it('and with nobody spoken of before it is heard as it was said', async () => {
    let told = ''
    mind = async (text) => { told ||= text; return '<say>Okay.</say>' }
    await say('Ask the first one whether it can go on by itself.')
    expect(told).toContain('Ask the first one whether')
  })
  it('"Tell them the second one." is for the one just spoken of: its question is put, and nothing goes to whoever asked before', async () => {
    const asks = (n: number, question: string, options: string[]): void => { const d = reader.agents()[n]!; reader.write(d, 'agent', question); decisions.add({ kind: 'ship', agent: d.id, message: reader.agent(d.id)!.last, question, topic: question, spoken: question, options, facts: [], pick: 0, why: '', isPrivate: false } as Parameters<Decisions['add']>[0]) }
    asks(1, 'Should the old books be kept or given away?', ['Keep them', 'Give them away']); asks(2, 'Should the van come on Friday or on Monday?', ['On Friday', 'On Monday'])
    await say('What does Docs ask?')
    mind = async () => '<say>Shop waits to hear whether the van comes on Friday or on Monday.</say>'; await say('And what is Shop waiting for?')
    mind = async () => '<say></say>'
    expect(await say('Tell them the second one.')).toContain('Should the van come on Friday or on Monday?')
    expect(went()).toEqual([])
  })
  it('"Ask them how long it takes.": the model hears that this is the one just spoken of', async () => {
    let told = ''
    mind = async () => '<say>Shop has the list.</say>'; await say('How is Shop?')
    mind = async (text) => { told ||= text; return '<say>Okay.</say>' }
    await say('Ask them how long it takes.')
    expect(told).toContain('"It" and "them" are Shop')
  })
  it('and for one that it was not, the model is still asked', async () => {
    mind = async () => '<say>Shop has the list.</say>'
    await say('How is Shop?')
    mind = tells(['Docs'], 'Go on.')
    expect(await say('Tell it to go on.')).toBe('Which one, Shop or Docs?')
    expect(went()).toEqual([])
  })
  it.each([['What are Cleaner, Docs and Shop doing?', 'Tell the other one to wait.', ['Docs'], 'Which one, Cleaner, Docs or Shop?'], ['Cleaner, Docs với Shop đang làm gì?', 'Bảo đứa kia chờ chút.', ['Docs'], 'Cleaner, Docs hay Shop?'], ['What are Cleaner, Docs and Shop doing?', 'Tell both to wait.', ['Docs', 'Shop'], 'Which two, Cleaner, Docs or Shop?'], ['Cleaner, Docs với Shop đang làm gì?', 'Bảo hai đứa nó chờ chút.', ['Docs', 'Shop'], 'Hai agent nào, Cleaner, Docs hay Shop?'],
  ] as Array<[string, string, string[], string]>)('after "%s", "%s" is asked back with the names, and the name alone sends it', async (first, order, to, asks) => {
    isOpen = false; mind = async () => '<say>Cleaner sorts, Docs writes, and Shop counts.</say>'; await say(first)
    mind = tells(to, 'Wait.')
    expect([await say(order), went()]).toEqual([asks, []])
    mind = tells(['Cleaner'], 'Wait.')
    await say('Cleaner.')
    expect(went()).toEqual(['Cleaner: Wait.'])
  })
  it('of three the model is not told that "the other one" is clear, nor not to ask', async () => {
    let told = ''
    mind = async () => '<say>Cleaner sorts, Docs writes, and Shop counts.</say>'; await say('What are Cleaner, Docs and Shop doing?')
    mind = async (text) => { told ||= text; return '<say>Which one?</say>' }
    await say('Is the other one done?')
    expect(told).toContain('in the order they came up: Cleaner, Docs, Shop.')
    expect(told).not.toContain('"the other one" and "the two" are said of these')
  })
  it('"it", after two were named, is still open', async () => {
    mind = async () => '<say>Docs and Shop both have the old ones.</say>'
    await say('Docs and Shop still have the old colours.')
    mind = tells(['Docs'], 'Take the new ones.')
    expect(await say('Tell it to take the new ones.')).toBe('Who should I tell?')
    expect(went()).toEqual([])
  })
  it('and of all of them nobody is asked which', async () => {
    mind = tells(['everyone'])
    await say('Tell all of them to stop.')
    expect(picked).toEqual([])
  })
})

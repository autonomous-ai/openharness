/** A yes of somebody who talks fast: more in the same breath, a yes after a silence, one while Chief still speaks. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, takes: number | undefined, ways: { own: number } | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, clock: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; takes = undefined; ways = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => isWeighty, picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (takes === undefined && !ways ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.4 : 0)), ways: { own: ways?.own ?? 0, later: 0, over: 0, else: 0 } }), session: { ask: async (_: string, how: { signal?: AbortSignal; onCalls?: (calls: { all: string[]; whole: Promise<unknown[]> }) => void } = {}) => { await asked(how); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  // As the Pro does it: the words at the pause first, and the same ones when they are surely all.
  const id = `v${++voices}`
  talk.line({ perhaps: { id, text } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}

/** The model as it is: thought about since their pause it does nothing before they are through, and one that was dropped is heard no more. */
const asked = async ({ signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: { all: string[]; whole: Promise<unknown[]> }) => void }): Promise<void> => {
  onCalls?.({ all: [], whole: Promise.resolve([]) })
  const off = new Promise<never>((_, no) => { signal?.addEventListener('abort', () => no(new Error('dropped')), { once: true }) })
  await Promise.race([model?.(), off])
}
/** [does] is done once they were through, as a tool of the model is (tools.ts). */
const acts = (does: (turn: Answering) => Promise<unknown>) => async (): Promise<void> => { const turn = talk.turn() as Answering | undefined; if (!turn || (turn.mayAct && !await turn.mayAct)) return; await does(turn) }
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const asks = (agent: ChiefAgent, spoken: string, options: string[], more: object = {}): string => decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0]).id
const reads = async (id: string): Promise<string> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: id }); await devices.until(() => devices.clips.length > from); return devices.clips.slice(from).map(({ text }) => text).join(' ') }

describe('a yes where the question would have it done, and Chief would not', () => {
  it.each([
    ['The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them'], 0, /keep them.*\?$/i],
    ['The storage is full. Shall I buy more for 200 dollars a month?', ['Yes, buy it', 'No, do not buy it'], 1, /not buy it.*\?$/i],
    ['Bản nhập chạy rồi. Không có bản sao. Xoá mấy file cũ nhé?', ['Có, xoá đi', 'Không, giữ lại'], 0, /giữ lại.*\?$/i],
  ])('%s is said back, and no agent has a no for it', async (spoken, options, pick, back) => {
    const id = asks(shop, spoken, options, { pick }); decisions.better(id, { pick, by: 'own', sure: 0.9 })
    expect(await reads(id)).toMatch(/I'd |Nên /)
    const said = await say(spoken.startsWith('Bản') ? 'Ừ.' : 'Yes.')
    expect(went()).toEqual([])
    expect(said).toMatch(back)
  })
  it('and one that can be taken back goes as it did, and is said', async () => {
    const id = asks(shop, 'The beta is ready. Open it tonight?', ['Yes, open it', 'No, keep it closed'], { pick: 1 }); decisions.better(id, { pick: 1, by: 'own', sure: 0.9 })
    expect(await reads(id)).toMatch(/keep it closed/)
    await say('Yes.')
    expect(went()).toEqual(['Shop: No, keep it closed'])
  })
})

describe('a yes to what cannot be taken back, and a question behind it', () => {
  const orders = (to: string[]) => acts(async (turn) => { if (/^Tell Shop/.test(turn.heard)) await delivery.tell(turn, { agents: to, message: 'Delete the old drafts.', words: turn.heard }) })
  const BACK = /Should I ask Shop to delete the old drafts\?$/
  it.each(['Yes. Is there a copy?', 'Yes, is there a copy?', 'Yes. Is there a copy', 'Yes. And is there a copy?', 'Yes. Wait, is there a copy?', 'Yeah. Sure there is no copy?', 'Yes. How long does it take?', 'Okay. How is Garden doing?', 'Yes. How is Garden doing?', 'Yes. What else is there?', 'Yes. Garden uses them, right?', 'Ừ. Có bản sao không?'])('"%s" is answered first, nothing goes, and it is read back once more', async (words) => {
    isWeighty = true; model = orders(['Shop'])
    expect(await say('Tell Shop to delete the old drafts.')).toMatch(BACK)
    reply = 'There is none.'
    const said = await say(words)
    expect(went()).toEqual([])
    expect(said.replace(/ Shop /, ' Shop ')).toMatch(words.startsWith('Ừ') ? /Shop.*\?$/ : BACK)
    await say('Yes.')
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  it.each([['How many are there?', 'Nobody has said how many.', /Nobody has said how many\. Should I/], ['Is there a copy?', 'Shall I ask Shop whether there is a copy?', /^I have no answer to that\. Should I/]])('"Yes. %s", and Chief has "%s": the order is read back behind it', async (words, answer, said) => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); reply = answer
    expect(await say(`Yes. ${words}`)).toMatch(said)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  const FORTY = async (): Promise<void> => { await reads(asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them'])) }
  it.each(['Yes, when Shop is done.', 'Yes, but when they are backed up.', 'Yes, which are older than a year.', 'Yes, but not the May ones. Is Garden done?', 'Yes, only the old ones. Is there a copy?', 'Yes, keep them. Is Garden done?', 'Okay, never mind, forget I said anything.', 'Được, mà thôi, coi như chưa nói gì.',
    'Yes, why not.', 'Sure, why not?', 'Sure, what the heck.', 'Yes, should be fine.', 'Yes, would be great.', 'Yes, can you do it now?', 'Yes, what are you waiting for?', 'Yes, delete them?', 'Yes, go ahead, will you?', 'Yes, please do, okay?'])('"%s" is no question behind a yes: all of it is weighed as it was', async (words) => {
    await FORTY()
    let heard: string | undefined; model = async () => { heard = talk.turn()?.heard }
    await say(words)
    expect([undefined, words]).toContain(heard)
  })
  it.each(['Yes, why?', 'Yes, but why?', 'Yes, really?', 'Yes, all of them?', 'Vâng, thế có lấy lại được không?', 'Ừ, thế có sao không?', 'Có, có sao không?', 'Yes, are you sure?'])('"%s" sends nothing', async (words) => {
    for (const own of [undefined, { own: 1 }]) {
      ways = own; await FORTY(); await say(words)
      expect(went()).toEqual([])
    }
  })
  it.each(['Yes, are they on?', 'Yes, why?', 'Yes, how long for?'])('nor does its agent get "%s" where no word of it says that it cannot be taken back', async (words) => {
    ways = { own: 1 }; isWeighty = true
    await reads(asks(shop, 'The alarms are loud. Turn them off?', ['Yes, turn them off', 'No, leave them on'])); await say(words); ways = undefined
    expect(went().filter((one) => /Yes/.test(one))).toEqual([])
    await say('Yes.')
    expect(went().filter((one) => /Yes, (?:are|why|how)/.test(one))).toEqual([])
  })
  it('of two ways to do it none is read back that they did not say', async () => {
    await reads(asks(shop, 'Shop found doubles. Delete the old ones, or the new ones?', ['Delete the old ones', 'Delete the new ones'], { yes: undefined, no: undefined }))
    expect(await say('Yes, are they backed up?')).not.toMatch(/Should I ask Shop to delete the old ones\?/)
    expect(went()).toEqual([])
  })
  it('a yes for one of two is no yes for both', async () => {
    isWeighty = true; model = orders(['Shop', 'Docs'])
    await say('Tell Shop and Docs to delete the old drafts.')
    expect(await say('Yes for Shop. Is there a copy?')).not.toMatch(/Shop and Docs to delete/)
    expect(went().filter((one) => one.startsWith('Docs'))).toEqual([])
  })
  it.each(['Yes. Can you remind me tomorrow?', 'Yes, but can you ask me later?', 'Ừ, để mai được không?'])('"%s" puts it off, and nothing is read back over that', async (words) => {
    await FORTY()
    expect(await say(words)).not.toMatch(/Should I|đúng không/)
    expect(went()).toEqual([])
  })
  it('"Ừ, xoá đi nhé?" asks nothing new', async () => {
    await reads(asks(shop, 'Shop muốn xoá bốn mươi dòng trùng. Xoá nhé?', ['Có, xoá đi', 'Không, giữ lại']))
    let heard: string | undefined; model = async () => { heard = talk.turn()?.heard }
    await say('Ừ, xoá đi nhé?')
    expect([undefined, 'Ừ, xoá đi nhé?']).toContain(heard)
  })
  it('what Chief asks about another agent is asked, and nothing else goes', async () => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); reply = 'Shall I ask Garden how far it is?'
    expect(await say('Yes, and could you ask Garden how far it is?')).toMatch(/Garden.*\?$/)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
    await say('Yes.')
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it('what goes to another in between leaves the order before them', async () => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); isWeighty = false
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    expect(await say('Yes, and can you ask Garden to stop?')).toMatch(/Garden.*Should I ask Shop to delete the old drafts\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it('of an order to two of them neither gets it', async () => {
    isWeighty = true; model = orders(['Shop', 'Docs'])
    await say('Tell Shop and Docs to delete the old drafts.')
    expect(await say('Yes. Is there a copy?')).toMatch(/Shop and Docs.*\?$/)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went().sort()).toEqual(['Docs: Delete the old drafts.', 'Shop: Delete the old drafts.'])
  })
  it.each([['Yes, are they backed up?', 'Are they backed up?'], ['Yes, but which ones are they?', 'Which ones are they?'], ['Yes how many was that again?', 'How many was that again?'], ['Yes, and what is Garden doing?', 'What is Garden doing?'], ['Yes. Is Garden done yet?', 'Is Garden done yet?'], ['Sure, can we get them back later?', 'Can we get them back later?'], ['Yes, did anybody check them?', 'Did anybody check them?'], ['Ừ, mà có sao lưu chưa?', 'Có sao lưu chưa?']])('to what an agent asks, "%s" is the question alone', async (words, alone) => {
    // The reader of answers takes all of it for theirs, as the real one does.
    ways = { own: 1 }
    await reads(asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them']))
    let heard = ''; model = async () => { heard = talk.turn()?.heard ?? '' }
    const said = await say(words)
    expect(heard).toBe(alone); expect(went()).toEqual([])
    ways = undefined
    expect(said).toMatch(/I see\. .*Shop.*(?:delete|them).*\?$/); expect(said).not.toMatch(/backed|sao lưu|Garden/)
    await say(words.startsWith('Ừ') ? 'Ừ.' : 'Yes.')
    expect(went()).toEqual(['Shop: Yes, delete them'])
  })
  it.each([['Yes, are they backed up?', 'Nobody has said whether they are backed up.', /Are they backed up\?$/], ['Yes, but which ones are they?', "Shop hasn't said which ones they are.", /Which ones are they\?$/], ['Ừ, mà có sao lưu chưa?', 'Shop chưa nói gì về sao lưu cả.', /Có sao lưu chưa\?$/]])('"%s", and nobody has told it: its agent is asked just that, and what it asked stays open', async (words, untold, goes) => {
    const id = asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them']); await reads(id)
    reply = untold
    const said = await say(words)
    expect(went()).toHaveLength(1); expect(went()[0]).toMatch(/^Shop: /); expect(devices.sends[0]!.text).toMatch(new RegExp(goes.source.replace('$', '')))
    expect(devices.sends[0]!.text).not.toMatch(/\b(?:Yes|Ừ)\b(?!, delete)/)
    expect(said).not.toMatch(/Should I|đúng không/); expect(decisions.get(id)?.how).toBeUndefined()
    // Their yes after that is read back whole: it is no yes to what Chief said last.
    reply = 'MODEL'
    await say(words.startsWith('Ừ') ? 'Ừ.' : 'Yes.')
    expect(went()).toHaveLength(1)
  })
  it('and where that goes to the agent itself, nothing is asked over it', async () => {
    const id = asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them']); await reads(id)
    model = acts(async (turn) => { if (/backed up/.test(turn.heard)) await delivery.tell(turn, { agents: ['Shop'], message: 'Are the forty doubles backed up?', words: turn.heard }) })
    const said = await say('Yes, are they backed up?')
    expect(went()).toEqual(['Shop: Are the forty doubles backed up?']); expect(said).not.toMatch(/Should I/)
    expect(decisions.get(id)?.how).toBeUndefined()
  })
  it('nor does the agent that asked for it', async () => {
    isWeighty = true
    await reads(asks(shop, 'Shall I delete the old drafts?', ['Yes, delete them', 'No, keep them'])); await say('Yes.')
    expect(await say('Yes. Is there a copy?')).toMatch(BACK)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Shop: Yes, delete them'])
  })
  it('a no after the answer sends nothing', async () => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); await say('Yes. Is there a copy?'); await say('No.')
    expect(went()).toEqual([])
  })
  it.each(['Yes.', 'Yes. Thanks.', 'Yes. Go ahead.', 'Yes, please.', 'Yes. Delete them.'])('"%s" goes at once', async (words) => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); await say(words)
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  it('and what can be taken back goes with its yes', async () => {
    await say('Shop could use the short title.'); await say('Yes. How is Garden doing?')
    expect(went()).toEqual(['Shop: use the short title'])
  })
})

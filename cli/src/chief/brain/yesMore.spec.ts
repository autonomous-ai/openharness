/** A yes of somebody who talks fast: more in the same breath, a yes after a silence, one while Chief still speaks. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { plain } from './heard.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { besideSaid } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, isWritten: boolean, takes: number | undefined, ways: { own: number; else?: number } | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, clock: number, sure = 0.4, unsure: string[] = []
beforeEach(async () => {
  unsure = []
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; isWritten = false; takes = undefined; ways = undefined; sure = 0.4
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async (...of: unknown[]) => isWeighty && !/\b(?:stop|wait|handle|take care|on it|do (?:it|that))\b|nghỉ/i.test(JSON.stringify(of.slice(0, 1))), picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (takes === undefined && !ways ? undefined : { options: d.options.map((_, at) => (at === takes ? sure : 0)), ways: { own: ways?.own ?? 0, later: 0, over: 0, else: ways?.else ?? 0 } }), session: { ask: async (_: string, how: { signal?: AbortSignal; onCalls?: (calls: Calls) => void; onText?: (soFar: string, besideTool: boolean) => void } = {}) => { await asked(how); if (isWritten) for (let at = 9; at < reply.length + 20; at += 9) { how.onText?.(`<say>${reply}</say>`.slice(0, at), false); for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) } return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  // As the Pro does it: the words at the pause first, and the same ones when they are surely all.
  const id = `v${++voices}`
  talk.line({ perhaps: { id, text, ...(unsure.length && { unsure }) } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text, ...(unsure.length && { unsure }) } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}

/** The model as it is: thought about since their pause it does nothing before they are through, and one that was dropped is heard no more. */
const asked = async ({ signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: Calls) => void }): Promise<void> => {
  onCalls?.({ all: [], whole: Promise.resolve(), begun: 0 } as unknown as Calls)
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
  it.each([
    ['Yes. How many are there?', 'Nobody has said how many.', 'How many are there?'], ['Yes. Is there a copy?', 'Shall I ask Shop whether there is a copy?', 'Is there a copy?'],
    ["Yes, isn't that already done?", 'I have no answer to that.', "Isn't that already done?"], ["Yes, isn't that already done?", 'Should I ask Shop to delete the old drafts?', "Isn't that already done?"], ['Yes, are they backed up?', 'Nobody has said whether they are backed up.', 'Are they backed up?'],
    ["Yes, did we not pay that last week?", 'I have no answer to that.', "Did we not pay that last week?"], ["Yes, did we not do that already?", "Nothing I have mentions the drafts, so I can't say.", "Did we not do that already?"], ["Yes, is that not already done?", 'Shop has only said it is on the checkout tests, so nobody has said the drafts are gone.', "Is that not already done?"], ["Yes, is that not already done?", 'Nothing here says it was done, and Shop still has it open.', "Is that not already done?"], ["Yes, did we not pay that last week?", 'Nobody has said so.', "Did we not pay that last week?"], ["Yes, did we not pay that last week?", 'We did not pay that last week.', "Did we not pay that last week?"], ["Yes, did we not pay that last week?", 'Should I ask Shop to delete the old drafts?', "Did we not pay that last week?"], ["Yes, is it not already out?", 'I have no answer to that.', "Is it not already out?"], ["Yes, is it not already out?", 'Nobody has said so.', "Is it not already out?"], ["Yes, is it not already out?", 'It is not out yet.', "Is it not already out?"], ["Yes, is it not already out?", 'Should I ask Shop to delete the old drafts?', "Is it not already out?"], ["Yes, wasn't that sent out on Monday?", 'Nobody has said so.', "Wasn't that sent out on Monday?"], ["Yes, is that not already done?", 'I have no answer to that.', "Is that not already done?"], ["Yes, is that not already done?", 'Nobody has said so.', "Is that not already done?"], ["Yes, is that not already done?", 'That is not done yet.', "Is that not already done?"], ["Yes, is that not already done?", 'Should I ask Shop to delete the old drafts?', "Is that not already done?"], ["Yes, didn't we do that last week?", 'I have no answer to that.', "Didn't we do that last week?"], ["Yes, didn't we do that last week?", 'Nobody has said so.', "Didn't we do that last week?"], ["Yes, didn't we do that last week?", 'Should I ask Shop to delete the old drafts?', "Didn't we do that last week?"]
  ])('"%s" to an order of theirs, and nobody has told it ("%s"): its agent is asked just that, and the order waits', async (words, answer, alone) => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); reply = answer
    const said = await say(words)
    expect(went()).toHaveLength(1); expect(devices.sends[0]!.text).toContain(alone); expect(devices.sends[0]!.text.split('\n')[0]).not.toMatch(/yes|delete/i)
    expect(said).not.toMatch(/Should I/)
    expect(await say('Okay.')).not.toMatch(/delete/)
    expect(await say('Yes.')).toMatch(BACK)
    expect(went()).toHaveLength(1)
    await say('Yes.')
    expect(went().slice(1)).toEqual(['Shop: Delete the old drafts.'])
  })
  it.each(['Yes. What time is it?', 'Yes, what did you say?', 'Yes, did you hear me?', 'Yes. Is anything else waiting?', 'Yes. Mia, are you coming?', 'Yes. Is there coffee?', 'Yes. How many agents are waiting?', 'Yes. Is it raining?', 'Yes. Is it Friday?', 'Yes. Did they win?', 'Yes. Did she like it?', 'Yes, did we not win that match?', 'Yes. Has Anna seen this?', 'Yes. Who is that?', 'Ừ. Mấy giờ rồi?'])('"%s" is nothing for any agent', async (words) => {
    for (const own of [true, false]) {
      if (own) { isWeighty = true; model = orders(['Shop']); await say('Tell Shop to delete the old drafts.') } else await FORTY()
      reply = 'I have no answer to that.'; await say(words)
      expect(went()).toEqual([])
      await say('No.')
    }
  })
  it('what Chief has told already is asked of nobody, also where that was said before the rest was written', async () => {
    await FORTY(); isWritten = true; reply = 'Forty doubles. Delete them?'
    expect(await say('Yes how many was that again?')).toMatch(/Forty doubles.*Should I ask Shop to delete them\?$/)
    expect(went()).toEqual([])
  })
  it.each(['Yes, did anybody check the spelling?', 'Yes, has anyone read the numbers?', 'Yes, who looked over the list?'])('"%s", and Chief says that nobody has told: its agent is asked', async (words) => {
    for (const own of [true, false]) {
      if (own) { isWeighty = true; model = orders(['Shop']); await say('Tell Shop to delete the old drafts.') } else await FORTY()
      const before = went().length
      reply = 'Nobody has said so.'; await say(words)
      expect(went().slice(before)).toHaveLength(1)
      expect(went().at(-1)).not.toMatch(/delete/i)
      reply = 'I see.'; await say('No.')
    }
  })
  it('a question about another agent is nothing for the one that asked', async () => {
    await FORTY(); reply = 'I have no answer to that.'
    expect(await say('Yes. Is Garden done yet?')).toMatch(/Should I ask Shop to delete them\?$/)
    expect(went()).toEqual([])
  })
  it('a no after that ends the order', async () => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); reply = 'Nobody has said how many.'
    await say('Yes. How many are there?'); await say('No.'); await say('Yes.'); await say('Yes.')
    expect(went().filter((one) => /[Dd]elete/.test(one))).toEqual([])
  })
  it.each([['Yes. How is Garden doing?', "Garden hasn't said anything yet."], ['Yes. What is Garden doing?', 'Nobody has said what Garden is doing.']])('"%s" is nothing for the agent of the order', async (words, answer) => {
    isWeighty = true; model = orders(['Shop'])
    await say('Tell Shop to delete the old drafts.'); reply = answer
    expect(await say(words)).toMatch(BACK)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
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
  it.each([['Yes, are they backed up?', 'Nobody has said whether they are backed up.', /Are they backed up\?$/], ['Yes, but which ones are they?', "Shop hasn't said which ones they are.", /Which ones are they\?$/], ["Yes, isn't that already done?", 'I have no answer to that.', /Isn't that already done\?$/], ["Yes, isn't that already done?", 'Should I ask Shop to delete them?', /Isn't that already done\?$/], ['Ừ, mà có sao lưu chưa?', 'Shop chưa nói gì về sao lưu cả.', /Có sao lưu chưa\?$/]])('"%s", and nobody has told it: its agent is asked just that, and what it asked stays open', async (words, untold, goes) => {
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
  it.each(["Didn't we pay that last week?", "Haven't we paid that already?", 'Did somebody pay that already?', 'Did we not pay that last week?'])('a question about what was done orders nothing, whatever the act: "Yes, %s"', async (asked) => {
    isWeighty = true; await reads(asks(shop, 'The printer bill of 80 euros is due. Pay it?', ['Yes, pay it', 'No, leave it']))
    takes = 0; reply = asked.startsWith('Haven') ? 'Nothing has come from Shop saying it was paid.' : 'Nothing in my notes says it was paid.'; await say(`Yes, ${asked.charAt(0).toLowerCase()}${asked.slice(1)}`)
    expect(went()).toEqual([expect.stringContaining(asked.slice(3))])
    expect(went()[0]).toMatch(/^Shop: /)
    expect(went()[0]).not.toMatch(/yes/i)
  })
})

/** What was read back, and their yes comes after a silence, or they tapped before its last word: it is asked anew once, whole, and the yes to that counts. */
describe('a yes to what is before them no more', () => {
  const silence = async (): Promise<void> => { const last = devices.clips.at(-1)!; talk.line({ said: { id: last.id!, ok: true } }); talk.line({ over: 'silence' }); clock += 60_000; talk.line({ touch: 'talk' }) }
  const tap = async (): Promise<void> => { const last = devices.clips.at(-1)!; talk.line({ said: { id: last.id!, ok: false } }); talk.line({ touch: 'stop' }) }
  const GAPS: Array<[string, () => Promise<void>]> = [['a minute', silence], ['a tap', tap]]
  const cases = (words: string[]): Array<[string, string, () => Promise<void>]> => GAPS.flatMap(([name, gap]) => words.map((one): [string, string, () => Promise<void>] => [name, one, gap]))
  const orders = async (): Promise<string> => { isWeighty = true; model = acts(async (turn) => { if (/^Tell Shop/.test(turn.heard)) await delivery.tell(turn, { agents: ['Shop'], message: 'Delete the old drafts.', words: turn.heard }) }); return await say('Tell Shop to delete the old drafts.') }
  it.each(cases(['Yes.', 'Yes, do it.', 'Ừ.', 'Go ahead.', 'Yes, delete the old drafts.']))('an order read back, %s, "%s"', async (_, yes, gap) => {
    expect(await orders()).toMatch(/Should I ask Shop to delete the old drafts\?$/)
    await gap()
    expect(await say(yes)).toMatch(/Shop.*delete the old drafts.*\?$/i)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  it.each(cases(['Yes.', 'Ừ.', 'Yes, do it.']))('an offer, %s, "%s"', async (_, yes, gap) => {
    expect(await say('Shop could use the short title.')).toMatch(/Shall I tell Shop: use the short title\?$/)
    await gap()
    expect(await say(yes)).toMatch(/Shall I tell Shop: use the short title\?$/)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Shop: use the short title'])
  })
  it.each(cases(['Yes.', 'Ừ.', 'Yes, delete them.']))('what an agent would delete, %s, "%s"', async (_, yes, gap) => {
    await reads(asks(shop, 'The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them']))
    await gap()
    expect(await say(yes)).toMatch(/(?:Should I ask Shop to delete them|Bảo Shop delete them, đúng không)\?$/)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Shop: Yes, delete them'])
  })
  it.each(cases(['No.', 'Mm-hm.', 'Thanks.']))('behind %s "%s" brings none of it back', async (_, words, gap) => {
    await orders()
    await gap()
    expect(await say(words)).not.toMatch(/Should I ask Shop/)
    await say('Yes.')
    expect(went()).toEqual([])
  })
  it.each(['Yes.', 'Yes, please.', 'Yep.'])('they ask something else, and "%s" after that has it asked anew', async (yes) => {
    for (const gap of [async () => {}, silence, tap]) {
      const n = went().length
      await orders(); await gap(); reply = 'Garden is on the summer hours.'
      expect(await say('How is Garden doing?')).toMatch(/summer hours/)
      expect(await say(yes)).toMatch(/Shop.*delete the old drafts.*\?$/i)
      expect(went().length).toBe(n)
      await say('Yes.')
      expect(went().slice(n)).toEqual(['Shop: Delete the old drafts.'])
    }
  })
  it.each([['Yes.', { own: 0, else: 1 }], ['Yes, please.', { own: 1 }], ['Yep.', { own: 0, else: 1 }]])('whatever a reader makes of "%s", one more yes sends it', async (yes, way) => {
    for (const gap of [async () => {}, silence]) {
      const n = went().length
      await orders(); await gap(); reply = 'Garden is on the summer hours.'
      if (gap !== silence) await say('How is Garden doing?')
      ways = way
      expect(await say(yes)).toMatch(/Shop.*delete the old drafts\?$/i)
      expect(went().length).toBe(n)
      ways = undefined; await say('Yes.')
      expect(went().slice(n)).toEqual(['Shop: Delete the old drafts.'])
    }
  })
  it.each(['Do you think I should?', 'Should I keep them instead?', 'Can I take that back?', "Please don't, okay?", 'May I cancel that?', 'Shall we drop it?', "Why don't we keep them?", 'Hmm no, how is Garden doing?', 'Đừng xoá được không?', 'Thôi khỏi, Garden sao rồi?'])('"%s" is of the order itself, and ends it', async (words) => {
    await orders(); reply = 'I would keep them.'; await say(words)
    expect(await say('Yes.')).not.toMatch(/Should I ask Shop to delete the old drafts|Bảo Shop xoá/)
    expect(went()).toEqual([])
  })
  it.each(['Sounds good.', 'Makes sense.', 'Okay, good.', 'Yeah, okay.', 'Okay, okay.', 'Exactly.', 'Yeah, I know.', 'Do that.', 'Ừ, được rồi.', 'Đúng rồi.', 'No, it is.', 'No, I will.'])('"%s" behind an answer is to that answer', async (words) => {
    await orders(); reply = 'Garden is on the summer hours.'; await say('How is Garden doing?')
    expect(await say(words)).not.toMatch(/old drafts/)
    expect(went()).toEqual([])
  })
  it.each(['Yes, just one.', 'Yes, the last one.', 'Yes, some of them.', 'Yes, from May.', 'Yes, up to May.', 'No, I will.'])('"%s" is no yes to the whole of it', async (words) => {
    for (const gap of [async () => { reply = 'Garden is on the summer hours.'; await say('How is Garden doing?') }, silence]) {
      await orders(); await gap()
      expect(await say(words)).not.toMatch(/Should I ask Shop to delete the old drafts\?$/)
      expect(went()).toEqual([])
    }
  })
  it.each(['So how is Garden doing?', "And what's Garden doing?", 'Garden sao rồi?', 'How many are there?'])('"%s" leaves it, and so does a silence behind the answer', async (words) => {
    for (const gap of [async () => {}, silence]) {
      const n = went().length
      await orders(); reply = 'Garden is on the summer hours.'; await say(words); await gap()
      expect(await say('Yes.')).toMatch(/Shop.*delete the old drafts.*\?$/i)
      await say('Yes.')
      expect(went().slice(n)).toEqual(['Shop: Delete the old drafts.'])
    }
  })
  it.each(['Not now.', 'Wait.', 'Let me think.'])('behind "%s" and a silence nothing is asked anew', async (words) => {
    await orders(); await say(words); await silence()
    expect(await say('Yes.')).not.toMatch(/^Nothing sent\.$/)
    await say('Yes.')
    expect(went()).toEqual([])
  })
  it.each(['Yes, I should.', 'Okay, ask Shop.', 'Yes, I should go.', 'Okay, I should go.'])('"%s" is to something else', async (words) => {
    for (const gap of [silence, tap, async () => { reply = 'Shop may know that.'; await say('How is Garden doing?') }]) {
      await orders(); await gap()
      expect(await say(words)).not.toMatch(/old drafts/)
      expect(went()).toEqual([])
    }
  })
  it.each([['Docs wants to delete the old pages.', 'Yes, delete them.'], ['Docs is stuck on the cover. I would go with blue.', 'Do it.'], ['Docs is stuck on the cover. I would go with blue.', 'Yes.'], ["Docs is stuck. I'd wait.", 'Yes, do that.'], ['Docs is stuck. Maybe restart it.', 'Yes.'], ['Docs is stuck. We should restart it.', 'Yes, please.'], ['Docs wants to know if red is fine.', 'Yes.'], ['Docs is on the guide. Let me know if you want the list.', 'Yes, please.']])('behind "%s", "%s" is to that', async (answer, words) => {
    await orders(); reply = answer; await say('How is Docs doing?')
    expect(await say(words)).not.toMatch(/old drafts/)
    expect(went()).toEqual([])
  })
  it.each(['Not now.', 'Wait.', 'Để sau.'])('behind "%s" and a question of theirs "Yes." is not answered with what was said before', async (words) => {
    await orders(); await say(words); reply = 'Garden is on the summer hours.'; await say('How is Garden doing?')
    expect(await say('Yes.')).not.toMatch(/Nothing sent|Chưa gửi/)
    await say('Yes.')
    expect(went()).toEqual([])
  })
  it.each(GAPS)('an offer behind %s goes at no yes, also in its own words', async (_, gap) => {
    await say('Shop could use the short title.'); await gap(); await say('Yes, the title.')
    expect(went()).toEqual([])
  })
  it.each(GAPS)('what was read back, and closed at its keyboard behind %s, is asked no more', async (_, gap) => {
    const id = asks(shop, 'The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them'])
    await reads(id); await gap(); expect(await say('Yes.')).toMatch(/Should I ask Shop to delete them\?$/); await gap(); decisions.close(id, 'typed')
    expect(await say('Yes.')).not.toMatch(/delete them/)
    await say('Yes.')
    expect(went()).toEqual([])
  })
  it('what went with its yes is not asked anew behind a question', async () => {
    await say('Shop could use the short title.'); await say('Yes. How is Garden doing?')
    expect(await say('Yes.')).not.toMatch(/short title/)
    expect(went()).toEqual(['Shop: use the short title'])
  })
  it.each(GAPS)('what went behind %s does not go twice', async (_, gap) => {
    await orders(); await gap(); await say('Yes.'); await say('Yes.')
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
    for (const word of ['Okay.', 'Yes.', 'Yes.']) await say(word)
    expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  it.each(cases(['No.', 'Thanks.', 'No. How is Garden doing?', 'Yes. How is Garden doing?', "Don't. How is Garden doing?", 'Never mind. How is Garden doing?', 'Forget it. What is Garden doing?', 'Keep them. How is Garden doing?', 'Thôi. Garden sao rồi?', 'Can you cancel that?', 'Could you not do that?', 'Garden could use the summer hours.']))('behind %s "%s" ends it', async (_, words, gap) => {
    await orders(); await gap(); await say(words)
    const n = went().length
    expect(await say('Okay.')).not.toMatch(/old drafts\?/)
    expect(await say('Yes.')).not.toMatch(/old drafts\?/)
    await say('Yes.')
    expect(went().slice(n).filter((one) => /drafts/.test(one))).toEqual([])
  })
  it.each(["Don't. How is Garden doing?", 'Never mind. How is Garden doing?', 'Can you cancel that?', 'Could you not do that?'])('nor does "%s" leave it where it stands', async (words) => {
    await orders(); await say(words)
    expect(await say('Yes.')).not.toMatch(/old drafts\?/)
    await say('Yes.')
    expect(went()).toEqual([])
  })
  // "Ừ." and "Yeah." are how a yes is mostly said: they are asked anew (ownQuestion.spec.ts).
  it.each(['Okay.', 'Sure.', 'Alright.', 'Được rồi.'])('"%s" behind an answer only takes note of it', async (words) => {
    for (const gap of [async () => {}, silence]) {
      await orders(); await gap(); reply = 'Garden is on the summer hours.'
      await say('How is Garden doing?')
      expect(await say(words)).not.toMatch(/old drafts/)
      expect(went()).toEqual([])
    }
  })
  it.each(cases(['Yes.', 'Ừ.']))('what Chief would not do is not asked for behind %s and "%s"', async (_, yes, gap) => {
    for (const isBack of [false, true]) {
      const id = asks(shop, 'The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them']); decisions.better(id, { pick: 1, by: 'own', sure: 0.9 })
      expect(await reads(id)).toMatch(/I'd keep/)
      if (isBack) expect(await say('Yes.')).toMatch(/keep them, to Shop\?/i)
      await gap()
      expect(await say(yes)).not.toMatch(/ask Shop to delete|Bảo Shop delete/)
      await say('Yes.')
      expect(went().filter((one) => /Yes, delete/.test(one))).toEqual([])
    }
  })
  it('what was closed at its keyboard meanwhile is asked no more', async () => {
    const id = asks(shop, 'The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them'])
    await reads(id); await say('Yes.'); await silence(); decisions.close(id, 'typed')
    expect(await say('Yes.')).not.toMatch(/delete them\?/)
  })
  it('it is asked anew once, and what they turned down stays so', async () => {
    await orders(); await say('No.')
    await silence()
    expect(await say('Yes.')).not.toMatch(/Should I ask Shop/)
    expect(went()).toEqual([])
  })
})

describe('a yes, and in the same breath an order for another', () => {
  /** What the model has it do is what they said to it. */
  const tells = acts(async (turn) => {
    if (/^Tell Shop/.test(turn.heard)) return await delivery.tell(turn, { agents: ['Shop'], message: 'Delete the old drafts.', words: turn.heard })
    const does = /nghỉ/.test(turn.heard) ? 'Nghỉ đi.' : /wait/.test(turn.heard) ? 'Wait.' : 'Stop.'
    if (/(?:tell|have|let|bảo|nhắn) Garden/i.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: does, words: turn.heard })
  })
  const KINDS: Array<[string, () => Promise<unknown>, string]> = [
    ['what Chief offers', async () => { await say('Shop could use the short title.') }, 'Shop: Use the short title'],
    ['what an agent asks', async () => { await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])) }, 'Shop: Yes, use the big one'],
    ['a delete that was read back', async () => { isWeighty = true; await say('Tell Shop to delete the old drafts.') }, 'Shop: Delete the old drafts']
  ]
  const AND = ['Yes. Tell Garden to stop.', 'Yes, and tell Garden to stop.', 'Yes and tell Garden to stop.', 'Yes and also tell Garden to stop.', 'Yeah do that and tell Garden to stop.', 'Yes please and then have Garden stop.', 'Yep go ahead and let Garden know to stop.', 'Ừ, rồi bảo Garden nghỉ đi.', 'Ừ xong bảo Garden nghỉ đi.', 'Ừ, làm đi, với lại nhắn Garden nghỉ đi.']
  const LOOSE = ['Yes, tell Garden to stop.', 'Ừ, bảo Garden nghỉ đi.']
  beforeEach(() => { model = tells })
  it.each(KINDS.flatMap(([name, puts, goes]) => AND.map((words): [string, string, () => Promise<unknown>, string] => [name, words, puts, goes])))('%s: "%s" is both, whatever stands between them', async (_, words, puts, goes) => {
    await puts(); takes = 0; sure = 0.9; await say(words)
    expect(went().map((one) => one.replace(/\.$/, '').toLowerCase()).sort()).toEqual([expect.stringMatching(/^garden: (?:stop|wait|nghỉ đi)$/), goes.toLowerCase()])
  })
  it.each(AND)('what an agent asks and cannot be taken back is read back, and the order for the other goes and is said: "%s"', async (words) => {
    isWeighty = true; await reads(asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them']))
    takes = 0; sure = 0.9; const said = await say(words)
    expect(went().map((one) => one.toLowerCase())).toEqual([expect.stringMatching(/^garden: (?:stop|wait|nghỉ đi)/)])
    expect(said).toMatch(/Garden.*(?:Should I ask Shop to delete them|Shop.*delete them.*không)\?$/i)
    await say('Yes.')
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual(['Shop: Yes, delete them'])
  })
  it.each(KINDS.slice(0, 2).flatMap(([name, puts, goes]) => LOOSE.map((words): [string, string, () => Promise<unknown>, string] => [name, words, puts, goes])))('%s: "%s" is both, with only a comma between them too', async (_, words, puts, goes) => {
    await puts(); takes = 0; sure = 0.9; await say(words)
    expect(went().map((one) => one.replace(/\.$/, '').toLowerCase()).sort()).toEqual([expect.stringMatching(/^garden: (?:stop|nghỉ đi)$/), goes.toLowerCase()])
  })
  it.each(LOOSE)('but a comma is not enough for a delete: the order goes, and the delete is read back once more: "%s"', async (words) => {
    await KINDS[2]![1](); takes = 0; sure = 0.9
    const said = await say(words)
    expect(went()).toEqual([expect.stringMatching(/^Garden: /)])
    expect(said).toMatch(/Garden.*Should I ask Shop to delete the old drafts\?$/)
    await say('Yes.')
    expect(went().map((one) => one.replace(/\.$/, ''))).toEqual([expect.stringMatching(/^Garden: /), 'Shop: Delete the old drafts'])
  })
  it.each(KINDS.flatMap(([name, puts, goes]) => ['Okay, tell Garden to stop.', 'Sure, please tell Garden to stop.'].map((words): [string, string, () => Promise<unknown>, string] => [name, words, puts, goes])))('%s: "%s" is hardly a yes: the order goes, and the first is asked once more', async (_, words, puts, goes) => {
    await puts(); takes = 0; sure = 0.9
    expect(await say(words)).toMatch(/Garden.*\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase().replace(/\.$/, ''))).toEqual(['garden: stop', goes.toLowerCase()])
  })
  it.each(['Yeah so tell Garden to stop.', 'Ừ bảo Garden nghỉ đi.', 'Yes and Garden is done.', "Yes and don't tell Garden to stop.", "Yes and I'll tell Garden to stop.", 'Yes and once Shop is done tell Garden to stop.',
    "Yes and tell Garden to stop, but don't delete anything yet.", 'Yes and tell Garden to stop, but keep the drafts.', 'Yes and tell Garden to stop, or wait, not yet.', "Yes, and tell Garden to stop, no, don't delete them.", "Yes, and tell Garden to stop, no wait, don't.", 'Yes and tell Garden to stop, actually no.', 'Yes and tell Garden to stop, never mind.', 'Yes and tell Garden to stop, hold on.', 'Ừ, rồi bảo Garden nghỉ đi, mà khoan xoá đã.', 'Ừ, rồi bảo Garden nghỉ đi, thôi khỏi.',
    'Yes and ask Garden whether they are backed up.', 'Yes and ask Garden if we still need them.', 'Yes and tell Garden to back them up before that.', 'Yes tell Garden to stop.'])('and no yes to a delete where it only begins so, or hangs on it: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(words)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes, let Garden do it.', 'Yes and have Garden do it.', 'Yes, let Garden do that instead of Shop.', 'Yes, have Garden take care of it.', 'Yes, get Garden on it.', 'Yes, let Garden handle it.', 'Yes and tell Garden to handle that.', 'Yes, tell Garden to delete them.'])('and another in the place of the first is no order beside it: "%s"', async (words) => {
    const does = /Garden (?:to )?(.*?)\.$/.exec(words)![1]!
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: `${does}.`, words: turn.heard }) })
    isWeighty = true; await reads(asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them'])); takes = 0; sure = 0.9
    await say(words); await say('Yes.')
    // The one that asked hears who does it, and gets no order.
    expect(new Set(went().filter((one) => one !== 'Shop: Garden takes care of it.').map((one) => one.split(':')[0])).size).toBeLessThan(2)
  })
  it.each(KINDS.slice(0, 2).flatMap(([name, puts, goes]) => ['Yes, and tell Garden to stop. Thanks.', 'Yes that is fine and tell Garden to stop.', 'Yes, do it, and tell Garden to stop.'].map((words): [string, string, () => Promise<unknown>, string] => [name, words, puts, goes])))('%s: "%s" is both as well', async (_, words, puts, goes) => {
    await puts(); takes = 0; sure = 0.9; await say(words)
    expect(went().map((one) => one.replace(/\.$/, '').toLowerCase()).sort()).toEqual(['garden: stop', goes.toLowerCase()])
  })
  // An everyday question: the yes goes at once whatever stands behind the order, and they hear of both.
  const PASSES = acts(async (turn) => {
    const [, does] = /(?:(?:tell|ask|have|get|let|bảo|nhờ|kêu) Garden (?:to )?|Garden (?:should|can) )([^]*)$/iu.exec(turn.heard) ?? []
    if (/stop Garden/i.test(turn.heard)) return await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard })
    if (does) await delivery.tell(turn, { agents: ['Garden'], message: does.charAt(0).toUpperCase() + does.slice(1), words: turn.heard })
  })
  it.each([
    ['Yes, and tell Garden to stop. It should write down where it was.', 'Stop. It should write down where it was.'],
    ['Yes, and ask Garden to run the tests. Only the fast ones.', 'Run the tests. Only the fast ones.'],
    ['Yes, and tell Garden to write the report. Keep it short.', 'Write the report. Keep it short.'],
    ['Yes, and ask Garden to run the tests. Twice.', 'Run the tests. Twice.'],
    ['Yes, and tell Garden to stop. I need a coffee.', 'Stop.'],
    ['Yes, and tell Garden to stop. What a day.', 'Stop.'],
    ["Yes, and tell Garden to stop. That's all for now.", 'Stop.'],
    ['Go ahead, and ask Garden to check the links.', 'Check the links.'],
    ['Thanks, yes, and tell Garden to stop.', 'Stop.'],
    ['Yes, use it, and tell Garden to update the list.', 'Update the list.'],
    ['Yes. Garden should take a break.', 'Take a break.'],
    ['Yes. Stop Garden.', 'Stop.'],
    ['Ừ, và bảo Garden chạy kiểm thử. Chạy hết luôn.', 'Chạy kiểm thử. Chạy hết luôn.'],
    ['Ừ, và bảo Garden dừng lại. Hôm nay mệt quá.', 'Dừng lại.'],
  ])('to an everyday question both go at once, and both are said: "%s"', async (words, does) => {
    model = PASSES; await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    const said = await say(words)
    expect(went().map((one) => one.toLowerCase()).sort()).toEqual([expect.stringContaining(`garden: ${does.toLowerCase().replace(/[.?]$/, '')}`), 'shop: yes, use the big one'])
    expect(said).toMatch(/Shop[^]*Garden/)
  })
  it('"Yes, and Garden can go on with the login page.": the yes goes, and they are asked whether Garden is told', async () => {
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say('Yes, and Garden can go on with the login page.')).toMatch(/Shop[^]*Shall I tell Garden: go on with the login page\?$/)
    expect(went()).toEqual(['Shop: Yes, use the big one'])
  })
  it('"Được, bảo Garden nghỉ đi." may only lead to the order: that goes, and the first is asked once more', async () => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Nghỉ đi.', words: turn.heard }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say('Được, bảo Garden nghỉ đi.')).toMatch(/\?$/); expect(went()).toEqual(['Garden: Nghỉ đi.'])
  })
  it('"Yes, and could you ask Garden how far it is?": Garden is asked, and the first is put once more', async () => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.ask(turn, { agents: [reader.agents().find(({ name }) => name === 'Garden')!.id], words: 'How far is it?' }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say('Yes, and could you ask Garden how far it is?')).toMatch(/Garden[^]*Use the big one\?$/)
    await say('Yes.'); expect(went()).toEqual(['Garden: How far is it?', 'Shop: Yes, use the big one'])
  })
  it.each(['Only for the cover.', 'Not before Friday.', 'Not on phones.', 'Except for the menu page.', 'If Mia is fine with it.', 'Show me a picture of it first.', 'Trừ trang bìa.'])('and a limit of the first goes with it: "%s"', async (more) => {
    model = PASSES; await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    await say(`Yes, and tell Garden to stop. ${more}`)
    expect(went().sort()).toEqual([expect.stringMatching(/^Garden: Stop/), expect.stringMatching(/^Shop: Yes/)])
    expect(devices.sends.find(({ agentId }) => agentId === shop.id)!.text.toLowerCase()).toContain(more.slice(0, -1).toLowerCase())
  })
  it.each(['Undo my yes.', 'Nope, leave the size alone.', "For the size it's a no after all.", 'I want to sleep on the size.', "I didn't mean yes to the big one.", 'On reflection, the small one.', 'Shop, forget what I said.', 'Còn Shop thì từ từ đã.', 'Chuyện đầu thì thôi nhé.', 'Thôi, cỡ nào cứ để vậy.'])('what is not surely a limit is never sent with the yes: they hear it, and are asked, or nothing went: "%s"', async (more) => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say(`Yes, and tell Garden to stop. ${more}`)).toMatch(/\?$|(?:Nothing went to|Chưa gửi gì cho) Shop/)
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text}`)).toEqual([expect.stringMatching(/^Garden: Stop\.(?![^]*(?:size|yes|forget|picture|từ từ|để vậy))/)])
  })
  it.each(['Yes, and tell Garden to stop. Actually, hang on with Shop.', 'Yes. Tell Garden to stop. And Shop, not just yet.', 'Ừ, bảo Garden dừng lại. Shop thì thôi, anh rút lại.'])('a yes taken back needs more than a bare yes behind it: "%s"', async (words) => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say(words)).toMatch(/(?:Nothing went to|Chưa gửi gì cho) Shop/); expect(went()).toEqual(['Garden: Stop.'])
    expect(await say('Yes.')).toMatch(/Use the big one\?$/); expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(['Yes. No, sorry, no. But do tell Garden to stop.', 'Yes. And tell Garden to stop. Actually, hang on with that.', 'Yes. Tell Garden to stop. As for Shop, let me talk to Anna first.', 'Yes, and tell Garden to stop. Forget the thing with the drafts.'])('a yes to a delete is taken back: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    expect(await say(words)).toBe('Told Garden: stop. Nothing went to Shop yet.'); expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(['Ừ em. Với lại bảo Garden sửa chân trang đi. Đói bụng quá rồi.', 'Ờ ừ, làm đi. À bảo Garden sửa chân trang. Nãy anh đang nghe điện thoại.', 'Morning! Yes, that\'s fine. And have Garden fix the footer, please.', 'Sorry, I was on the phone. Yes. And tell Garden to fix the footer.', 'Mm, yes. Ask Garden to fix the footer. Gosh, it\'s cold in here.', 'Yep. And, uh, let Garden know it should fix the footer. Right, time for dinner.', 'Yes please. Oh, and tell Garden to fix the footer. Where did I put my glasses.', 'Yeah, go for it. And ask Garden to fix the footer. Sorry, the dog is barking.', 'Yes, okay. And ask Garden to fix the footer.'])('as people say it, the order goes and the delete is asked once more, without their small talk: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; isWeighty = false
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Fix the footer.', words: turn.heard }) })
    expect(await say(words)).toMatch(/(?:(?:Told|Đã nhắn) Garden: fix the footer\.|Gửi cho Garden rồi nhé!) (?:Should I ask Shop to delete the old drafts\?|Bảo Shop delete the old drafts, đúng không\?)$/); expect(went()).toEqual(['Garden: Fix the footer.'])
  })
  it.each(["Yes. I'd also like Garden to fix the footer.", 'Yes. Garden, fix the footer.', 'Yes. Garden can fix the footer now.', "Yes. While you're there, tell Garden to fix the footer.", 'Yes. One more thing, tell Garden to fix the footer.', 'Yes. We should get Garden to fix the footer.', 'Yes. Maybe Garden could fix the footer.', 'Yes. And for Garden, fix the footer.', "Yes. When you're done, tell Garden to fix the footer.", 'Yes. If you can, tell Garden to fix the footer.', "Yes. Don't forget to tell Garden to fix the footer.", 'Ừ. Em bảo Garden sửa chân trang nhé.', 'Ừ. Tiện bảo Garden sửa chân trang.', 'Ừ. Bên Garden thì sửa chân trang.', 'Ừ. Khi nào xong thì bảo Garden sửa chân trang.'])('however the order for the other is put, it goes, and the delete is asked once more: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; isWeighty = false
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Fix the footer.', words: turn.heard }) })
    expect(await say(words)).toMatch(/(?:Should I ask Shop to delete the old drafts\?|Bảo Shop delete the old drafts, đúng không\?)$/); expect(went()).toEqual(['Garden: Fix the footer.'])
  })
  it.each(['Yes, I already told Garden to fix the footer.', "Yes, I'll tell Garden to fix the footer.", 'Yes, Garden is fixing the footer.', 'Ừ, tôi bảo Garden rồi.'])('what was so, or is theirs to do, is no order: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; isWeighty = false; const heard: string[] = []
    model = acts(async (turn) => { heard.push(turn.heard) }); await say(words); expect(heard.filter((one) => /^(?:I already|I'll|Garden|Tôi)/.test(one))).toEqual([])
  })
  const LIMITS_OF_IT = ['Not the ones from Garden.', "Garden's stay.", 'Skip what Garden made.', 'Only the ones from Garden.', 'Keep what Garden wrote.', 'Garden still needs two of them.', "Leave Garden's list.", 'Giữ cái của Garden lại.', 'Chừa bản của Garden ra.']
  it.each(LIMITS_OF_IT.flatMap((one) => [[`Yes. ${one}`, one], [`Yes, ${one.charAt(0).toLowerCase()}${one.slice(1)}`, one]]))('another agent named in what limits the yes to a delete: it is asked again with that, and never goes without: "%s"', async (words, limit) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; model = acts(async () => {})
    const said = plain(limit)
    expect(plain(await say(words))).toContain(said); expect(went()).toEqual([])
    await say('Yes.'); expect(went().map(plain)).toEqual([expect.stringContaining(said)])
  })
  it('it is said as one sentence', async () => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; model = acts(async () => {})
    expect(await say('Yes. Not the ones from Garden.')).toBe('Should I ask Shop to delete the old drafts, not the ones from Garden?')
  })
  it.each(['Yes. Not the ones from Garden.', "Yes. Garden's stay.", 'Yes. Keep what Garden wrote.'])('and so to what an agent itself asked: "%s"', async (words) => {
    isWeighty = true; await reads(asks(shop, 'There are forty old drafts. Delete them?', ['Yes, delete them', 'No, keep them'])); takes = 0; sure = 0.9; model = acts(async () => {})
    expect(plain(await say(words))).toContain(plain(words.slice(5))); expect(went()).toEqual([])
  })
  it.each(['Yes, Garden told me.', 'Yes, as Garden said.', 'Yes, Garden already asked me that.', 'Yes, I asked Garden about it this morning.', 'Ừ, Garden nói với tôi rồi.'])('what another one told them limits nothing: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; model = acts(async () => {})
    await say(words); expect(went()).toEqual(['Shop: Delete the old drafts.'])
  })
  it('"Ừ, để tối hẵng làm." limits it', async () => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; isWeighty = false
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Sửa chân trang.', words: turn.heard }) })
    expect(await say('Ừ, để tối hẵng làm. Với lại bảo Garden sửa chân trang.')).toMatch(/để tối hẵng làm, đúng không\?$/); expect(went()).toEqual(['Garden: Sửa chân trang.'])
  })
  it.each(['Not the ones from Docs.', 'But only once Docs has read them.', 'Cái nào của Docs thì chừa ra.'])('another agent in a limit takes nothing from it: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect((await say(`Yes. Tell Garden to stop. ${more}`)).toLowerCase()).toContain(more.slice(0, -1).toLowerCase())
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(['Ừ. Cho Garden nghỉ đi.', 'Ừ, rồi Garden nghỉ đi.'])('the order in other words: "%s"', async (words) => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Nghỉ đi.', words: turn.heard }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    await say(words); expect(went().sort()).toEqual(['Garden: Nghỉ đi.', 'Shop: Yes, use the big one'])
  })
  it.each(['Ừ, để Garden làm đi.', 'Ừ, để Garden làm việc đó.', 'Yes, as Garden said.', 'Yes, Garden told me.'])('nobody gets the delete that is not surely of them: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    const said = await say(words); expect(said).not.toMatch(/^Nothing|ask Garden/)
    expect(went().filter((one) => one.startsWith(/để/.test(words) ? 'Shop' : 'Garden'))).toEqual([])
  })
  it.each(['I changed my mind.', 'That yes was a mistake.', 'But not Shop.', 'Sorry, I meant no for Shop.', 'Tôi đổi ý rồi.'])('where they take the yes back only the order goes, and they hear that: "%s"', async (more) => {
    model = acts(async (turn) => { if (/Garden/.test(turn.heard)) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    expect(await say(`Yes, and tell Garden to stop. ${more}`)).toMatch(/Garden[^]*(?:Nothing went to|Chưa gửi gì cho) Shop/)
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(KINDS)('%s: "Yes tell Garden to stop." is the order, and the first is asked once more', async (_, puts, goes) => {
    await puts(); takes = 0; sure = 0.9
    expect(await say('Yes tell Garden to stop.')).toMatch(/Garden.*\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase().replace(/\.$/, ''))).toEqual(['garden: stop', goes.toLowerCase()])
  })
  // Whatever else stands behind the order may hold the delete back, in words that nobody can list.
  it.each(['wait.', 'nah.', 'not now.', 'maybe later.', 'let me think.', "I'm not sure.", 'keep the drafts.', 'skip the delete.', 'without deleting anything.', 'except the new ones.', 'only the oldest ones.', 'after the backup.', 'until I say so.', 'as long as there is a backup.'])('a delete that was read back does not go where more than the order stands behind the yes: "…, %s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(`Yes and tell Garden to stop, ${more}`)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes and tell Garden to stop and keep the drafts.', 'Yes, and tell Garden to stop so I can check the drafts.', 'Yes. Tell Garden to stop, keep the drafts.', 'Ừ, rồi bảo Garden nghỉ đi, để sau.', 'Ừ, rồi bảo Garden nghỉ đi, giữ lại mấy bản nháp.', 'Ừ, rồi bảo Garden nghỉ đi, đợi đã.'])('nor here: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(words)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(KINDS.flatMap(([name, puts, goes]) => ['Yes, but tell Garden to stop first.', 'Yes, and tell Garden to stop so I can check first.', 'Ừ, nhưng bảo Garden nghỉ trước.'].filter((words) => name.startsWith('a delete') || /but|nhưng/.test(words)).map((words): [string, string, () => Promise<unknown>, string] => [name, words, puts, goes])))('%s: "%s" has the other told, and the first is asked once more', async (_, words, puts, goes) => {
    await puts(); takes = 0; sure = 0.9
    expect(await say(words)).toMatch(/Garden.*\?$/)
    expect(went()).toEqual([expect.stringMatching(/^Garden: (?:Stop|Nghỉ đi)\./)])
    await say('Yes.')
    expect(went().slice(1).map((one) => one.toLowerCase().replace(/\.$/, ''))).toEqual([goes.toLowerCase()])
  })
  // The recognizer leaves commas out as well.
  it.each(['wait.', 'nah.', 'nope.', 'maybe later.', 'keep the drafts.', 'skip the delete.', 'leave the drafts alone.', 'hold off on the delete.', 'I changed my mind.', 'let me think.'])('nor without a comma: "… %s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(`Yes and tell Garden to stop ${more}`)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes. Tell Garden to stop, scratch that.', 'Yes. Tell Garden to stop, forget it.', 'Yes. Tell Garden to stop, cancel that.', 'Yes. Tell Garden to stop, on second thought keep them.', 'Ừ rồi bảo Garden nghỉ đi từ từ đã.', 'Ừ rồi bảo Garden nghỉ đi giữ lại mấy bản nháp.', 'Ừ rồi bảo Garden nghỉ đi đợi đã.'])('nor at "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(words)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  // Full stops are the recognizer's too, and what is said behind the order may be of the first.
  it.each(['Yes. Tell Garden to stop. Keep the drafts.', "Yes. Tell Garden to stop. Don't delete them.", 'Yes. Tell Garden to stop. Only the old ones.', 'Yes. Tell Garden to stop. Wait.', 'Yes. Tell Garden to stop. Hold on.', 'Yes. Tell Garden to stop. Let me think.', 'Yes. Tell Garden to stop. After the backup.', 'Yes. Tell Garden to stop. Tell Shop to wait.', 'Yes. Keep the May ones. Tell Garden to stop.', 'Yes. No. Tell Garden to stop.', 'Ừ. Bảo Garden nghỉ đi. Khoan.', 'Ừ. Bảo Garden nghỉ đi. Giữ mấy bản nháp.',
    'Yes and tell Garden to stop one sec.', 'Yes and tell Garden to stop hmm.', 'Yes and tell Garden to stop give me a minute.', 'Yes and tell Garden to stop my mistake.', 'Yes and tell Garden to stop save the May ones.', 'Yes and tell Garden to stop minus the May ones.', 'Yes and tell Garden to stop provided there is a backup.', 'Yes and tell Garden to stop I guess.', 'Ừ rồi bảo Garden nghỉ đi chờ tí.', 'Ừ rồi bảo Garden nghỉ đi à nhầm.', 'Ừ rồi bảo Garden nghỉ đi mai hãy xoá.',
    'Yes and tell Garden to make a backup.', 'Yes and ask Garden to check the list.', 'Yes, and ask Garden which ones to keep.', 'Yes. Ask Garden to make a copy.'])('nor behind "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; await say(words)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  // Garden had its order without them, and nobody was told that they were left out.
  it.each(['Tell Garden to print the menu. Not the drinks.', 'Tell Garden to make the header blue. No, green.', 'Tell Garden to stop. I mean Docs.', 'Tell Garden to print the menu. Wait, not yet.', 'Tell Garden to stop. Until Monday.'])('what stands around the order is heard with it: "%s"', async (words) => {
    const seen: string[] = []
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; model = acts(async (turn) => { seen.push(turn.heard) }); await say(`Yes. ${words}`)
    expect(seen.at(-1)).toBe(words)
    expect(went()).toEqual([])
  })
  // Asked once more without them, a delete had gone whole with the next yes.
  it.each([['Keep the May ones.', /Should I ask Shop to delete the old drafts, .*keep the May ones\?$/i], ['Only the ones from May.', /Should I ask Shop to delete the old drafts, .*only the ones from May\?$/i], ['After the backup.', /Should I ask Shop to delete the old drafts, .*after the backup\?$/i]])('what stands behind the order and went nowhere is in the read-back: "%s"', async (more, back) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect(await say(`Yes. Tell Garden to stop. ${more}`)).toMatch(back)
    expect(went()).toEqual(['Garden: Stop.'])
    model = undefined; await say('Yes.')
    expect(went()[1]).toMatch(new RegExp(`^Shop: Delete the old drafts, .*${more.slice(0, -1)}`, 'i'))
  })
  it.each(['Make a copy first.', 'Not before Friday, though.', 'Ten at most.', "Don't touch the shared ones.", 'Leave the last three.', 'Once Docs is through with them.', "Move them to the trash, don't wipe them.", 'Xoá năm cái trước thôi.', 'Sao ra một bản rồi hẵng xoá.', 'Mấy cái cũ thôi.', 'Nhớ sao lưu trước.'])('also where the other had it with its order, as nothing more is to come of a stop: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    model = acts(async (turn) => { isWeighty = false; await delivery.tell(turn, { agents: ['Garden'], message: `Stop. ${more}`, words: turn.heard }); isWeighty = true })
    expect((await say(`Yes. Tell Garden to stop. ${more}`)).toLowerCase()).toContain(`delete the old drafts, ${more.slice(0, -1).toLowerCase()}`)
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes, but only the ones from May, and tell Garden to stop.', 'Yes, except the newest one, and tell Garden to stop.', 'Yes, tomorrow, and tell Garden to stop.'])('a limit before the order is of the first, and the other has its order alone: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect(await say(words)).toMatch(/Should I ask Shop to delete the old drafts, (?:only the ones from May|except the newest one|tomorrow)\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(["I'm off to lunch.", 'Good work, everybody.', "I'll be back in an hour.", 'Tôi đi ăn trưa đây.'])('small talk behind the order changes nothing: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    await say(`Yes, and tell Garden to stop. ${more}`)
    expect(went().sort()).toEqual(['Garden: Stop.', 'Shop: Delete the old drafts.'])
  })
  it.each([[true, /^Told Garden: stop\. Should I ask Shop to delete the old drafts, only the ones from May\?$/], [false, /^Nothing went to Garden yet\. Should I ask Shop to delete the old drafts, only the ones from May\?$/]] as const)('where the model only asks besides, they hear what went and what did not, and no "no answer" (sent: %s)', async (isSent, back) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9; reply = 'Is that for Garden too?'; isWritten = true
    model = acts(async (turn) => { if (isSent) await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    expect(await say('Yes. Tell Garden to stop. Only the ones from May.')).toMatch(back)
  })
  it.each(['I need a coffee.', 'What a day.', 'My train is here.', "You're doing great.", 'The kids are hungry.', 'Have a nice evening.', 'I only have a minute.', 'Hôm nay mệt quá.'])('a word of their own day is no part of what is asked again: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect(await say(`Yes. Tell Garden to stop. ${more}`)).toMatch(/delete the old drafts\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(['Nothing from this week.', 'Everything but the cover letters.', 'Cái nào của tuần này thì giữ.'])('what spares some is of the first also behind an order that more may be said of: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Garden'], message: `Check the footer. ${more}`, words: turn.heard }) })
    expect((await say(`Yes. Tell Garden to check the footer. ${more}`)).toLowerCase()).toContain(more.slice(0, -1).toLowerCase())
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes, but only the ones from May, and tell Garden to stop.', 'Yes. Tell Garden to stop. Only the ones from May.', 'Yes. Tell Garden to stop. That yes was a mistake.'])('who has the order read hears nothing of what is not of it: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    const heard: string[] = []; model = acts(async (turn) => { heard.push(turn.heard); await delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }) })
    await say(words); expect(heard).toEqual(['Tell Garden to stop.'])
  })
  it('the yes said twice is no limit: "Yes, delete them, and tell Garden to stop."', async () => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect(await say('Yes, delete them, and tell Garden to stop.')).toMatch(/delete the old drafts\?$/)
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it.each(['Keep the drafts.', 'The drafts can stay.', 'I changed my mind.', 'Never mind the drafts.', 'On second thought, keep them all.', "Shop shouldn't do anything yet.", 'Tell Shop not to.', 'But not Shop.', 'Tôi đổi ý rồi.', 'That yes was a mistake.', 'Sorry, I meant no for Shop.', "About the drafts, I'm not sure anymore.", 'Shop should stop too.', 'Leave the drafts where they are.', 'Come to think of it, they do no harm.', "I'd better look at them myself first.", 'Ask me again tomorrow about the drafts.', 'Mấy bản nháp cứ để đấy.', 'À nhầm, tôi vẫn cần mấy cái đó.', 'Bảo Shop khỏi xoá.'])('and where it takes the first back that is not asked again, and they hear that nothing went: "%s"', async (more) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    expect(await say(`Yes. Tell Garden to stop. ${more}`)).toMatch(/Garden.*(?:Nothing went to|Chưa gửi gì cho) Shop(?: yet)?\.$/)
    expect(went()).toEqual(['Garden: Stop.'])
    model = undefined; await say('Yes.')
    expect(went()).toEqual(['Garden: Stop.'])
  })
  it('what went to the other with its order is of that one: it is not said of the first', async () => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Garden'], message: 'Print the menu. Not the drinks.', words: turn.heard }) })
    expect(await say('Yes. Tell Garden to print the menu. Not the drinks.')).toBe('Nothing went to Shop yet. Should I ask Garden to print the menu. Not the drinks?')
  })
  it.each(['Yes. Tell Garden to pay the invoice.', 'Yes and tell Garden to pay the invoice.'])('where the order for the other is read back too, they hear that the first has not gone: "%s"', async (words) => {
    isWeighty = true; await say('Tell Shop to delete the old drafts.'); takes = 0; sure = 0.9
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Garden'], message: 'Pay the invoice.', words: turn.heard }) })
    expect(await say(words)).toMatch(/^Nothing went to Shop yet\. Should I ask Garden to pay the invoice\?$/)
    expect(went()).toEqual([])
  })
  it('nor does a second yes with the same order behind a comma send it', async () => {
    isWeighty = true; await reads(asks(shop, 'Shop found forty doubles. Delete them?', ['Yes, delete them', 'No, keep them'])); takes = 0; sure = 0.9
    await say('Yes, tell Garden to stop.'); await say('Yes, tell Garden to stop.')
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it('nor a delete that Chief offers', async () => {
    await say('Shop could delete the old drafts.'); takes = 0; sure = 0.9; await say('Yes, tell Garden to stop.')
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual([])
  })
  it.each(['Yes, and tell Garden to stop when it is ready.', 'Yes and tell Garden to stop, no hurry.', 'Yes and tell Garden to stop on the first page.', 'Yes. Tell Garden to stop once that is through.'])('what can be taken back goes with an order of any shape: "%s"', async (words) => {
    await KINDS[0]![1](); takes = 0; sure = 0.9; await say(words)
    expect(went().map((one) => one.split(':')[0]).sort()).toEqual(['Garden', 'Shop'])
  })
  it.each(['Yes, and tell Garden to stop.', 'Yes. Tell Garden to stop.'])('to a delete by two of them "%s" has the third told as well', async (words) => {
    isWeighty = true
    model = acts(async (turn) => { if (/^Tell Shop/.test(turn.heard)) await delivery.tell(turn, { agents: ['Shop', 'Docs'], message: 'Delete the old drafts.', words: turn.heard }) })
    await say('Tell Shop and Docs to delete the old drafts.'); model = tells; takes = 0; sure = 0.9; await say(words)
    expect(went().map((one) => one.split(':')[0]).sort()).toEqual(['Docs', 'Garden', 'Shop'])
  })
})

/** "Tell Shop to take the lighthouse.", to Shop's "The lighthouse, or the harbor?", chooses: it was read back first, and Shop had "Tell Shop to take the lighthouse." for its answer (2027-01-01). */
describe('an order to the one that asks, to take one of its options', () => {
  const COVER = ['The lighthouse', 'The harbor']
  it.each(['Tell Shop to take the lighthouse.', 'Tell Shop to use the lighthouse.', 'Ask Shop to go with the lighthouse.', 'Shop should take the lighthouse.', 'Tell Shop to take the lighthouse, please.', 'Bảo Shop lấy the lighthouse đi.', 'Bảo Shop dùng the lighthouse nhé.'])('is its choice, and goes at once: "%s"', async (words) => {
    await reads(asks(shop, 'Two covers are ready. The lighthouse, or the harbor?', COVER, { yes: undefined, no: undefined })); takes = undefined as unknown as number; sure = 0
    model = acts(async (turn) => { await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    await say(words); expect(went()).toEqual(['Shop: The lighthouse'])
  })
  it.each(['Tell Shop to take the lighthouse.', 'Bảo Shop lấy the lighthouse đi.'])('and so where the model tells it, for an order: "%s"', async (words) => {
    await reads(asks(shop, 'Two covers are ready. The lighthouse, or the harbor?', COVER, { yes: undefined, no: undefined })); isWeighty = false; takes = undefined as unknown as number; sure = 0
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Shop'], message: 'Take the lighthouse.', words: turn.heard }) })
    await say(words); expect(went()).toEqual(['Shop: The lighthouse'])
  })
  it.each(['Tell Shop to take the lighthouse.', 'Bảo Shop lấy the lighthouse đi.'])('and so where the reader takes it for words of their own: "%s"', async (words) => {
    await reads(asks(shop, 'Two covers are ready. The lighthouse, or the harbor?', COVER, { yes: undefined, no: undefined })); isWeighty = false; takes = undefined as unknown as number; ways = { own: 0.97 }
    model = acts(async () => {}); await say(words); expect(went()).toEqual(['Shop: The lighthouse'])
  })
  const CONES = ['Paper cones, 12 cents each', 'Waffle cones, 30 cents each'], TICKET = ['Family ticket', 'Single tickets']
  it.each([
    ['tells it', 'Tell Shop to use the paper cones.', 'Paper or waffle cones?', CONES, []], ['tells it', 'Tell Shop to use the family ticket.', 'The family ticket, or single tickets?', TICKET, ['Shop']],
    ['decides', 'Tell Shop to use the paper cones.', 'Paper or waffle cones?', CONES, []], ['decides', 'Tell Shop to use the family ticket.', 'The family ticket, or single tickets?', TICKET, ['Shop']],
    ['is late', 'Tell Shop to use the paper cones.', 'Paper or waffle cones?', CONES, []], ['is late', 'Tell Shop to use the family ticket.', 'The family ticket, or single tickets?', TICKET, ['Shop']],
  ] as const)('goes at once, where an order of its own would be weighed and where the name was heard with doubt: the model %s, "%s"', async (how, words, question, options, doubted) => {
    await reads(asks(shop, question, [...options], { yes: undefined, no: undefined })); isWeighty = false; takes = undefined as unknown as number; ways = how === 'is late' ? { own: 0.97 } : undefined; unsure = [...doubted]
    model = acts(async (turn) => { if (how === 'tells it') await delivery.tell(turn, { agents: ['Shop'], message: words, words: turn.heard }); if (how === 'decides') await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    await say(words); expect(went()).toEqual([`Shop: ${options[0]}`])
  })
  it.each(['tells it', 'decides', 'is late', 'is not asked, as the reader has it'] as const)('and where it is weighed for the price in it, it is read back as that option, said once, and goes as that: the model %s', async (how) => {
    await reads(asks(shop, 'Paper or waffle cones?', CONES, { yes: undefined, no: undefined })); isWeighty = true; takes = how === 'is not asked, as the reader has it' ? 0 : undefined as unknown as number; sure = 0.97; ways = how === 'is late' ? { own: 0.97 } : undefined
    model = acts(async (turn) => { if (how === 'tells it') await delivery.tell(turn, { agents: ['Shop'], message: 'Use the paper cones.', words: turn.heard }); if (how === 'decides') await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    const back = await say('Tell Shop to use the paper cones.'); expect(went()).toEqual([]); expect(back.toLowerCase().split('paper cones')).toHaveLength(2)
    model = undefined; ways = undefined; takes = undefined as unknown as number; await say('Yes.'); expect(went()).toEqual(['Shop: Paper cones, 12 cents each'])
  })
  it.each((['tells it', 'decides', 'is late'] as const).flatMap((how) => [['Tell Shop not to use the blue cones.', 'do not use the blue cones'], ['Bảo Shop đừng dùng ốc quế xanh.', 'đừng dùng ốc quế xanh']].map(([words, goes]) => [how, words!, goes!] as const)))('and so with a "not" in it, read back and sent: the model %s, "%s"', async (how, words, goes) => {
    await reads(asks(shop, 'Paper or waffle cones?', CONES, { yes: undefined, no: undefined })); isWeighty = true; takes = undefined as unknown as number; ways = how === 'is late' ? { own: 0.97 } : undefined
    model = acts(async (turn) => { if (how === 'tells it') await delivery.tell(turn, { agents: ['Shop'], message: words, words: turn.heard }); if (how === 'decides') await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    const back = await say(words); if (!went().length) { expect(back.toLowerCase()).toContain(how === 'tells it' ? goes.replace('do not', 'not to') : goes); expect(back.toLowerCase()).not.toMatch(/tell shop not|bảo shop.*bảo shop/u); model = undefined; ways = undefined; await say('Yes.') }
    expect(went().map((one) => one.toLowerCase().replace(/[.]$/u, ''))).toEqual([`shop: ${goes}`])
  })
  it.each((['tells it', 'decides', 'is late'] as const).flatMap((how) => [false, true].flatMap((weighs) => ([['Tell Shop to use the blue cones.', 'use the blue cones'], ['Bảo Shop dùng ốc quế xanh.', 'dùng ốc quế xanh']] as const).map(([words, goes]) => [how, weighs, words, goes] as const))))('and gets what it is to do, never that it is to be told: the model %s, weighed %s, "%s"', async (how, weighs, words, goes) => {
    await reads(asks(shop, 'Paper or waffle cones?', CONES, { yes: undefined, no: undefined })); isWeighty = weighs; takes = undefined as unknown as number; ways = how === 'is late' ? { own: 0.97 } : undefined
    model = acts(async (turn) => { if (how === 'tells it') await delivery.tell(turn, { agents: ['Shop'], message: words, words: turn.heard }); if (how === 'decides') await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    await say(words); if (!went().length) { model = undefined; ways = undefined; await say('Yes.') }
    expect(went().map((one) => one.toLowerCase().replace(/[.]$/u, ''))).toEqual([`shop: ${goes}`])
  })
  it.each(['Tell Shop to take the lighthouse, but in blue.', 'Tell Shop to take neither.', 'Tell Shop not to take the lighthouse.', 'Tell Shop to take the lighthouse down.', 'Should Shop take the lighthouse?'])('and with more in it it is not just that: "%s"', async (words) => {
    await reads(asks(shop, 'Two covers are ready. The lighthouse, or the harbor?', COVER, { yes: undefined, no: undefined })); isWeighty = false; takes = undefined as unknown as number; sure = 0
    model = acts(async (turn) => { await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
    await say(words); expect(went()).not.toContain('Shop: The lighthouse')
  })
})

/** What they said beside the yes went as well: they hear that it did. */
describe('what stood beside a yes is said with what went', () => {
  const model_ = (send: (turn: NonNullable<ReturnType<Talk['turn']>>) => Promise<unknown>) => (model = async () => { const turn = talk.turn(); if (turn) await send(turn) })
  it.each([
    ['Yes and the ones from 2021 too.', 'Told Shop: keep the pictures from 2022, with “the ones from 2021 too”.'],
    ['Yes, and I need them on Friday.', 'Told Shop: keep the pictures from 2022, with “I need them on Friday”.'],
    ['Yes.', 'Told Shop: keep the pictures from 2022.'],
    ['Yes, keep the pictures.', 'Told Shop: keep the pictures from 2022.'],
    ['Yes and the ones from the spring and from the summer and from the long winter before that and all of the old ones from the harbor too.', 'Told Shop: keep the pictures from 2022, with all that you said behind it.'],
  ])('an order: "%s"', async (words, said) => {
    expect(besideSaid('Told Shop: keep the pictures from 2022.', `Keep the pictures from 2022.\n\nWhat I said aloud to Chief: "By the way, the pictures from 2022 are still needed. … ${words}"`, 'Keep the pictures from 2022.', 'en')).toBe(said)
  })
  it('in Vietnamese', () => {
    expect(besideSaid('Đã nhắn Shop: giữ hình năm 2022.', 'Giữ hình năm 2022.\n\nWhat I said aloud to Chief: "Ừ, với cả hình năm 2021 nữa."', 'Giữ hình năm 2022.', 'vi')).toMatch(/^Đã nhắn Shop: giữ hình năm 2022, kèm “.*2021 nữa”\.$/)
  })
  it('a no has its reason in what goes, and is said as it was', () => {
    expect(besideSaid('Told Shop: leave it.', 'Leave it.\n\nWhat I said aloud to Chief: "No, that is too many steps."', 'Leave it.', 'en')).toBe('Told Shop: leave it.')
  })
  it('a limit beside the order for another', async () => {
    await reads(asks(shop, 'Shop has two sizes. Use the big one?', ['Yes, use the big one', 'No, the small one'])); takes = 0; sure = 0.9
    model_((turn) => delivery.tell(turn, { agents: ['Garden'], message: 'Stop.', words: turn.heard }))
    expect(await say('Yes, and tell Garden to stop. Not on phones.')).toMatch(/^Told Shop: yes, use the big one, not on phones\. Told Garden: stop\./)
  })
  it('an answer', async () => {
    const id = asks(shop, 'Should the search box move to the top of the page?', ['Yes, move it up', 'No, leave it'])
    await reads(id); takes = 0; sure = 0.9; model_((turn) => delivery.decide(turn, { decision: id, option: 'Yes, move it up', words: turn.heard, clear: true }))
    expect(await say('Yes yes move it and then start on the footer.')).toMatch(/^Move it up, sent to Shop, with “.*start on the footer”\./)
    expect(went()).toEqual(['Shop: Yes, move it up'])
  })
})

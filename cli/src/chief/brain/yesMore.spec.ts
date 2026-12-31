/** A yes of somebody who talks fast: more in the same breath, a yes after a silence, one while Chief still speaks. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, isWritten: boolean, takes: number | undefined, ways: { own: number; else?: number } | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, clock: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; isWritten = false; takes = undefined; ways = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => isWeighty, picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (takes === undefined && !ways ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.4 : 0)), ways: { own: ways?.own ?? 0, later: 0, over: 0, else: ways?.else ?? 0 } }), session: { ask: async (_: string, how: { signal?: AbortSignal; onCalls?: (calls: Calls) => void; onText?: (soFar: string, besideTool: boolean) => void } = {}) => { await asked(how); if (isWritten) for (let at = 9; at < reply.length + 20; at += 9) { how.onText?.(`<say>${reply}</say>`.slice(0, at), false); for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) } return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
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
    takes = 0; sure = 0.9; reply = asked.startsWith('Haven') ? 'Nothing has come from Shop saying it was paid.' : 'Nothing in my notes says it was paid.'; await say(`Yes, ${asked.charAt(0).toLowerCase()}${asked.slice(1)}`)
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

/** "No, 60.", straight to a question whose yes cannot be taken back: a yes with something else in it. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let picks: number | undefined, does: ((turn: Answering) => Promise<unknown>) | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, clock: number, voices: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; does = picks = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  reader.add('Lamp')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  // As the real judge does it: it goes by what would be done, and "No, 60." alone says nothing of that, and a no is none of it.
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen, isLeft }) => !isLeft && /delete|pay it|send it|turn it off|xoá|trả đi/i.test(chosen), picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  // The model does nothing before they are through, and one that was dropped is heard no more.
  const ask = async (_: string, { signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: Calls) => void } = {}): Promise<{ text: string; tokens: number }> => {
    onCalls?.({ all: [], whole: Promise.resolve(), begun: 0 } as unknown as Calls)
    const off = new Promise<never>((_, no) => { signal?.addEventListener('abort', () => no(new Error('dropped')), { once: true }) })
    await Promise.race([(async () => { const turn = talk.turn() as Answering | undefined; if (does && turn && (!turn.mayAct || await turn.mayAct)) await does(turn) })(), off])
    return { text: '<say>I see.</say>', tokens: 1 }
  }
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (picks === undefined ? undefined : { options: d.options.map((_, at) => (at === picks ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }), session: { ask, close: async () => {} }, log: () => {}, bears: async () => [], now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1), id = `v${++voices}`
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ perhaps: { id, text } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
const reads = async (spoken: string, options: string[]): Promise<string> => {
  const agent = reader.agents()[0]!, from = devices.clips.length
  const { id } = decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: id }); await devices.until(() => devices.clips.length > from)
  return id
}
const BACKUP: [string, string[]] = ['The nightly backup slows the computer. Turn it off?', ['Yes, turn it off', 'No, leave it on']]
const PAY: [string, string[]] = ['The printer bill of 80 euros is due. Pay it?', ['Yes, pay it', 'No, leave it']], DELETE: [string, string[]] = ['There are 40 old photos. Delete them?', ['Yes, delete them', 'No, keep them']]
const POST: [string, string[]] = ['The menu is ready. Send it to all customers?', ['Yes, send it', 'No, wait']], TRẢ: [string, string[]] = ['Hóa đơn máy in 80 euro. Trả luôn nhé?', ['Có, trả đi', 'Không, để đó']], PRINT: [string, string[]] = ['The menu has 40 dishes. Print 80 copies?', ['Yes, print them', 'No, wait']]
/** However the model takes it: their own words, the option that leaves it, or an order for that agent. */
const WAYS: Array<[string, (turn: Answering, decision: string, no: string) => Promise<unknown>]> = [
  ['their words', (turn, decision) => delivery.decide(turn, { decision, words: turn.heard })],
  ['the no', (turn, decision, no) => delivery.decide(turn, { decision, words: turn.heard, option: no })],
  ['an order', (turn) => delivery.tell(turn, { agents: ['Lamp'], message: turn.heard, words: turn.heard })]
]
const each = (all: Array<[[string, string[]], string[]]>): Array<[string, string, string[], string, (typeof WAYS)[number][1]]> => WAYS.flatMap(([way, takes]) => all.flatMap(([[spoken, options], heard]) => heard.map((one): [string, string, string[], string, (typeof WAYS)[number][1]] => [one, spoken, options, way, takes])))

it.each(each([
  [PAY, ['No, 60.', 'No, only 60.', '60, not 80.', 'No, tomorrow.']], [DELETE, ['No, 20.', 'No, the blurry ones.', "No, keep Dana's.", 'No, only the empty ones.', 'No, uh, the duplicates.']],
  [POST, ['No, to the regulars.', 'No, on Friday.']], [TRẢ, ['Không, 60.', 'Không, 60 thôi.', 'Không, mai.']]
]))('"%s" to "%s" is read back with that in it, and goes with their yes', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  const bare = heard.replace(/^(?:No|Không), (?:uh, )?|\.$/g, ''), said = await say(heard)
  expect(went()).toEqual([])
  expect(said.toLowerCase()).toContain(`lamp: ${bare.toLowerCase()}`); expect(said).toMatch(/\?$/)
  does = undefined; await say(spoken === TRẢ[0] ? 'Ừ.' : 'Yes.')
  expect(went()).toEqual([heard])
})
it.each(each([
  [PAY, ['No.', 'No, leave it.', 'No, thanks.', 'No, not yet.', 'No, too early.', 'No, call the bank first.']], [DELETE, ['No.', 'No, keep them.', "No, don't delete them."]], [POST, ['No.', 'No, wait.']], [TRẢ, ['Không.', 'Không, để đó.']],
  [PRINT, ['No, 60.', 'No, tomorrow.']]
]))('"%s" to "%s" goes at once: a no, or nothing that lasts', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  await say(heard)
  expect(went()).toHaveLength(1)
})
it.each([[PAY, 'No, tomorrow.', 'Yes.'], [POST, 'No, to the regulars.', 'Yes.'], [TRẢ, 'Không, mai.', 'Ừ.'], [BACKUP, 'No, until Friday.', 'Yes.'], [PAY, 'No 60.', 'Yes.'], [PAY, 'No, through PayPal.', 'Yes.'], [PAY, 'No, store credit.', 'Yes.'], [PAY, 'No I said 60.', 'Yes.'], [BACKUP, 'No, turn it off tomorrow.', 'Yes.']] as Array<[[string, string[]], string, string]>)('and so is what the reader of answers takes for the no: %s "%s"', async ([spoken, options], heard, yes) => {
  const id = await reads(spoken, options); picks = 1
  expect(await say(heard)).toMatch(/\?$/)
  expect(went()).toEqual([])
  picks = undefined; await say(yes)
  expect([went(), decisions.get(id)!.how]).toEqual([[heard], 'said'])
})

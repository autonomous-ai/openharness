/** A yes, and another agent's name behind it: it goes to that one at once, and the one that the question was of gets nothing. What cannot be taken back is read back first. A full stop, a comma or neither changes nothing. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, takes: number | undefined, isElse = false, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, clock: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; takes = undefined; isElse = false
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => isWeighty, picks: async () => undefined })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (isElse ? { options: d.options.map(() => 0), ways: { own: 0, later: 0, over: 0, else: 1 } } : takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.4 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }), session: { ask: async () => { await model?.(); model = undefined; return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
/** The model acts only once their words are surely all, as the real one. */
const acts = (does: () => Promise<unknown>) => async (): Promise<void> => { const turn = talk.turn() as { mayAct?: Promise<boolean> } | undefined; if (!turn || (turn.mayAct && !await turn.mayAct)) return; await does() }
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ perhaps: { id: `v${++voices}`, text } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id: `v${voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}

const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!.toLowerCase().replace(/\.$/, '')}`)
const MARKS = ['.', ',', '', '!'], marked = (yes: string, mark: string, more: string): string => `${yes}${mark} ${mark === '.' || mark === '!' ? more[0]!.toUpperCase() + more.slice(1) : more}.`
const offered = async (isVi = false): Promise<string> => await say(isVi ? 'Shop có thể dùng tựa ngắn.' : 'Shop could use the short title.')

it.each(['tell Docs', 'ask Docs', 'Docs', 'to Docs', 'for Docs', 'tell Docs instead', 'but tell Docs', 'have Docs do it', 'let Docs do that', 'send it to Docs', 'please tell Docs'].flatMap((more) => MARKS.map((mark) => marked('Yes', mark, more))))('"%s" is for Docs: it goes there at once, and they hear so', async (words) => {
  expect(await offered()).toBe('Shall I tell Shop: use the short title?')
  expect([await say(words), went()]).toEqual(['Told Docs: use the short title.', ['Docs: use the short title']])
  await say('Yes.')
  expect(went()).toEqual(['Docs: use the short title'])
})
it.each(['nhắn Docs', 'bảo Docs', 'Docs', 'cho Docs', 'bảo Docs làm đi'].flatMap((more) => MARKS.map((mark) => marked('Ừ', mark, more))))('"%s" too', async (words) => {
  expect(await offered(true)).toBe('Nói Shop: dùng tựa ngắn nhé?')
  expect(await say(words)).toBe('Đã nhắn Docs: dùng tựa ngắn.')
  expect(went()).toEqual(['Docs: dùng tựa ngắn'])
})
it.each(['tell Docs too', 'tell Docs as well', 'Docs too', 'and Docs as well', 'tell Shop and Docs', 'also tell Docs', 'and tell Docs'].flatMap((more) => MARKS.map((mark) => marked('Yes', mark, more))))('"%s" is for both, and goes to the two at once', async (words) => {
  await offered()
  expect(await say(words)).toMatch(/Docs/)
  expect(went().sort()).toEqual(['Docs: use the short title', 'Shop: use the short title'])
})
it.each(MARKS)('two others get it, and not the one it was offered for: "Yes%s tell Docs and Garden."', async (mark) => {
  await offered(); await say(marked('Yes', mark, 'tell Docs and Garden'))
  expect(went().sort()).toEqual(['Docs: use the short title', 'Garden: use the short title'])
})
it.each(['Go ahead. Tell Docs.', 'Sure. Tell Docs.', 'Okay, tell Docs.', 'Yes please. Tell Docs.'])('however they say yes: "%s"', async (words) => {
  await offered()
  expect([await say(words), went()]).toEqual(['Told Docs: use the short title.', ['Docs: use the short title']])
})
it.each(['tell Shop', 'Shop', 'for Shop'].flatMap((more) => MARKS.map((mark) => marked('Yes', mark, more))))('the one that it is of gets it at once: "%s"', async (words) => {
  await offered(); await say(words)
  expect(went()).toEqual(['Shop: use the short title'])
})
it('what has an order of its own for another leaves the yes where it was', async () => {
  await offered(); await say('Yes. And tell Docs to wait.')
  expect(went()).toEqual(['Shop: use the short title'])
})
it.each(['Yes. The ones from Docs.', 'Yes. The one of Docs.', 'Yes, like Docs.'])('nor is a name that says which one whom it is for: "%s"', async (words) => {
  await offered()
  expect(await say(words)).not.toMatch(/tell Docs/)
  expect(went().filter((one) => one.startsWith('Docs'))).toEqual([])
})
it.each(["Yes. Don't tell Docs.", 'Yes. But not Docs.', "Yes, but don't tell Docs."])('and who is not to hear of it hears nothing: "%s"', async (words) => {
  await offered()
  expect(await say(words)).not.toMatch(/Shall I tell Docs/)
  expect(went().filter((one) => one.startsWith('Docs'))).toEqual([])
})
it.each(MARKS)('what cannot be taken back is read back for the other, and only then goes: "Yes%s tell Docs."', async (mark) => {
  isWeighty = true
  model = acts(() => delivery.tell(talk.turn(), { agents: ['Shop'], message: 'Delete the old drafts.', words: 'Tell Shop to delete the old drafts.' }))
  expect(await say('Tell Shop to delete the old drafts.')).toMatch(/Shop.*delete the old drafts/i)
  expect([await say(marked('Yes', mark, 'tell Docs')), went()]).toEqual([expect.stringMatching(/Docs.*delete the old drafts/i), []])
})
it.each(MARKS)('an agent asked for something of its own: nothing goes to it at "Yes%s tell Docs."', async (mark) => {
  const spoken = 'Shall I open the shop tonight?', d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', spoken).n, question: spoken, spoken, options: ['Yes, open it', 'No, keep it closed'], facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: d.id }); await devices.says()
  await say(marked('Yes', mark, 'tell Docs'))
  expect(went()).toEqual([])
})
const doubted = async (): Promise<string> => {
  const spoken = 'Window shelf: a clay jug or a toy boat?', d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', spoken).n, question: spoken, spoken, topic: 'Window shelf', options: ['A clay jug', 'A toy boat'], facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: d.id }); await devices.says()
  takes = 1
  try { return await say('The one that you fold, I guess.') } finally { takes = undefined }
}
it.each(MARKS)('an answer of theirs that is said back to them: "Yes%s tell Docs." is asked once more, by the name', async (mark) => {
  expect(await doubted()).toMatch(/toy boat.*Shop\?$/i)
  expect([await say(marked('Yes', mark, 'tell Docs')), went()]).toEqual([expect.stringMatching(/toy boat.*Shop\?$/i), []])
  await say('Yes.')
  expect(went()).toEqual(['Shop: a toy boat'])
})
it.each(MARKS.flatMap((mark) => ['tell Docs', 'ask Docs'].map((more) => marked('Yes', mark, more))))('whom it is for was asked first, and it was said back: "%s" is for Docs', async (words) => {
  const order = 'Tell the one with the lamps to use the short title.', tells = (heard: string) => acts(async () => await delivery.tell(talk.turn(), { agents: ['Shop'], message: 'Use the short title.', words: heard }))
  model = async () => {}; reply = 'Shop, or Docs?'; await say(order); reply = 'I see.'
  model = tells('Shop has the lamps, I think.')
  expect([await say('Shop has the lamps, I think.'), went()]).toEqual(['Shall I tell Shop: use the short title?', []])
  expect([await say(words), went()]).toEqual(['Told Docs: use the short title.', ['Docs: use the short title']])
})
it.each(['tell Docs', 'tell Docs too', 'tell Docs and Garden'].flatMap((more) => MARKS.map((mark) => marked('Yes', mark, more))))('what was offered and only turns out to be one that cannot be taken back is read back first: "%s"', async (words) => {
  await offered(); isWeighty = true
  expect([await say(words), went()]).toEqual([expect.stringMatching(/use the short title.*\?$/i), []])
  await say('Yes.')
  expect(went().length).toBeGreaterThan(0)
  expect(went().every((one) => one.endsWith(': use the short title'))).toBe(true)
})
it.each(['Yes, Docs said so.', 'Yes, Docs does.', 'Yes, let me tell Docs.', 'Yes, maybe Docs.', 'Yes, or Docs.', 'Yes, Docs or Garden.', 'Yes, then Docs.', 'Yes, and I will tell Docs.', 'Yes, as Docs did.', 'Yes, Docs did it too.', 'Yes, same as Docs.', 'Ừ, Docs biết rồi.', 'Ừ, anh bảo Docs rồi.', 'Ừ, để anh bảo Docs.', 'Ừ, Docs nói vậy.', 'Ừ, Docs cần đó.'])('a name that is only spoken of gets nothing at once: "%s"', async (words) => {
  await offered(words.startsWith('Ừ')); await say(words)
  expect(went()).toEqual([])
})
it.each(['Yes, Docs should do it.', 'Yes, Docs can do that.', 'Yes, get Docs to do it.', 'Yes, Docs please.', 'Yes, tell Docs that.'])('and one that is to do it gets it at once: "%s"', async (words) => {
  await offered(); await say(words)
  expect(went()).toEqual(['Docs: use the short title'])
})
it('"làm luôn" is right away, and not the other one too', async () => {
  await offered(true); await say('Ừ, Docs làm luôn đi.')
  expect(went()).toEqual(['Docs: dùng tựa ngắn'])
})
it.each(['Yes, tell Docs.', 'Yes. Tell Docs.', 'Yes, Docs should do it.', 'Yes, let Docs do it.', 'Yes, Docs.', 'Yes, tell Docs too.'])('and where a reader takes it for no answer: "%s"', async (words) => {
  await offered(); isElse = true
  expect(await say(words)).toMatch(/^Told .*Docs: use the short title\.$/)
  expect(went().filter((one) => one.startsWith('Shop'))).toEqual(words.includes('too') ? ['Shop: use the short title'] : [])
})
it.each(['Yes, tell Docs.', 'Yes, Docs should do it.', 'Yes, let Docs do it.'])('nor is a delete lost then: "%s" has it read back for Docs', async (words) => {
  isWeighty = true
  model = acts(() => delivery.tell(talk.turn(), { agents: ['Shop'], message: 'Delete the old drafts.', words: 'Tell Shop to delete the old drafts.' }))
  await say('Tell Shop to delete the old drafts.'); model = undefined; isElse = true
  expect([await say(words), went()]).toEqual([expect.stringMatching(/Docs.*delete the old drafts\?$/i), []])
  isElse = false; await say('Yes.')
  expect(went()).toEqual(['Docs: delete the old drafts'])
})

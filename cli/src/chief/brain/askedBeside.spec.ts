/** A question of theirs beside an order that code asks about first: they hear the answer, and then what code asks. It had been lost without a word. Made-up sentences. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, clock: number, tells: Array<[to: string, message: string]>, writes: string, writesMs: number, isBorne: boolean, isSure: boolean, isDown: boolean, isOrder: boolean | undefined | 'late', tookMs: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; tells = []; writes = ''; writesMs = 0; isBorne = true; isSure = true; isDown = false; isOrder = undefined
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['garden', 'bakery', 'docs']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => (isDown ? undefined as never : /publish|delete|đăng|xóa/iu.test(chosen)), settles: async () => { if (isDown) throw new Error('down'); return isSure ? 'send' : 'unsure' }, fits: async () => (isDown ? undefined : 'so') })
  const ask = async (_: string, options?: AskOptions): Promise<{ text: string; tokens: number }> => {
    const some = tells, text = writes
    tells = []; writes = ''
    if (some.length) {
      const calls: Calls = { all: some.map(() => ({ name: 'tell', input: {} })), whole: Promise.resolve(), begun: 0 }
      options?.onCalls?.(calls)
      for (const [to, message] of some) { calls.begun++; await delivery.tell(talk.turn(), { agents: to.split(','), message, words: talk.turn()!.heard }); calls.over = (calls.over ?? 0) + 1; calls.onOver?.() }
    }
    if (writesMs) await new Promise((done) => setTimeout(done, writesMs))
    return { text: `<say>${text}</say>`, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, limits: { word: 4_000, known: 10_000, looks: 8_000, answer: 25_000, judged: 5_000, quick: 300, still: 6_000 }, log: () => {}, now, whom: async () => 4, session: { ask, close: async () => {} }, reads: async () => undefined, orders: async () => { if (isOrder === 'late') await new Promise((done) => setTimeout(done, 400)); return isOrder === 'late' ? true : isOrder }, bears: async ({ sentences }) => (isDown ? undefined : isBorne ? [...sentences] : []) })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  const at = performance.now()
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  tookMs = performance.now() - at
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`).sort()

const MAP: [string, string] = ['garden', 'Publish the trail map.'], MENU: [string, string] = ['bakery', 'Publish the muffin menu.'], SIX = 'It closes at six.'
describe('an answer beside what code asks first', () => {
  it.each([
    ['When does the shop close? And tell garden to publish the trail map.', SIX], ['Tell garden to publish the trail map. And when does the shop close?', SIX],
    ['What is the capital of Peru? And ask garden to publish the trail map, please.', 'Lima is the capital of Peru.'],
  ].flatMap(([heard, answer]) => [`${answer} Shall I have garden publish the trail map?`, answer!].map((wrote) => [heard!, wrote, answer!] as const)))('%s, where the model writes "%s"', async (heard, wrote, answer) => {
    tells = [MAP]; writes = wrote
    const said = await say(heard)
    expect([said, went()]).toEqual([`${answer} Should I ask garden to publish the trail map?`, []])
    // They have heard it: their yes brings it no second time, also where the model would say it again.
    writes = answer
    const then = await say('Yes.')
    expect([then, went()]).toEqual(['Told garden: publish the trail map.', ['garden: Publish the trail map.']])
  })
  it('in Vietnamese as well', async () => {
    tells = [['garden', 'Đăng bản đồ.']]; writes = 'Sáu giờ đóng cửa.'
    const said = await say('Mấy giờ tiệm đóng cửa? Với lại bảo garden đăng bản đồ.')
    expect([said, went()]).toEqual(['Sáu giờ đóng cửa. Bảo garden đăng bản đồ, đúng không?', []])
  })
  it.each([[[]], [[MAP]]])('of two orders, where the model calls for %j alone', async (some) => {
    tells = some as typeof tells; writes = `${SIX} Is that a yes to both?`
    const said = await say('When does the shop close? And tell garden to publish the trail map and bakery to publish the muffin menu.')
    expect([said, went()]).toEqual([`${SIX} Should I ask garden to publish the trail map, and bakery to publish the muffin menu?`, []])
  })
  it('of two orders both are in the question behind it', async () => {
    tells = [MAP, MENU]; writes = SIX
    const said = await say('When does the shop close? And tell garden to publish the trail map and bakery to publish the muffin menu.')
    expect([said, went()]).toEqual([`${SIX} Should I ask garden to publish the trail map, and bakery to publish the muffin menu?`, []])
  })
  it('an everyday order that one judge is not sure of is asked behind it as well', async () => {
    isSure = false; tells = [['garden', 'Print the trail map.']]; writes = SIX
    const said = await say('When does the shop close? And tell garden to print the trail map.')
    expect([said, said.startsWith(SIX), said.endsWith('?'), went()]).toEqual([said, true, true, []])
  })
  it('what nothing bears out is not said, and the question comes alone', async () => {
    isBorne = false; tells = [MAP]; writes = SIX
    expect(await say('When does the shop close? And tell garden to publish the trail map.')).toBe('Should I ask garden to publish the trail map?')
  })
  it('a model that takes too long holds up nothing', async () => {
    writesMs = 1_500; tells = [MAP]; writes = SIX
    const said = await say('When does the shop close? And tell garden to publish the trail map.')
    expect([said, tookMs < 1_200]).toEqual(['Should I ask garden to publish the trail map?', true])
  })
  it('where they asked nothing beside it nobody waits for the model, and nothing of it is said', async () => {
    writesMs = 250; tells = [MAP]; writes = SIX
    const said = await say('Tell garden to publish the trail map.')
    expect([said, tookMs < 200]).toEqual(['Should I ask garden to publish the trail map?', true])
  })
  // "Should I ask garden to when does the shop close? And tell Garden to publish the map?": only the order's own part belongs in it, and the order comes before what nobody knows.
  it.each(['publish', 'print'].flatMap((does) => [[], ['garden']].flatMap((calls) => ['', SIX, 'Nobody has said when the shop closes.', 'I have not seen anything about that. Shall I ask garden?'].map((wrote) => [does, calls.length ? 'tells' : 'does not tell', wrote] as const))))('the judges are down, and the model %s %s garden and writes "%s": the order alone is asked about, and goes at their yes', async (does, how, wrote) => {
    isDown = true; writes = wrote
    tells = how === 'tells' ? [['garden', `${does === 'print' ? 'Print' : 'Publish'} the trail map.`]] : []
    const said = await say(`When does the shop close? And tell garden to ${does} the trail map.`)
    expect([said, new RegExp(`garden.*${does} the trail map\\?$`, 'u').test(said), /when does|and tell/iu.test(said), went()]).toEqual([said, true, false, []])
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase())).toEqual([`garden: ${does} the trail map.`])
  })
  it.each(["When does the shop close? I'll tell garden to print the trail map.", 'When does the shop close? And garden will print the trail map.', 'When does the shop close? Garden has the trail map.', 'Mấy giờ tiệm đóng cửa? Để anh bảo garden in bản đồ.'])('the judges are down: no order stands in "%s", and nobody is asked for one', async (heard) => {
    isDown = true; writes = /[ạ-ỹ]/u.test(heard) ? 'Sáu giờ đóng cửa.' : SIX
    const said = await say(heard)
    expect([said, /\?/u.test(said), went()]).toEqual([said, false, []])
  })
  it('the judges are down, in Vietnamese', async () => {
    isDown = true; writes = 'Sáu giờ đóng cửa.'
    const said = await say('Mấy giờ tiệm đóng cửa? Với lại bảo garden in bản đồ.')
    expect([said, /garden.*in bản đồ.*\?$/iu.test(said), /mấy giờ/iu.test(said), went()]).toEqual([said, true, false, []])
  })
  // Where no judge could be asked it is said as to a question by itself: nobody had called it wrong.
  it.each(['publish', 'print'].flatMap((does) => [true, false].map((isTold) => [does, isTold ? 'tells' : 'does not tell'] as const)))('the judges are down, and the model %s %s garden: their question is answered, and the order is asked about', async (does, how) => {
    isDown = true; writes = SIX
    tells = how === 'tells' ? [['garden', `${does === 'print' ? 'Print' : 'Publish'} the trail map.`]] : []
    const said = await say(`When does the shop close? And tell garden to ${does} the trail map.`)
    expect([said, said.startsWith(SIX), new RegExp(`garden.*${does} the trail map\\?$`, 'u').test(said), went()]).toEqual([said, true, true, []])
  })
  it.each(['I told garden to publish it.', 'The trail map is published.', 'Sent.', 'All done.', 'Garden has it now.'])('the judges are down, and "%s" is not said', async (wrote) => {
    isDown = true; tells = [MAP]; writes = wrote
    expect([await say('When does the shop close? And tell garden to publish the trail map.'), went()]).toEqual(['Should I ask garden to publish the trail map?', []])
  })
  // "It closes at six." was all they heard: the reader of orders had found one, and the model, asked once more, answered the question again.
  it.each(([true, undefined, 'late'] as const).flatMap((judged) => ([
    ['When does the shop close? Tell garden to print the trail map.', 'print the trail map'], ['When does the shop close? And tell garden to print the trail map.', 'print the trail map'], ['When does the shop close? And can you ask garden to print the trail map?', 'print the trail map'],
    ['When does the shop close? Tomorrow tell garden to print the trail map.', 'print the trail map tomorrow'], ['When does the shop close? And tell garden to send the trail map to docs.', 'send the trail map to docs'],
    ['When does the shop close? And tell garden to delete the old map.', 'delete the old map'], ['Mấy giờ tiệm đóng cửa? Bảo garden in bản đồ.', 'in bản đồ'], ['When does the shop close? I want garden to print the trail map.', 'print the trail map'], ['When does the shop close? We need garden to print the trail map.', 'print the trail map'], ['Mấy giờ tiệm đóng cửa? Anh muốn garden in bản đồ.', 'in bản đồ'], ['Mấy giờ tiệm đóng cửa? Bảo garden in bản đồ rồi nhé.', 'in bản đồ rồi'], ['Mấy giờ tiệm đóng cửa? Bảo garden in bản đồ rồi nha.', 'in bản đồ rồi'],
    ...(judged === true ? [['When does the shop close? Garden, print the trail map.', 'print the trail map'], ['When does the shop close? And garden should print the trail map.', 'print the trail map']] : []),
  ] as Array<[string, string]>).map(([heard, order]) => [judged, heard, order] as const)))('the reader of orders says %s, and the model only answers "%s": the answer, and then the order is asked about', async (judged, heard, order) => {
    isOrder = judged; writes = /[ạ-ỹ]/u.test(heard) ? 'Sáu giờ đóng cửa.' : SIX
    const said = await say(heard)
    expect([said, said.startsWith(writes), said.toLowerCase().includes(order) && said.endsWith('?'), went()]).toEqual([said, true, true, []])
    await say(/[ạ-ỹ]/u.test(heard) ? 'Ừ.' : 'Yes.')
    expect(went().map((one) => one.toLowerCase().replace(/(?: nhé| nha)?\.?$/u, ''))).toEqual([`garden: ${order}`])
  })
  it.each(['When does the shop close? Garden has the trail map.', 'When does the shop close? Garden will print the trail map.', "When does the shop close? I'll tell garden to print the trail map."])('the reader finds no order in "%s", or takes it for one: nobody is told anything', async (heard) => {
    for (const judged of [false, undefined, true]) { isOrder = judged; writes = SIX; await say(heard) }
    expect(went()).toEqual([])
  })
  it.each([true, undefined])('a question, and then an order to two (the reader says %s): the answer, and then both', async (judged) => {
    isOrder = judged; writes = SIX
    const said = await say('When does the shop close? And tell garden to print the trail map and bakery to bake the muffins.')
    expect([said, said.startsWith(SIX), /print the trail map.*bakery.*bake the muffins\?$/u.test(said), went()]).toEqual([said, true, true, []])
  })
  // Both were not in one question, and what Garden was to be asked was gone (2027-01-02).
  it.each([
    ['Ask docs to print the trail map and garden how many pages there are.', 'docs to print the trail map, and garden how many pages there are'], ['Tell docs to print the trail map and ask garden how many pages there are.', 'docs to print the trail map, and garden how many pages there are'],
    ['Ask garden how many pages there are and docs to print the trail map.', 'garden how many pages there are, and docs to print the trail map'], ['Ask garden how many pages there are and ask bakery where the key is.', 'garden how many pages there are, and bakery where the key is'],
  ])('one is told something and the other asked: "%s"', async (heard, both) => {
    isOrder = true; writes = 'There are nine pages.'
    expect([await say(heard), went()]).toEqual([expect.stringMatching(new RegExp(`Should I ask ${both}\\?$`, 'u')), []])
    await say('Yes.')
    expect(went().map((one) => one.split(':')[0])).toEqual(both.split(/ (?:to|how|where) .*and | (?:to|how|where) /u).slice(0, 2).sort())
  })
})

/** They pick one of two, and a word of it was written down as another that sounds like it: it is that option. And what was read back to them is what goes. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { isMisheard } from './misheard.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, clock: number
/** What the reader of answers takes their words for: an option by its place, or words of their own. */
let reads: number | 'own' | 'else', picks: number | undefined
beforeEach(async () => {
  clock = Date.now(); voices = 0; reads = 0; picks = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices(); shop = reader.add('Shop'); reader.add('Garden')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now }); delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, now, log: () => {}, whom: async () => 5,
    reads: async ({ d, heard }) => {
      const is = /^(?:yes|ừ)/iu.test(heard) ? 0 : reads
      return { options: d.options.map((_, at) => (at === is ? 0.986 : 0.004)), ways: { own: is === 'own' ? 0.9 : 0.004, later: 0, over: 0, else: is === 'else' ? 0.9 : 0.004 } }
    },
    session: { ask: async () => { const turn = talk.turn(), d = decisions.open()[0]; if (picks !== undefined && turn && d) await delivery.decide(turn, { decision: d.id, option: picks, words: turn.heard, clear: true }); return { text: '<say>I see.</say>', tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000; talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const EN = ['For the mock purchase, the brass bell or the wooden chimes?', ['The brass bell for seven', 'The wooden chimes for eleven']] as const, VI = ['Mua cái chuông đồng hay cái mõ gỗ?', ['Chuông đồng', 'Mõ gỗ']] as const
const put = async ([question, options]: readonly [string, readonly string[]], kind: Decision['kind'] = 'spend'): Promise<void> => {
  const d = decisions.add({ kind, agent: shop.id, message: reader.write(shop, 'agent', question).n, question, spoken: question, options: [...options], facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > 0)
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

const YES = (words: string): string => (/[đơưăâêô]/iu.test(words) ? 'Ừ.' : 'Yes.')

it.each([['The browse bell, then', 0], ['The brass bill, please.', 0], ['The wooden shimes.', 1]] as const)('"%s", which the reader takes for an option: that one alone is read back, and goes', async (words, at) => {
  reads = picks = at; await put(EN); const back = await say(words)
  expect([back, sent()]).toEqual([`To "${EN[0]}" should I tell Shop: ${EN[1][at]!.replace('The', 'the')}?`, []])
  await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(at ? /^The wooden chimes/ : /^The brass bell/)]); expect(sent()[0]).not.toMatch(/browse|bill|shimes/i)
})
it.each([['The browse bell, then'], ['The brass bell, then']])('"%s", and no reader takes it for one: nothing goes unasked', async (words) => { reads = 'else'; await put(EN); await say(words); expect(sent()).toEqual([]) })
it.each([['The small bell, then', EN], ['The silver bell for nine.', EN], ['Cái chuông nhỏ thôi.', VI]] as const)('"%s", beside what the reader took for an option: all that was read back goes', async (words, question) => {
  reads = picks = 0; await put(question); const back = await say(words); expect(sent()).toEqual([]); await say(YES(words))
  const asked = /(?:tell Shop|nói Shop): (.*?)(?:, đúng không)?\?$/iu.exec(back)?.[1]?.toLowerCase(); expect([back, sent()[0]!.toLowerCase()]).toEqual([back, asked])
})
it('what Chief itself joins them with is never part of the order', async () => {
  reads = picks = 0; await put(['Delete the old drafts or archive the old drafts?', ['Delete the old drafts', 'Archive the old drafts']]); await say('The ones from May.'); await say('Yes.')
  for (const one of sent()) expect([one, /and say|^delete the old drafts\.?$/i.test(one)]).toEqual([one, false])
})
// Each sounds like a word of the option, and is another thing: nothing takes it for that, and their own words are kept (2027-01-02).
const OTHERS: ReadonlyArray<readonly [string, string]> = [['Activate the alarm', 'Deactivate the alarm.'], ['Push the branch', 'Patch the branch.'], ['Copy the photos', 'Keep the photos.'], ['Write the report', 'Read the report.'], ['Put John on the cover', 'Put Jane on the cover.'], ['Publish the page', 'Polish the page.'],
  ['Clean the folder', 'Clone the folder.'], ['The published posts', 'The unpublished posts.'], ['The 10000 offer', 'The 15000 offer.'], ['The letter to John', 'The letter to Jane.'], ['The brass bell', 'The brown bell.'], ['The brass bell', 'The small bell.'], ['The brass bell', 'The bell.'], ['The brass bell', 'Not the browse bell.'], ['The brass bell', 'The browse bell?'], ['The brass bells', 'The browse bells, just one.'], ['The brass bells', 'The browse bells, if he can.'], ['The brass bells', 'The browse bells when they say so.'], ['The brass bells', 'The browse bells, or the last one.'], ['The brass bells', "I can't see the browse bells."],
  ['The fifty cups', 'The fifth cup.'], ['The page gets published', 'The page gets polished.'], ['An đăng bài', 'An dừng bài.'],
  ['Dùng hình cũ', 'Dừng hình cũ.'], ['Giao việc cho Trang', 'Giao việc cho Trung.'], ['Đăng bài', 'Dừng bài.'], ['Trả tiền cho Thanh', 'Trả tiền cho Thịnh.']]
it.each(['The browse bell.', 'Okay, the browse bell, please.', "I'll take the browse bell.", 'Uh, the browse bell then.'])('"%s" is the brass bell', (words) => { expect(isMisheard('The brass bell for seven', words)).toBe(true) })
it.each(OTHERS)('"%s" is not what "%s" means', (option, words) => { expect(isMisheard(option, words)).toBe(false) })
it.each(OTHERS.filter(([option, words]) => !/^The /.test(option) && !words.startsWith('The ')))('"%s", and they say "%s": whatever goes has their own word in it', async (option, words) => {
  reads = picks = 0; await put([`${option}?`, [option, 'Leave it']], 'other'); await say(words); if (!sent().length) await say(YES(words))
  const own = words.replace(/\.$/, '').split(' ').find((word) => !option.toLowerCase().includes(word.toLowerCase()))!; for (const one of devices.sends) expect(one.text.toLowerCase()).toContain(own.toLowerCase())
})

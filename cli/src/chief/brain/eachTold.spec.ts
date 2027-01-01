/** Several agents in one breath, each with its own order: each gets its own alone, and one yes is for both. Made-up sentences. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivered, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

type Tell = [to: string, message: string]
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, clock: number
/** What the model writes, one message after the other, and what it was answered. */
let writes: Tell[][], answers: Delivered[], yes: 'yes' | 'perhaps' | 'else'
beforeEach(async () => {
  clock = Date.now(); voices = 0; writes = []; answers = []; yes = 'yes'
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['Garden', 'Bakery', 'Harbor', 'Docs']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices })
  const ask = async (_: string, options?: AskOptions): Promise<{ text: string; tokens: number }> => {
    const did = writes.length > 0
    for (let tells = writes.shift(); tells; tells = answers.at(-1)?.ok === false ? writes.shift() : undefined) {
      const calls: Calls = { all: tells.map(() => ({ name: 'tell', input: {} })), whole: Promise.resolve(), begun: 0 }
      options?.onCalls?.(calls)
      for (const [to, message] of tells) { calls.begun++; answers.push(await delivery.tell(talk.turn(), { agents: to.split(','), message, words: talk.turn()!.heard })); calls.over = (calls.over ?? 0) + 1; calls.onOver?.() }
    }
    return { text: did ? '<say></say>' : '<say>I see.</say>', tokens: 1 }
  }
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, whom: async () => 4, session: { ask, close: async () => {} },
    reads: async ({ d }) => (yes === 'yes' ? undefined : { options: d.options.map((_, at) => (at === 0 && yes === 'perhaps' ? 0.5 : 0)), ways: { own: 0, later: 0, over: 0, else: yes === 'else' ? 0.95 : 0 } }),
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const went = (isWhole = false): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${isWhole ? one.text.replace(/\s+/gu, ' ') : one.text.split('\n')[0]!}`).sort()

const TWO = 'Ask Garden to publish the trail map and Bakery to publish the muffin menu.', EACH: Tell[] = [['Garden', 'Publish the trail map.'], ['Bakery', 'Publish the muffin menu.']]
const ASKED = 'Should I ask Garden to publish the trail map, and Bakery to publish the muffin menu?', BOTH = ['Bakery: Publish the muffin menu.', 'Garden: Publish the trail map.']

describe('what cannot be taken back, for two at once', () => {
  it.each<[string, Tell[][]]>([
    ['one order with both in it, and then one each', [[['Garden,Bakery', 'Publish the trail map. Publish the muffin menu.']], EACH]],
    ['one order that says whose is whose', [[['Garden,Bakery', 'Garden: publish the trail map. Bakery: publish the muffin menu.']]]],
    ['one order as they said it', [[['Garden,Bakery', TWO]]]],
    ['one each', [EACH]],
  ])('%s: both are in one question, one yes sends each its own', async (_, all) => {
    writes = all
    expect([await say(TWO), went()]).toEqual([ASKED, []])
    await say('Yes.')
    expect(went()).toEqual(BOTH)
  })
  it.each(['perhaps', 'else'] as const)('and where the reader of their yes says "%s"', async (is) => {
    writes = [EACH]; await say(TWO); yes = is; await say('Yes.')
    expect(went().filter((one) => !BOTH.includes(one))).toEqual([])
  })
  it.each([TWO, 'Garden should publish the trail map and Bakery should publish the muffin menu.', 'Ask Garden to draw the trail map and Bakery to write the muffin menu.'])('the model lets it lie: they are asked for all of it, each its own, "%s"', async (heard) => {
    writes = [[['Garden,Bakery', 'Publish the trail map. Publish the muffin menu.']]]
    expect(await say(heard)).toMatch(/^Should I ask Garden to (?:publish|draw) the trail map, and Bakery to (?:publish|write) the muffin menu\?$/)
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went().map((one) => one.replace(/(?:Write|Draw)/, 'Publish'))).toEqual(BOTH)
  })
  it('"Garden to …, and Bakery the menu": the model lets it lie, and they are asked with what there is', async () => {
    writes = [[['Garden,Bakery', 'Publish the trail map and the muffin menu.']]]
    expect([await say('Tell Garden to publish the trail map, and Bakery the muffin menu.'), went()]).toEqual([ASKED, []])
    await say('Yes.')
    expect(went()).toEqual(BOTH)
  })
  const KEEPS = 'Ask Garden and Bakery to delete their drafts, but Garden should keep the trail map.'
  it.each<[string, string, Tell[]]>([
    ['as they said it', KEEPS, [['Garden,Bakery', KEEPS]]], ['without that part', KEEPS, [['Garden,Bakery', 'Delete the drafts.']]], ['one of them alone, and without it', KEEPS, [['Garden', 'Delete the drafts.'], ['Bakery', 'Delete the drafts.']]],
    ['as they said it, in two sentences', 'Garden and Bakery can delete their drafts. Garden should keep the trail map.', [['Garden,Bakery', 'Garden and Bakery can delete their drafts. Garden should keep the trail map.']]],
  ])('one keeps a part, and the model writes it %s: it is read back once with that, and one yes sends just that', async (_, heard, tells) => {
    writes = [tells]
    expect([await say(heard), went()]).toEqual([expect.stringMatching(/^Should I ask Garden to delete their drafts, but keep the trail map, and Bakery to delete the(?:ir)? drafts\?$/), []])
    await say('Yes.')
    expect(went()).toEqual([expect.stringMatching(/^Bakery: Delete the(?:ir)? drafts\.$/), 'Garden: Delete their drafts, but keep the trail map.'])
  })
  it('and in everyday things nothing of it is lost either', async () => {
    writes = [[['Garden', 'Print the lists.'], ['Bakery', 'Print the lists.']]]
    const said = await say('Ask Garden and Bakery to print their lists, but Garden only the seed list.'); await say('Yes.')
    expect([said, went().filter((one) => one.startsWith('Garden') && !one.includes('seed'))]).toEqual([expect.stringMatching(/seed list/), []])
  })
  it('the model writes of one of them alone: the other is in the same question', async () => {
    writes = [[EACH[0]!]]
    expect([await say(TWO), went()]).toEqual([ASKED, []])
    await say('Yes.')
    expect(went()).toEqual(BOTH)
  })
  it('one of them runs no more as they say yes: the other has its own alone, and they hear of both', async () => {
    writes = [EACH]; await say(TWO)
    reader.change(reader.agents().find(({ name }) => name === 'Bakery')!, { state: 'gone' })
    const said = await say('Yes.')
    expect([went(), /Garden/.test(said), /Bakery is not running/.test(said)]).toEqual([['Garden: Publish the trail map.'], true, true])
  })
  it('a no sends nothing to either', async () => { writes = [EACH]; await say(TWO); await say('No.'); expect(went()).toEqual([]) })
  it('a yes for one of them: nobody gets what is for the other', async () => {
    writes = [EACH]; await say(TWO)
    const back = await say('Yes, but only Garden.')
    if (back.endsWith('?')) await say('Yes.')
    expect(went().filter((one) => one !== 'Garden: Publish the trail map.')).toEqual([])
  })
  it.each(['Yes, but not before six.', 'Only the map.', 'Yes, Bakery.', 'Yes, and tell Harbor to rest.', 'Why?', 'Yes, but the menu in blue.'])('"%s": nobody gets what is for the other', async (heard) => {
    writes = [EACH]; await say(TWO); await say(heard); await say('Yes.'); await say('Yes.')
    expect(went().filter((one) => (one.startsWith('Garden') && /menu/.test(one)) || (one.startsWith('Bakery') && /map/.test(one)))).toEqual([])
  })
  it.each<[string, string, string[]]>([
    ['Yes, but not before six.', 'Should I ask Garden to publish the trail map, but not before six, and Bakery to publish the muffin menu, but not before six?', ['Bakery: Publish the muffin menu, but not before six.', 'Garden: Publish the trail map, but not before six.']],
    ['Yes, but Bakery should wait until Friday.', 'Should I ask Garden to publish the trail map, and Bakery to publish the muffin menu, but wait until Friday?', ['Bakery: Publish the muffin menu, but wait until Friday.', 'Garden: Publish the trail map.']],
    ['Yes, but Bakery in blue.', 'Should I ask Garden to publish the trail map, and Bakery to publish the muffin menu, but in blue?', ['Bakery: Publish the muffin menu, but in blue.', 'Garden: Publish the trail map.']],
    ['Yes, but the menu in blue.', 'Should I ask Garden to publish the trail map, and Bakery to publish the muffin menu, but the menu in blue?', ['Bakery: Publish the muffin menu, but the menu in blue.', 'Garden: Publish the trail map.']],
  ])('"%s": it is read back with that, for whom it is', async (heard, asked, goes) => {
    writes = [EACH, EACH]; await say(TWO)
    expect([await say(heard), went()]).toEqual([asked, []])
    await say('Yes.')
    expect(went()).toEqual(goes)
  })
  it.each([[true], [false]])('one of them is to do something else instead: that one is told, and they hear so, and the other is read back (told last: %s)', async (isLast) => {
    writes = [EACH]; await say(TWO); const both: Tell[] = [['Garden', 'Publish the trail map.'], ['Bakery', 'Wait until Friday.']]; writes = [isLast ? both : both.toReversed()]
    expect(await say('Garden can publish the trail map, and Bakery should wait until Friday.')).toMatch(/Bakery.*ask Garden to publish the trail map\?$/)
    expect(went().filter((one) => one.startsWith('Garden'))).toEqual([])
    await say('Yes.')
    expect(went()).toEqual(['Bakery: Wait until Friday.', 'Garden: Publish the trail map.'])
  })
  it('a limit that the model leaves out is asked for, and nothing goes', async () => {
    writes = [EACH, EACH]; await say(TWO); const back = await say('Yes, but Bakery and Garden in blue.'); await say('Yes.')
    expect([back.includes('Should I ask Garden to publish the trail map, and Bakery'), went()]).toEqual([false, []])
  })
  it('of three', async () => {
    writes = [[...EACH, ['Harbor', 'Publish the boat list.']]]
    expect(await say('Ask Garden to publish the trail map, Bakery to publish the muffin menu and Harbor to publish the boat list.')).toBe('Should I ask Garden to publish the trail map, Bakery to publish the muffin menu, and Harbor to publish the boat list?')
    await say('Yes.')
    expect(went()).toEqual([...BOTH, 'Harbor: Publish the boat list.'])
  })
  it('in Vietnamese', async () => {
    writes = [[['Garden', 'Đăng bản đồ.'], ['Bakery', 'Đăng thực đơn.']]]
    expect(await say('Bảo Garden đăng bản đồ, còn Bakery đăng thực đơn.')).toBe('Bảo Garden đăng bản đồ, còn Bakery đăng thực đơn, đúng không?')
    await say('Ừ.')
    expect(went()).toEqual(['Bakery: Đăng thực đơn.', 'Garden: Đăng bản đồ.'])
  })
  it('one of them everyday: that goes at once, and the other is asked', async () => {
    writes = [[['Garden', 'Publish the trail map.'], ['Bakery', 'Write the muffin menu.']]]
    expect(await say('Ask Garden to publish the trail map and Bakery to write the muffin menu.')).toMatch(/Should I ask Garden to publish the trail map\?$/)
    expect(went()).toEqual(['Bakery: Write the muffin menu.'])
  })
})
describe('beside seven closed ones of each name', () => {
  let old: string[]
  beforeEach(() => {
    old = ['Garden', 'Bakery'].flatMap((name) => Array.from({ length: 7 }, (_, i) => reader.add(name, { id: `${i}-old-${name}`, state: i % 2 ? 'gone' : 'stopped' }).id))
    // The closed ones are met first, as they are the older ones.
    const all = reader.agents.bind(reader)
    reader.agents = () => all().sort((a, b) => Number(old.includes(b.id)) - Number(old.includes(a.id)))
  })
  const toOld = (): string[] => devices.sends.map(({ agentId }) => agentId).filter((id) => old.includes(id))
  it.each<[string, Tell[][]]>([['one each', [EACH]], ['of one of them alone', [[EACH[0]!]]], ['one order with both in it', [[['Garden,Bakery', 'Publish the trail map. Publish the muffin menu.']], EACH]]])('the model writes %s: both are in one question, and one yes sends each its own, to those that run', async (_, all) => {
    writes = all
    expect([await say(TWO), went()]).toEqual([ASKED, []])
    await say('Yes.')
    expect([went(), toOld()]).toEqual([BOTH, []])
  })
  it('an everyday order goes at once to the one that runs', async () => {
    writes = [[['Garden', 'Draw the trail map.']]]
    expect(await say('Ask Garden to draw the trail map.')).not.toMatch(/\?/)
    expect([went(), toOld()]).toEqual([['Garden: Draw the trail map.'], []])
  })
  it('what is for the old one goes to nobody', async () => {
    writes = [[['the old Garden', 'Draw the trail map.']]]; await say('Ask the old Garden to draw the trail map.')
    expect(went()).toEqual([])
  })
})
describe('everyday things go at once, each to its own', () => {
  const HEARD = 'Tell Garden to draw the trail map, Bakery to write the muffin menu, and Harbor to run the tests.', ALONE = ['Bakery: Write the muffin menu.', 'Garden: Draw the trail map.', 'Harbor: Run the tests.'], ONES: Tell[] = [['Garden', 'Draw the trail map.'], ['Bakery', 'Write the muffin menu.'], ['Harbor', 'Run the tests.']]
  it.each<[string, Tell[][]]>([['one order with all in it', [[['Garden,Bakery,Harbor', 'Draw the trail map, write the muffin menu and run the tests.']], ONES]], ['one order that says whose is whose', [[['Garden,Bakery,Harbor', 'Garden: Draw the trail map. Bakery: Write the muffin menu. Harbor: Run the tests.']], ONES]], ['one each', [ONES]]])('%s', async (_, all) => {
    writes = all
    expect(await say(HEARD)).not.toMatch(/\?/)
    expect(went()).toEqual(ALONE)
  })
  it('of what they said aloud each reads its own part', async () => {
    writes = [ONES]; await say(HEARD)
    expect(went(true).map((one) => ['map', 'menu', 'tests'].filter((word) => one.includes(word)))).toEqual([['menu'], ['map'], ['tests']])
  })
  it('nobody can tell whose it is: nothing goes', async () => {
    writes = [[['Garden,Bakery', 'Draw the map.']]]; await say('Tell Garden to draw the map, and Bakery.')
    expect([went(), answers[0]!.ok]).toEqual([[], false])
  })
})
describe('one thing for both is one order', () => {
  it.each<[string, string, string]>([
    ['Ask Garden and Bakery to publish the hours.', 'Publish the hours.', 'Should I ask Garden and Bakery to publish the hours?'], ['Ask both Garden and Bakery to publish the hours.', 'Ask both Garden and Bakery to publish the hours.', 'Should I ask Garden and Bakery to publish the hours?'],
    ['Garden and Bakery should each publish the hours.', 'Garden and Bakery should each publish the hours.', 'Should I ask Garden and Bakery to publish the hours?'], ['Bảo Garden với Bakery đăng giờ mở cửa.', 'Bảo Garden với Bakery đăng giờ mở cửa.', 'Bảo Garden và Bakery đăng giờ mở cửa, đúng không?'],
  ])('"%s"', async (heard, message, asked) => {
    writes = [[['Garden,Bakery', message]]]
    expect(await say(heard)).toBe(asked)
    const isVi = asked.startsWith('Bảo'), what = isVi ? 'Đăng giờ mở cửa.' : 'Publish the hours.'
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(went()).toEqual([`Bakery: ${what}`, `Garden: ${what}`])
  })
  it('two that do the same, and a third another thing', async () => {
    writes = [[['Garden,Harbor', 'Rest.'], ['Bakery', 'Write the menu.']]]; await say('Tell Garden and Harbor to rest, and Bakery to write the menu.')
    expect(went()).toEqual(['Bakery: Write the menu.', 'Garden: Rest.', 'Harbor: Rest.'])
  })
})

describe('who is left out gets nothing', () => {
  const VI: Tell[] = [['Garden,Bakery', 'Xóa bản nháp.']], EN: Tell[] = [['Garden,Bakery', 'Delete the drafts.']]
  const LEFT: Array<[string, Tell[]]> = [
    ...['Docs thì khỏi.', 'Docs khỏi cần.', 'Docs thì thôi.', 'Docs thì từ từ.', 'Docs không cần.', 'đừng hỏi Docs vội.', 'còn Docs thì khỏi nhé.', 'khoan bảo Docs.', 'đừng bảo Docs xóa vội.'].map((left): [string, Tell[]] => [`Bảo Garden với Bakery xóa bản nháp, ${left}`, VI]),
    ...['Docs not yet.', 'not Docs.', "but don't ask Docs yet.", 'Docs gets nothing for now.', 'and nothing for Docs.', "Docs doesn't need to.", 'leave Docs out.', "but don't ask Docs to delete anything yet.", "don't ask Docs or Harbor."].map((left): [string, Tell[]] => [`Ask Garden and Bakery to delete their drafts, ${left}`, EN]),
  ]
  it.each(LEFT)('"%s": also where the model lets it lie', async (heard, tells) => {
    for (const all of [[tells], [[['Garden,Bakery', heard] as Tell]], []]) {
      devices.sends.length = 0; writes = all
      const back = await say(heard)
      expect(back).not.toMatch(/(?:and|còn) Docs (?:to|xóa)/)
      await say(/^Bảo/.test(heard) ? 'Ừ.' : 'Yes.')
      expect(went().filter((one) => one.startsWith('Docs')), back).toEqual([])
      await say('Thanks.')
    }
  })
  it.each(LEFT)('"%s": nor where the model gives it to that one too', async (heard, [[, message]]) => {
    writes = [[['Garden,Bakery,Docs', message!]]]
    const back = await say(heard); await say(/^Bảo/.test(heard) ? 'Ừ.' : 'Yes.')
    expect(went().filter((one) => one.startsWith('Docs')), back).toEqual([])
  })
  it('of one with an order, and one without', async () => {
    writes = [[['Garden', 'Xóa bản nháp.']]]
    expect([await say('Bảo Garden xóa bản nháp, Docs thì khỏi.'), went()]).toEqual(['Bảo Garden xóa bản nháp, đúng không?', []])
    await say('Ừ.'); expect(went()).toEqual(['Garden: Xóa bản nháp.'])
  })
  it('what each of the others has goes to it still', async () => {
    writes = [[['Garden', 'Publish the trail map.'], ['Bakery', 'Publish the muffin menu.']]]
    expect(await say('Ask Garden to publish the trail map and Bakery to publish the muffin menu, Docs not yet.')).toBe(ASKED)
    await say('Yes.'); expect(went()).toEqual(BOTH)
  })
  it.each(['Ask Garden to print the map, and tell Docs not to print anything.', 'Ask Garden to print the map, and Docs to stop.', 'Ask Garden to print the map, and Docs not to print the menu.'])('but to be told not to do a thing is an order: "%s"', async (heard) => {
    writes = [[['Garden', 'Print the map.'], ['Docs', /stop/.test(heard) ? 'Stop.' : /menu/.test(heard) ? 'Do not print the menu.' : 'Do not print anything.']]]
    await say(heard); await say('Yes.')
    expect(went().map((one) => one.split(':')[0])).toEqual(['Docs', 'Garden'])
  })
})

describe('a part that stays is in what is read back, also where the model leaves it out', () => {
  const DROPS: Tell[] = [['Garden,Bakery', 'Delete the drafts.']]
  it.each<[string, Tell[], RegExp, RegExp]>([
    ['Ask Garden and Bakery to delete their drafts, but keep the trail map.', DROPS, /trail map/, /^(?:Garden|Bakery): .*trail map/],
    ['Ask Garden and Bakery to delete their drafts. Oh, and the trail map stays with Garden.', DROPS, /trail map/, /^(?:Garden|Bakery): .*trail map/],
    ['Ask Garden and Bakery to delete their drafts, except the trail map.', DROPS, /trail map/, /^(?:Garden|Bakery): .*trail map/],
    ['Ask Garden and Bakery to delete their lists, but Harbor needs the seed list.', [['Garden,Bakery', 'Delete their lists.']], /but Harbor needs the seed list/, /^(?:Garden|Bakery): .*seed list/],
    ['Ask Garden and Bakery to delete their lists, but Harbor needs the seed list.', [['Garden,Bakery', 'Delete their lists, but Harbor needs the seed list.']], /but Harbor needs the seed list/, /^(?:Garden|Bakery): .*seed list/],
    ['Bảo Garden với Bakery xóa bản nháp, trừ cái bản đồ của Garden.', [['Garden,Bakery', 'Xóa bản nháp.']], /bản đồ/, /^(?:Garden|Bakery): .*bản đồ/],
    ['Ask Garden to delete the drafts, but keep the trail map.', [['Garden', 'Delete the drafts.']], /trail map/, /^Garden: .*trail map/],
    ['Garden and Bakery should delete everything from last year, except that Bakery leaves the invoices alone.', [['Garden,Bakery', 'Delete everything from last year.']], /invoices/, /^(?:Garden: (?!.*invoices)|Bakery: .*invoices)/],
    ['Garden and Bakery should delete everything from last year, except that Bakery leaves the invoices alone.', [['Garden,Bakery', 'Delete everything from last year, except that Bakery leaves the invoices alone.']], /invoices/, /^(?:Garden: (?!.*invoices)|Bakery: .*invoices)/],
    ['Ask all three, Garden, Bakery and Harbor, to delete their old photos, and Garden and Harbor keep the ones from May.', [['Garden,Bakery,Harbor', 'Delete the old photos.']], /May/, /^(?:Bakery: (?!.*May)|(?:Garden|Harbor): .*May)/],
  ])('"%s", written as %j', async (heard, tells, asked, each) => {
    writes = [tells]
    const back = await say(heard)
    expect([back, went()]).toEqual([expect.stringMatching(asked), []])
    await say('Yes.')
    expect(went().length, back).toBe(heard.includes('all three') ? 3 : /(?:and|với) Bakery/.test(heard) ? 2 : 1)
    for (const one of went()) expect(one).toMatch(each)
  })
  it.each<[string, string, string]>([
    ['Ask Garden and Bakery to delete their drafts, but keep the trail map.', 'Delete your drafts except the trail map.', 'Should I ask Garden and Bakery to delete your drafts except the trail map?'],
    ['Ask Garden and Bakery to delete their drafts, but first tell me the time.', 'Delete your drafts.', 'Should I ask Garden and Bakery to delete your drafts?'],
    ['Ask Garden and Bakery to delete their drafts. I need the space.', 'Delete your drafts.', 'Should I ask Garden and Bakery to delete your drafts?'],
    ['Ask Garden and Bakery to delete their drafts, please, it is late.', 'Delete your drafts.', 'Should I ask Garden and Bakery to delete your drafts?'],
    ['Ask Garden and Bakery to delete their drafts, but no hurry.', 'Delete your drafts.', 'Should I ask Garden and Bakery to delete your drafts?'],
  ])('and nothing is put to it that is in it already, or is none of it: "%s"', async (heard, message, asked) => {
    writes = [[['Garden,Bakery', message]]]
    expect(await say(heard)).toBe(asked)
  })
  it.each([
    ['Garden the trail map, Bakery the muffin menu, publish it please.', 'Publish the trail map. Publish the muffin menu.', 'publish'], ['Garden the trail map, Bakery the muffin menu, publish it please.', 'Garden the trail map, Bakery the muffin menu, publish it please.', 'publish'],
    ['Print now: Garden the trail map, Bakery the muffin menu.', 'Print the trail map. Print the muffin menu.', 'print'], ['Garden the trail map, Bakery the muffin menu, print it please.', 'Print the trail map. Print the muffin menu.', 'print'],
  ])('what is to be done stands apart from the two: nobody is asked to say it all again, "%s"', async (heard, message, act) => {
    writes = [[['Garden,Bakery', message]]]
    const back = await say(heard)
    expect(back).toMatch(new RegExp(`Garden to ${act} the trail map(?: now)?, and Bakery to ${act} the muffin menu(?: now)?\\?$`))
    await say('Yes.')
    expect(went()).toEqual([expect.stringMatching(/^Bakery: (?!.*trail).*muffin menu/), expect.stringMatching(/^Garden: (?!.*muffin).*trail map/)])
  })
})

describe('a limit is for the one in whose part it stands', () => {
  it.each<[string, Tell[], string[], boolean?]>([
    ['Ask Garden to print the map without the photos, and Bakery to pay the bill.', [['Garden', 'Print the map without the photos.'], ['Bakery', 'Pay the bill.']], ['Bakery: Pay the bill.', 'Garden: Print the map without the photos.']],
    ['Ask Garden to print the map, but not the back side, and ask Bakery to delete the drafts.', [['Garden', 'Print the map, but not the back side.'], ['Bakery', 'Delete the drafts.']], ['Bakery: Delete the drafts.', 'Garden: Print the map, but not the back side.']],
    ['Ask Bakery to delete the drafts, and Garden to draw the map, without the lake.', [['Bakery', 'Delete the drafts.'], ['Garden', 'Draw the map without the lake.']], ['Bakery: Delete the drafts.', 'Garden: Draw the map without the lake.']],
    ['Bảo Garden vẽ bản đồ, đừng vẽ hồ, còn Bakery xóa bản nháp.', [['Garden', 'Vẽ bản đồ, đừng vẽ hồ.'], ['Bakery', 'Xóa bản nháp.']], ['Bakery: Xóa bản nháp.', 'Garden: Vẽ bản đồ, đừng vẽ hồ.']],
    ['Ask Garden to delete the drafts but not the map, and Bakery to publish the menu.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Publish the menu.']], ['Bakery: Publish the menu.', 'Garden: Delete the drafts, but not the map.']],
    ['Ask Garden to delete the drafts, and Bakery to publish the menu, without the prices.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Publish the menu.']], ['Bakery: Publish the menu, without the prices.', 'Garden: Delete the drafts.']],
    ['Ask Garden to delete the drafts, without the map, and Bakery to publish the menu, without the prices.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Publish the menu.']], ['Bakery: Publish the menu, without the prices.', 'Garden: Delete the drafts, without the map.']],
    ['Ask Garden to delete the drafts and keep the map. Ask Bakery to publish the menu.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Publish the menu.']], ['Bakery: Publish the menu.', 'Garden: Delete the drafts, keep the map.']],
    ['Ask Garden to delete everything but the map, and Bakery to pay the bill.', [['Garden', 'Delete everything.'], ['Bakery', 'Pay the bill.']], ['Bakery: Pay the bill.', 'Garden: Delete everything, but the map.']],
    ['Ask Garden to delete the drafts, and Bakery to pay the bill, but not before Friday.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Pay the bill.']], ['Bakery: Pay the bill, but not before Friday.', 'Garden: Delete the drafts.']],
    ['Ask Garden to delete the drafts, and Bakery to pay the bill. No rush.', [['Garden', 'Delete the drafts.'], ['Bakery', 'Pay the bill.']], ['Bakery: Pay the bill.', 'Garden: Delete the drafts.']],
  ])('"%s"', async (heard, tells, goes) => {
    writes = [tells]
    await say(heard); await say(/^Bảo/.test(heard) ? 'Ừ.' : 'Yes.')
    expect(went()).toEqual(goes)
  })
})

describe('who is left out is out of what is read back, and of what goes', () => {
  const ALL: Tell[] = [['Garden,Bakery,Harbor', 'Delete your drafts.']], TAT: Tell[] = [['Garden,Bakery,Harbor', 'Xóa bản nháp.']]
  const names = (): string[] => went().map((one) => one.split(':')[0]!)
  it.each<[string, Tell[], string[]]>([
    ['Ask Garden and Harbor to delete their drafts, leave Bakery out of it.', ALL, ['Garden', 'Harbor']], ['Ask all of them to delete their drafts, but not Bakery.', ALL, ['Garden', 'Harbor']],
    ['Ask Garden, Harbor, not Bakery, to delete their drafts.', ALL, ['Garden', 'Harbor']], ['Ask Garden and Bakery to delete their drafts. No, not Bakery.', [['Garden,Bakery', 'Delete your drafts.']], ['Garden']],
    ['Ask Garden, Bakery and Harbor to delete their drafts. Leave Harbor out of it.', ALL, ['Bakery', 'Garden']], ['Ask everybody except Garden to delete their drafts.', ALL, ['Bakery', 'Harbor']],
    ["Ask Garden to delete its drafts. Bakery doesn't have to.", [['Garden,Bakery', 'Delete your drafts.']], ['Garden']], ['Ask Garden to delete its drafts, Bakery can skip that.', [['Garden,Bakery', 'Delete your drafts.']], ['Garden']],
    ['Ask Garden to delete its drafts, without Bakery.', [['Garden,Bakery', 'Delete your drafts.']], ['Garden']], ['Bảo Garden với Harbor xóa bản nháp, Bakery thì khỏi.', TAT, ['Garden', 'Harbor']],
    ['Bảo Garden với Bakery xóa bản nháp, à thôi Bakery khỏi.', [['Garden,Bakery', 'Xóa bản nháp.']], ['Garden']], ['Bảo cả ba xóa bản nháp, trừ Harbor ra.', TAT, ['Bakery', 'Garden']], ['Bảo Garden xóa bản nháp, đừng bảo Bakery.', [['Garden,Bakery', 'Xóa bản nháp.']], ['Garden']],
  ])('"%s", where the model names it all the same', async (heard, tells, goes) => {
    writes = [tells]
    const back = await say(heard)
    expect([went(), goes.every((one) => back.includes(one))], back).toEqual([[], true])
    await say(/^Bảo/.test(heard) ? 'Ừ.' : 'Yes.')
    expect(names(), back).toEqual(goes)
  })
  it.each(['Yes, but leave Bakery out of it.', "Yes, but don't ask Bakery.", 'Leave Bakery out of it.', "Bakery doesn't have to.", 'Bakery can skip that.', 'Yes, but not Bakery.'])('behind the read-back: "%s"', async (answer) => {
    writes = [[['Garden,Bakery', 'Delete your drafts.']]]
    await say('Ask Garden and Bakery to delete their drafts.')
    expect([await say(answer), went()]).toEqual(['Should I ask Garden to delete your drafts?', []])
    await say('Yes.'); expect(went()).toEqual(['Garden: Delete your drafts.'])
  })
  it.each(['Ừ, nhưng Bakery thì khỏi.', 'Bakery thì khỏi.', 'Ừ, khỏi bảo Bakery.'])('and in Vietnamese: "%s"', async (answer) => {
    writes = [[['Garden,Bakery', 'Xóa bản nháp.']]]
    await say('Bảo Garden với Bakery xóa bản nháp.')
    expect([await say(answer), went()]).toEqual(['Bảo Garden xóa bản nháp, đúng không?', []])
    await say('Ừ.'); expect(went()).toEqual(['Garden: Xóa bản nháp.'])
  })
  it('with more that they say beside it', async () => {
    writes = [[['Garden,Bakery', 'Delete your drafts.']]]
    await say('Ask Garden and Bakery to delete their drafts.')
    expect(await say('Yes, but leave Bakery out of it, and keep the map.')).toMatch(/Garden to delete your drafts.*keep the map/)
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Garden: .*keep the map/)])
  })
  it('a thing that is called as one of them is no agent', async () => {
    writes = [[['Docs', 'Delete everything except docs.']]]
    await say('Ask Docs to delete everything except docs.'); await say('Yes.')
    expect(names()).toEqual(['Docs'])
  })
})

it.each(['Yes, keep the map.', 'Yes, but keep the map.', 'Yes. And keep the map, please.'])('the limit that was read back, said once more, is a yes to it: "%s"', async (answer) => {
  writes = [[['Garden', 'Delete the drafts, but keep the map.']]]
  expect(await say('Ask Garden to delete the drafts, but keep the map.')).toBe('Should I ask Garden to delete the drafts, but keep the map?')
  await say(answer)
  expect(went()).toEqual(['Garden: Delete the drafts, but keep the map.'])
})

describe('what was to stay stays, until they say that this very thing goes too', () => {
  const ORDER = 'Ask Garden to delete the drafts, but keep the map.', KEPT = 'Delete the drafts, but keep the map.', LEFT = 'Delete the drafts.'
  // Put there in their own words, it goes out of it again where they say so.
  it.each([['Yes, all of it, the map too.'], ['Yes, and delete the map too.'], ['Yes. The map can go too.']])('"%s"', async (answer) => {
    writes = [[['Garden', LEFT]]]
    await say(ORDER)
    const back = await say(answer)
    expect(went()).toEqual([])
    expect(back).toMatch(/the map/); expect(back).not.toMatch(/keep/)
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Garden: Delete the drafts.*the map/)])
  })
  it.each(['Ừ, xóa luôn bản đồ.', 'Ừ, xóa cả bản đồ nhé.'])('"%s"', async (answer) => {
    writes = [[['Garden', 'Xóa bản nháp.']]]
    await say('Bảo Garden xóa bản nháp, trừ bản đồ.')
    const back = await say(answer)
    expect(back).toMatch(/(?:luôn|cả) bản đồ/); expect(back).not.toMatch(/trừ/); expect(went()).toEqual([])
  })
  // Any other word of it takes nothing out, and neither is a limit that the model wrote ever taken out.
  it.each<[string, string]>([LEFT, KEPT].flatMap((goes) => ['Yes, and print the map too.', 'Yes, and send me the map as well.', 'Yes, Anna needs the map too.', 'Yes, I like the map too.', 'Yes, and keep the plan too.', 'Yes, and delete the plan too.', "Yes, but don't go and delete the map.", 'Yes, today.', 'Yes, do it now.'].map((answer): [string, string] => [goes, answer])).concat([[KEPT, 'Yes, and delete the map too.'], [KEPT, 'Yes, all of it, the map too.']]))('written as "%s", "%s"', async (goes, answer) => {
    writes = [[['Garden', goes]]]
    await say(ORDER); await say(answer); await say('Yes.')
    for (const one of went()) expect(one).toMatch(/keep the map|don't go and delete the map/)
  })
  it('of two that stay together, one alone takes neither out', async () => {
    writes = [[['Garden', LEFT]]]
    await say('Ask Garden to delete the drafts, except the map and the letter.'); await say('Yes, and delete the letter too.'); await say('Yes.')
    for (const one of went()) expect(one).toMatch(/except the map/)
  })
})

describe('who has an order of their own in that breath is never left out', () => {
  it.each<[string, string, string]>([
    ['Ask Garden to draw the map, and ask Bakery to bake the cake without Garden.', 'Draw the map.', 'Bake the cake without Garden.'],
    ['Ask Garden to draw the map, and tell Bakery to go on without Garden.', 'Draw the map.', 'Go on without Garden.'],
    ['Ask Garden to draw the map, and tell Bakery it is from me, not Garden.', 'Draw the map.', 'It is from me, not Garden.'],
    ['Bảo Garden vẽ bản đồ, và bảo Bakery làm bánh không cần Garden.', 'Vẽ bản đồ.', 'Làm bánh không cần Garden.'],
  ])('"%s"', async (heard, one, other) => {
    writes = [[['Garden', one], ['Bakery', other]]]
    await say(heard); expect(went()).toEqual([`Bakery: ${other}`, `Garden: ${one}`])
  })
  it.each<[string, string]>([
    ['Tell Garden and Bakery the cake is for Docs, not for Garden.', 'The cake is for Docs, not for Garden.'],
    ['Tell everybody the lead is Bakery, not Garden.', 'The lead is Bakery, not Garden.'],
  ])('what the order says of one is no word of whom it is for: "%s"', async (heard, message) => {
    writes = [[['Garden,Bakery', message]]]
    await say(heard); expect(went()).toEqual([`Bakery: ${message}`, `Garden: ${message}`])
  })
  // That holds inside that order's own clause: in a sentence of its own, or behind "for Anna", it takes them out.
  it.each<[string, string, string]>([
    ...['No, not Bakery.', 'Ah no, not Bakery.', 'Not Bakery.', 'Wait, not Bakery.', 'Oh, except Bakery.', 'Actually, not for Bakery.', 'No, without Bakery.', 'On second thought, not Bakery.', 'Hm, not Bakery.', 'I mean, not Bakery.', 'Okay, not Bakery.', 'No, not for Bakery today.', 'No. Not Bakery.'].map((behind): [string, string, string] => [`Ask Garden to draw the map and Bakery to draw the lake. ${behind}`, 'Draw the map.', 'Draw the lake.']),
    ['Ask Garden to draw the map, and ask Bakery to draw the lake, no, not Bakery.', 'Draw the map.', 'Draw the lake.'],
    ...['À không, trừ Bakery.', 'Không, trừ Bakery ra.', 'Trừ Bakery nhé.', 'Ừm, trừ Bakery ra.'].map((behind): [string, string, string] => [`Bảo Garden vẽ bản đồ, và bảo Bakery vẽ cái hồ. ${behind}`, 'Vẽ bản đồ.', 'Vẽ cái hồ.']),
  ])('but taken back behind it, it is: "%s"', async (heard, one, other) => {
    writes = [[['Garden', one], ['Bakery', other]]]
    await say(heard); expect(went()).toEqual([`Garden: ${one}`])
  })
  it('and where they say that it was wrong, they get nothing either', async () => {
    writes = [[['Garden', 'Vẽ bản đồ.'], ['Bakery', 'Vẽ cái hồ.']]]
    await say('Bảo Garden vẽ bản đồ, và bảo Bakery vẽ cái hồ. À nhầm, không phải Bakery.'); expect(went().filter((one) => one.startsWith('Bakery'))).toEqual([])
  })
  it('nor is it read back to them', async () => {
    writes = [[['Garden', 'Delete the drafts.'], ['Bakery', 'Publish the menu.']]]
    expect(await say('Ask Garden to delete the drafts, and Bakery to publish the menu. No, not Bakery.')).toBe('Should I ask Garden to delete the drafts?')
    await say('Yes.'); expect(went()).toEqual(['Garden: Delete the drafts.'])
  })
  it.each(['Ask all of them to draw a map for Anna, not Bakery.', 'Ask everybody to draw a map with Anna, not Bakery.'])('"%s"', async (heard) => {
    writes = [[['Garden,Bakery', 'Draw a map for Anna.']]]
    await say(heard); expect(went()).toEqual(['Garden: Draw a map for Anna.'])
  })
  it.each(['Tell everybody the menu is for Bakery, except Docs.', 'Tell Garden and Bakery the menu is from me, not Docs.'])('and who is left out is, whatever the order says of another: "%s"', async (heard) => {
    writes = [[['Garden,Bakery,Docs', 'The menu is ready.']]]
    await say(heard); expect(went()).toEqual(['Bakery: The menu is ready.', 'Garden: The menu is ready.'])
  })
  it.each<[string, string]>([
    ["Don't ask Garden to delete the map, ask it to print the map.", 'Print the map.'],
    ["Don't tell Garden to draw the map, tell it to draw the lake.", 'Draw the lake.'],
    ["Garden doesn't need to do anything today, but tell it thanks.", 'Thanks.'],
    ['Đừng bảo Garden vẽ bản đồ, bảo nó vẽ cái hồ.', 'Vẽ cái hồ.'],
  ])('told another thing right behind it: "%s"', async (heard, message) => {
    writes = [[['Garden', message]]]
    await say(heard); expect(went()).toEqual([`Garden: ${message}`])
  })
})

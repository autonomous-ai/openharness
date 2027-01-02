/** Several agents in one breath: whose words are whose (eachOwn.ts). Made-up sentences. */
import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { allOfOne, callsAnother, eachAsked, eachIn, filledUp, isAnothersToo, joined, ownWordsFor, partOfEach, splitFor, toThem } from './eachOwn.js'
import { partFor } from './saidWhom.js'
import { FakeReader } from './testing/fakes.js'

const its = new FakeReader(), [garden, bakery, harbor] = ['Garden', 'Bakery', 'Harbor'].map((name) => its.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent], agents = its.agents()
const nameOf = (id: string): string => agents.find((one) => one.id === id)!.name
const read = (heard: string): string => { const is = eachIn(agents, heard); return is === undefined ? 'one' : is === 'unsure' ? is : [...is.each.map((one) => `${one.agents.map(nameOf).join('+')}: ${one.words}`), ...(is.all ? [`all: ${is.all}`] : []), ...(is.lead ? [`lead: ${is.lead}`] : [])].join(' | ') }

describe('each has its own', () => {
  it.each([
    ['Ask Garden to publish the trail map and Bakery to publish the muffin menu.', 'Garden: publish the trail map | Bakery: publish the muffin menu'],
    ['Tell Garden to draw the map, and tell Bakery to write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Tell Garden to draw the map. Tell Bakery to write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Tell Garden to draw the map, Bakery to write the menu, and Harbor to run the tests.', 'Garden: draw the map | Bakery: write the menu | Harbor: run the tests'],
    ['Garden should draw the map, and Bakery write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Tell Garden to stop and Bakery to go on.', 'Garden: stop | Bakery: go on'],
    ['Garden the map, Bakery the menu.', 'Garden: the map | Bakery: the menu'],
    ['Garden draws the map, Bakery writes the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Tell the Garden to draw the map and the Bakery to write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Ask Garden how long it takes and Bakery when it opens.', 'Garden: how long it takes | Bakery: when it opens'],
    ['Tell Garden and Harbor to rest, and Bakery to write the menu.', 'Garden+Harbor: rest | Bakery: write the menu'],
    ['Tell Garden to draw the map, Bakery to write the menu, and both to finish by six.', 'Garden: draw the map | Bakery: write the menu | all: finish by six'],
    ['Bảo Garden vẽ bản đồ còn Bakery viết thực đơn.', 'Garden: vẽ bản đồ | Bakery: viết thực đơn'],
    ['Bảo Garden vẽ bản đồ, nhờ Bakery viết thực đơn.', 'Garden: vẽ bản đồ | Bakery: viết thực đơn'],
    ['Garden vẽ bản đồ, Bakery viết thực đơn, Harbor chạy test.', 'Garden: vẽ bản đồ | Bakery: viết thực đơn | Harbor: chạy test'],
    ['Publish now: Garden the map, Bakery the menu.', 'Garden: the map | Bakery: the menu | lead: Publish now:'],
    ['Garden the map, Bakery the menu, publish it please.', 'Garden: the map | Bakery: the menu | all: publish it please'],
    ['Garden and Bakery should each publish their own, Garden the map, Bakery the menu.', 'Garden: publish their own, the map | Bakery: publish their own, the menu'],
    ['Tell Garden to draw the map, Bakery to write the menu and Harbor to run the tests, and all three to finish by six.', 'Garden: draw the map | Bakery: write the menu | Harbor: run the tests | all: finish by six'],
    ['In đi: Garden bản đồ, Bakery thực đơn.', 'Garden: bản đồ | Bakery: thực đơn | lead: In đi:'],
    ['Nói với Garden vẽ bản đồ và nói với Bakery viết thực đơn.', 'Garden: vẽ bản đồ | Bakery: viết thực đơn'],
  ])('%s', (heard, is) => { expect(read(heard)).toBe(is) })
})
/** "The baker", with one called Bakery named at the head of its own sentence: somebody, and no agent. All of it, the payment too, had gone to Garden, and nothing to Bakery (2027-01-02). */
describe('somebody, or a thing, that is called nearly as an agent is', () => {
  it.each([
    ['Garden, delete the old lists. Bakery, pay the baker.', 'Garden: delete the old lists | Bakery: pay the baker'],
    ['Bakery, pay the baker. Garden, delete the old lists.', 'Bakery: pay the baker | Garden: delete the old lists'],
    ['garden, delete the old lists. bakery, pay my bakers.', 'Garden: delete the old lists | Bakery: pay my bakers'],
    ['Garden, delete the old lists. Bakery, pay a baker.', 'Garden: delete the old lists | Bakery: pay a baker'],
    ['Garden delete the old lists. Bakery pay the baker.', 'Garden: delete the old lists | Bakery: pay the baker'],
    ['Garden, rest. Bakery, ask the baker for a bill.', 'Garden: rest | Bakery: ask the baker for a bill'],
    ['Garden, draw the map. Bakery, tell the baker to rest.', 'Garden: draw the map | Bakery: tell the baker to rest'],
    ['Bakery, pay the bakery. Garden, draw the map.', 'Bakery: pay the bakery | Garden: draw the map'],
    ['Garden, water the garden. Bakery, ask the bakery for a bill.', 'Garden: water the garden | Bakery: ask the bakery for a bill'],
    ['Harbor, send the harbor to Dana. Bakery, buy the flour.', 'Harbor: send the harbor to Dana | Bakery: buy the flour'],
    ['Bakery, buy the flour. Harbor, send the harbor to Dana.', 'Bakery: buy the flour | Harbor: send the harbor to Dana'],
    ['Garden, xóa danh sách cũ. Bakery, trả tiền cho baker.', 'Garden: xóa danh sách cũ | Bakery: trả tiền cho baker'],
    ['Hey Garden, delete the old lists. Bakery, pay the baker please.', 'Garden: delete the old lists | Bakery: pay the baker please'],
    ['Garden, draw the map. Okay Bakery, write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Này Garden, vẽ bản đồ. Bakery, viết thực đơn.', 'Garden: vẽ bản đồ | Bakery: viết thực đơn'],
    ['Garden, draw the map. Hey Bakery, please write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Garden, delete the old lists. Bakery, can you write the menu?', 'Garden: delete the old lists | Bakery: write the menu'],
    ['Garden, draw the map. And hey Bakery, write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Hey Garden draw the map. Hey Bakery write the menu.', 'Garden: draw the map | Bakery: write the menu'],
    ['Hello Garden, delete the old lists. Bakery, pay the baker.', 'Garden: delete the old lists | Bakery: pay the baker'],
    ['Harbor, find the map. Send the harbor to Dana. Bakery, buy the flour.', 'Harbor: find the map. Send the harbor to Dana | Bakery: buy the flour'],
    ['Garten, water the garden. Bakery, pay the bills.', 'Garden: water the garden | Bakery: pay the bills'],
    // "Tell the bakery" tells that agent, also where it is named by itself behind that.
    ['Garden, draw the map. Tell the bakery to write the menu. Bakery, be quick.', 'Garden: draw the map | Bakery: write the menu, be quick'],
    ['Ask the bakery to write the menu, and ask the garden to print it for Bakery.', 'Bakery: write the menu | Garden: print it for Bakery'],
    ['Ask the garden to draw the map and send it to the bakery, and ask the bakery to print it.', 'Garden: draw the map and send it to the bakery | Bakery: print it'],
    ['Ask Harbor to draw the map for Bakery, and tell the bakery to print it.', 'Harbor: draw the map for Bakery | Bakery: print it'],
    ['Ask Harbor to ship it to Bakery and the bakery to write the menu.', 'Harbor: ship it to Bakery | Bakery: write the menu'],
    ['Garden and Bakery, draw the map. Tell the bakery to print it.', 'Garden: draw the map | Bakery: draw the map, and print it'],
    ['Tell Gordon to draw the map and Bakery to write the menu. Garden, use blue ink.', 'Garden: draw the map | Bakery: write the menu. Garden, use blue ink'],
    // Told so and named nowhere else, it is that agent.
    ['Tell the garden to draw the map and the bakery to write the menu.', 'Garden: draw the map | Bakery: write the menu'],
  ])('%s', (heard, is) => { expect(read(heard)).toBe(is) })
  it('and alone in it, it is one order for that one', () => { for (const heard of ['Bakery, pay the baker.', 'Harbor, pay the harbor.', 'For Garden, write the menu. Bakery, rest.', 'Not Garden, draw the map. Bakery, rest.', 'Bakery, delete the old lists. Sorry Garden, delete them.', 'Bakery, delete the old lists. Actually Garden, delete them.', 'Garden, draw the map. Call Bakery, order the flour.', 'Garden, vẽ bản đồ. Gọi Bakery, đặt bánh mì.']) expect(read(heard)).toBe('one') })
})
it.each([
  ['Tell Garden to delete the old lists and Bakery to email Dana.', 'Garden to delete the old lists, and Bakery to email Dana'],
  ['Ask Garden to please print the map and Bakery the menu.', 'Garden to print the map, and Bakery to print the menu'],
  ['Ask Garden to also print the map and Bakery the menu.', 'Garden to print the map, and Bakery to print the menu'],
  ['Tell Garden to open the map and Bakery to commit.', 'Garden to open the map, and Bakery to commit'],
  ['Tell Garden to delete the old lists and Bakery to hurry.', 'Garden to delete the old lists, and Bakery to hurry'],
  ['Garden, delete the old lists. Bakery, email Dana.', 'Garden to delete the old lists, and Bakery to email Dana'],
  ['Garden, delete the old lists, and Bakery, email Dana.', 'Garden to delete the old lists, and Bakery to email Dana'],
  ["Garden, delete the old lists. Bakery, don't pay Dana.", "Garden to delete the old lists, and Bakery not to pay Dana"],
  ['Garden, print the map. Bakery, the menu.', 'Garden to print the map, and Bakery to print the menu'],
  ['Garden, print the map. Bakery, only the menu.', undefined],
  ['Garden, print the map. Bakery, just email Dana.', 'Garden to print the map, and Bakery to email Dana'],
  ['Garden, just print the map. Bakery, close the window.', 'Garden to print the map, and Bakery to close the window'],
  ['Let Garden delete the old lists and let Bakery pay the baker.', 'Garden to delete the old lists, and Bakery to pay the baker'],
  ['Garden, delete the old lists. And you, Bakery, pay the baker.', 'Garden to delete the old lists, and Bakery to pay the baker'],
  ['Garden, delete the old lists. Bakery, never pay Dana.', 'Garden to delete the old lists, and Bakery to never pay Dana'],
  ['Garden, buy the seeds. Bakery, more flour.', 'Garden to buy the seeds, and Bakery to buy more flour'],
  ['Garden, order the seeds. Bakery, two new signs.', 'Garden to order the seeds, and Bakery to order two new signs'],
  ['Can you tell Garden to delete the old lists and Bakery to write the menu?', 'Garden to delete the old lists, and Bakery to write the menu'],
  // A question is asked by itself.
  ['Garden, delete the map. Bakery, have you paid the baker?', undefined],
  ['Ask Garden to switch to blue and Bakery to green.', 'Garden to switch to blue, and Bakery to switch green'],
])('a doing is borrowed only where there is none: %s', (heard, is) => { expect(eachAsked(agents, heard, nameOf)?.words).toBe(is) })
describe('one thing for all of them', () => {
  it.each([
    'Ask Garden and Bakery to publish the menu.', 'Tell Garden, Bakery and Harbor to rest.', 'Tell both Garden and Bakery to write a summary.', 'Tell Garden and Bakery to each write one title.', 'Garden and Bakery should draw the map and write the menu.',
    'Tell Garden to rest and Bakery too.', 'Tell Garden to rest, and Bakery as well.', 'Tell Garden to rest and Bakery to do the same.', 'Tell Garden to rest and Bakery to rest.', 'Tell Garden and tell Bakery to rest.',
    'Tell Garden to send the map to Bakery.', 'Tell Garden to ask Bakery for the menu.', 'Tell Garden that Bakery is closed.', 'Tell Garden to wait for Bakery.', 'Tell Garden, no, Bakery to write the menu.', 'Tell Garden to draw the map.', 'Ask Garden for the map of Bakery.',
    'Bảo Garden với Bakery nghỉ.', 'Bảo cả Garden và Bakery viết tóm tắt.', 'Bảo Garden nghỉ, Bakery cũng vậy.', 'Bảo Garden gửi bản đồ cho Bakery.',
  ])('%s', (heard) => { expect(read(heard)).toBe('one') })
})
it.each(['Tell Garden to draw the map, and Bakery.', 'Tell Garden to draw the map, no, Bakery to write the menu.', 'Tell Garden and Bakery to draw the map and write the menu respectively.'])('whose it is cannot be told: %s', (heard) => { expect(read(heard)).toBe('unsure') })

describe('a message that has what stands with the name of another', () => {
  const HEARD = 'Ask Garden to publish the trail map and Bakery to publish the muffin menu.', is = (to: ChiefAgent[], message: string, heard = HEARD, asked?: string): string => { const one = isAnothersToo(agents, { heard, asked }, to.map(({ id }) => id), message); return one === undefined ? 'goes' : one === 'unsure' ? one : 'not' }
  it.each<[string, ChiefAgent[], string, string, string?]>([
    ['both, for both', [garden, bakery], 'Publish the trail map. Publish the muffin menu.', 'not'], ['one of them, for both', [garden, bakery], 'Publish the trail map.', 'not'], ['both, for one', [garden], 'Publish the trail map and the muffin menu.', 'not'], ["the other's", [bakery], 'Publish the trail map.', 'not'],
    ['its own', [garden], 'Publish the trail map.', 'goes'], ['its own', [bakery], 'Publish the muffin menu.', 'goes'], ['one thing for both', [garden, bakery], 'Publish the menu.', 'goes', 'Ask Garden and Bakery to publish the menu.'],
    ['what is for all', [garden], 'Draw the map, and finish by six.', 'goes', 'Tell Garden to draw the map, Bakery to write the menu, and both to finish by six.'], ['whose it is cannot be told', [garden, bakery], 'Draw the map.', 'unsure', 'Tell Garden to draw the map, and Bakery.'],
    ['it is to ask the other', [garden], 'Draw the map, then ask Bakery for the menu.', 'goes', 'Tell Garden to draw the map, then ask Bakery for the menu.'],
  ])('%s', (_, to, message, goes, heard) => { expect(is(to, message, heard)).toBe(goes) })
  it.each<[string, ChiefAgent[], string, string, string]>([
    ['one of them, as they want it published', [garden], 'Publish the map.', 'goes', 'Garden the map, Bakery the menu, publish it please.'], ['its own, and what both are to do', [garden], 'Publish the map.', 'goes', 'Garden and Bakery should each publish their own, Garden the map, Bakery the menu.'],
    ['as the first is told to', [bakery], 'Publish the menu.', 'goes', 'Tell Garden to publish the map, and Bakery the menu.'], ["the other's, told so", [bakery], 'Publish the map.', 'not', 'Tell Garden to publish the map, and Bakery the menu.'],
    ['both, behind what both are to do', [garden, bakery], 'Publish the map and the menu.', 'not', 'Garden and Bakery should each publish their own, Garden the map, Bakery the menu.'],
  ])('%s', (_, to, message, goes, heard) => { expect(is(to, message, heard)).toBe(goes) })
  it.each<[string, string, string]>([['Yes, but after six.', 'Publish the map and the menu after six.', 'not'], ['Tell both to stop.', 'Stop.', 'goes'], ['Both of them, the map and the menu.', 'Publish the map and the menu.', 'goes']])('behind what Chief had asked of both: "%s"', (heard, message, goes) => {
    expect(is([garden, bakery], message, heard, 'Should I ask Garden to publish the map, and Bakery to publish the menu?')).toBe(goes)
  })
  it('names nobody of theirs', () => { expect(is([harbor], 'Publish the trail map.')).toBe('goes') })
})

describe('what each of them reads', () => {
  const of = (heard: string, to: ChiefAgent[]): string | null | undefined => partOfEach(agents, heard, to.map(({ id }) => id))
  it('of their words, its own part', () => {
    const heard = 'Ask Garden to publish the map and Bakery to publish the menu.'
    expect([of(heard, [garden]), of(heard, [bakery]), of(heard, [garden, bakery])]).toEqual(['Garden to publish the map.', 'Bakery to publish the menu.', null])
  })
  it('with what stands before all of them', () => { expect(of('Publish now: Garden the map, Bakery the menu.', [bakery])).toBe('Publish now: Bakery the menu.') })
  it('nothing where the cut is not sure', () => { expect(of('Tell Garden to draw the map, and Bakery.', [garden])).toBeNull() })
  it('all of it where it is one order', () => { expect(of('Tell Garden and Bakery to rest.', [garden])).toBeUndefined() })
  const parts = (message: string, to: ChiefAgent[] = [garden, bakery]): string => { const is = splitFor(agents, message, to.map(({ id }) => id)); return is === undefined ? 'one' : is === null ? 'not sure' : is.map((one) => `${one.agents.map(nameOf).join('+')}: ${one.message}`).join(' | ') }
  it.each([
    ['Garden: draw the map. Bakery: write the menu.', 'Garden: Draw the map. | Bakery: Write the menu.'], ['Ask Garden to publish the map and Bakery to publish the menu.', 'Garden: Publish the map. | Bakery: Publish the menu.'], ['Publish now: Garden the map, Bakery the menu.', 'Garden: Publish now: the map. | Bakery: Publish now: the menu.'],
    ['Tell Garden not to print the map, and Bakery to print the menu.', 'Garden: Do not print the map. | Bakery: Print the menu.'], ['Tell Garden to publish the map, and Bakery the menu.', 'not sure'], ['Publish the map.', 'one'], ['Garden đăng bản đồ, còn Bakery in thực đơn.', 'Garden: Đăng bản đồ. | Bakery: In thực đơn.'], ['Garden should not print the map, and Bakery should print the menu.', 'Garden: Do not print the map. | Bakery: Print the menu.'],
  ])('a message that says who gets what: "%s"', (message, is) => { expect(parts(message)).toBe(is) })
  it('for one of them alone', () => { expect(parts('Garden to publish the map, and Bakery to publish the menu', [bakery])).toBe('Bakery: Publish the menu.') })
  it.each<[string[], string | undefined]>([
    [['Publish the map.', 'Publish the menu.'], 'Garden to publish the map, and Bakery to publish the menu'], [['Draw the map.', 'Write the menu.', 'Run the tests.'], 'Garden to draw the map, Bakery to write the menu, and Harbor to run the tests'], [['Đăng bản đồ.', 'Đăng thực đơn.'], 'Garden đăng bản đồ, còn Bakery đăng thực đơn'],
    [['Publish the map. It is late.', 'Publish the menu.'], undefined], [['Publish the map, and Harbor to rest.', 'Publish the menu.'], undefined], [['Yes, 40.', 'Publish the menu.'], undefined],
  ])('said together, %j', (all, said) => { expect(joined(agents, all.map((words, n) => ({ agents: [agents[n]!.id], words })), nameOf)).toBe(said) })
  it.each([
    ['Ask both Garden and Bakery to publish the hours.', 'Publish the hours.'], ['Garden and Bakery should each publish the hours.', 'Publish the hours.'], ['Bảo Garden với Bakery đăng giờ mở cửa.', 'Đăng giờ mở cửa.'], ['Garden và Bakery mỗi bên đăng giờ mở cửa nhé.', 'Đăng giờ mở cửa nhé.'], ['Tell Garden and Bakery not to print.', 'Do not print.'],
    ['Publish the hours.', 'Publish the hours.'], ['Tell Garden and Bakery that lunch is ready.', 'Tell Garden and Bakery that lunch is ready.'], ['Ask Garden and Bakery for the hours.', 'Ask Garden and Bakery for the hours.'], ['Ask Garden to publish the hours.', 'Ask Garden to publish the hours.'], ['Tell Garden and Bakery we are closing.', 'Tell Garden and Bakery we are closing.'],
  ])('one order for both, without their names: "%s"', (message, is) => { expect(toThem(agents, message, [garden.id, bakery.id])).toBe(is) })
  it('of three', () => { expect(['Ask all three, Garden, Bakery and Harbor, to publish the hours.', 'Bảo Garden, Bakery với Harbor đăng giờ mở cửa.'].map((message) => toThem(agents, message, agents.map(({ id }) => id)))).toEqual(['Publish the hours.', 'Đăng giờ mở cửa.']) })
})
/** For Bakery all of "Garden, delete the old lists. Bakery, don't pay Dana." had been read back, and had gone at the yes (2027-01-02). */
describe('an order that calls another by its name', () => {
  it.each([
    ["Garden, delete the old lists. Bakery, don't pay Dana.", "Bakery, don't pay Dana."], ['Garden, delete the old lists. Bakery, never pay Dana.', 'Bakery, never pay Dana.'], ["Garden, delete the old lists. Bakery, don't touch the menu.", "Bakery, don't touch the menu."],
    ['Garden, delete the map. Bakery, have you paid the baker?', 'Bakery, have you paid the baker?'], ['Garden, close the door. Bakery, just print the menu.', 'Bakery, just print the menu.'],
  ])('what is for Bakery in "%s"', (heard, is) => { expect(partFor(agents, heard, [bakery])).toBe(is) })
  it('and for the one that is told behind it', () => { expect(partFor(agents, 'Bakery, pay the baker, and tell the garden to rest.', [garden])).toBe('garden to rest.') })
  it.each([
    "Garden, delete the old lists. Bakery, don't pay Dana.", 'Garden, email Dana. Bakery, rest.', 'Garden delete the old lists. Bakery rest.', 'Hey Garden, please print the map. Bakery, rest.', 'Bakery, rest. And you, Garden, print the map.',
    'Garden, have you paid the baker? Bakery, rest.', "Garden, don't pay Dana.", 'Garden, xóa danh sách cũ đi. Bakery, nghỉ đi.', 'Garden, ask Bakery for the list and print it.', 'Garden, tell me what Bakery said about the menu.',
  ])('is not for Bakery: "%s"', (text) => { expect([callsAnother(agents, text, [bakery.id]), callsAnother(agents, text, [garden.id, bakery.id])]).toEqual([true, true]) })
  it.each([
    'Garden is closed today.', 'Ask Garden for the list and print it.', 'Tell me what Garden said about the menu.', 'Garden, Bakery, stop the work.', 'Garden and Bakery, stop the work.', 'Send the menu to Dana, Garden and Harbor.', 'Print the menu. Garden has the map.', 'Garden test results are in.',
    'Garden, the new one, is closed.', 'Garden, next door, is closed today.', 'Garden, then Harbor.', 'Write "Garden, open the door." on the sign.', 'Print these: Garden, Harbor and Docs.', 'Pay the baker.', 'Bakery, print the menu for Garden.', 'Garden nghỉ rồi.', 'Hỏi Garden lấy danh sách.',
  ])('may be for Bakery: "%s"', (text) => { expect(callsAnother(agents, text, [bakery.id])).toBe(false) })
  it.each(['Garden, when you are done, tell Bakery to start.', 'Hey Garden, when you are done, tell Bakery to start.', 'Garden, please, if it rains, tell Bakery to close the window.', 'Hey Garden, if it rains, please tell Bakery to close the window.', 'Tell Garden, when it is done, to tell Bakery to start.', 'Garden, when you are done tell Bakery to start.', 'Garden, if the map is ready, tell Bakery to print it.', 'Garden, where the map is wrong, have Bakery print it.', 'Garden, khi nào xong thì bảo Bakery bắt đầu.'])('is all for the one that is called: "%s"', (heard) => { expect([eachIn(agents, heard), callsAnother(agents, heard, [garden.id])]).toEqual([undefined, false]) })
  it.each<[string, string | undefined, string | undefined]>([
    ['Tell Garden to delete the map and ask Bakery how long it takes.', 'Delete the map.', 'How long it takes to delete the map.'], ['Garden, delete the map. Bakery, is the menu ready?', 'Delete the map.', 'Is the menu ready?'], ['Tell Garden to delete the map, and have Bakery print the menu.', 'Delete the map.', 'Print the menu.'],
    ['Garden, delete the map.', 'Garden, delete the map.', undefined], ['Garden, when you are done, print the map, and Bakery, bake the muffins.', 'When you are done, print the map.', 'Bake the muffins.'],
    ...['Garden, print the list, then tell Bakery it is done.', 'Tell Garden to print the list and let Bakery know.', 'Tell Garden to print the map and ask Bakery for the list.', 'Garden, ask Bakery how long it takes and print that.'].map((all): [string, string, undefined] => [all, all, undefined]),
  ])('"%s": "%s" is for Garden, and "%s" for Bakery', (text, its, other) => { expect([ownWordsFor(agents, text, [garden.id]), ownWordsFor(agents, text, [bakery.id])]).toEqual([its, other]) })
})
describe('what is all for one, and where that ends', () => {
  const FORMS: Array<[heard: string, its: string]> = [
    ['Tell Garden to ask Bakery for the list and print it.', 'Ask Bakery for the list and print it.'], ['Garden, ask Bakery for the list and print it.', 'Ask Bakery for the list and print it.'],
    ['Tell Garden to start when Bakery is done.', 'Start when Bakery is done.'], ['Garden, when you are done, tell Bakery to start.', 'When you are done, tell Bakery to start.'],
  ]
  it.each(FORMS.flatMap(([heard, its]) => ['How is Harbor doing?', 'Cancel the Harbor one.', 'What time is it?', 'Thanks.'].map((behind) => [`${heard} ${behind}`, its, behind] as const)))('"%s"', (heard, its, behind) => {
    expect(allOfOne(agents, heard)).toMatchObject({ agent: garden.id, words: its, rest: behind })
    expect(filledUp(agents, heard, [garden.id], its)).toBeUndefined()
  })
  it.each(FORMS)('a loose sentence behind it stands apart, and what is tied to it does not: "%s"', (heard, its) => {
    expect(allOfOne(agents, `${heard} Count the chairs.`)).toMatchObject({ words: its, more: 'Count the chairs.', rest: '' })
    expect(allOfOne(agents, `${heard} After that, count the chairs.`)).toMatchObject({ words: `${its} After that, count the chairs.`, more: '', rest: '' })
  })
  it.each(['how many pages there are', 'if the map is done', 'when it opens'])('"it" is something one does, and no question: "%s"', (asks) => { expect(read(`Ask Garden ${asks} and ask Bakery how long it takes.`)).toBe(`Garden: ${asks} | Bakery: how long it takes`) })
  it.each(FORMS.flatMap(([heard]) => ['Cancel that.', 'Cancel the last one.', 'Never mind.', 'No, stop.', 'Cancel the Garden one.'].map((back) => `${heard} ${back}`)))('taken back, nobody can tell: "%s"', (heard) => { expect(allOfOne(agents, heard)).toBeUndefined() })
  it.each(['Tell Garden to water the roses.', 'Garden, water the roses.'].flatMap((heard) => ['How is Harbor doing?', 'Cancel the Harbor one.', 'Cancel that.', 'Cancel the last one.', 'Harbor, sweep the pier.', 'Tell Harbor to sweep the pier.'].map((behind) => `${heard} ${behind}`)))('the other is named only behind it, or nobody is: "%s"', (heard) => {
    expect([allOfOne(agents, heard), filledUp(agents, heard, [garden.id], 'Water the roses.')]).toEqual([undefined, undefined])
  })
})
describe('another is only spoken of: it is one order, and goes as it is', () => {
  it.each<[string, string]>([
    ['Tell Garden I talked to Harbor, Bakery is late.', 'I talked to Harbor, Bakery is late.'], ['Tell Garden to start, Bakery finished the menu.', 'Start, Bakery finished the menu.'], ['Tell Garden to start now, Bakery has the menu.', 'Start now, Bakery has the menu.'], ['Tell Garden the Bakery menu is ready.', 'The Bakery menu is ready.'],
    ["Ask Garden to check Bakery's page.", "Check Bakery's page."], ['Tell Garden that Harbor should wait.', 'Harbor should wait.'], ['Tell Garden to start when Bakery is done.', 'Start when Bakery is done.'], ['Tell Garden to draw the map like Bakery did.', 'Draw the map like Bakery did.'], ['Tell Garden to work with Bakery on the menu.', 'Work with Bakery on the menu.'],
    ['Tell Garden to take over the menu, Bakery was too slow.', 'Take over the menu, Bakery was too slow.'], ['Is Bakery done? Then tell Garden to start.', 'Start.'], ['Bakery is done, so tell Garden to print the menu.', 'Print the menu.'], ['Bakery finished the menu. Tell Garden to print the menu.', 'Print the menu.'],
    ['Bảo Garden bắt đầu đi, Bakery xong thực đơn rồi.', 'Bắt đầu đi, Bakery xong thực đơn rồi.'], ['Bảo Garden in thực đơn, Bakery đang bận.', 'In thực đơn, Bakery đang bận.'],
  ])('"%s"', (heard, message) => { expect([isAnothersToo(agents, { heard }, [garden.id], message), splitFor(agents, message, [garden.id])]).toEqual([undefined, undefined]) })
})
describe('one of them has a part of its own beside what is for both', () => {
  it.each<[string, string[]]>([
    ['Ask Garden and Bakery to delete their drafts, but Garden should keep the trail map.', ['Delete their drafts, but keep the trail map.', 'Delete their drafts.']],
    ['Ask Garden and Bakery to delete the old files, and Bakery keeps the plum cake.', ['Delete the old files.', 'Delete the old files, but keep the plum cake.']],
    ['Ask both Garden and Bakery to delete their photos, only Garden keeps the roses.', ['Delete their photos, but keep the roses.', 'Delete their photos.']],
    ['Ask Garden and Bakery to publish their pages, but Bakery without the prices.', ['Publish their pages.', 'Publish their pages, but without the prices.']],
    ['Garden and Bakery can delete their lists. Garden should spare the seed list.', ['Delete their lists, but spare the seed list.', 'Delete their lists.']],
    ['Ask Garden and Bakery to print their lists, but Garden only the seed list.', ['Print their lists, but only the seed list.', 'Print their lists.']],
    ['Ask Garden and Bakery to sort their lists, and Garden to print the map.', ['Sort their lists, and print the map.', 'Sort their lists.']],
    ['Bảo Garden với Bakery xóa bản nháp, nhưng Garden giữ lại bản đồ.', ['Xóa bản nháp, nhưng giữ lại bản đồ.', 'Xóa bản nháp.']],
    ['Garden và Bakery đăng trang đi, riêng Bakery bỏ phần giá ra.', ['Đăng trang đi.', 'Đăng trang đi, nhưng bỏ phần giá ra.']],
  ])('"%s"', (heard, parts) => {
    const both = [garden.id, bakery.id], each = splitFor(agents, heard, both)!
    expect(both.map((id) => each.filter((one) => one.agents.includes(id)).map(({ message }) => message))).toEqual(parts.map((one) => [one]))
    // What is read back is split to the same again: one yes sends just that.
    const asked = eachAsked(agents, heard, nameOf)!
    expect(splitFor(agents, asked.words, asked.agents)).toEqual(each)
    expect(isAnothersToo(agents, { heard }, both, parts.find((one) => !/but|nhưng/u.test(one))!)).toBeDefined()
  })
})
describe('asked back with what there is', () => {
  it.each([
    ['Tell Garden to print the trail map, and Bakery the muffin menu.', 'Garden to print the trail map, and Bakery to print the muffin menu'],
    ['Ask Garden to publish the map and Bakery the menu, only the summer ones.', 'Garden to publish the map, and Bakery to publish the menu, only the summer ones'],
    ['Ask Garden to put up the map, Bakery the menu.', 'Garden to put up the map, and Bakery to put up the menu'],
    ['Bakery bakes the rolls, Garden waters the roses, and Harbor publishes the page.', 'Bakery to bake the rolls, Garden to water the roses, and Harbor to publish the page'],
    ['Bảo Garden in bản đồ, còn Bakery thực đơn.', 'Garden in bản đồ, còn Bakery in thực đơn'],
  ])('"%s"', (heard, words) => { expect(eachAsked(agents, heard, nameOf)?.words).toBe(words) })
  it.each(['Tell Garden to rest.', 'Ask Garden and Bakery to rest.', 'Ask Garden to print the map, and Bakery nothing.'])('not "%s"', (heard) => { expect(eachAsked(agents, heard, nameOf)).toBeUndefined() })
})
describe('what "it" is may stand in the part for another', () => {
  const TO_BOTH = 'Tell Harbor to draft a lunch invitation. Tell Garden to hang it up.'
  it.each([['Hang the lunch invitation up.', undefined], ['Draft a lunch invitation and hang it up.', 'not']])('"%s"', (message, is) => {
    expect(isAnothersToo(agents, { heard: TO_BOTH }, [garden.id], message) && 'not').toBe(is)
  })
})

describe('beside seven closed ones of each name', () => {
  // As on a computer where the same names were opened again and again, in small letters.
  const all = new FakeReader(), old = ['garden', 'bakery'].flatMap((name) => Array.from({ length: 7 }, (_, i) => all.add(name, { id: `${i}-old-${name}`, state: 'stopped' }).id)), [green, bread] = ['garden', 'bakery'].map((name) => all.add(name)) as [ChiefAgent, ChiefAgent], now = all.agents()
  const called = (id: string): string => now.find((one) => one.id === id)!.name
  it.each([
    ['Ask garden to publish the seed list and bakery to publish the bread list.', 'garden to publish the seed list, and bakery to publish the bread list'],
    ['Tell garden to delete the old beds, and bakery the old loaves.', 'garden to delete the old beds, and bakery to delete the old loaves'],
    ['Bảo garden đăng danh sách hạt, còn bakery đăng danh sách bánh.', 'garden đăng danh sách hạt, còn bakery đăng danh sách bánh'],
  ])('"%s": each of the two that run has its own, and one question holds both', (heard, words) => {
    const is = eachAsked(now, heard, called)!
    expect([is.words, is.agents]).toEqual([words, [green.id, bread.id]])
    expect(splitFor(now, is.words, is.agents)!.map(({ agents: to }) => to)).toEqual([[green.id], [bread.id]])
    expect(is.agents.some((id) => old.includes(id))).toBe(false)
  })
  it('and a part is for the one that runs', () => { expect(partOfEach(now, 'Ask garden to print the seed list and bakery to print the bread list.', [bread.id])).toBe('bakery to print the bread list.') })
})

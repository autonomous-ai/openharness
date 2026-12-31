import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import type { MaybePick } from './picks.js'
import { missedIn, mayName, saysWhom } from './saidWhom.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let picks: (asked: MaybePick) => Promise<boolean | undefined>, judged: MaybePick[]
let reader: FakeReader, devices: FakeDevices, delivery: Delivery, back: Array<{ agents: string[]; message: string }>, crowds: number[], seconds: number[], lasting: boolean
const turn = (heard: string, more: Partial<Turn> = {}): Turn => ({
  heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', onShaky: ({ agents, message }) => { back.push({ agents: agents.map(nameOf), message }) }, onCrowd: ({ agents }) => { crowds.push(agents.length) }, onSecond: ({ agents }) => { seconds.push(agents.length) }, ...more,
})
const nameOf = (id: string): string => reader.agents().find((one) => one.id === id)!.name
const tell = async (heard: string, agents: string[], message: string, more: { who?: string; turn?: Partial<Turn> } = {}) => await delivery.tell(turn(heard, more.turn), { agents, message, words: heard, ...(more.who !== undefined && { who: more.who }) })
const went = (): string[] => devices.sends.map(({ agentId }) => nameOf(agentId))

beforeEach(async () => {
  judged = []; picks = async () => true
  reader = new FakeReader(); devices = new FakeDevices(); back = []; crowds = []; seconds = []; lasting = false
  for (const name of ['Mây', 'Ốc', 'Sương', 'Lamp', 'Ribbon', 'Otter']) reader.add(name)
  delivery = openDelivery({ reader, decisions: await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} }), devices, lasts: async () => lasting, picks: async (asked) => { judged.push(asked); return await picks(asked) } })
})

describe('it goes at once as before', () => {
  it.each([
    ['Ốc để lề hẹp thôi.', ['Ốc'], 'Để lề hẹp thôi.', undefined], ['mây dò lại bản đồ đi', ['Mây'], 'Dò lại bản đồ đi.', undefined], ['Tell Ribbon and Lamp to cut the intro.', ['Ribbon', 'Lamp'], 'Cut the intro.', undefined],
    ['tell it to check the lamp', ['Otter'], 'Check the lamp.', 'it'], ['bảo nó chụp mây đi', ['Ốc'], 'Chụp mây đi.', 'nó'], ['Make the title shorter, please.', ['Otter'], 'Make the title shorter, please.', undefined],
    ['Not Ribbon.', ['Otter'], 'Cut the intro.', undefined], ['Ribbon is done. Now have Otter cut the intro.', ['Otter'], 'Cut the intro.', undefined],
    ['Ask Ribbon what Lamp needs.', ['Ribbon'], 'What does Lamp need?', undefined],
  ])('"%s"', async (heard, to, message, who) => {
    const more = heard === 'Not Ribbon.' ? { turn: { before: 'Ribbon, or Otter?', talk: [{ heard: 'Tell them to cut the intro.', said: 'Ribbon, or Otter?' }] } } : { ...(who !== undefined && { who }) }
    expect(await tell(heard, to, message, more)).toMatchObject({ ok: true })
    expect(went().sort()).toEqual([...to].sort())
    expect(back).toEqual([])
  })
})

describe('everyone is for words that say all of them', () => {
  it.each<[string, string, number?]>([
    ['All of you save your work.', 'Save your work.', 6], ['Nobody touches the map.', 'Nobody touches the map.'], ['Tell them all to save the work.', 'Save the work.'], ['Tell every agent to save the work.', 'Save the work.'], ['Have all of them save the work.', 'Save the work.'], ['Save the work, everybody.', 'Save the work.'], ['Bảo cả nhóm lưu lại.', 'Lưu lại.'], ['Cả tụi nó nghỉ tay đi.', 'Nghỉ tay đi.'], ['Tất cả nghỉ tay đi.', 'Tất cả nghỉ tay đi.'], ['No one touches the map.', 'No one touches the map.'], ['No more emojis, all of you.', 'No more emojis.'], ['Đứa nào cũng lưu lại nha.', 'Lưu lại nha.'],
    ['kêu hết tụi nó lưu lại', 'Lưu lại.'], ['Mọi agent lưu lại.', 'Lưu lại.'], ['Everyone but Lamp saves the work.', 'Save the work.', 5],
  ])('"%s": it goes to each of them at once, and nobody is asked', async (heard, message, n = 6) => {
    expect(await tell(heard, ['everyone'], message)).toMatchObject({ ok: true })
    expect([crowds, back, seconds, went().length]).toEqual([[], [], [], n])
  })
  it('what cannot be taken back is read back once, to all of them', async () => {
    lasting = true
    expect(await tell('Everyone deletes the old maps.', ['everyone'], 'Delete the old maps.')).toMatchObject({ ok: false })
    expect([crowds, seconds, went()]).toEqual([[], [6], []])
  })
  it('the end of a whole project is still read back, with how many', async () => {
    expect(await tell('Everyone deletes everything.', ['everyone'], 'Delete everything.')).toMatchObject({ ok: false })
    expect([[...crowds, ...seconds], went()]).toEqual([[6], []])
  })
  // "Nobody touches the map" had gone to the one that draws maps, and to nobody else.
  it.each([['Nobody touches the map.', 'Do not touch the map.'], ['Cả nhóm phải chạy thử trước khi xong.', 'Chạy thử trước khi xong.'], ['Ai cũng phải lưu lại.', 'Lưu lại.'], ['Everybody needs to save first.', 'Save first.'], ['Tất cả xoá mấy bản nháp cũ đi.', 'Xoá mấy bản nháp cũ đi.']])('"%s" to one alone waits, and the model hears that it may be for all, once', async (heard, message) => {
    const its = turn(heard), input = { agents: ['Otter'], message, words: heard }
    expect(await delivery.tell(its, input)).toMatchObject({ ok: false, why: expect.stringContaining('"everyone"') })
    expect([crowds, back, went()]).toEqual([[], [], []])
    expect(await delivery.tell(its, input)).toMatchObject({ ok: true })
  })
  it('those that they leave out are missed by nobody', async () => {
    expect(await tell('Everyone but Lamp saves the work.', ['Mây', 'Ốc', 'Sương', 'Ribbon', 'Otter'], 'Save the work.')).toMatchObject({ ok: true })
    expect(went()).toHaveLength(5)
  })
  it.each([['All titles should be shorter.', 'All titles should be shorter.'], ['Make them all smaller.', 'Make them all smaller.']])('"%s" to one goes: that is what it is about', async (heard, message) => {
    expect(await tell(heard, ['Otter'], message)).toMatchObject({ ok: true })
  })
  it.each([['dò lại bản đồ thôi khoan vẽ gì hết', 'Dò lại bản đồ thôi, khoan vẽ gì hết.'], ['paint the door green', 'Paint the door green.'], ['Để lề vừa nha.', 'Để lề vừa nha.']])('"%s" does not: nobody gets it, and nobody is asked whether all shall', async (heard, message) => {
    for (const agents of [['everyone'], reader.agents().map(({ name }) => name)]) expect(await tell(heard, agents, message)).toMatchObject({ ok: false, why: expect.stringMatching(/which one/u) })
    expect([crowds, back, went()]).toEqual([[], [], []])
  })
})

describe('"it" is one, and "them" are those just spoken of', () => {
  const all = (): string[] => reader.agents().map(({ name }) => name), before = 'I only follow your agents.'
  /** However the model names all of them: in one word, by their names, or one by one. */
  const ways = async (heard: string, message: string, more: Partial<Turn> = {}): Promise<Array<Awaited<ReturnType<Delivery['tell']>>>> => {
    const its = [await tell(heard, ['everyone'], message, { turn: { before, ...more } }), await tell(heard, all(), message, { turn: { before, ...more } })], one = turn(heard, { before, ...more })
    for (const agent of all()) its.push(await delivery.tell(one, { agents: [agent], message, words: heard }))
    return its
  }
  it.each([['Tell it to go on.', 'Go on.'], ['Bảo nó làm tiếp đi.', 'Làm tiếp đi.'], ['It should go on with all the pictures.', 'Go on with all the pictures.'], ['Nó nghỉ tay đi.', 'Nghỉ tay đi.'], ['Tell it to shorten all the titles.', 'Shorten all the titles.'], ['Ask it to write to everybody.', 'Write to everybody.'], ['Nhắc nó gom tất cả hình lại.', 'Gom tất cả hình lại.']])('"%s" never goes to more than one', async (heard, message) => {
    const [everyone, named] = await ways(heard, message)
    expect([everyone!.ok, named!.ok, crowds]).toEqual([false, false, []])
    expect(went().length).toBeLessThanOrEqual(1)
  })
  it.each([['Tell them to rest until Monday.', 'Rest until Monday.'], ['Bảo tụi nó nghỉ tới thứ hai.', 'Nghỉ tới thứ hai.'], ['Tell them to shorten all the titles.', 'Shorten all the titles.'], ['Nhắn bọn nó gom tất cả hình lại.', 'Gom tất cả hình lại.'], ['Tụi nó nghỉ tay đi.', 'Nghỉ tay đi.']])('"%s", with nobody just spoken of: they are asked whether all shall', async (heard, message) => {
    const its = await ways(heard, message)
    expect([its.some(({ ok }) => ok), went(), crowds.slice(0, 2)]).toEqual([false, [], [6, 6]])
  })
  it('"them" are the two they had just named, and nobody else', async () => {
    const talk = [{ heard: 'How far are Ribbon and Lamp?', said: 'Both are at the intro.' }]
    expect(await tell('Tell them to cut the intro.', ['everyone'], 'Cut the intro.', { turn: { before: 'Both are at the intro.', talk } })).toMatchObject({ ok: false, why: expect.stringMatching(/Ribbon.*Lamp|Lamp.*Ribbon/u) })
    expect([went(), crowds]).toEqual([[], []])
    expect(await tell('Tell them to cut the intro.', ['Ribbon', 'Lamp'], 'Cut the intro.', { turn: { before: 'Both are at the intro.', talk } })).toMatchObject({ ok: true })
    expect(went().sort()).toEqual(['Lamp', 'Ribbon'])
  })
  it('and the one Chief had just told of', async () => {
    reader.write(reader.agents().find(({ name }) => name === 'Otter')!, 'agent', 'I wait for the colours.')
    expect(await tell('Tell them to go on.', ['Otter'], 'Go on.', { turn: { before: 'Otter waits for the colours.' } })).toMatchObject({ ok: true })
    expect(went()).toEqual(['Otter'])
  })
  // Asked of Lamp and Ribbon, then "tell both": it had gone to Ribbon and to one that they had spoken of before.
  const wrote = (...names: string[]): void => { for (const one of reader.agents()) if (names.includes(one.name)) reader.write(one, 'agent', 'The first part is there.') }
  const spoke = (...lines: Array<[string, string]>): Partial<Turn> => ({ before: lines.at(-1)![1], talk: lines.map(([heard, said]) => ({ heard, said })) })
  const earlier: [string, string] = ['Is Otter done?', 'Otter is still at the gate.'], two: [string, string] = ['How far are Lamp and Ribbon?', 'Lamp is nearly there, and Ribbon waits for Otter.']
  it.each([['Tell both to wait.', 'Wait.'], ['Both should wait.', 'Wait.'], ['Tell the two of them to wait.', 'Wait.'], ['Bảo cả hai chờ.', 'Chờ.'], ['Bảo hai đứa nó chờ.', 'Chờ.'], ['Cả hai chờ nha.', 'Chờ.']])('"%s" is for the two they had just named, in one call or in two, and for no other', async (heard, message) => {
    const more = spoke(earlier, two)
    for (const to of [['Ribbon', 'Otter'], ['Lamp', 'Ribbon', 'Otter'], ['everyone']]) expect(await tell(heard, to, message, { turn: more })).toMatchObject({ ok: false, why: expect.stringMatching(/Lamp and Ribbon|Ribbon and Lamp/u) })
    const its = turn(heard, more)
    expect(await delivery.tell(its, { agents: ['Ribbon'], message, words: heard })).toMatchObject({ ok: true })
    expect(await delivery.tell(its, { agents: ['Otter'], message, words: heard })).toMatchObject({ ok: false })
    expect(await delivery.tell(its, { agents: ['Lamp'], message, words: heard })).toMatchObject({ ok: true })
    expect([went(), crowds, back]).toEqual([['Ribbon', 'Lamp'], [], []])
    expect(await tell(heard, ['Lamp', 'Ribbon'], message, { turn: more })).toMatchObject({ ok: true })
  })
  it('one that has written nothing has no news: what Chief told of it counts for nobody, and what they said of it does', async () => {
    const more = spoke(['Anything new?', 'Lamp has the gate up, and Otter comes on Friday.'])
    for (const to of [['Lamp', 'Otter'], ['Otter'], ['everyone']]) expect(await tell('Tell both to wait.', to, 'Wait.', { turn: more })).toMatchObject({ ok: false, why: expect.stringMatching(/which one/u) })
    expect(await tell('Tell them to wait.', ['Otter'], 'Wait.', { turn: more })).toMatchObject({ ok: false })
    wrote('Lamp')
    expect(await tell('Tell both to wait.', ['Lamp', 'Otter'], 'Wait.', { turn: more })).toMatchObject({ ok: false })
    expect([went(), crowds]).toEqual([[], []])
    wrote('Otter')
    expect(await tell('Tell both to wait.', ['Lamp', 'Otter'], 'Wait.', { turn: more })).toMatchObject({ ok: true })
  })
  it.each([['Tell them to wait.', 'Wait.'], ['Bảo tụi nó chờ.', 'Chờ.']])('two that they asked after one by one are "them": "%s"', async (heard, message) => {
    const more = spoke(['Is Lamp done?', 'Not yet.'], ['And Ribbon?', 'Not yet either.'])
    expect(await tell(heard, ['Lamp', 'Ribbon'], message, { turn: more })).toMatchObject({ ok: true })
    expect(went().sort()).toEqual(['Lamp', 'Ribbon'])
  })
  // Lamp, Ribbon and Otter were told of in that order, and something else was said since.
  const listed: Array<[string, string]> = [['What is going on?', 'Lamp, Ribbon and Otter are at the gate.'], ['Good to know.', 'They should be through by noon.']]
  it.each([
    ['Tell the first two to wait.', ['Lamp', 'Ribbon']], ['Ask the last two to wait.', ['Ribbon', 'Otter']], ['Tell the first one to wait.', ['Lamp']], ['Tell the last one to wait.', ['Otter']], ['Tell the second one to wait.', ['Ribbon']], ['The first two should wait.', ['Lamp', 'Ribbon']],
    ['Bảo hai đứa đầu chờ đi.', ['Lamp', 'Ribbon']], ['Bảo hai đứa cuối chờ đi.', ['Ribbon', 'Otter']], ['Kêu đứa đầu tiên chờ đi.', ['Lamp']], ['Nhắn con cuối chờ nha.', ['Otter']], ['Nhắc đứa thứ hai chờ nha.', ['Ribbon']], ['Hai đứa đầu chờ đi.', ['Lamp', 'Ribbon']],
  ])('"%s" is for %j, by where they stood in what was said, and for nobody else', async (heard, whom) => {
    const more = spoke(...listed)
    for (const to of [['Mây'], ['Lamp', 'Ribbon', 'Otter'], ['everyone']]) expect(await tell(heard, to, 'Wait.', { turn: more })).toMatchObject({ ok: false, why: expect.stringContaining(whom.join(' and ')) })
    expect([went(), crowds]).toEqual([[], []])
    expect(await tell(heard, whom, 'Wait.', { turn: more })).toMatchObject({ ok: true })
    expect(went()).toEqual(whom)
  })
  it.each([['Tell the other one to wait.', ['Ribbon'], [two, ['Is Lamp done?', 'Not yet.']]], ['Bảo đứa còn lại chờ đi.', ['Ribbon'], [two, ['Is Lamp done?', 'Not yet.']]], ['Tell the other two to wait.', ['Lamp', 'Ribbon'], [...listed, ['Is Otter done?', 'Not yet.']]], ['Bảo hai đứa còn lại chờ đi.', ['Lamp', 'Ribbon'], [...listed, ['Is Otter done?', 'Not yet.']]], ['Tell the other one to wait.', ['Lamp'], [['Is Lamp done?', 'Not yet.'], ['And Ribbon?', 'Not yet either.']]]] as Array<[string, string[], Array<[string, string]>]>)('"%s" is for %j, whom they did not speak of last', async (heard, whom, lines) => {
    const more = spoke(...lines)
    expect(await tell(heard, ['Mây'], 'Wait.', { turn: more })).toMatchObject({ ok: false, why: expect.stringContaining(whom.join(' and ')) })
    expect(await tell(heard, whom, 'Wait.', { turn: more })).toMatchObject({ ok: true })
    expect(went()).toEqual(whom)
  })
  // Three were spoken of in one breath: it had gone to the one that the model picked.
  const three: Array<[string, string]> = [['What are Lamp, Ribbon and Otter doing?', 'Lamp is at the gate, Ribbon cuts the cloth, and Otter counts.']]
  it.each([['Tell the other one to wait.', ['Ribbon']], ['Tell the other one to wait.', ['Otter']], ['Bảo đứa kia chờ chút.', ['Ribbon']], ['Bảo đứa còn lại chờ đi.', ['Lamp']], ['Tell the two of them to wait.', ['Lamp', 'Ribbon']], ['Tell both to wait.', ['Ribbon', 'Otter']], ['Tell both to wait.', ['Ribbon']], ['Bảo hai đứa nó chờ.', ['Lamp', 'Ribbon']], ['Cả hai chờ nha.', ['Lamp', 'Otter']],
  ] as Array<[string, string[]]>)('"%s", after three, fits more than that: to %j it goes to nobody, and they are asked with the names', async (heard, to) => {
    wrote('Lamp', 'Ribbon', 'Otter')
    const asked: string[][] = []
    expect(await tell(heard, to, 'Wait.', { turn: { ...spoke(...three), onWhich: (_, some) => { asked.push(some?.agents.map((id) => reader.agent(id)!.name) ?? []) } } })).toMatchObject({ ok: false, why: expect.stringMatching(/Lamp.*Ribbon.*Otter/u) })
    expect([went(), crowds, asked]).toEqual([[], [], [['Lamp', 'Ribbon', 'Otter']]])
  })
  it.each([['Tell Lamp to rest and the other one to wait.'], ['Bảo Lamp nghỉ chút, còn đứa kia chờ đi.']])('"%s", after three, tells Lamp, and of the other two nobody is guessed', async (heard) => {
    const its = turn(heard, spoke(...three))
    expect(await delivery.tell(its, { agents: ['Ribbon'], message: 'Wait.', words: heard })).toMatchObject({ ok: false, why: expect.stringMatching(/Ribbon.*Otter/u) })
    expect(went()).toEqual([])
    expect(await delivery.tell(its, { agents: ['Lamp'], message: 'Rest.', words: heard })).toMatchObject({ ok: true })
  })
  it.each([
    ['Have the other one wait.', 'the other one', ['Ribbon']], ['Let the other one rest.', 'the other one', ['Otter']], ['Stop the other one.', 'the other one', ['Ribbon']], ['Tell the other to wait.', 'the other', ['Ribbon']], ['Tell the other guy to wait.', 'the other guy', ['Ribbon']], ['Make the other one wait.', 'the other one', ['Ribbon']],
    ['Bảo thằng kia chờ.', 'thằng kia', ['Ribbon']], ['Kêu cái đứa kia chờ.', 'cái đứa kia', ['Ribbon']], ['Để đứa kia chờ.', 'đứa kia', ['Otter']], ['Dừng đứa kia lại.', 'đứa kia', ['Ribbon']], ['Còn đứa kia thì chờ.', 'đứa kia', ['Ribbon']],
    ['Let both of them wait.', 'both of them', ['Lamp', 'Ribbon']], ['Both wait.', 'both', ['Lamp', 'Ribbon']], ['Stop both.', 'both', ['Lamp', 'Otter']], ['Tell those two to wait.', 'those two', ['Lamp', 'Ribbon']], ['Tell both agents to wait.', 'both agents', ['Ribbon']],
    ['Bảo 2 đứa nó chờ.', '2 đứa nó', ['Lamp', 'Ribbon']], ['Bảo hai con đó chờ.', 'hai con đó', ['Lamp', 'Ribbon']], ['Nhắn hai agent đó chờ.', 'hai agent đó', ['Lamp', 'Otter']], ['Cho cả hai nghỉ.', 'cả hai', ['Lamp', 'Ribbon']], ['Dừng cả hai lại.', 'cả hai', ['Ribbon']],
  ] as Array<[string, string, string[]]>)('"%s", after three, is for "%s", and nobody knows which: nothing goes', async (heard, who, to) => {
    wrote('Lamp', 'Ribbon', 'Otter')
    expect(await tell(heard, to, 'Wait.', { who, turn: spoke(...three) })).toMatchObject({ ok: false, why: expect.stringMatching(/Lamp.*Ribbon.*Otter/u) })
    expect([went(), crowds]).toEqual([[], []])
  })
  // Chief's own words had made it clear.
  it.each([
    ['Who is still busy?', 'Ribbon and Otter are. Lamp is done.', 'Tell both to hurry.', ['Ribbon', 'Otter']], ['Đứa nào còn bận?', 'Ribbon với Otter. Lamp xong rồi.', 'Bảo cả hai nghỉ tay đi.', ['Ribbon', 'Otter']], ['How is Lamp?', 'Lamp waits for Ribbon and Otter.', 'Tell both to hurry.', ['Ribbon', 'Otter']],
    ['How are they?', 'Lamp and Ribbon are done. Otter is still counting.', 'Tell the other one to hurry.', ['Otter']],
  ])('"%s" "%s" "%s": it goes to %j at once, and to no other', async (asked, said, heard, whom) => {
    wrote('Lamp', 'Ribbon', 'Otter')
    const more = spoke([asked, said])
    expect(await tell(heard, ['Lamp', whom[0]!], 'Hurry.', { turn: more })).toMatchObject({ ok: false, why: expect.stringContaining(whom.join(' and ')) })
    expect(await tell(heard, whom, 'Hurry.', { turn: more })).toMatchObject({ ok: true })
    expect(went()).toEqual(whom)
  })
  it.each(['Both should be shorter.', 'Cả hai phải ngắn hơn.'])('"%s", of what one agent made, goes to that one', async (heard) => {
    expect(await tell(heard, ['Lamp'], 'Make both titles shorter.', { turn: spoke(...three, ['What did Lamp write?', 'Two titles, one long and one longer.']) })).toMatchObject({ ok: true })
  })
  it('"Lamp has the old picture, use the other one." is of a picture', async () => {
    expect(await tell('Lamp has the old picture, use the other one.', ['Ribbon'], 'Use the other picture.', { turn: spoke(...three) })).toMatchObject({ ok: true })
  })
  it('"it" is who is told, though "the other one" stands behind it', async () => {
    expect(await tell('Tell it to ask the other one for the file.', ['Lamp'], 'Ask the other one for the file.', { turn: spoke(...three, ['Is Lamp done?', 'Not yet.']) })).toMatchObject({ ok: true })
  })
  it.each([['Both.', ['Lamp', 'Ribbon']], ['Both of them.', ['Lamp', 'Otter']], ['Cả hai.', ['Lamp', 'Ribbon']]])('"%s" to "Which one, …?" with three names says not which two', async (heard, to) => {
    const before = 'Which one, Lamp, Ribbon or Otter?', earlier = 'Tell the other one to wait.'
    expect(await tell(heard, to, 'Wait.', { turn: { before, earlier, talk: [...spoke(...three).talk!, { heard: earlier, said: before }] } })).toMatchObject({ ok: false, why: expect.stringMatching(/Which two|which two/u) })
    expect(went()).toEqual([])
  })
  it.each(['All of them.', 'All three.', 'Cả ba.', 'Tất cả.'])('"%s" to it are the three that were asked about, and nobody else', async (heard) => {
    const before = 'Which one, Lamp, Ribbon or Otter?', earlier = 'Tell the other one to wait.', more = { before, earlier, talk: [...spoke(...three).talk!, { heard: earlier, said: before }] }
    expect(await tell(heard, ['everyone'], 'Wait.', { turn: more })).toMatchObject({ ok: false, why: expect.stringContaining('Lamp and Ribbon and Otter') })
    expect(went()).toEqual([])
    expect(await tell(heard, ['Lamp', 'Ribbon', 'Otter'], 'Wait.', { turn: more })).toMatchObject({ ok: true })
  })
  it('one that was just offered, or ruled out, is not "the other one"', async () => {
    for (const [heard, before] of [['No, tell the other one to wait.', 'Should I tell Lamp to wait?'], ['Tell the other one, not Lamp, to wait.', 'Lamp is at the gate.']] as const) {
      expect(await tell(heard, ['Ribbon'], 'Wait.', { turn: { ...spoke(...three), before, talk: [...spoke(...three).talk!, { heard: 'Hm.', said: before }] } })).toMatchObject({ ok: false, why: expect.stringMatching(/spoke of: Ribbon, Otter\./u) })
    }
  })
  it('with one named and one not, in one call, the model hears to tell the named one now', async () => {
    expect(await tell('Tell Lamp and the other one to wait.', ['Lamp', 'Ribbon'], 'Wait.', { turn: spoke(...three) })).toMatchObject({ ok: false, why: expect.stringMatching(/Tell Lamp now.*Ribbon, Otter|Ribbon, Otter.*Tell Lamp now/u) })
  })
  // Two names beside each other are no two that belong together.
  it.each([
    ['Ribbon waits for Lamp, Otter is done.', 'Tell both to hurry.', ['Lamp', 'Otter']], ['Ribbon waits for Lamp and Otter is done.', 'Tell both to hurry.', ['Lamp', 'Otter']], ['Ribbon chờ Lamp, Otter xong rồi.', 'Bảo cả hai nhanh lên.', ['Lamp', 'Otter']], ['Ribbon waits for Lamp, Otter is done.', 'Tell the other one to hurry.', ['Ribbon']],
  ])('"%s" "%s" is asked, and does not go to %j', async (said, heard, to) => {
    wrote('Lamp', 'Ribbon', 'Otter')
    expect(await tell(heard, to, 'Hurry.', { turn: spoke(...three, ['How are they?', said]) })).toMatchObject({ ok: false, why: expect.stringContaining('Ask which') })
    expect(went()).toEqual([])
  })
  it.each(['No, tell the other one to wait.', 'Không, bảo đứa kia chờ đi.'])('"%s", to an offer for one: that one gets nothing, whatever the model picks', async (heard) => {
    for (const before of ['Should I tell Lamp to wait?', 'Lamp waits for Ribbon. Should I tell Lamp to wait?']) for (const to of [['Lamp'], ['Lamp', 'Ribbon'], ['Ribbon']]) {
      const told = await tell(heard, to, 'Wait.', { turn: { before, talk: [...spoke(...three).talk!, { heard: 'Hm.', said: before }] } })
      expect(told).toMatchObject({ ok: false, why: expect.stringMatching(/spoke of: Ribbon, Otter\./u) })
      expect(told).not.toMatchObject({ why: expect.stringContaining('Tell Lamp now') })
    }
    expect(went()).toEqual([])
  })
  it('"Okay, tell the other one to wait." to "Which one, …?" with three names chooses none of them', async () => {
    const before = 'Which one, Lamp, Ribbon or Otter?'
    for (const to of ['Lamp', 'Ribbon', 'Otter']) expect(await tell('Okay, tell the other one to wait.', [to], 'Wait.', { turn: { before, talk: [...spoke(...three).talk!, { heard: 'Hm.', said: before }] } })).toMatchObject({ ok: false })
  })
  it('"Yes, and tell the other one to wait too." to an offer for one: that one is told, and it is asked which is the other', async () => {
    const before = 'Should I tell Lamp to wait?'
    expect(await tell('Yes, and tell the other one to wait too.', ['Lamp', 'Ribbon'], 'Wait.', { turn: { before, talk: [...spoke(...three).talk!, { heard: 'Hm.', said: before }] } })).toMatchObject({ ok: false, why: expect.stringMatching(/spoke of: Ribbon, Otter\..*Tell Lamp now/u) })
  })
  it.each(['Tell it to go on, and tell the other one to wait.', 'Tell it to go on, tell the other one to wait.'])('"%s": the other one is told too, and nobody knows which', async (heard) => {
    expect(await tell(heard, ['Ribbon'], 'Wait.', { who: 'the other one', turn: spoke(...three, ['Is Lamp done?', 'Not yet.']) })).toMatchObject({ ok: false, why: expect.stringContaining('Ask which') })
  })
  it.each([['Cho cả hai to lên.', 'Vẽ cả hai to lên.'], ['Để cả hai màu đỏ.', 'Tô đỏ cả hai.'], ['Let both be blue.', 'Make both blue.']])('"%s", of two things that one agent made, goes to that one', async (heard, message) => {
    expect(await tell(heard, ['Lamp'], message, { turn: spoke(...three, ['What did Lamp draw?', 'Two doors.']) })).toMatchObject({ ok: true })
  })
  it('two that do not run are not "both"', async () => {
    wrote('Lamp', 'Ribbon', 'Otter')
    const [lamp, ribbon] = ['Lamp', 'Ribbon'].map((name) => reader.agents().find((one) => one.name === name)!)
    for (const one of reader.agents()) if (['Lamp', 'Otter'].includes(one.name)) one.state = 'stopped'
    expect([lamp!.state, ribbon!.state]).toEqual(['stopped', expect.not.stringMatching('stopped')])
    const why = (await tell('Tell both to hurry.', ['Ribbon'], 'Hurry.', { turn: spoke(...three, ['How are they?', 'Ribbon cuts. Lamp and Otter are not running.']) }) as { why?: string }).why ?? ''
    expect(why).not.toMatch(/for Lamp and Otter/u)
  })
  it.each(['Use the other one, it is wider.', 'Lấy cái kia đi, nó rộng hơn.'])('"%s", after three, is of things: it goes to the one the model picked', async (heard) => {
    expect(await tell(heard, ['Ribbon'], 'Use the wider one.', { turn: spoke(...three) })).toMatchObject({ ok: true })
  })
  it('nor is one that they have asked about alone since "the other one"', async () => {
    const some: string[][] = []
    await tell('Tell the other one to wait.', ['Ribbon'], 'Wait.', { turn: { ...spoke(...three, ['Is Lamp done?', 'Not yet.']), onWhich: (_, its) => { some.push(its?.agents.map((id) => reader.agent(id)!.name) ?? []) } } })
    expect([went(), some]).toEqual([[], [['Ribbon', 'Otter']]])
  })
  it('of two spoken of in one breath "the other one" may be either', async () => {
    expect(await tell('Tell the other one to wait.', ['Ribbon'], 'Wait.', { turn: spoke(two) })).toMatchObject({ ok: false, why: expect.stringMatching(/Lamp.*Ribbon/u) })
    expect(await tell('Tell Lamp to rest and the other one to wait.', ['Ribbon'], 'Wait.', { turn: spoke(two) })).toMatchObject({ ok: true })
  })
  it.each([['Tell Lamp to use the first two pictures.', 'Lamp'], ['Tell Lamp to use both pictures.', 'Lamp'], ['Bảo Lamp dùng hai hình đầu đi.', 'Lamp'], ['Tell it to keep the last two.', 'Otter']])('"%s" speaks of things: it goes to %s', async (heard, whom) => {
    expect(await tell(heard, [whom], 'Use them.', { turn: spoke(...listed, ['Is Otter done?', 'Not yet.']) })).toMatchObject({ ok: true })
  })
  // Each was spoken of in a turn of its own, and never the two in one sentence.
  const apart: Array<[string, string]> = [['How is Lamp doing?', 'The gate is up.'], ['And why is it slow?', 'Nobody has said.'], ['What did it say?', 'Only that.'], ['And Ribbon?', 'Ribbon is cutting the cloth.'], ['How long will it take?', 'An hour.'], ['Good.', 'Yes.']]
  it.each([['Ask the first one to wait.', 'Lamp', 'Ribbon'], ['Tell the second one to wait.', 'Ribbon', 'Lamp'], ['Tell the last one to wait.', 'Ribbon', 'Lamp'], ['Nhắn đứa đầu tiên chờ nha.', 'Lamp', 'Ribbon']])('"%s", of two that came up one after the other, is %s, however long ago', async (heard, whom, not) => {
    const more = spoke(...apart)
    expect(await tell(heard, [not], 'Wait.', { turn: more })).toMatchObject({ ok: false, why: expect.stringContaining(whom) })
    expect(went()).toEqual([])
    expect(await tell(heard, [whom], 'Wait.', { turn: more })).toMatchObject({ ok: true })
  })
  it('"the first one", where nobody can tell which, goes to nobody', async () => {
    for (const lines of [[['How is Lamp doing?', 'The gate is up.']], [...apart, ['And Otter?', 'Otter rests.']], [['Hello.', 'Hi.']]] as Array<Array<[string, string]>>) expect(await tell('Ask the first one to wait.', ['Lamp'], 'Wait.', { turn: spoke(...lines) })).toMatchObject({ ok: false, why: expect.stringMatching(/which one/u) })
    expect(went()).toEqual([])
  })
  it('with nobody listed before, the first two are not known: nothing goes', async () => {
    expect(await tell('Tell the first two to wait.', ['Lamp', 'Ribbon'], 'Wait.', { turn: spoke(['Hello.', 'Hi.']) })).toMatchObject({ ok: false, why: expect.stringMatching(/which one/u) })
  })
  it.each([['Yes.', 'Should I tell Lamp and Ribbon to wait?', 'Tell those with the notes to wait.'], ['Ừ.', 'Bảo Lamp và Ribbon chờ nhé?', 'Bảo mấy đứa viết ghi chú chờ đi.']])('"%s", to a question with their names in it, is for these and no other, whatever the order before called them', async (heard, before, earlier) => {
    const more = { before, earlier, talk: [{ heard: 'Hello.', said: 'Hi.' }, { heard: earlier, said: before }] }
    for (const to of [['Lamp', 'Otter'], ['Otter']]) expect(await tell(heard, to, 'Wait.', { turn: more })).toMatchObject({ ok: false })
    expect(await tell(heard, ['Lamp', 'Ribbon'], 'Wait.', { turn: more })).not.toMatchObject({ why: expect.stringMatching(/which one|nobody else/u) })
  })
  it('"both of them", to "Which one?", are the two that Chief asked about', async () => {
    const more: Partial<Turn> = { earlier: 'Tell it to wait.', before: 'Which one, Lamp or Ribbon?', talk: [{ heard: 'Tell it to wait.', said: 'Which one, Lamp or Ribbon?' }] }
    expect(await tell('Both of them.', ['Lamp', 'Otter'], 'Wait.', { turn: more })).toMatchObject({ ok: false })
    expect(await tell('Both of them.', ['Lamp', 'Ribbon'], 'Wait.', { turn: more })).toMatchObject({ ok: true })
    expect(went().sort()).toEqual(['Lamp', 'Ribbon'])
  })
  it('nor does it widen the two that they had named', async () => {
    wrote('Otter', 'Lamp')
    expect(await tell('Tell both to wait.', ['Lamp', 'Otter'], 'Wait.', { turn: spoke(['How far are Lamp and Ribbon?', 'Lamp has the gate up, and Otter comes on Friday.']) })).toMatchObject({ ok: false })
    expect(await tell('Tell both to wait.', ['Lamp', 'Ribbon'], 'Wait.', { turn: spoke(['How far are Lamp and Ribbon?', 'Lamp has the gate up, and Otter comes on Friday.']) })).toMatchObject({ ok: true })
  })
  it.each<[string, Array<[string, string]>]>([
    ['Chief alone named them', [earlier, ['Who is still at it?', 'Lamp and Ribbon.']]], ['they were named one after the other', [earlier, ['Is Lamp done?', 'Not yet.'], ['And Ribbon?', 'Not yet either.']]], ['a word came between', [earlier, two, ['Okay.', 'Good.']]],
  ])('and where %s', async (_, lines) => {
    wrote('Lamp', 'Ribbon', 'Otter')
    expect(await tell('Tell both to wait.', ['Ribbon', 'Otter'], 'Wait.', { turn: spoke(...lines) })).toMatchObject({ ok: false })
    expect(await tell('Tell both to wait.', ['Lamp', 'Ribbon'], 'Wait.', { turn: spoke(...lines) })).toMatchObject({ ok: true })
    expect(went().sort()).toEqual(['Lamp', 'Ribbon'])
  })
  it.each([['Tell both to wait.', 'Wait.'], ['Bảo cả hai chờ.', 'Chờ.']])('with nobody just spoken of "%s" lacks which two, however many the model takes', async (heard, message) => {
    for (const to of [['everyone'], ['Lamp', 'Ribbon'], ['Lamp']]) expect(await tell(heard, to, message, { turn: { before } })).toMatchObject({ ok: false, why: expect.stringMatching(/which one/u) })
    expect([went(), crowds]).toEqual([[], []])
  })
  it.each([['Keep both files.'], ['Giữ cả hai màu.'], ['Make both titles shorter.'], ['Both look good, publish the page.']])('"%s" is of things, and goes to the one the model picked', async (heard) => {
    expect(await tell(heard, ['Otter'], heard, { turn: spoke(two) })).toMatchObject({ ok: true })
  })
  it('"them" are those of the last that was said, and none from before', async () => {
    expect(await tell('Tell them to wait.', ['Ribbon', 'Mây'], 'Wait.', { turn: spoke(['Is Mây done?', 'Mây is done.'], two) })).toMatchObject({ ok: false })
    expect(went()).toEqual([])
    expect(await tell('Tell them to wait.', ['Ribbon', 'Lamp'], 'Wait.', { turn: spoke(['Is Mây done?', 'Mây is done.'], two) })).toMatchObject({ ok: true })
  })
  it('three that they had just named get it at once, as "them" and by their names', async () => {
    expect(await tell('Tell them to wait.', ['Lamp', 'Ribbon', 'Otter'], 'Wait.', { turn: spoke(['How far are Lamp, Ribbon and Otter?', 'All are at it.']) })).toMatchObject({ ok: true })
    expect(await tell('Lamp, Ribbon and Otter wait.', ['Lamp', 'Ribbon', 'Otter'], 'Wait.')).toMatchObject({ ok: true })
    expect([went().length, crowds]).toEqual([6, []])
  })
  it.each([['Tell it to rest.', 'All of them.', 'Which one do you mean?'], ['Tell them to rest.', 'All six.', 'Which ones?'], ['Bảo nó nghỉ đi.', 'Tất cả.', 'Đứa nào?']])('"%s", and "%s" to which one: then it is all', async (earlier, heard, asked) => {
    const message = asked.startsWith('W') ? 'Rest.' : 'Nghỉ đi.'
    expect(await tell(heard, ['everyone'], message, { turn: { before: asked, earlier, talk: [{ heard: earlier, said: asked }] } })).toMatchObject({ ok: true })
    expect(went()).toHaveLength(6)
  })
  it('with one alone running, "it" is that one, whatever the model calls it', async () => {
    for (const one of reader.agents().slice(1)) one.state = 'stopped'
    expect(await tell('Tell it to rest.', ['everyone'], 'Rest.')).toMatchObject({ ok: true })
    expect(went()).toEqual(['Mây'])
  })
  it.each([['Have it rest.', 'Rest.', 'it'], ['Cho nó nghỉ tay đi.', 'Nghỉ tay đi.', 'nó'], ['Have it shorten all three titles.', 'Shorten all three titles.', undefined]])('nor does "%s", whatever is given for whom', async (heard, message, who) => {
    expect(await tell(heard, ['everyone'], message, { who })).toMatchObject({ ok: false })
    expect([went(), crowds]).toEqual([[], []])
  })
  it.each([
    ['Have them rest.', 'Rest.', 'them'], ['Let them rest.', 'Rest.', 'them'], ['Cho tụi nó nghỉ tay đi.', 'Nghỉ tay đi.', 'tụi nó'], ['Tell the painter to stop.', 'Stop.', 'the painter'], ['Bảo thằng đó dừng.', 'Dừng.', 'thằng đó'],
    ['Tell all three to stop.', 'Stop.', undefined], ['Bảo cả ba đứa dừng.', 'Dừng.', undefined],
  ])('"%s" says all of nobody: before all six have it they are asked', async (heard, message, who) => {
    expect(await tell(heard, ['everyone'], message, { who })).toMatchObject({ ok: false })
    expect([went(), crowds]).toEqual([[], [6]])
  })
  it.each([['Fix all three titles.'], ['Message all clients about the delay.'], ['Kiểm tra mọi con số.'], ['Đứa nào rảnh làm trang chủ đi.'], ['Giữ cả ba màu.'], ['Make each one shorter.'], ['Xem con nào lỗi thì sửa.'], ['Giữ nguyên đám mây trong hình.']])('"%s" is of things, or of one: it goes to nobody at once', async (heard) => {
    expect(await tell(heard, ['everyone'], heard)).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('names that Chief told of are no word for whom an order is', async () => {
    const said = 'Mây, Ốc, Sương, Lamp, Ribbon and Otter are running.', talk = [{ heard: 'Who is there?', said }, { heard: 'Good.', said: 'Okay.' }]
    expect(await tell('Shorten the title.', all(), 'Shorten the title.', { turn: { before: 'Okay.', talk } })).toMatchObject({ ok: false })
    expect(await tell('Shorten the title.', ['Lamp', 'Ribbon'], 'Shorten the title.', { turn: { before: 'Okay.', talk: [{ heard: 'Who is done?', said: 'Lamp and Ribbon are done.' }, talk[1]!] } })).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('where no more than two run, "them" are these two', async () => {
    for (const one of reader.agents().slice(2)) one.state = 'stopped'
    expect(await tell('Tell them to rest.', ['Mây', 'Ốc'], 'Rest.')).toMatchObject({ ok: true })
    expect([went(), crowds]).toEqual([['Mây', 'Ốc'], []])
  })
  it('one by one in other words is as many', async () => {
    const its = turn('Tell it to go on.')
    for (const [i, message] of ['Go on.', 'Go on, please.', 'Please go on.'].entries()) await delivery.tell(its, { agents: [all()[i]!], message, words: its.heard })
    expect(went()).toEqual(['Mây'])
  })
  it.each([
    ['Tụi mình dùng màu xanh đi.', 'Dùng màu xanh đi.'], ['Báo tụi mình khi xong nha.', 'Báo tụi mình khi xong nha.'], ['Mấy con số này sai rồi, sửa lại đi.', 'Mấy con số này sai rồi, sửa lại đi.'], ['Write to the guests and tell them the date moved.', 'Write to the guests and tell them the date moved.'],
    ['Make them bigger.', 'Make them bigger.'], ['Cho chúng to lên.', 'Cho chúng to lên.'],
  ])('"%s" speaks of others, and goes to the one the model picked', async (heard, message) => {
    expect(await tell(heard, ['Otter'], message, { turn: { before: 'Lamp is done.' } })).toMatchObject({ ok: true })
    expect(went()).toEqual(['Otter'])
  })
  it.each([
    ["It's late, everyone stop.", 'Stop.'], ["It's Friday, everybody save your work.", 'Save your work.'], ['Everyone keeps both files.', 'Keep both files.'], ['Mọi người giữ cả hai màu nha.', 'Giữ cả hai màu nha.'], ['All stop.', 'Stop.'], ['Stop all.', 'Stop.'],
    ['The agents should all stop.', 'Stop.'], ['Cả team nghỉ tay đi.', 'Nghỉ tay đi.'], ['Cho tất cả nghỉ tay đi.', 'Nghỉ tay đi.'], ['Thôi, tất cả dừng lại.', 'Dừng lại.'], ['Hôm nay tất cả nghỉ sớm.', 'Hôm nay nghỉ sớm.'], ['Have them all rest.', 'Rest.'],
    ['Kêu nguyên đám nghỉ tay đi.', 'Nghỉ tay đi.'], ['Nguyên bọn chờ tới trưa nha.', 'Chờ tới trưa nha.'], ['Nói cả lũ chờ tới trưa.', 'Chờ tới trưa.'], ['Kêu hết mấy đứa chờ tới trưa.', 'Chờ tới trưa.'],
  ])('"%s" is for all, at once', async (heard, message) => {
    expect(await tell(heard, ['everyone'], message)).toMatchObject({ ok: true })
    expect([went().length, crowds]).toEqual([6, []])
  })
  it.each([['Yes, all.', 'Rest.'], ['It is for everyone.', 'Rest.'], ['Tất cả luôn.', 'Rest.']])('and so is "%s", to which ones', async (heard, message) => {
    expect(await tell(heard, ['everyone'], message, { turn: { before: 'Which ones?', earlier: 'Tell them to rest.' } })).toMatchObject({ ok: true })
    expect(went()).toHaveLength(6)
  })
  it('two that they call by what they do get it, in one call or in two', async () => {
    expect(await tell('The painter and the writer take a break.', ['Otter', 'Lamp'], 'Take a break.', { who: 'the painter and the writer' })).toMatchObject({ ok: true })
    const heard = 'Tell the painter and the writer to rest.', its = turn(heard)
    for (const [agent, who] of [['Otter', 'the painter'], ['Lamp', 'the writer']] as const) expect(await delivery.tell(its, { agents: [agent], message: 'Rest.', words: heard, who })).toMatchObject({ ok: true })
    expect(went().sort()).toEqual(['Lamp', 'Lamp', 'Otter', 'Otter'])
  })
  it('of those that do not run nobody is asked "all two?"', async () => {
    for (const one of reader.agents().filter(({ name }) => name === 'Lamp' || name === 'Ribbon')) one.state = 'stopped'
    const its = turn('Tell them to rest.')
    await delivery.tell(its, { agents: ['Lamp', 'Ribbon'], message: 'Rest.', words: its.heard })
    expect([went(), crowds, its.sent.filter(({ resting }) => resting).length]).toEqual([[], [], 2])
    await tell('Tell them to rest.', ['Lamp', 'Otter'], 'Rest.')
    expect([went(), crowds]).toEqual([[], []])
  })
  it('whom the model says they called is no word for all where it is none for anybody', async () => {
    for (const who of ['it', 'until Monday']) expect(await tell('Tell it to rest until Monday.', ['everyone'], 'Rest until Monday.', { who })).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
})

describe('whom an order is for, said without a name', () => {
  it.each(['Tell both to save their work.', 'Tell them to save their work.', 'Bảo nó lưu lại.', 'Everyone saves their work.', 'Cả nhóm lưu lại đi.'])('"%s" says it', (heard) => { expect(saysWhom(heard)).toBe(true) })
  it.each(['Make the title shorter.', 'Keep both files.', 'Tell the painter to stop.'])('"%s" does not', (heard) => { expect(saysWhom(heard)).toBe(false) })
})

describe('a name that stands there as any other word may', () => {
  it.each([['ốc dò lại bản đồ đi', '"ốc" is Ốc'], ['Mây bắt đầu lúc tám giờ.', '"mây" is Mây'], ['lamp take the smaller size', '"lamp" is Lamp'], ['bảo ốc dò lại bản đồ đi', '"ốc" is Ốc']])('of "%s" the model is told whom it may be', (heard, says) => { expect(mayName(reader.agents(), heard)).toContain(says) })
  it.each(['Ai cũng phải lưu lại.', 'Everyone has to save.', 'Nobody touches the map.'])('of "%s" the model is told that it may be for all', (heard) => { expect(mayName(reader.agents(), heard)).toBe('If this is an order for all of your agents, it goes with tell, to "everyone", and you ask nobody whom it is for.') })
  it.each(['Ai vẽ cái cổng?', 'All titles should be shorter.', 'Everyone loved it?'])('and of "%s" not', (heard) => { expect(mayName(reader.agents(), heard)).toBeUndefined() })
  // Told of the first alone, it asked who the second was, in 4 of 26 plays.
  it('one named for sure beside it is told as well', () => { expect(mayName(reader.agents(), 'Mây với Sương dùng bộ màu mới nhé.')).toBe('One of your agents may be meant by a word here: "mây" is Mây. Sương is one of them too.') })
  it.each(['Tell Ribbon to cut the intro.', 'Make the title shorter, please.', 'dò lại bản đồ đi'])('and of "%s" nothing', (heard) => { expect(mayName(reader.agents(), heard)).toBeUndefined() })
})

describe('two that they name, with something for each', () => {
  const both = 'Ribbon cuts the intro, Lamp rests today.'
  it.each([[both, 'Ribbon', 'Cut the intro.', 'Lamp'], ['Ốc vẽ nốt cái cổng, Sương thì nghỉ hôm nay.', 'Ốc', 'Vẽ nốt cái cổng.', 'Sương'], ['Tell Otter to wait and ask Lamp to go on.', 'Otter', 'Wait.', 'Lamp']])('"%s" to %s goes at once, and the model hears of the other', async (heard, first, message, other) => {
    expect(await delivery.tell(turn(heard), { agents: [first], message, words: heard })).toMatchObject({ ok: true, left: [other] })
    expect(went()).toEqual([first])
  })
  it('one call for each goes at once', async () => {
    const its = turn(both)
    for (const [agent, message] of [['Ribbon', 'Cut the intro.'], ['Lamp', 'Rest today.']] as const) expect(await delivery.tell(its, { agents: [agent], message, words: both })).toMatchObject({ ok: true })
    expect(went()).toEqual(['Ribbon', 'Lamp'])
  })
  it.each([
    ['Ribbon is done. Now have Otter cut the intro.', 'Otter', 'Cut the intro.'], ['Ask Ribbon what Lamp needs.', 'Ribbon', 'What does Lamp need?'], ['Which one is slower, Lamp or Ribbon? And tell Otter to wait.', 'Otter', 'Wait.'],
    ['Otter, use what Lamp wrote.', 'Otter', 'Use what Lamp wrote.'], ['Sương nói xong rồi, Ốc vẽ tiếp đi.', 'Ốc', 'Vẽ tiếp đi.'],
  ])('and "%s" has something for one alone', async (heard, to, message) => {
    expect(await tell(heard, [to], message)).toMatchObject({ ok: true })
    expect(went()).toEqual([to])
  })
})

// "Docs is busy", to "Which one, Docs, Shop or Site?", had sent it to Docs.
describe('an agent that they name to "Which one?"', () => {
  const order = 'One of them should sweep the yard.', to = async (heard: string, agent: string, before: string) => await delivery.tell(turn(heard, { earlier: order, before }), { agents: [agent], message: 'Sweep the yard.', words: heard })
  const two = 'Which one, Ribbon or Otter?', three = 'Which one, Ribbon, Otter or Lamp?'
  it.each(["Ribbon can't.", 'Ribbon is at something else.', 'Ribbon bận rồi.'])('gets nothing where "%s" rules it out, and of two it is the other', async (heard) => {
    picks = async () => false
    expect(await to(heard, 'Ribbon', two)).toMatchObject({ ok: false, why: expect.stringContaining('Otter') })
    expect([went(), back]).toEqual([[], []])
    expect(await to(heard, 'Otter', two)).toMatchObject({ ok: true })
    expect(went()).toEqual(['Otter'])
    expect(judged[0]).toEqual({ order, asked: two, heard, name: 'Ribbon' })
  })
  it('and where more are left they are asked among those, whoever the model takes', async () => {
    picks = async () => false
    for (const one of ['Ribbon', 'Otter']) expect(await to("Ribbon can't.", one, three)).toMatchObject({ ok: false, why: expect.stringMatching(/Otter.*Lamp/) })
    expect(await to("Ribbon can't.", 'Otter', 'Which one shall do it?')).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('of a plain name nobody is asked, and it goes', async () => {
    for (const heard of ['Ribbon.', 'Ribbon', 'cho Ribbon']) { devices.sends.length = 0; expect(await to(heard, 'Ribbon', three)).toMatchObject({ ok: true }); expect(went()).toEqual(['Ribbon']) }
    expect(judged.filter(({ heard }) => /^Ribbon\.?$/.test(heard))).toEqual([])
  })
  it.each(['The Ribbon.', 'the ribbon', 'The Ribbon one, please.', 'Ribbon, please.', 'cho Ribbon đi', 'Ribbon nhé.', 'thì Ribbon'])('nor of the name with an article or a word of politeness: "%s" goes though nobody could say', async (heard) => {
    picks = async () => undefined
    expect(await to(heard, 'Ribbon', three)).toMatchObject({ ok: true })
    expect([went(), back, judged]).toEqual([['Ribbon'], [], []])
  })
  it.each(['Not the Ribbon.', 'The Ribbon is busy.', 'đừng Ribbon', "The Ribbon can't, please."])('"%s" is more than that: it is asked, and nothing goes where it says no', async (heard) => {
    picks = async () => false
    expect(await to(heard, 'Ribbon', three)).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('and it goes where they say why it is the one', async () => { expect(await to('Ribbon has time.', 'Ribbon', three)).toMatchObject({ ok: true }); expect(went()).toEqual(['Ribbon']) })
  it('where nobody could say it is read back', async () => {
    picks = async () => undefined
    expect(await to('Ribbon and its broom.', 'Ribbon', three)).toMatchObject({ ok: false })
    expect([went(), back.map(({ agents }) => agents)]).toEqual([[], [['Ribbon']]])
  })
  it('one that they rule out beside the one they pick stays out', async () => {
    picks = async ({ name }) => name === 'Otter'
    expect(await to("Ribbon can't, so Otter.", 'Ribbon', three)).toMatchObject({ ok: false })
    expect(await to("Ribbon can't, so Otter.", 'Otter', three)).toMatchObject({ ok: true })
    expect(went()).toEqual(['Otter'])
  })
})

// Behind "Sent to Docs!" they were asked "What should I tell Shop?", as Shop had been spoken of a while before (2026-12-31).
describe('"them" is the one just spoken of, though another one was spoken of before', () => {
  const both = ['Shop', 'Docs'].map((name) => ({ id: name, name, state: 'idle', engine: 'claude', machine: 'Mac 1', last: 3 })) as unknown as ChiefAgent[]
  const talk = [{ heard: 'How is Shop doing?', said: 'Shop has twelve prices ready.' }, { heard: 'And Docs?', said: 'Docs has three pages written.' }, { heard: 'How long are those?', said: "Nobody has said. Should I ask Docs, ‘how long are the pages’?" }]
  const missed = (heard: string, got: string): string[] => missedIn(both, { heard, before: talk.at(-1)!.said, talk }, 'x', new Set([got])).map(({ name }) => name)
  it('and nobody else is missed', () => { expect(missed('Ask them if the last page is done.', 'Docs')).toEqual([]) })
  it.each(['Ask both of them if they are done.', 'Tell both to wait.'])('"%s" is still for the two', (heard) => { expect(missed(heard, 'Docs')).toEqual(['Shop']) })
})

// "Told Docs in iTerm: add a line about the garden. What should I tell Docs in Cursor?", to "Tell Docs to add a line about the garden." (2027-01-01).
describe('one name that two have, said once', () => {
  const agents = [['a', 'Docs', 'iTerm'], ['b', 'Docs', 'Cursor'], ['c', 'Shop', undefined]].map(([id, name, app]) => ({ id, name, app, state: 'idle', engine: 'Claude Code', machineName: 'Mac 1', folder: '/w/shop', last: 3 })) as unknown as ChiefAgent[]
  const missed = (heard: string, got: string[]): string[] => missedIn(agents, { heard, before: '', talk: [] }, 'x', new Set(got)).map(({ name }) => name)
  it.each(['Tell Docs to add a line about the garden.', 'Ask Docs to make the title bigger.', 'Docs should use the new logo.'])('is for the one that got it, and the other is missed by nobody: "%s"', (heard) => { expect([missed(heard, ['a']), missed(heard, ['b'])]).toEqual([[], []]) })
  it('but one of another name is', () => { expect(missed('Tell Docs and Shop to use the new logo.', ['a'])).toEqual(['Shop']) })
  it('and so is the other, where they say both, or call each by its app', () => {
    expect(missed('Tell both Docs to use the new logo.', ['a'])).toEqual(['Docs in Cursor'])
    expect(missed('Tell Docs in iTerm to wait, and Docs in Cursor to go on.', ['a'])).toEqual(['Docs in Cursor'])
  })
})

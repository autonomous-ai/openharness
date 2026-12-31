import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import type { MaybePick } from './picks.js'
import { mayName } from './saidWhom.js'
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

describe('an order that names an agent goes to no other', () => {
  it.each([
    ['Ốc để lề hẹp thôi. Không, lề vừa. Lề vừa nha.', 'Mây', 'Ốc để lề hẹp thôi. Không, lề vừa. Lề vừa nha.', 'Ốc'], ['mây dò lại bản đồ thôi khoan vẽ gì hết', 'everyone', 'Dò lại bản đồ thôi, khoan vẽ gì hết.', 'Mây'],
    ['sương gom mấy tấm hình lại', 'Ribbon', 'Gom mấy tấm hình lại.', 'Sương'], ['lamp take the smaller size', 'Otter', 'Take the smaller size.', 'Lamp'], ['Tell Ribbon to cut the intro.', 'Otter', 'Cut the intro.', 'Ribbon'],
    ['Otter, paint the door green.', 'everyone', 'Paint the door green.', 'Otter'], ['Kêu Ốc nghỉ tay đi.', 'Sương', 'Nghỉ tay đi.', 'Ốc'], ['tell ribbin to cut the intro', 'Lamp', 'Cut the intro.', 'Ribbon'],
  ])('of "%s" %s gets nothing, and it is read back with the one they named', async (heard, wrong, message, named) => {
    expect(await tell(heard, [wrong], message)).toMatchObject({ ok: false })
    expect(went()).toEqual([])
    expect(back).toEqual([{ agents: [named], message }])
    expect(crowds).toEqual([])
  })
  it('where the order as the model has it is not theirs, it hears whom they named with that', async () => {
    expect(await tell('Ốc để lề hẹp thôi. Không, lề vừa. Lề vừa nha.', ['Mây'], 'Để lề vừa.')).toMatchObject({ ok: false, why: expect.stringMatching(/^They named Ốc, .*turns round/u) })
    expect([went(), back]).toEqual([[], []])
  })
  it('nor to the one they named and another beside it', async () => {
    expect(await tell('Tell Ribbon to cut the intro.', ['Ribbon', 'Otter'], 'Cut the intro.')).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('whatever the model says they called it, where that is not in their words, or behind the name', async () => {
    expect(await tell('Ốc để lề vừa.', ['Mây'], 'Để lề vừa.', { who: 'nó' })).toMatchObject({ ok: false })
    expect(await tell('Ốc để nó lề vừa.', ['Mây'], 'Để lề vừa.', { who: 'nó' })).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('and the order they gave before counts, where they only answer now', async () => {
    expect(await tell('Yes.', ['Otter'], 'Cut the intro.', { turn: { before: 'Ribbon?', earlier: 'Tell Ribbon to cut the intro.' } })).toMatchObject({ ok: false })
    expect(went()).toEqual([])
  })
  it('of two that they name and one that they do not, the model hears whom they named', async () => {
    expect(await tell('Tell Ribbon and Lamp to cut the intro.', ['Otter'], 'Cut the intro.')).toMatchObject({ ok: false, why: expect.stringMatching(/named .*Ribbon.*Lamp|named .*Lamp.*Ribbon/u) })
    expect(went()).toEqual([])
  })
})

describe('it goes at once as before', () => {
  it.each([
    ['Ốc để lề hẹp thôi.', ['Ốc'], 'Để lề hẹp thôi.', undefined], ['mây dò lại bản đồ đi', ['Mây'], 'Dò lại bản đồ đi.', undefined], ['Tell Ribbon and Lamp to cut the intro.', ['Ribbon', 'Lamp'], 'Cut the intro.', undefined],
    ['tell it to check the lamp', ['Otter'], 'Check the lamp.', 'it'], ['bảo nó chụp mây đi', ['Ốc'], 'Chụp mây đi.', 'nó'], ['Make the title shorter, please.', ['Otter'], 'Make the title shorter, please.', undefined],
    ['What Lamp wrote is good, tell the painter to use it.', ['Otter'], 'Use it.', 'the painter'], ['Not Ribbon.', ['Otter'], 'Cut the intro.', undefined], ['Ribbon is done. Now have Otter cut the intro.', ['Otter'], 'Cut the intro.', undefined],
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
    expect(await tell('Tell them to go on.', ['Otter'], 'Go on.', { turn: { before: 'Otter waits for the colours.' } })).toMatchObject({ ok: true })
    expect(went()).toEqual(['Otter'])
  })
  it.each([['Tell both to wait.', 'Wait.'], ['Bảo cả hai chờ.', 'Chờ.']])('"%s" goes to two at once, and to six it is asked', async (heard, message) => {
    expect(await tell(heard, ['everyone'], message)).toMatchObject({ ok: false }); expect([went(), crowds]).toEqual([[], [6]])
    expect(await tell(heard, ['Ribbon', 'Lamp'], message)).toMatchObject({ ok: true }); expect(went()).toHaveLength(2)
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
  it('"both", told one by one, are two and no third', async () => {
    const its = turn('Tell both to wait.')
    for (const agent of all()) await delivery.tell(its, { agents: [agent], message: 'Wait.', words: its.heard })
    expect([went(), crowds]).toEqual([['Mây', 'Ốc'], []])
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
  it.each([[both, 'Ribbon', 'Cut the intro.', 'Lamp'], ['Ốc vẽ nốt cái cổng, Sương thì nghỉ hôm nay.', 'Ốc', 'Vẽ nốt cái cổng.', 'Sương'], ['Tell Otter to wait and ask Lamp to go on.', 'Otter', 'Wait.', 'Lamp']])('"%s" to %s alone waits, and the model hears of the other', async (heard, first, message, other) => {
    const its = turn(heard), input = { agents: [first], message, words: heard }
    expect(await delivery.tell(its, input)).toMatchObject({ ok: false, why: expect.stringContaining(other) })
    expect(went()).toEqual([])
    // It says once more that there is nothing for that one: once is enough.
    expect(await delivery.tell(its, input)).toMatchObject({ ok: true })
    expect(went()).toEqual([first])
  })
  it('one call for each goes at once', async () => {
    const its = turn(both)
    for (const [agent, message] of [['Ribbon', 'Cut the intro.'], ['Lamp', 'Rest today.']] as const) expect(await delivery.tell(its, { agents: [agent], message, words: both, beside: ['Ribbon', 'Lamp'] })).toMatchObject({ ok: true })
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

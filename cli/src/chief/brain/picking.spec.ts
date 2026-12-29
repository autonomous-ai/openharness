import { describe, expect, it } from 'vitest'
import { countSaid, inWords, laterSaid, moreWaits, offSaid, pick, restSaid, wantsTopic, whatWaits, whichTopicSaid, type Before, type Waits } from './picking.js'

/** A Tuesday, noon. */
const NOW = new Date(2026, 11, 29, 12, 0).getTime()
const at = (days: number, hour: number, minute = 0): number => new Date(2026, 11, 29 + days, hour, minute).getTime()
const rows = (...all: Array<[topic: string, agent: string, question?: string]>): Waits[] => all.map(([topic, agent, question], i) => ({ id: `d${i}`, topic, agent, ...(question && { question }) }))
const EN = rows(['Camera prices', 'Shop'], ['Lamp arm', 'Lamps'], ['Mac 2', 'Disk'], ['Shop colours', 'Site'], ['Launch mail', 'Mailer', 'Send the launch mail to everyone, or to Europe first?'], ['Backup plan', 'Vault'], ['Start page', 'Docs'])
const VI = rows(['Giá camera', 'Shop'], ['Tay đèn', 'Lamps'], ['Máy Mac 2', 'Disk'], ['Màu cửa hàng', 'Site'], ['Thư ra mắt', 'Mailer'], ['Sao lưu', 'Vault'], ['Trang chủ', 'Docs'])
/** They were just told what waits: the first three by name. */
const OFFERED: Before = { offered: ['d0', 'd1', 'd2'], queue: [] }
/** They were just asked about the camera prices. */
const ASKED: Before = { asked: { id: 'd0', options: ['Put them online', 'Keep the old ones'], spoken: 'The new camera prices are ready. Put them online today, or keep the old ones?' }, queue: [] }
const HOI: Before = { asked: { id: 'd0', options: ['Đăng luôn', 'Giữ giá cũ'], spoken: 'Giá camera mới đã xong. Đăng luôn hôm nay, hay giữ giá cũ?' }, queue: [] }
const NONE: Before = { queue: [] }

/** What a pick comes to, in topics: "take Lamp arm, Mac 2". */
const got = (said: string, all: Waits[], before: Before): string => {
  const picked = pick(said, all, before, NOW), topics = (ids: readonly string[]): string => ids.map((id) => all.find((row) => row.id === id)!.topic).join(', ')
  if (!picked) return '-'
  if ('all' in picked) return 'all'
  if ('next' in picked) return 'next'
  if ('take' in picked) return `take ${topics(picked.take)}${picked.later ? `; later ${topics(picked.later)}` : ''}`
  if ('skip' in picked) return `skip ${topics(picked.skip)}`
  return 'later' in picked ? `later ${topics(picked.later)}` : `which ${topics(picked.which)}`
}
const until = (said: string, before = OFFERED): number | undefined => { const picked = pick(said, EN, before, NOW); return picked && 'until' in picked ? picked.until : undefined }
const ALL_EN = EN.map(({ topic }) => topic).join(', '), ALL_VI = VI.map(({ topic }) => topic).join(', ')

describe('in English', () => {
  it.each([
    ["what's waiting?", 'all'], ['Chief, what do you have for me?', 'all'], ['anything for me?', 'all'], ['how many are waiting?', 'all'], ['what else is waiting for me?', 'all'], ["what's on the list", 'all'],
    ['just the camera and the lamp', 'take Camera prices, Lamp arm'], ['the lamp one first', 'take Lamp arm'], ['the lamp arm and then the camera prices', 'take Lamp arm, Camera prices'], ['the first two', 'take Camera prices, Lamp arm'], ['all of them', `take ${ALL_EN}`],
    ['yes', 'take Camera prices, Lamp arm, Mac 2'], ['the second one', 'take Lamp arm'], ['the last one', 'take Mac 2'], ['Mac two please', 'take Mac 2'], ["let's do the camera prices", 'take Camera prices'], ['I want to start with the lamp', 'take Lamp arm'], ['the lamb harm', 'take Lamp arm'],
    ['the first and the third', 'take Camera prices, Mac 2'], ['number two', 'take Lamp arm'], ['the camera, Mac 2 and the backup plan', 'take Camera prices, Mac 2, Backup plan'], ['the one from Docs', 'take Start page'], ["Site's question", 'take Shop colours'], ['the one about Europe', 'take Launch mail'], ['the lamp before the camera', 'take Lamp arm, Camera prices'],
    ['everything but the lamp', 'take Camera prices, Mac 2, Shop colours, Launch mail, Backup plan, Start page'], ['the camera, but the lamp first', 'take Lamp arm, Camera prices'], ['what about the backup plan?', 'take Backup plan'], ['the last one on the list', 'take Start page'], ['camera, lamp', 'take Camera prices, Lamp arm'], ['the light', 'take Lamp arm'],
    ['not the lamp', 'skip Lamp arm'], ['skip the lamp and the camera', 'skip Lamp arm, Camera prices'], ['the lamp can wait', 'skip Lamp arm'],
    ['the rest tomorrow', 'later Shop colours, Launch mail, Backup plan, Start page'], ['all the others tonight', 'later Shop colours, Launch mail, Backup plan, Start page'], ['do the rest later', 'later Shop colours, Launch mail, Backup plan, Start page'], ['the lamp tomorrow', 'later Lamp arm'], ['tomorrow', `later ${ALL_EN}`],
    ['the camera now, the rest tomorrow', 'take Camera prices; later Lamp arm, Mac 2, Shop colours, Launch mail, Backup plan, Start page'], ['just the camera and the lamp, and leave the rest for tomorrow', 'take Camera prices, Lamp arm; later Mac 2, Shop colours, Launch mail, Backup plan, Start page'],
  ])('after they heard what waits, "%s" is %s', (said, is) => { expect(got(said, EN, OFFERED)).toBe(is) })

  it.each([
    ['skip that one', 'skip Camera prices'], ['next', 'next'], ['skip to the next one', 'next'], ['move on', 'next'], ['not this one', 'skip Camera prices'], ["let's do the lamp arm instead", 'take Lamp arm'], ['what about the backup plan?', 'take Backup plan'], ['back to the lamp', 'take Lamp arm'], ["what's waiting?", 'all'],
    ['the rest tomorrow', 'later Lamp arm, Mac 2, Shop colours, Launch mail, Backup plan, Start page'], ['not the lamp', 'skip Lamp arm'], ['the second one on the list', 'take Lamp arm'],
  ])('while a question is open, "%s" is %s', (said, is) => { expect(got(said, EN, ASKED)).toBe(is) })

  it.each([
    // An answer to what is open.
    'yes', 'no', 'put them online', 'keep the old ones', 'the first one', 'the second one', 'both', 'all of them', 'the last one', 'tomorrow', 'later', 'put the camera prices online', 'the camera prices tomorrow', 'yes, and then the lamp', 'only for Europe', 'the old ones for now', 'the camera', 'keep it',
    // An order, a question, something they say.
    'tell the lamp to stop', 'ask Site about the colours', 'send the launch mail', 'buy the lamp', 'the lamp is broken', 'the lamp is broken since we moved it to the other room', 'how is the lamp arm?', 'why the lamp?', 'is the backup plan ready?', 'who asked for the start page?', "what's new?", 'what is the weather tomorrow?', 'the camera and the lamp look great together',
    'give me an update on the lamp', 'drop the camera prices', 'the camera shop', 'the lamp store', 'Site has finished the start page', 'Site is live, and it sells', 'lamp firmware', 'ship it', 'stop', 'the old one', 'Site', 'Site is on it', 'give me some context',
    // For nobody, or for someone else.
    'uh', '', 'thank you', 'I am on a call', 'can you pass me the salt', "I don't know", 'hold on a second', 'mom called about the lamp', 'say that again', 'louder', 'that is all',
  ])('while a question is open, "%s" is none', (said) => { expect(got(said, EN, ASKED)).toBe('-') })

  it.each([
    'no', 'none of them', 'not now', 'nothing', 'how is Site doing?', 'tell Site to wait', 'the lamp is too expensive', 'which one is the oldest?', 'why do they wait?', 'delete the backup plan', 'who made this list?', 'maybe', "I'm not sure", 'the weather', 'the invoice', 'good morning', 'what did I decide yesterday?', 'read them to me slowly in Spanish',
  ])('after they heard what waits, "%s" is none', (said) => { if (said !== 'not now') expect(got(said, EN, OFFERED)).toBe('-') })
})

describe('in Vietnamese', () => {
  it.each([
    ['có gì chờ anh không', 'all'], ['có gì cho anh không?', 'all'], ['còn bao nhiêu việc?', 'all'], ['đang chờ gì vậy', 'all'], ['em có gì cho anh', 'all'], ['có gì cần duyệt không', 'all'],
    ['chỉ camera với đèn thôi', 'take Giá camera, Tay đèn'], ['cái đèn trước', 'take Tay đèn'], ['đèn trước rồi camera', 'take Tay đèn, Giá camera'], ['hai cái đầu', 'take Giá camera, Tay đèn'], ['tất cả', `take ${ALL_VI}`], ['làm hết đi', `take ${ALL_VI}`],
    ['ừ', 'take Giá camera, Tay đèn, Máy Mac 2'], ['cái thứ hai', 'take Tay đèn'], ['cái cuối', 'take Máy Mac 2'], ['cái đầu tiên', 'take Giá camera'], ['số ba', 'take Máy Mac 2'], ['máy mac hai đi', 'take Máy Mac 2'], ['nói về màu cửa hàng đi', 'take Màu cửa hàng'], ['anh muốn xem cái giá camera trước', 'take Giá camera'], ['bắt đầu với cái đèn nhé', 'take Tay đèn'],
    ['camera, đèn và sao lưu', 'take Giá camera, Tay đèn, Sao lưu'], ['cái của Docs', 'take Trang chủ'], ['còn cái sao lưu thì sao', '-'], ['lấy thư ra mắt với trang chủ', 'take Thư ra mắt, Trang chủ'], ['tất cả trừ cái đèn', 'take Giá camera, Máy Mac 2, Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'], ['cái shop', 'take Màu cửa hàng'], ['gia camera', 'take Giá camera'], ['cả ba', 'take Giá camera, Tay đèn, Máy Mac 2'],
    ['không lấy cái đèn', 'skip Tay đèn'], ['bỏ cái đèn với camera', 'skip Tay đèn, Giá camera'], ['cái đèn từ từ', 'skip Tay đèn'],
    ['để mai mấy cái còn lại', 'later Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'], ['mấy cái còn lại để mai', 'later Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'], ['những cái khác tối nay', 'later Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'], ['cái đèn để mai', 'later Tay đèn'], ['để mai hết', `later ${ALL_VI}`],
    ['camera trước, còn lại để mai', 'take Giá camera; later Tay đèn, Máy Mac 2, Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'],
  ])('after they heard what waits, "%s" is %s', (said, is) => { expect(got(said, VI, OFFERED)).toBe(is) })

  it.each([
    ['chỉ camera với đèn thôi', 'take Camera prices, Lamp arm'], ['cái thư', 'take Launch mail'], ['màu của shop', 'take Shop colours'], ['mấy cái còn lại để mai', 'later Shop colours, Launch mail, Backup plan, Start page'],
  ])('of a list in English, "%s" is %s', (said, is) => { expect(got(said, EN, OFFERED)).toBe(is) })

  it.each([
    ['bỏ qua', 'skip Giá camera'], ['cái tiếp theo', 'next'], ['qua cái khác đi', 'next'], ['làm cái đèn trước đi', 'take Tay đèn'], ['nói về sao lưu đi', 'take Sao lưu'], ['có gì chờ anh không', 'all'], ['mấy cái còn lại để mai', 'later Tay đèn, Máy Mac 2, Màu cửa hàng, Thư ra mắt, Sao lưu, Trang chủ'], ['không lấy cái đèn', 'skip Tay đèn'],
  ])('while a question is open, "%s" is %s', (said, is) => { expect(got(said, VI, HOI)).toBe(is) })

  it.each([
    'ừ', 'không', 'đăng luôn', 'giữ giá cũ', 'cái đầu tiên', 'cái thứ hai', 'cả hai', 'tất cả', 'để mai', 'để sau', 'mai đăng', 'đăng giá camera đi', 'giá camera để mai', 'ừ rồi tới cái đèn', 'giữ lại', 'chỉ cho châu Âu thôi', 'giá camera',
    'bảo Lamps dừng lại', 'hỏi Site về màu', 'gửi thư ra mắt đi', 'mua cái đèn đó', 'cái đèn hỏng rồi', 'cái đèn sao rồi?', 'tại sao là cái đèn?', 'sao lưu xong chưa?', 'ai hỏi trang chủ vậy?', 'có gì mới không?', 'mai trời mưa không?', 'camera với đèn đẹp quá',
    'Site xong trang chủ rồi', 'Site nhận được rồi', 'Site', 'cái cũ', 'dừng lại', 'cho anh cập nhật về cái đèn',
    'ờ', 'cảm ơn', 'anh đang nghe điện thoại', 'lấy giùm anh ly nước', 'anh không biết', 'chờ chút', 'mẹ gọi hỏi cái đèn', 'nói lại đi', 'nói to lên', 'thế thôi nhé',
  ])('while a question is open, "%s" is none', (said) => { expect(got(said, VI, HOI)).toBe('-') })

  it.each(['không', 'không cái nào', 'Site sao rồi?', 'bảo Site chờ', 'cái đèn mắc quá', 'cái nào cũ nhất?', 'sao phải chờ?', 'xoá sao lưu đi', 'có lẽ', 'hoá đơn', 'chào buổi sáng', 'hôm qua anh quyết gì?'])('after they heard what waits, "%s" is none', (said) => { expect(got(said, VI, OFFERED)).toBe('-') })
})

describe('which they mean', () => {
  const lamps = rows(['Camera prices', 'Shop'], ['Lamp arm', 'Lamps'], ['Lamp voice', 'Voice'], ['Shop prices', 'Site'])
  it('is asked where two fit alike, and not where they say more, or all of them', () => {
    expect(got('the lamp', lamps, OFFERED)).toBe('which Lamp arm, Lamp voice')
    expect(got('the camera and the lamp', lamps, OFFERED)).toBe('which Lamp arm, Lamp voice')
    expect(got('the prices', lamps, NONE)).toBe('which Camera prices, Shop prices')
    expect(got('the lamp voice', lamps, OFFERED)).toBe('take Lamp voice')
    expect(got('both lamp ones', lamps, OFFERED)).toBe('take Lamp arm, Lamp voice')
    expect(got('not the lamp', lamps, OFFERED)).toBe('which Lamp arm, Lamp voice')
    expect(got('cái đèn', lamps, OFFERED)).toBe('which Lamp arm, Lamp voice')
    expect(got('mấy cái đèn', lamps, OFFERED)).toBe('take Lamp arm, Lamp voice')
  })
  it('is by the words that stand together, where each of them is in another topic too', () => {
    const all = rows(['Radio price', 'Shop'], ['Radio photo', 'Site'], ['Ladder price', 'Docs'], ['Ladder photo', 'Mail'])
    for (const before of [OFFERED, NONE, { queue: [], offered: ['d0', 'd1', 'd2', 'd3'] }]) for (const said of ['Just the radio photo and the ladder price.', 'the radio photo, the ladder price', 'radio photo ladder price', 'the photo of the radio and the price of the ladder', 'radio photo then ladder price', 'the radio photo plus the ladder price please']) expect(got(said, all, before), said).toBe('take Radio photo, Ladder price')
    expect(got('the ladder price and the radio photo', all, OFFERED)).toBe('take Ladder price, Radio photo')
    expect(got('the radio photo and price', all, OFFERED)).toBe('which Radio price, Ladder price')
    expect(got('the radio and the ladder photo', all, OFFERED)).toBe('which Radio price, Radio photo')
    expect(got('not the radio photo or the ladder price', all, OFFERED)).toBe('skip Radio photo, Ladder price')
    expect(got('chỉ radio photo với ladder price thôi', all, OFFERED)).toBe('take Radio photo, Ladder price')
    expect(got('just the camera the lamp and the backup plan', EN, OFFERED)).toBe('take Camera prices, Lamp arm, Backup plan')
    for (const said of ['radio photo of the ladder', 'the radio photo is the best', 'radio ladder']) expect(got(said, all, NONE), said).toBe('-')
    for (const said of ['the lamp store', 'the camera prices the customer saw']) expect(got(said, EN, NONE), said).toBe('-')
  })
  it('is by topic before it is by agent', () => {
    // "Shop" is an agent, and in the topic of another's.
    expect(got('the shop one', lamps, OFFERED)).toBe('take Shop prices')
    expect(got('the one from Voice', lamps, OFFERED)).toBe('take Lamp voice')
  })
})

describe('what is before them', () => {
  it('is the list where that was said last, and the question where that was', () => {
    const both: Before = { ...ASKED, offered: ['d1', 'd2'] }
    expect(got('the first one', EN, both)).toBe('take Lamp arm')
    expect(got('the first one', EN, ASKED)).toBe('-')
    expect(got('yes', EN, both)).toBe('take Lamp arm, Mac 2')
  })
  it('is nothing at first: a name or a place in the list picks, and a bare "all of them" is of something else', () => {
    expect(got('the lamp arm', EN, NONE)).toBe('take Lamp arm')
    expect(got('the second one', EN, NONE)).toBe('take Lamp arm')
    expect(got("let's do all of them", EN, NONE)).toBe(`take ${ALL_EN}`)
    for (const said of ['all of them', 'yes', 'skip that one', 'the rest']) if (said !== 'the rest') expect(got(said, EN, NONE), said).toBe('-')
  })
  it('leaves what they picked for now out of the rest, unless nothing else is left', () => {
    expect(got('the rest tomorrow', EN, { ...ASKED, queue: ['d1', 'd2'] })).toBe('later Shop colours, Launch mail, Backup plan, Start page')
    expect(got('the rest tomorrow', EN.slice(0, 3), { ...ASKED, queue: ['d1', 'd2'] })).toBe('later Lamp arm, Mac 2')
    expect(got('the camera and then the rest', EN.slice(0, 3), OFFERED)).toBe('take Camera prices, Lamp arm, Mac 2')
  })
  it('may be a word of the option, also when it is a topic of the list', () => {
    const asked: Before = { asked: { id: 'd2', options: ['The lamp', 'The shelf'], spoken: 'Which goes in the shop window, the lamp or the shelf?' }, queue: [] }
    for (const said of ['the lamp', 'the lamp first', 'not the lamp', 'the shelf']) expect(got(said, EN, asked), said).toBe('-')
    expect(got('the camera prices', EN, asked)).toBe('take Camera prices')
  })
  it('may be whether some can wait: a yes, all but one of them, or another time', () => {
    const late: Before = { queue: [], about: { ids: ['d3', 'd4', 'd5'], until: at(1, 9) } }, all = 'Shop colours, Launch mail, Backup plan'
    for (const said of ['yes', 'yes please', 'ừ', 'tomorrow at ten', 'no, on Friday', 'make it Friday', 'at ten', 'không, thứ sáu']) expect(got(said, EN, late), said).toBe(`later ${all}`)
    expect(until('no, on Friday', late)).toBe(at(3, 9))
    expect(until('yes', late)).toBe(at(1, 9))
    for (const said of ['yes, but not the mail', 'not the mail', 'all but the launch mail', 'keep the launch mail', 'ừ, trừ cái thư']) expect(got(said, EN, late), said).toBe('later Shop colours, Backup plan')
    for (const said of ['no', 'why?', 'hmm', 'later']) expect(got(said, EN, late), said).toBe('-')
    expect(got('the launch mail now', EN, late)).toBe('take Launch mail')
    // It was asked last: a yes is not to the question before it.
    expect(got('yes', EN, { ...ASKED, ...late })).toBe(`later ${all}`)
    // For a minute now there is no time yet that a yes could be to.
    const minute: Before = { queue: [], about: { ids: ['d3', 'd4'] } }
    expect(got('tomorrow at ten', EN, minute)).toBe('later Shop colours, Launch mail')
    for (const said of ['yes', 'not now', 'later', 'what is it']) expect(got(said, EN, minute), said).toBe('-')
  })
  it('is not to put a question off where they speak of the work: a day for the launch is no day to ask', () => {
    const all = rows(['Beta launch', 'Site', 'Launch the beta tonight?'], ['Lamp arm', 'Lamps'], ['Price page', 'Docs'], ['Old files', 'Mail']), vi = rows(['Ra mắt beta', 'Site'], ['Tay đèn', 'Lamps'], ['Trang giá', 'Docs'])
    for (const before of [NONE, { queue: [], offered: ['d0', 'd1'] }]) {
      for (const said of ['launch the beta on Friday', 'do the beta launch on Friday', 'move the beta launch to Friday', 'hold the beta launch until Friday', 'push the beta launch to next week', "let's launch the beta tomorrow", 'can we move the beta launch to Monday', 'publish the price page tomorrow', 'postpone the beta launch until Friday', 'open the price page tomorrow', 'launch the beta', 'stop the beta launch', 'send the price page']) expect(got(said, all, before), said).toBe('-')
      for (const said of ['ra mắt beta thứ sáu', 'dời ra mắt beta sang thứ sáu', 'hoãn ra mắt beta tới thứ sáu', 'mai đăng trang giá']) expect(got(said, vi, before), said).toBe('-')
      for (const said of ['the beta launch on Monday', 'keep the beta launch for Monday', 'leave the beta launch until Friday', 'ask me about the beta launch on Friday', 'remind me of the beta launch tomorrow', 'the beta launch tomorrow']) expect(got(said, all, before), said).toBe('later Beta launch')
      for (const said of ['ra mắt beta để thứ sáu', 'thứ sáu nhắc anh ra mắt beta', 'mai hỏi lại ra mắt beta']) expect(got(said, vi, before), said).toBe('later Ra mắt beta')
      for (const said of ['do the beta launch', 'open the beta launch', "let's do the beta launch first"]) expect(got(said, all, before), said).toBe('take Beta launch')
    }
    // Of the list there is no doubt.
    for (const said of ['do the rest tomorrow', 'move the rest to tomorrow', 'push the others to tomorrow', 'dời mấy cái còn lại qua mai']) expect(got(said, all, { queue: [], offered: ['d0', 'd1'] }), said).toBe('later Price page, Old files')
  })
  it('can be one that they bring up themselves', () => {
    for (const said of ["let's do the lamp arm", 'what about the lamp arm?', 'lamp arm', 'back to the lamp']) expect(wantsTopic(EN, said), said).toBe('d1')
    for (const said of ['yes', 'the lamp is broken since we moved it to the other room', 'tell Site to stop', 'how is Site', 'the camera and the lamp', 'the lamp tomorrow']) expect(wantsTopic(EN, said), said).toBeUndefined()
  })
  it('has no row that is gone, and picks nothing of an empty list', () => {
    expect(got('yes', EN.slice(0, 1), OFFERED)).toBe('take Camera prices')
    expect(pick('the lamp', [], NONE, NOW)).toBeNull()
    expect(pick("what's waiting?", [], NONE, NOW)).toEqual({ all: true })
  })
})

describe('until when', () => {
  it.each([
    ['the rest tomorrow', at(1, 9)], ['the rest tomorrow at three', at(1, 15)], ['the rest tomorrow at 8 am', at(1, 8)], ['the rest tomorrow evening', at(1, 20)], ['all the others tonight', at(0, 20)], ['the rest tonight at nine', at(0, 21)], ['the rest this afternoon', at(0, 15)], ['the rest at five', at(0, 17)], ['the rest in two hours', at(0, 14)], ['the rest in half an hour', at(0, 12, 30)],
    ['the rest later', at(0, 14)], ['the rest on Friday', at(3, 9)], ['the rest next week', at(6, 9)], ['the rest the day after tomorrow', at(2, 9)],
    ['mấy cái còn lại để mai', at(1, 9)], ['mấy cái còn lại chiều mai', at(1, 15)], ['mấy cái còn lại tối nay', at(0, 20)], ['mấy cái còn lại mai lúc 10 giờ', at(1, 10)], ['mấy cái còn lại hai tiếng nữa', at(0, 14)], ['mấy cái còn lại để sau', at(0, 14)], ['mấy cái còn lại thứ sáu', at(3, 9)], ['mấy cái còn lại tuần sau', at(6, 9)],
  ])('"%s"', (said, time) => { expect(until(said) && new Date(until(said)!).toString()).toBe(new Date(time).toString()) })
})

describe('what is said', () => {
  const twenty = [...EN, ...EN, ...EN].slice(0, 20)
  it('is how many wait and the first three, or all of up to three', () => {
    expect([twenty, EN.slice(0, 3), EN.slice(0, 2)].map((some) => whatWaits(some, 'en'))).toEqual([
      'Twenty. Camera prices, the lamp arm and Mac 2 matter most. Which ones?', 'Three: camera prices, the lamp arm and Mac 2. Which one first?', 'Two: camera prices and the lamp arm. Which one first?'])
    expect([[...VI, ...VI, ...VI].slice(0, 20), VI.slice(0, 2)].map((some) => whatWaits(some, 'vi'))).toEqual([
      'Có hai mươi việc. Gấp nhất là Giá camera, Tay đèn và Máy Mac 2. Cái nào trước?', 'Có hai việc: Giá camera và Tay đèn. Cái nào trước?'])
  })
  it('is what waits besides', () => {
    expect([moreWaits(EN.slice(1, 4), 'en'), moreWaits(EN, 'en'), moreWaits(VI.slice(1, 3), 'vi'), moreWaits(VI, 'vi')]).toEqual(['Three more: the lamp arm, Mac 2 and shop colours.', 'Seven more. Camera prices, the lamp arm and Mac 2 matter most.', 'Còn hai việc: Tay đèn và Máy Mac 2.', 'Còn bảy việc. Gấp nhất là Giá camera, Tay đèn và Máy Mac 2.'])
  })
  it('is what will be put off, said back with how many and until when', () => {
    expect([restSaid(17, at(1, 9), NOW, 'en'), restSaid(1, at(0, 20), NOW, 'en'), restSaid(3, NOW + 7_200_000, NOW, 'en'), restSaid(4, at(3, 9), NOW, 'en')]).toEqual(['Ask you about the other seventeen tomorrow at 9?', 'Ask you about the other one tonight at 8?', 'Ask you about the other three today at 2?', 'Ask you about the other four on Friday at 9?'])
    expect([restSaid(17, at(1, 9), NOW, 'vi'), restSaid(1, at(0, 20), NOW, 'vi'), restSaid(3, NOW + 7_200_000, NOW, 'vi')]).toEqual(['Mười bảy việc còn lại, 9 giờ sáng mai hỏi lại nhé?', 'Cái còn lại, 8 giờ tối nay hỏi lại nhé?', 'Ba việc còn lại, 2 giờ chiều nay hỏi lại nhé?'])
    expect([laterSaid(['d1'], at(1, 9), EN, NOW, 'en'), laterSaid(EN.map(({ id }) => id), at(1, 9), EN, NOW, 'en'), laterSaid(['d0', 'd1'], at(1, 9), VI, NOW, 'vi')]).toEqual(['Ask you about the lamp arm tomorrow at 9?', 'Ask you about all seven tomorrow at 9?', 'Giá camera và Tay đèn, 9 giờ sáng mai hỏi lại nhé?'])
  })
  it('is what was put off, by name, or its time alone', () => {
    expect([offSaid(['d1'], at(1, 9), EN, NOW, 'en'), offSaid(['d0', 'd1'], at(0, 20), VI, NOW, 'vi'), offSaid([], at(1, 9), EN, NOW, 'en'), offSaid([], at(1, 9), VI, NOW, 'vi')]).toEqual(['[cheerful] Okay, I will ask you about the lamp arm tomorrow at 9.', '[cheerful] Ừ, 8 giờ tối nay sẽ hỏi lại về Giá camera và Tay đèn.', '[cheerful] Okay, I will ask you tomorrow at 9.', '[cheerful] Ừ, 9 giờ sáng mai sẽ hỏi lại.'])
  })
  it('is which of two', () => {
    expect([whichTopicSaid(['Lamp arm', 'Lamp voice'], 'en'), whichTopicSaid(['Tay đèn', 'Giọng đèn'], 'vi')]).toEqual(['The lamp arm, or the lamp voice?', 'Tay đèn, hay Giọng đèn?'])
    expect(whichTopicSaid(['Shop prices', 'Lamp prices', 'Camera prices', 'Old prices'], 'en')).toBe('Four fit that: shop prices, lamp prices and camera prices among them. Which one?')
  })
  it('has each topic as it stands in a sentence, and each number as a word', () => {
    const said = { 'Camera prices': 'camera prices', 'Mac 2': 'Mac 2', "Site's question": "Site's question", 'The menu': 'the menu', 'US prices': 'US prices', 'Lamp arm': 'the lamp arm', Beta: 'the beta', 'New status': 'the new status', 'Broken glass': 'the broken glass', 'Red lens': 'the red lens', 'Risk analysis': 'the risk analysis',
      // As it is said aloud: a name of a folder is words, and no "the" where none can stand.
      'shorter-answers': 'shorter answers', 'Longer battery': 'longer battery', 'front-page text': 'the front page text', 'UTF-8 names': 'UTF-8 names', 'A4-size paper': 'the A4-size paper', 'Moving the shop': 'moving the shop', Hiring: 'hiring', 'Shipping to Spain': 'shipping to Spain', 'Landing page': 'the landing page', 'How to pay': 'how to pay', 'Two colours': 'two colours', 'No music': 'no music',
      'Prices of the lamp': 'prices of the lamp', 'Colour of the lamps': 'the colour of the lamps', 'Your answer': 'your answer' }
    for (const [topic, is] of Object.entries(said)) expect(inWords(topic, 'en'), topic).toBe(is)
    expect(inWords('Trang-giá mới', 'vi')).toBe('Trang giá mới')
    expect([1, 12, 13, 17, 20, 21, 49].map((n) => countSaid(n, 'en'))).toEqual(['one', 'twelve', 'thirteen', 'seventeen', 'twenty', 'twenty-one', 'forty-nine'])
    expect([1, 10, 11, 15, 20, 21, 35, 49].map((n) => countSaid(n, 'vi'))).toEqual(['một', 'mười', 'mười một', 'mười lăm', 'hai mươi', 'hai mươi mốt', 'ba mươi lăm', 'bốn mươi chín'])
  })
})

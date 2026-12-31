import { describe, expect, it } from 'vitest'
import { adviceSaid } from '../decide/advice.js'
import { prompt } from './prompts.js'
import { dueBy } from './when.js'
import { amounts, asSaid, clocksIn, inItsLine, lastTimesIn, ownTopic, readSaid, reasonOf, sayText, stiff, tappedSaid, theirTongue, toneOf, topicFor, topicFrom, topicOf, toYou, unheard } from './sound.js'

const NOW = new Date(2026, 11, 29, 14, 0).getTime()
const at = (hours: number, minutes = 0) => new Date(2026, 11, 29, hours, minutes).toISOString()

describe('how a decision sounds', () => {
  it.each([
    'The build machine\'s nearly full. Two gigs can go safely. Clear the old recordings too?',
    'The lens test needs two samples, about seventy dollars. Buy both?',
    'The logo is drawn. Blue, or white?',
    'The photo import has failed all morning. Stop it?',
    'Máy dựng bản sắp đầy rồi. Xoá luôn mấy bản ghi cũ nhé?',
    'Trang giá mới xong rồi, chưa ai thấy cả. Tối nay đưa lên luôn nhé?',
  ])('is as a person says it: %s', (spoken) => expect(stiff(spoken)).toBeUndefined())

  it.each([
    ['Build machine is short on disk. Delete the 2 GB copy that can be downloaded again, or also the 5 GB of recordings that vanish on 4 January?', '139 letters'],
    ['It is a lot of small words that go on and on so that in the end no one is at it. Go?', '23 words'],
    ['The page is up. Do you want it to go out to all of them now?', 'its question has 12 words'],
    ['Two samples, at 71 dollars and 12 days. Buy both?', 'two figures'],
    ['It costs nine hundred dollars, or about twenty more a month. Pay it?', 'two figures'],
    ['The shop is ready and all tests pass. Put it live?', 'tests'],
    ['The price page is ready. Merge it?', '"merge"'],
    ['Cái máy dùng để dựng bản cài đặt cho mọi người sắp hết chỗ trên đĩa rồi đấy, và nó sẽ dừng lại nếu không có ai dọn đi. Xoá nhé?', 'letters'],
  ])('is not: %s', (spoken, why) => expect(stiff(spoken) ?? '').toContain(why))

  it('names two figures where the choice is between them, and the person\'s own words', () => {
    const spoken = 'The plan says 9 dollars a month, the old site 12. Take 9?'
    expect(stiff(spoken)).toContain('two figures')
    expect(stiff(spoken, { options: ['Yes, 9 dollars', 'No, 12 dollars'] })).toBeUndefined()
    expect(stiff('The new SDK is ready. Put it out today?')).toContain('"SDK"')
    expect(stiff('The new SDK is ready. Put it out today?', { theirs: 'get the SDK out this week' })).toBeUndefined()
  })

  it('is in the language they write to that agent in, and says what it is about', () => {
    expect(theirTongue(['Làm lại trang giá', 'ok'])).toBe('vi')
    expect(theirTongue(['Làm lại trang giá', 'and now the shop page'])).toBe('en')
    expect(theirTongue(['ok'])).toBeUndefined()
    expect(theirTongue(['What did Hạ say about the draft?'])).toBe('en')
    expect(theirTongue(['Hạ, please check the draft.'])).toBe('en')
    expect(theirTongue(['How is the shop?', 'Hạ'])).toBe('en')
    expect(stiff('The price page is ready. Put it up tonight?', { tongue: 'vi' })).toContain('not in Vietnamese')
    expect(stiff('Trang giá mới xong rồi. Đưa lên tối nay nhé?', { tongue: 'en' })).toContain('not in English')
    expect(stiff('The sign is hard to read. Sơn lại bảng hiệu nhé?')).toBe('it is in two languages')
    // A name in another language makes it no other.
    expect(stiff('The Đà Lạt page is ready. Put it up tonight?', { tongue: 'en' })).toBeUndefined()
    expect(stiff('Buy both, or just the wide one?', { topic: 'Sample lenses' })).toBe('it does not say what it is about')
    expect(stiff('Mua cả hai hay chỉ ống rộng?', { topic: 'Mẫu ống kính' })).toBe('it does not say what it is about')
    expect(stiff('Mua cả hai mẫu ống kính nhé?', { topic: 'Mẫu ống kính' })).toBeUndefined()
    expect(stiff('Delete the old recordings with no backup?', { topic: 'Old recordings' })).toBeUndefined()
    expect(stiff('Two samples are left. Buy both?', { topic: 'Phone prices' })).toBeUndefined()
  })

  it('says no "I" for the agent: that is Chief, who says it', () => {
    for (const said of ['Oak or steel? I need it before three.', 'The disk is full. I can free two gigs. Go?', 'Need my key back?', 'Now I can free two gigs. Go?', 'If I order today, it comes Friday. Order?', 'Trước 14:45 em cần báo thợ. Sơn nhé?', 'Đọc nhãn cho em nhé?', 'Tôi cần mã. Gửi mã nhé?']) expect(stiff(said), said).toContain('for the agent')
    for (const said of ['The page is ready. Shall I put it up?', 'The fence is dry. Paint it?', 'Áo trẻ em về rồi. Bày ra nhé?', 'Em Lan xin nghỉ mai. Duyệt nhé?', 'Chị em công nhân về rồi. Mở cửa nhé?', 'Hai em vắng. Báo nhà nhé?', 'Ba em học sinh vắng. Báo nhà nhé?', 'The World War I room is ready. Open it?', 'The gold mine is closed. Tell the guests?', 'It costs ten euros. Do I buy it?', 'Phần của chị em bên bếp xong rồi. Mở nhé?']) expect(stiff(said), said).toBeUndefined()
  })
  it('is contracted as people speak, and never where they would not', () => {
    expect(asSaid('It is ready.  That is all we are missing. Do not you want it? It cannot wait, and they will not ask.')).toBe('It\'s ready. That\'s all we\'re missing. Don\'t you want it? It can\'t wait, and they won\'t ask.')
    expect(asSaid('Cannot wait? Will not do. I know what it is. The price is nine.')).toBe('Can\'t wait? Won\'t do. I know what it is. The price is nine.')
    expect(asSaid('Bản mới xong rồi. Đưa lên nhé?')).toBe('Bản mới xong rồi. Đưa lên nhé?')
  })

  it('knows an amount said in words', () => {
    expect(amounts('about seventy dollars, seventy-one, two hundred, two hundred and fifty, a thousand, twelve thousand, nine of ten')).toEqual([70, 71, 200, 250, 1_000, 12_000, 10])
    expect(amounts('two samples, both of them, one more')).toEqual([])
  })

  // "Here only, or wider?" stood for the country, its neighbours and everywhere.
  it.each([
    ['The tents are priced. Here only, or further?', ['Inside the city', 'The whole province', 'The whole country'], 2], ['Giá lều xong rồi. Trong tỉnh, hay xa hơn?', ['Trong thành phố', 'Cả tỉnh', 'Cả nước'], 2],
    ['The trial is built. One week, two weeks, or longer?', ['One week', 'Two weeks', 'A month', 'No end'], 3],
    ['The tents are priced. For the fair, here or further?', ['City', 'Province', 'Anywhere'], 2], ['The tents are priced. So, here, or further?', ['City', 'Province', 'Anywhere'], 2],
    ['The tents are priced. For Anna, here or further?', ['Here only', 'The whole country', 'Everywhere'], 2], ['Giá lều xong rồi. Cho hội chợ, ở đây hay xa hơn?', ['Chỉ ở đây', 'Cả nước', 'Mọi nơi'], 2],
  ])('hides no way: "%s"', (spoken, options, ways) => { expect(stiff(spoken, { options })).toBe(`it names ${ways} of ${options.length} ways: name all of them, or ask which and name none`) })
  it.each([
    ['The tents are priced. City, province, or anywhere?', ['City', 'Province', 'Anywhere']], ['The tents are priced. Where may they go?', ['City', 'Province', 'Anywhere']], ['The label is drawn. Blue or white?', ['Blue', 'White']],
    ['The tents are priced. Deliver to city, province, or anywhere?', ['City', 'Province', 'Anywhere']], ['Giá lều xong rồi. Giao tới đâu: thành phố, tỉnh hay cả nước?', ['Thành phố', 'Tỉnh', 'Cả nước']], ['The page is ready. Put it up tonight?', ['Yes', 'No, on Monday', 'No, never']],
    ['The hall is booked. For staff, guests, or press?', ['Staff', 'Guests', 'Press']], ['The hall is free. On Monday, Tuesday, or Friday?', ['Monday', 'Tuesday', 'Friday']], ['It is ready. Now, tonight, or on Monday?', ['Now', 'Tonight', 'Monday']], ['The hall is booked. For staff, guests or press?', ['Staff', 'Guests', 'Press']], ['The label is drawn. In red, blue or white?', ['Red', 'Blue', 'White']], ['Trang xong rồi. Cho khách, nhân viên hay báo chí?', ['Khách', 'Nhân viên', 'Báo chí']], ['The app is built. Free, 5, or 10 dollars?', ['Free', '5 dollars', '10 dollars']], ['The tents are priced. City, province and country, or none?', ['City', 'Province', 'Country', 'None']],
    ['The sign is made. On the door, the wall or the gate?', ['The door', 'The wall', 'The gate']], ['The tents are priced. To the city, the province or everywhere?', ['City only', 'The province', 'Everywhere']],
    ['The page is ready. On paper, on screen or both?', ['Print it', 'Show it there', 'Do the two']], ['Trang xong rồi. Cho người nhà, bạn bè hay tất cả?', ['Gia đình', 'Bạn', 'Mọi người']],
    ['A part is missing. Order it for Monday or sooner?', ['Yes, for Monday', 'No, sooner', 'No, not at all']], ['Bài hát xong rồi. Bài này hay, dùng luôn nhé?', ['Có, dùng luôn', 'Không, để sau', 'Đổi bài khác']],
  ])('and says so of none that names all, or none: "%s"', (spoken, options) => { expect(stiff(spoken, { options })).toBeUndefined() })

  it('has a feeling that fits: a loss is never cheerful', () => {
    expect(toneOf({ need: 'choice', kind: 'design', tone: 'curious' })).toBe('curious')
    expect(toneOf({ need: 'choice', kind: 'ship', tone: '' })).toBe('cheerful')
    expect(toneOf({ need: 'choice', kind: 'design', tone: 'thrilled' })).toBe('curious')
    for (const need of ['loss', 'circles', 'forbidden', 'stands'] as const) expect(toneOf({ need, kind: 'ship', tone: 'cheerful' })).toBe('concerned')
  })

  it('has one rule, in both prompts that ask for words', () => {
    const rule = (name: string) => { const text = prompt(name); return text.slice(text.indexOf('spoken is heard out of nowhere'), text.indexOf('  Bad: The price page')) }
    expect(rule('think-words').length).toBeGreaterThan(1_000)
    expect(rule('think-say')).toBe(rule('think-words'))
    // What they show as good is good.
    for (const [, good] of rule('think-words').matchAll(/^ {2}Good: (.*)$/gm)) expect([good, stiff(good!)]).toEqual([good, undefined])
    for (const [, bad] of rule('think-words').matchAll(/^ {2}Bad: (.*)$/gm)) expect([bad, stiff(bad!, { options: bad!.startsWith('Harvest pies') ? ['Plum pies', 'Pear pies'] : [] }) !== undefined]).toEqual([bad, true])
  })

  it('is asked for once more with all that is known, and read back', () => {
    const text = sayText({ decision: { question: 'Free which space?', options: ['Yes, both', 'No, the copy only'], facts: ['Can it be undone? No.'], spoken: 'Too long?' }, why: 'it is 138 letters long, 110 at most', asked: '#4 · the agent:\n| The disk is full.' })
    for (const part of ['The choice: Free which space?', '0: Yes, both\n1: No, the copy only', '- Can it be undone? No.', '| The disk is full.', 'The words so far: "Too long?"\nThey do not do: it is 138 letters long, 110 at most.\nSay it in English.']) expect(text).toContain(part)
    expect(readSaid('```json\n{"spoken": "[concerned] It is nearly full. Clear it?", "yes": 0, "no": 1}\n```')).toEqual({ spoken: 'It\'s nearly full. Clear it?', yes: 0, no: 1 })
    expect(readSaid('{"spoken": "Blue, or white?", "yes": null, "no": null}')).toEqual({ spoken: 'Blue, or white?' })
    for (const none of ['', 'Clear it?', '{"spoken": ""}', '{"yes": 1}']) expect(readSaid(none)).toBeUndefined()
  })
})

describe('why it is theirs, and why Chief would choose as it does', () => {
  it.each([
    // Once it speaks of them, so does the rest of it.
    ['The person has the ladder and only their key opens the shed', 'You have the ladder and only your key opens the shed'],
    ['the person\'s own promise was Friday', 'Your own promise was Friday'],
    ['The user has the code on their phone, and nobody else can give it.', 'You have the code on your phone, and nobody else can give it.'],
    ['Only the person decides what people read in the shop.', 'Only you decide what people read in the shop.'],
    ['The person doesn\'t want releases on a Friday, they said so.', 'You don\'t want releases on a Friday, you said so.'],
    // Those who are not the person stay as they are.
    ['312 customers paid twice, and they wait for their money.', '312 customers paid twice, and they wait for their money.'],
    ['Friday was your own promise.', 'Friday was your own promise.'],
  ])('is said to them: %s', (said, is) => expect(toYou(said)).toBe(is))

  it('is one short sentence with nothing that only a computer calls so, from the first look that has one', () => {
    expect(reasonOf(['The person holds the only code', 'x'], 'hands')).toBe('You hold the only code.')
    expect(reasonOf([undefined, 'a release', 'PR 412 waits for the person', 'See src/shop/cart.ts for it.', 'Only you know of C:\\Shop\\old.', 'Only you can pay in that shop.'], 'choice')).toBe('Only you can pay in that shop.')
    // A long one loses its last thought, but not what comes after a "but".
    expect(reasonOf(['Only you can decide if those recordings matter; deleting them is permanent, and moving them takes three hours.'], 'choice')).toBe('Only you can decide if those recordings matter; deleting them is permanent.')
    expect(reasonOf(['You said everything must keep working, but refunds after 90 days now break—this is yours to fix or accept.'], 'loss')).toBe('You said everything must keep working, but refunds after 90 days now break.')
    expect(reasonOf(['The new provider is cheaper and everything works well with it, but customers who paid long ago get no money back.'], 'loss')).toBe('Something is being lost, and only you can settle that.')
    // Of several its first sentence, when that is short.
    expect(reasonOf([`Friday was your own promise. ${'And it goes on for quite a while after that. '.repeat(4)}`], 'pick')).toBe('Friday was your own promise.')
    expect(reasonOf(['x'.repeat(120), 'Do you want it?'], 'loss')).toBe('Something is being lost, and only you can settle that.')
    expect(reasonOf(['Only you can pay in that shop.', 'Cửa hàng đó chỉ nhận thẻ của mình.'], 'hands', 'vi')).toBe('Cửa hàng đó chỉ nhận thẻ của mình.')
  })

  it('names whom it means: "they" alone may be the person or their customers', () => {
    for (const said of ['They must decide between cost and speed.', 'They were overcharged through no fault of their own.', 'The build waits until they tap Trust on the watch.']) {
      expect([said, reasonOf([said], 'choice')]).toEqual([said, 'It\'s your call, and the work depends on it.'])
    }
    for (const said of ['Customers paid twice, and they wait for their money.', 'People stop at that step because their card is asked for.', 'Two agents undo what they each did.']) expect(reasonOf([said], 'choice')).toBe(said)
  })

  it('has a reason of code for each need in both languages, that holds to the same', () => {
    for (const tongue of ['en', 'vi'] as const) {
      for (const need of ['choice', 'hands', 'forbidden', 'circles', 'loss', 'stands', 'none', 'pick', 'between'] as const) {
        const own = reasonOf([], need, tongue)
        expect([need, own.length <= 90, reasonOf([own], 'none', tongue)]).toEqual([need, true, own])
      }
    }
  })
})

describe('what a decision is called', () => {
  it.each([
    ['Phone prices', 'Phone prices'], ['  "the button edge." ', 'Button edge'], ['decision about the menu name', 'Menu name'], ['Giá điện thoại', 'Giá điện thoại'], ['tên cho cái menu mới', 'Tên cho cái menu mới'], ['Thư mời - gửi khi nào', 'Thư mời'], ['Phone prices: which list', 'Phone prices'], ['Double charge, December 27', 'Double charge, December 27'],
    ['Prices', undefined], ['Whether to put the new page up', undefined], ['Which colour?', undefined], ['feat/checkout v2', undefined], ['Old C:\\Shop files', undefined], ['d12 prices', undefined], ['', undefined], [undefined, undefined],
  ])('takes %s as %s', (said, is) => expect(topicOf(said)).toBe(is))

  it.each([
    ['Which monthly price is right, 9 or 12?', 'Monthly price'], ['Put the new checkout live before the sale?', 'Checkout'], ['Should the old recordings be deleted?', 'Old recordings'], ['Which one?', undefined],
  ])('is named by code when nobody did: %s', (question, topic) => expect(topicFrom({ question, spoken: '' })).toBe(topic))

  it('is named by what is said when its question names nothing, and by its agent when nothing does', () => {
    expect(topicFrom({ question: 'Put it live?', spoken: 'The checkout is ready. Put it live tonight?' })).toBe('Checkout')
    expect(topicFor({ question: 'Which one?', spoken: 'Which one?' }, 'Site')).toBe('Site\'s question')
    expect(topicFor({ topic: 'Button edge', question: 'Which one?', spoken: '' }, 'Site')).toBe('Button edge')
  })

  it('is its own among those that wait', () => {
    const of = (question: string) => ({ question, spoken: question })
    expect(ownTopic(['Phone prices', 'Price list'], of('Which price?'), [], 'billing')).toBe('Phone prices')
    expect(ownTopic(['Phone prices', 'Price list'], of('Which price?'), ['phone prices'], 'billing')).toBe('Price list')
    expect(ownTopic(['Phone prices'], of('Which phone prices?'), ['Phone prices'], 'billing page')).toBe('Phone prices, billing')
    expect(ownTopic(['Phone prices'], of('Which phone prices?'), ['Phone prices', 'Phone prices, billing', 'Phone prices, billing page'], 'billing page')).toBe('Phone prices, 2')
    expect(ownTopic([undefined, 'x'], of('Which monthly price?'), [], 'billing')).toBe('Monthly price')
  })
})

describe('a time today', () => {
  it.each([
    ['before 17:00', at(17)], ['by 5 pm', at(17)], ['by 5:30pm', at(17, 30)], ['by 5 o\'clock', at(17)], ['tonight', at(21)], ['end of day', at(18)], ['today', at(23, 59)],
    ['in two hours', at(15, 40)], ['within 30 minutes', at(14, 10)], ['trước 5 giờ chiều', at(17)], ['trước 17h30', at(17, 30)], ['tối nay', at(21)], ['Tuesday 17:00', at(17)], ['Tue 17:00', at(17)], ['by 5:30', at(17, 30)], ['trước 5:30', at(17, 30)], ['by 12:30 am', new Date(2026, 11, 30, 0, 30).toISOString()], ['trước 2 giờ trưa', at(14)], ['half past five', at(17, 30)], ['by 5.30 pm', at(17, 30)],
  ])('is read from "%s"', (said, due) => expect(dueBy(said, at(13, 40), NOW)).toBe(due))

  it.each(['trước 9 giờ sáng mai', 'trước 5 giờ chiều mai', 'by 9 am on January 3', 'by 5 pm Fri', '17:00 ngày 3/1', '3 Jan 17:00', 'Friday 17:00', 'tomorrow at 9:00', 'next week', 'thứ sáu 17h', 'soon', '14 prices', 'version 2', 'version 2.10', 'by 2 people', 'by 05:30', 'today at 9 am', 'at 9 am', 'by 9 am', 'by noon', 'in a while'])('is none in "%s"', (said) => expect(dueBy(said, at(13, 40), NOW)).toBeUndefined())
  // Written at 23:46, "by 12:41 am on January 1" was taken for that day's noon: long over as it was asked (2026-12-31).
  describe('past midnight', () => {
    const wrote = new Date(2026, 11, 31, 23, 46), next = (hour: number, minute = 0): string => new Date(2027, 0, 1, hour, minute).toISOString(), then = (hour: number, minute = 0): string => new Date(2026, 11, 31, hour, minute).toISOString()
    const read = (said: string, now = wrote.getTime() + 60_000): string | undefined => dueBy(said, wrote.toISOString(), now)
    const ROWS: Array<[string, string]> = [
      ['by 12:41 am', next(0, 41)], ['by 12:41 am on January 1', next(0, 41)], ['January 1, 12:41 am', next(0, 41)], ['by 12:41 am tomorrow', next(0, 41)], ['12:41 am Friday', next(0, 41)], ['by 12:41 am on Friday, January 1', next(0, 41)], ['by 12:41 am on 1 Jan', next(0, 41)], ['by 12:41 am on 1/1', next(0, 41)], ['trước 0:41 ngày 1/1', next(0, 41)], ['trước 0h41 ngày 1 tháng 1', next(0, 41)], ['trước 0h41 ngày mai', next(0, 41)],
      ['by 12:30 am', next(0, 30)], ['by 1 am', next(1)], ['by 1:10 am', next(1, 10)], ['by 1:10', next(1, 10)], ['by 00:41', next(0, 41)], ['by 12:41', next(0, 41)], ['by 05:30', next(5, 30)], ['by 9:00 am', next(9)], ['tomorrow at 9:00', next(9)], ['trước 9 giờ sáng mai', next(9)], ['by 12 am', next(0)], ['12:01 a.m.', next(0, 1)],
      ['trước 1 giờ sáng', next(1)], ['trước 1 giờ đêm', next(1)], ['12 giờ đêm', next(0)], ['12 giờ tối nay', next(0)], ['12 giờ rưỡi đêm', next(0, 30)], ['12 giờ 15 khuya', next(0, 15)], ['trước 12 giờ sáng', next(0)], ['tonight at 12', next(0)], ['by 12 tonight', next(0)], ['tonight at 12:30', next(0, 30)], ['đêm nay lúc 12 giờ', next(0)], ['tonight at 1:30', next(1, 30)],
      ['in two hours', next(1, 46)], ['within 2 hours', next(1, 46)], ['within 30 minutes', next(0, 16)], ['trong 30 phút', next(0, 16)],
      ['by 11:55 pm on December 31', then(23, 55)], ['by 11:55 pm Thursday', then(23, 55)], ['trước 11 giờ 55 đêm', then(23, 55)], ['by 11:55', then(23, 55)],
      ['by midnight', then(23, 59)], ['nửa đêm', then(23, 59)], ['trước nửa đêm nay', then(23, 59)], ['tonight', then(23, 59)], ['end of day', then(23, 59)], ['today', then(23, 59)],
    ]
    it.each(ROWS)('is read from "%s"', (said, due) => expect(read(said)).toBe(due))
    it.each(['by 5 pm tomorrow', 'by 12:41 am on January 2', '12:41 am Saturday', 'trước 0:41 ngày 1/2', 'by 12:41 am on December 31', 'by 12:41 am on Friday, January 2', 'tomorrow', 'next week', 'today at 9 am', '12:41 pm', 'by 5 pm', 'by noon', 'trước 12 giờ trưa'])('is none in "%s"', (said) => expect(read(said)).toBeUndefined())
    it('and a day, a date or a count beside it is what it is', () => {
      const from = (hour: number, said: string): string | undefined => dueBy(said, then(hour, 20), Date.parse(then(hour, 21)))
      expect([14, 6, 22].map((hour) => from(hour, 'within half an hour'))).toEqual([then(14, 50), then(6, 50), then(22, 50)])
      expect(['18:00 on 2026-12-31', 'by 2026-12-31 18:00', 'by 24:00 today', 'trước 24h ngày 31/12', 'by 12:30 am tonight', '12 shops tonight', 'about 12 shops tonight', '8:00 on 2027-01-04', '9 am next Friday'].map((said) => from(14, said)))
        .toEqual([then(18), then(18), next(0), next(0), next(0, 30), then(21), then(21), undefined, undefined])
      expect(lastTimesIn('I need your answer Monday morning by 9 am.').map((one) => from(22, one))).toEqual([undefined])
      expect(lastTimesIn('I need your answer tomorrow morning by 1:30 am.').map((one) => from(22, one))).toEqual([next(1, 30)])
    })
    it('of a clock that is named twice it is the one that is asked for', () => {
      for (const [said, line] of [['by 2:30 pm', 'The call is at 12:30 pm on Friday, and I need your answer by 2:30 pm.'], ['by 9 pm', 'The mail goes out at 9 pm on Friday, and I need your answer by 9 pm.']] as const) expect(inItsLine(said, line)).toBe(said)
    })
    it('takes no longer for a long line of them', () => {
      const from = performance.now()
      expect(clocksIn('by 5 pm '.repeat(5_000))).toHaveLength(5_000)
      expect(performance.now() - from).toBeLessThan(1_000)
    })
    it('is the same as it is read after midnight', () => {
      expect(['by 12:41 am on January 1', 'by 12:41 am', 'in an hour', 'tonight', 'by 11:55 pm'].map((said) => read(said, new Date(2027, 0, 1, 0, 5).getTime()))).toEqual([next(0, 41), next(0, 41), next(0, 46), undefined, undefined])
    })
    it('noon is noon, and never lies before what named it', () => {
      const at11 = (said: string): string | undefined => dueBy(said, then(11), new Date(2026, 11, 31, 11, 1).getTime())
      expect(['by 12:30 pm', 'by 12:30', 'by noon', '12 giờ trưa', 'trước 12h30 trưa', 'trước 11 giờ 30 trưa', 'by 12:30 pm today', 'by 11:30'].map(at11)).toEqual([then(12, 30), then(12, 30), then(12), then(12), then(12, 30), then(11, 30), then(12, 30), then(11, 30)])
      for (const said of ROWS.map(([one]) => one)) for (const hour of [0, 6, 12, 18, 23]) { const from = then(hour, 46), due = dueBy(said, from, Date.parse(from)); if (due) expect([said, hour, Date.parse(due) > Date.parse(from)]).toEqual([said, hour, true]) }
    })
    it.each(['America/New_York', 'Asia/Ho_Chi_Minh', 'Pacific/Auckland', 'UTC'])('is of the clock of the computer: %s', (zone) => {
      const was = process.env.TZ
      try {
        process.env.TZ = zone
        const from = new Date(2026, 11, 31, 23, 46)
        for (const said of ['by 12:41 am on January 1', 'trước 0:41 ngày 1/1', 'by 12:41 am']) { const due = new Date(dueBy(said, from.toISOString(), from.getTime())!); expect([due.getFullYear(), due.getDate(), due.getHours(), due.getMinutes()]).toEqual([2027, 1, 0, 41]) }
      } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was }
    })
    it('has the day that stands with it in its line, and none that is of something else', () => {
      for (const [said, line, all] of [
        ['12:41 am', 'I need your answer by 12:41 am on January 1, please.', '12:41 am January 1'], ['by 12:41 am', 'Pick one by 12:41 am on Friday, January 1.', 'by 12:41 am Friday January 1'], ['before 17:00', 'It has to go live Friday before 17:00.', 'before 17:00 Friday'], ['trước 0:41', 'Cần chốt trước 0:41 ngày 1/1.', 'trước 0:41 ngày 1/1'],
        ['by 5 pm', 'The Friday menu needs your pick by 5 pm.', 'by 5 pm'], ['by 5 pm today', 'By 5 pm today.', 'by 5 pm today'], ['tonight', "Friday's list is needed tonight.", 'tonight'],
      ] as const) expect(inItsLine(said, line), line).toBe(all)
      expect(clocksIn('I take oak at 12:38 a.m. on January 1.').map((one) => read(one))).toEqual([next(0, 38)])
      expect(clocksIn('On Saturday the shop is shut, and I take oak at 12:38 am.').map((one) => read(one))).toEqual([undefined])
    })
  })
  it('is none that was written yesterday', () => expect(dueBy('tonight', new Date(2026, 11, 28, 13).toISOString(), NOW)).toBeUndefined())
})

it('a question is put so that a yes makes the thing happen', () => {
  for (const spoken of ['One lamp is missing. Hold it?', 'The banner is old. Leave it?', 'The test is slow. Should we skip it?', 'Còn thiếu một cái. Khoan gửi nhé?']) expect(stiff(spoken), spoken).toMatch(/yes to it/)
  for (const spoken of ['One lamp is missing. Ship it tonight?', 'Hold it, or ship it tonight?', 'The label is old. Keep it in?', 'Two leave requests came in. Approve them?']) expect(stiff(spoken) ?? '', spoken).not.toMatch(/yes to it/)
})

// "Hey, got a minute? It's about the hang." (chiefFirst.e2e.ts, 2026-12-29)
it.each([
  ['Hang the lamp up?', 'Lamp'], ['Print the poster?', 'Poster'], ['Order the part for lamp 1?', 'Part'], ['Order more paper for the printer?', 'Paper'], ['Wash all of the windows?', 'Windows'], ['Paint my fence?', 'Fence'], ['Restart Mac 5 tonight?', 'Restart Mac 5'], ['Euro prices or dollars?', 'Euro prices'], ['Blue or yellow for the door?', 'Door'], ['Sửa cái đèn?', 'Đèn'],
  ['Should I hang the lamp up tonight?', 'Lamp'], ['Do you want me to rename the shop page?', 'Shop page'], ['Ready to send the newsletter to 400 people. Go?', 'Newsletter'], ['May I read the folder outside the project?', 'Folder'], ['Commit and push these changes?', 'Changes'], ['Deploy to the test server?', 'Test server'],
  ['Which login page do you want?', 'Login page'], ['Which folder should I put the photos in?', 'Folder'], ['Fix the flaky test first, or ship?', 'Flaky test'], ['Is the beta live?', 'Beta'], ['Release version 2 to everyone?', 'Version 2'], ['Use Postgres or SQLite?', 'Postgres'], ['Allow network access?', 'Network access'], ['Delete the last of the photos?', 'Photos'],
  ['Gửi thư mời hôm nay không?', 'Thư mời'], ['Có đăng bài viết lên trang chủ không?', 'Bài viết'], ['Đổi màu nút sang xanh nhé?', 'Màu nút'], ['In tấm poster luôn không?', 'Tấm poster'],
])('what nobody named is called by the thing, and not by what is done with it: "%s"', (question, topic) => { expect(topicFrom({ question, spoken: question })).toBe(topic) })
it('one word is a name where the question has it, and it is no other one\'s', () => {
  const lamp = { question: 'Hang the lamp up?', spoken: 'The lamp is here. Hang it up?' }
  expect(ownTopic(['Lamp'], lamp, [], 'Site')).toBe('Lamp')
  expect(ownTopic(['the lamp.'], lamp, [], 'Site')).toBe('Lamp')
  expect(ownTopic(['Decision'], lamp, [], 'Site')).toBe('Lamp')
  expect(ownTopic(['Hang'], lamp, [], 'Site')).toBe('Lamp')
  expect(ownTopic(['Lamp'], lamp, ['Lamp'], 'Site')).toBe('Lamp, Site')
  expect(ownTopic(['Lamp', 'Hall lamp'], lamp, [], 'Site')).toBe('Hall lamp')
  // Two words that only say what is done with it are none either, and what is done with it is no part of its name.
  for (const said of ['Hang up', 'Hang it', 'Hang now', 'Go ahead', 'Should hang']) expect(ownTopic([said], lamp, [], 'Site'), said).toBe('Lamp')
  expect(ownTopic(['Hang lamp'], lamp, [], 'Site')).toBe('Lamp')
  expect(ownTopic(['Release notes'], { question: 'Publish the notes?', spoken: 'The notes are done. Publish them?' }, [], 'Site')).toBe('Release notes')
  expect(ownTopic(['Test results'], { question: 'Send the results?', spoken: 'The tests ran. Send the results?' }, [], 'Site')).toBe('Test results')
})

// "As soon as I start, they go out. Shall I start?": nobody heard that these were letters, nor to whom (2026-12-31).
describe('a tapped one with no topic', () => {
  it.each([
    ['The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?', 'Yes', 'The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?'],
    ['Step two is done. The old list is still there. This deletes it. Go on?', 'Yes', 'The old list is still there. This deletes it. Go on?'],
    ['Ảnh cũ còn đó. Chúng chiếm nhiều chỗ. Xóa nhé?', 'Có', 'Ảnh cũ còn đó. Chúng chiếm nhiều chỗ. Xóa nhé?'],
    ['The guide is long. I cut two parts. They were old. I think that it reads well. Go on?', 'Yes', 'I cut two parts. They were old. I think that it reads well. Go on?'], ['The guide is done. We know that Mia waits. Go on?', 'Yes', 'We know that Mia waits. Go on?'],
    ['The import works. I would remove the spare list after it. Okay?', 'Yes', 'I would remove the spare list after it. Okay?'], ['The sync is done. After it, they all get a letter. Okay?', 'Yes', 'The sync is done. After it, they all get a letter. Okay?'],
    ['Step two is done. Harbor wants a smaller picture for the list. Try it?', 'Yes', 'Harbor wants a smaller picture for the list. Try it?'],
  ])('says what "they" are, and no more than that: "%s"', (spoken, does, said) => { expect(tappedSaid(spoken, '', does)).toBe(said) })
  it('with a topic it is the topic that tells', () => { expect(tappedSaid('The cards are ready. As soon as I start, they go out. Shall I start?', 'Cards to guests')).toBe('Cards to guests: Shall I start?') })
})

describe('a question that names one of two ways', () => {
  const PIES = ['Yes, plum pies', 'No, pear pies']
  it.each<[string, string[], boolean]>([
    ['Harvest pies: plum costs less, pear keeps longer. Go plum?', PIES, true],
    ['Harvest pies: plum, which costs less, or pear, which keeps longer?', PIES, false],
    ['Harvest pies: plum costs less, pear keeps longer. Which ones?', PIES, false],
    ['Harvest pies are next. Bake plum pies?', ['Yes, plum pies', 'No, not yet'], false],
    ['Harvest pies are next. Bake plum pies?', ['Yes', 'No'], false],
    ['The fair is on Friday. Open at nine?', ['Open at nine', 'After lunch'], false],
    ['Bánh cho hội làng. Làm mận nhé?', ['Bánh mận', 'Bánh lê'], true],
  ])('"%s" %j', (spoken, options, isOne) => { expect(stiff(spoken, { options })?.startsWith('it names one of two ways') ?? false).toBe(isOne) })
  it('has room for what sets each apart, and one that names one way has not', () => {
    expect(stiff('Harvest pies: plum, which costs less, or pear, which keeps longer?', { options: PIES })).toBeUndefined()
    expect(stiff('Shall I go and bake all of the plum pies tonight?')).toContain('8 at most')
  })
})

describe('what Chief would do, behind the question', () => {
  const PIES = { spoken: 'Harvest pies: plum costs less, pear keeps longer. Plum pies, or pear pies?', options: ['Plum pies, which cost less', 'Pear pies, which keep longer'], pick: 1, why: 'Pear keeps longer for the harvest.' }
  const said = (more: Partial<typeof PIES>): string | undefined => { const d = { ...PIES, ...more }; return adviceSaid(unheard(d), d.pick) }
  it('says no reason that they have just heard', () => { expect(said({})).toBe("I'd say pear pies.") })
  it('says one that is new', () => { expect(said({ why: 'The school asked for pear.' })).toBe("I'd say pear pies: the school asked for pear.") })
  it('says what they have not heard, in the option or behind it', () => {
    expect(said({ spoken: 'The door needs paint. Blue, or white?', options: ['Blue', 'White, which costs forty euros more'], why: 'It costs forty euros more.' })).toBe("I'd say white: it costs forty euros more.")
    expect(said({ spoken: 'The old photos fill the disk. Delete them, or move them?', options: ['Move them', 'Delete them, since there is a copy'], why: 'There is a copy.' })).toBe("I'd delete them: there is a copy.")
  })
  it.each([
    ['The backup is ready. Delete the old photos?', ['Delete them', 'Keep them'], 'The backup is not ready.', "I'd keep them: the backup is not ready."],
    ['The door needs paint. White looks cleaner. White, or blue?', ['White', 'Blue'], 'White needs more paint.', "I'd say blue: white needs more paint."],
    ['The door needs paint. Blue, or white?', ['Blue', 'White'], 'You need it now.', "I'd say white: you need it now."],
    ['The door needs paint. Blue, or white?', ['Blue', 'White, which costs 40 euros more'], 'It costs 40 euros more.', "I'd say white: it costs 40 euros more."],
  ])('"%s" %j: "%s" is new', (spoken, options, why, all) => { expect(said({ spoken, options, why })).toBe(all) })
  it('keeps what is part of the choice', () => {
    expect(said({ options: ['Open it, do the sign tomorrow', 'Keep it closed'], pick: 0, spoken: 'The shop is ready. Open it?', why: '' })).toBe("I'd open it, do the sign tomorrow.")
    expect(said({ options: ['Open it, but only for the team', 'Keep it closed'], pick: 0, spoken: 'The page is ready. Open it?', why: '' })).toBe("I'd open it, but only for the team.")
    expect(said({ options: ['Keep everything since June', 'Clear it all'], pick: 0, spoken: 'The box is full. Clear it all?', why: '' })).toBe("I'd keep everything since June.")
    expect(said({ options: ['The box which is red', 'The box which is blue'], spoken: 'Red box, or blue box?', why: '' })).toBe("I'd say the box which is blue.")
  })
  it('in Vietnamese too', () => { expect(said({ spoken: 'Bánh cho hội làng: mận rẻ hơn, lê để được lâu. Bánh mận, hay bánh lê?', options: ['Bánh mận, vì rẻ hơn', 'Bánh lê, vì để được lâu'], why: 'Lê để được lâu.' })).toBe('Chief chọn bánh lê.') })
})

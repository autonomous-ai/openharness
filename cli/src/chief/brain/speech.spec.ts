import { describe, expect, it } from 'vitest'
import { BLOCKED } from '../blocked.js'
import { answerSaid, hasWord, bareOption, askedOf, crowdSaid, offerSaid, tellSaid, aloud, type Behind, behindSaid, canceledSaid, countSaid, isAnswerAlone, leaveSaid, MOST_LETTERS, nothingSaid, outcomeSaid, questionsIn, sayable, takesYes, viewSaid, whySaid, withoutAnswer, saysWaits, waitsSaid, waitsYet, passesOn, few, FEW, wentSaid, saidBackTo, hasAnswerSaid, unlabelled } from './speech.js'

it('a yes answers a question that asks one thing, and none that asks what, which or how', () => {
  for (const question of ['For the US only?', 'Drop the label?', 'Shall I ask Site?', 'Hardware team adds it, yes?', 'Do you know what it costs?', 'Hỏi Docs nhé?', 'Bỏ nhãn đúng không?', 'Cần gì nữa không?', 'Mở cho mọi người, trừ châu Âu, chứ?']) expect(takesYes(question), question).toBe(true)
  for (const question of ['What would you like instead?', 'Which one, Site or Docs?', 'So which one?', 'If not that, what then?', 'How loud?', 'Keep it, or drop it?', 'Vậy muốn thế nào?', 'Cái nào?', 'Giữ hay bỏ?', 'What would you like to hear?']) expect(takesYes(question), question).toBe(false)
})

// "Told Shop: A: one family ticket covering five guests." (real Pro, 2027-01-01): nobody says the letter an option stood under.
describe('the label of an option is not said', () => {
  it.each([
    ['A: one family ticket covering five guests', 'one family ticket covering five guests'], ['B) a wristband per guest', 'a wristband per guest'], ['(A) paper cones', 'paper cones'], ['a. paper cones', 'paper cones'],
    ['Option B: paper cones', 'paper cones'], ['2. Paper cones', 'paper cones'], ['A: Yes, paper cones', 'yes, paper cones'],
  ])('"%s"', (went, said) => {
    expect(wentSaid(went, ['Shop'], 'en')).toBe(`Told Shop: ${said}.`)
    expect(bareOption(went).toLowerCase()).toBe(said.replace('yes, ', ''))
  })
  it.each(['Gate A: open at noon', 'A family ticket', 'A4: both sides', 'B', 'A:', '2.5 metres', 'C: drive', 'C: is full, use D', '10:30 works', 'Plan B'])('"%s" keeps what belongs to it', (went) => {
    expect(wentSaid(went, ['Shop'], 'en')!.toLowerCase()).toBe(`told shop: ${went.toLowerCase().replace(/[.:]$/, '')}.`)
    expect(bareOption(went)).toBe(went)
  })
  it.each(['E. coli first', 'C. elegans', 'C. diff test first', 'D: drive is full', '1. check the poster 2. check the shop'])('"%s" begins with no label', (went) => { expect(unlabelled(went)).toBe(went) })
  it('a first name cut to its letter is no label', () => { expect(bareOption('A. Keller gets the ticket')).toBe('A. Keller gets the ticket') })
  it('in Vietnamese as well', () => { expect(wentSaid('Phương án B: dùng màu navy.', ['Shop'], 'vi')).toBe('Đã nhắn Shop: dùng màu navy.') })
})

describe('what an agent took is said by code alone', () => {
  // "Never mind." after an order for "Site map" took the one for Site back as well.
  it.each(['en', 'vi'] as const)('a name in a longer name is not that one (%s)', (tongue) => {
    for (const [who, other] of [['Site map', 'Site'], ['Website', 'site'], ['My Docs', 'Docs'], ['Docs 2', 'Docs']] as const) {
      for (const said of [waitsSaid([who], tongue), waitsSaid([who, 'Mail'], tongue), waitsSaid(['Mail', who], tongue), waitsSaid([who], tongue, true), waitsSaid([who], tongue, false, 'Sent to Mail!')]) {
        expect([said, saysWaits(said, who), saysWaits(said, other), waitsYet(said, [other], tongue)]).toEqual([said, true, false, ''])
      }
    }
  })
  it('says whom, and all of what, of a sending, and of a question that it was asked', () => {
    expect(wentSaid('Use navy.', ['Shop'], 'en')).toBe('Told Shop: use navy.')
    expect(wentSaid('Dùng màu navy.', ['Shop'], 'vi')).toBe('Đã nhắn Shop: dùng màu navy.')
    expect(wentSaid('Paint the long fence blue before the fair and dry it.', ['Shop'], 'en')).toBe('Told Shop: paint the long fence blue before the fair and dry it.')
    expect(wentSaid('How many people signed up?', ['Docs'], 'en')).toBe('Asked Docs: how many people signed up.')
    expect(wentSaid('Use navy.', ['Shop'], 'en', true)).toBe('[reassuring] Shop is busy, and gets it when it finishes: use navy.')
    expect(wentSaid('Dùng màu navy.', ['Shop'], 'vi', true)).toBe('[reassuring] Shop đang bận, làm xong sẽ nhận được: dùng màu navy.')
    // What is no word to be said aloud is not said.
    expect(wentSaid('Dùng màu navy.', ['Shop'], 'en')).toBeUndefined()
  })
  it.each([
    ['Draft a two word sign for our Sunday picnic.', 'draft a two word sign for our Sunday picnic'],
    ['Draft a cake tasting invitation for nine in the evening.', 'draft a cake tasting invitation for nine in the evening'],
    ['Give me a one word title for the spring regatta.', 'give me a one word title for the spring regatta'],
    // Longer than fifteen words: what is beside the matter goes, and never the thing, the time or the place.
    ['Please just paint the long fence by the harbor blue before nine on Sunday, because the old paint is coming off everywhere, thanks.', 'paint the long fence by the harbor blue before nine on Sunday'],
    ['Paint the long fence by the harbor blue before nine on Sunday, since the boats come in at ten and need the room.', 'paint the long fence by the harbor blue before nine on Sunday, since the boats come in at ten and need the room'],
    ['Paint the long fence by the harbor blue, then the short one green, and put the sign up at noon on Sunday.', 'paint the long fence by the harbor blue, then the short one green, and put the sign up at noon on Sunday'],
  ])('and no word of the matter is cut from it: "%s"', (went, said) => { expect(wentSaid(went, ['Shop'], 'en')).toBe(`Told Shop: ${said}.`) })
  it('of a very long one whole parts are said, and that all of it went', () => {
    const said = wentSaid(`${Array.from({ length: 9 }, (_, i) => `Paint fence number ${i + 1} blue`).join('. ')}.`, ['Shop'], 'en')!
    expect(said).toMatch(/^Told Shop all of it, and it begins: paint fence number 1 blue, .* blue\.$/)
    expect(said).not.toMatch(/and more/)
    expect(said.split(' ').length).toBeLessThan(42)
  })
  it('asks back what an answer is for and whom it goes to, and says of a question that it has its answer', () => {
    expect(saidBackTo('Navy', { topic: 'The night train cover', who: 'Shop' }, 'en')).toBe('Navy for the night train cover, to Shop?')
    expect(saidBackTo('Màu navy', { topic: 'bìa', who: 'Shop' }, 'vi')).toBe('Màu navy cho bìa, gửi Shop nhé?')
    expect(hasAnswerSaid('Bakery', 'Oat cookies', 'en')).toBe('[calm] Bakery has your answer: oat cookies.')
  })
  it('says sent of what an agent took, and of nothing else', () => {
    const site = { who: 'Site', ok: true }, docs = { who: 'Docs', ok: true }
    expect(outcomeSaid([site], 'en')).toBe('Sent to Site!')
    expect(outcomeSaid([site, docs], 'en')).toBe('Sent to Site and Docs!')
    expect(outcomeSaid([site], 'vi')).toBe('Gửi cho Site rồi nhé!')
    expect(outcomeSaid([site, docs], 'vi')).toBe('Gửi cho Site và Docs rồi nhé!')
    expect(outcomeSaid([], 'en')).toBe('')
    for (const tongue of ['en', 'vi'] as const) {
      expect(outcomeSaid([{ ...site, held: true }], tongue)).not.toMatch(/sent|đã gửi/i)
      expect(outcomeSaid([{ who: 'Site', ok: false, reason: 'It has stopped' }], tongue)).not.toMatch(/\bsent|đã gửi/i)
    }
    expect(outcomeSaid([{ ...site, held: true }], 'en')).toBe('[reassuring] Site is busy, and gets it when it finishes.')
    const waits = [{ ...site, held: true, asks: true as const }], both = [...waits, { ...waits[0]!, who: 'Docs' }]
    expect([outcomeSaid(waits, 'en', 0, true), outcomeSaid(waits, 'en'), outcomeSaid(both, 'en', 0, true)]).toEqual(["I'll pass your message to Site once this question closes.", "Site has a question open. I'll pass your message along when it closes.", "Site and Docs each have a question open. I'll pass your message along as each closes."])
    expect([outcomeSaid(waits, 'vi', 0, true), outcomeSaid(waits, 'vi'), outcomeSaid(both, 'vi')]).toEqual(['Sẽ chuyển lời cho Site khi câu hỏi này đóng lại.', 'Site đang có câu hỏi mở. Khi câu hỏi đóng lại sẽ chuyển lời.', 'Site và Docs đều đang có câu hỏi mở. Câu nào đóng lại thì chuyển lời cho bên đó.'])
    // What is said ahead of it says that there is a message, and maybe that one's.
    const lost = { who: 'Docs', ok: false, unknown: true as const }, off = (tongue: 'en' | 'vi'): string => canceledSaid(['Docs'], [], tongue)
    expect([outcomeSaid(waits, 'en', 0, false, off('en')), outcomeSaid([lost, ...waits], 'en')]).toEqual(["I'll pass your message to Site when its question closes.", "[concerned] I can't tell whether Docs got your message. I'll pass it to Site when its question closes."])
    expect([outcomeSaid(waits, 'vi', 0, false, off('vi')), outcomeSaid([lost, ...waits], 'vi')]).toEqual(['Sẽ chuyển lời cho Site khi câu hỏi bên đó đóng lại.', '[concerned] Không rõ Docs đã nhận lời nhắn chưa. Sẽ chuyển cho Site khi câu hỏi bên đó đóng lại.'])
    for (const tongue of ['en', 'vi'] as const) for (const [all, before] of [[waits, ''], [waits, off(tongue)], [both, ''], [[lost, ...waits], '']] as const) {
      const said = `${before} ${outcomeSaid([...all], tongue, 0, false, before)} What else?`.trim()
      expect([said, saysWaits(said, 'Site'), waitsYet(said, ['Site', 'Docs'], tongue), /open|mở|closes|đóng/.test(waitsYet(said, [], tongue))]).toEqual([said, true, said, false])
    }
    expect(outcomeSaid([{ who: 'Site', ok: false, reason: 'It has stopped' }], 'en')).toBe('[sorry] That did not reach Site. It has stopped.')
    // What stands in the way is said, and nothing to do at its screen.
    const held = (reason: keyof typeof BLOCKED, tongue: 'en' | 'vi'): string => outcomeSaid([{ who: 'Site', ok: false, reason: BLOCKED[reason].reason }], tongue).replace('[sorry] ', '')
    expect((['permission', 'screen', 'question', 'draft'] as const).map((why) => held(why, 'en'))).toEqual(["Site needs permission to run a command. I can't approve it by voice.", "Site can't take a message right now. Nothing sent.", "Site can't take a message right now. Nothing sent.", 'Site already has an unsent draft. I left it alone.'])
    expect((['permission', 'screen', 'question', 'draft'] as const).map((why) => held(why, 'vi'))).toEqual(['Site cần quyền chạy một lệnh. Không thể duyệt bằng giọng nói.', 'Lúc này Site chưa nhận được tin nhắn. Chưa gửi gì cả.', 'Lúc này Site chưa nhận được tin nhắn. Chưa gửi gì cả.', 'Site đang có lời nhắn viết dở. Chief vẫn để nguyên.'])
    expect(outcomeSaid([site, { who: 'Docs', ok: false }], 'en')).toBe('Sent to Site! [sorry] That did not reach Docs.')
    expect(outcomeSaid([site, { who: 'Docs', ok: false }], 'vi')).toBe('Gửi cho Site rồi nhé! [sorry] Chưa gửi được cho Docs.')
    expect(outcomeSaid([{ who: 'Site', ok: false, resting: true }], 'en')).toBe('[sorry] Site is not running, so nothing reached it.')
    expect(outcomeSaid([docs, { who: 'Site', ok: false, resting: true }], 'vi')).toBe('Gửi cho Docs rồi nhé! [sorry] Site đang tắt, nên chưa nhận được.')
  })

  it('names who got an order, which may have gone to the wrong one', () => {
    expect(outcomeSaid([{ who: 'Site', ok: true }], 'en')).toBe('Sent to Site!')
    expect(outcomeSaid(['A', 'B', 'C', 'D', 'E'].map((who) => ({ who, ok: true })), 'en')).toBe('Sent to A, B and 3 others!')
  })
})

describe('what an agent reads of "ask it for …"', () => {
  it.each([
    ['Ask for the invoice.', 'Ask the painter for the invoice.', 'Give me the invoice.'], ['Ask for a title.', 'Could you ask those two for a title?', 'Give me a title.'], ['Ask all of them for their notes.', 'Ask all of them for their notes.', 'Give me your notes.'],
    ['Ask about the new sign.', 'Ask Otter about the new sign.', 'Tell me about the new sign.'], ['Ask Otter for the bill.', 'Yes. Should I ask Otter for the bill?', 'Give me the bill.'], ['Ask how far it is.', 'Tell Lamp to use blue and ask Otter how far it is.', 'Tell me how far it is.'],
    ['Hỏi Otter về tấm biển mới.', 'Hỏi Otter về tấm biển mới đi.', 'Cho biết về tấm biển mới.'], ['Hỏi con Otter xem xong chưa.', 'Hỏi con Otter xem xong chưa.', 'Cho biết xong chưa.'],
  ])('"%s" of "%s"', (message, said, goes) => expect(askedOf(message, said, ['Otter'])).toBe(goes))
  it.each([
    ['Ask for the invoice.', 'Ask Otter to ask for the invoice.'], ['Ask them for the price.', 'Ask Otter to ask them for the price.'], ['Ask them for the price.', 'Tell Otter to paint it and ask them for the price.'], ['Ask for the invoice.', 'Tell Otter to be quick and ask for the invoice.'],
    ['Ask Mia for the price.', 'Ask Mia for the price.'], ['Run the tests.', 'Ask Otter to run the tests.'], ['Give a short summary.', 'Ask Otter for a short summary.'], ['Hỏi nó giá mới.', 'Bảo Otter nhớ hỏi nó giá mới.'], ['Hỏi khách giá mới.', 'Bảo Otter hỏi khách giá mới.'], ['Is the door dry?', 'Ask Otter whether the door is dry.'],
  ])('and "%s" of "%s" stays', (message, said) => expect(askedOf(message, said, ['Otter'])).toBeUndefined())
})
it('what an agent is asked for is read back as that, and not that it is to ask', () => {
  expect(tellSaid('Otter', 'Ask Otter for a one word title.', 'en')).toBe('[curious] Shall I tell Otter: give me a one word title?')
  expect(tellSaid('Otter', 'Hỏi Otter xin bản nháp.', 'vi')).toBe('[curious] Nói Otter: cho tôi bản nháp nhé?')
  // "sáu giờ thì dừng nhé nhé?" (2027-01-01)
  expect([crowdSaid(2, 'Sáu giờ thì dừng nhé.', 'vi'), tellSaid('Cau', 'Sáu giờ thì dừng nha.', 'vi')]).toEqual(['Cả hai, sáu giờ thì dừng nhé?', '[curious] Nói Cau: sáu giờ thì dừng nhé?'])
  expect(crowdSaid(3, 'Ask all of them for a short summary.', 'en')).toBe('All three, give me a short summary?')
  expect(tellSaid('Otter', 'Ask her for the price.', 'en')).toBe('[curious] Shall I tell Otter: ask her for the price?')
  expect(tellSaid('Otter', 'Tell Otter to ask Mia for the price.', 'en')).toBe('[curious] Shall I tell Otter: ask Mia for the price?')
})

describe('an answer that went is said whole, or not at all', () => {
  it.each([
    ['Navy', 'Navy, sent to Site.'], ['navy.', 'Navy, sent to Site.'], ['Yes, delete the old photos', 'Delete the old photos, sent to Site.'], ['Not yet', undefined],
    ['Navy – it matches the logo of the shop', undefined], ['Navy on the front and grey on the back of it', undefined],
    ['Print the poster on the big printer in the hall tomorrow', undefined], ['Print it on the big printer', 'Print it on the big printer, sent to Site.'], ['Print it on the big old printer', undefined],
    ['Publish all of the pages tonight but not the prices', undefined], ['Publish it without the prices', 'Publish it without the prices, sent to Site.'],
    ['Yes', undefined], ['No.', undefined], ['Which one is cheaper?', undefined], ['', undefined],
    // Said by Chief these would be of itself, or point at nothing.
    ["I'll add the key tonight", undefined], ['We take the blue one', undefined], ['My own draft', undefined], ["Let's use topics", undefined], ['Here it is', undefined], ['Wait', undefined], ['Hold on', undefined], ['That one', undefined], ['Dùng màu xanh', undefined],
    ['Open it', 'Open it, sent to Site.'], ['Only for the US', undefined], ['Navy, but not the back', undefined], ['All pages except the prices', undefined], ['Use my photo', undefined], ['Send it now', undefined], ['Not now', undefined], ['Tomorrow', undefined], ['Tonight', undefined], ['In five minutes', undefined], ['Tối nay', undefined], ['Open it tomorrow', 'Open it tomorrow, sent to Site.'], ['Not blue', 'Not blue, sent to Site.'], ['But not on a Friday', undefined], ['"For the US only?" yes', undefined],
  ])('"%s": %s', (went, said) => { expect(answerSaid(went, ['Site'], 'en')).toBe(said) })
  // "Đổi thời gian chờ xuống năm, gửi cho Thuyền rồi." was said of five seconds, "Cắt phần giới thiệu còn một" of a half (2026-12-31).
  it.each([
    ['Cắt phần giới thiệu còn một nửa.', 'Cắt phần giới thiệu còn một nửa, gửi cho Site rồi.'], ['Đổi thời gian chờ xuống năm giây.', 'Đổi thời gian chờ xuống năm giây, gửi cho Site rồi.'], ['Dùng giọng thân mật cho phần hướng dẫn.', 'Dùng giọng thân mật cho phần hướng dẫn, gửi cho Site rồi.'],
    ['Rút còn tám ảnh, đừng sáu.', 'Rút còn tám ảnh, đừng sáu, gửi cho Site rồi.'], ['Chạy phần thanh toán thôi, không cần chạy hết.', 'Chạy phần thanh toán thôi, không cần chạy hết, gửi cho Site rồi.'], ['Bật tiếng báo khi tải xong.', 'Bật tiếng báo khi tải xong, gửi cho Site rồi.'],
    ['ẩn đi nhưng giữ lại cột ngày', undefined], ['Gộp đi, mà giữ lại cái bản đồ.', undefined], ['Có, trừ dòng tổng cộng.', undefined], ['Bật, chỉ ban ngày.', undefined],
    ['Dùng dữ liệu giả để thử trang thanh toán của khách cũ', 'Dùng dữ liệu giả để thử trang thanh toán của khách cũ, gửi cho Site rồi.'], ['Dùng dữ liệu giả để thử trang thanh toán của khách hàng cũ', undefined],
  ])('in Vietnamese, "%s": %s', (went, said) => { expect(answerSaid(went, ['Site'], 'vi')).toBe(said) })
  it('to each of them, in Vietnamese too', () => {
    expect(answerSaid('Navy', ['Site', 'Docs', 'Site'], 'en')).toBe('Navy, sent to Site and Docs.')
    expect(answerSaid('Màu xanh', ['Site'], 'vi')).toBe('Màu xanh, gửi cho Site rồi.')
    for (const went of ['Để anh làm', 'Tôi tự viết', 'Approve as proposed']) expect(answerSaid(went, ['Site'], 'vi'), went).toBeUndefined()
  })
})

describe('"nothing needs you"', () => {
  const all: Behind = { agents: 0, starting: false }
  const at = new Date(2026, 11, 29, 10, 5).toISOString()
  const some: Behind[] = [{ agents: 30, starting: false }, { agents: 0, starting: true }, { agents: 12, starting: true }, { agents: 4, starting: false, since: at }, { agents: 0, starting: false, since: at }]
  it('is said only when every agent was looked at', () => {
    expect([nothingSaid(all, 'en'), countSaid([], all, 'en'), nothingSaid(all, 'vi'), countSaid([], all, 'vi'), behindSaid(all, 'en')]).toEqual(['[cheerful] Nothing needs you right now.', 'Nothing needs you.', '[cheerful] Hiện không có gì cần quyết.', 'Không có gì cần quyết.', ''])
    for (const left of some) for (const tongue of ['en', 'vi'] as const) for (const said of [nothingSaid(left, tongue), countSaid([], left, tongue)]) expect(said).not.toMatch(/nothing needs|không có gì cần/i)
    expect(nothingSaid(some[0], 'en')).toBe('Nothing so far. I am still reading 30 of your agents.')
    expect(nothingSaid(some[1], 'en')).toBe('Nothing so far. I am still reading your agents.')
    expect(nothingSaid(some[3], 'en', Date.parse(some[3].since!))).toBe('Nothing so far. I could not look at your agents since 10:05.')
    expect(nothingSaid(some[0], 'vi')).toBe('Chưa có gì. Còn 30 agent chưa đọc xong.')
  })
  it('is no more said of the rest when some wait', () => {
    expect(countSaid(['the beta', 'the old video'], some[0], 'en')).toBe('Two wait so far: the beta and the old video. I am still reading 30 of your agents.')
    expect(countSaid(['the beta'], all, 'en')).toBe('One thing waits for you: the beta.')
    expect(countSaid(Array(18).fill('the pump price'), all, 'en')).toBe('Eighteen wait for you, the pump price first.')
    expect(countSaid(['Beta', 'Video cũ'], all, 'vi')).toBe('Có hai việc cần quyết: Beta và Video cũ.')
    expect(countSaid(Array(18).fill('Giá ghế'), all, 'vi')).toBe('Có mười tám việc cần quyết, gấp nhất là Giá ghế.')
  })
})

it('that words were for somebody else is told by saying nothing, and never said', () => {
  for (const words of ["[calm] That's for someone else in the room.", 'That was not meant for me.', 'This is for somebody else.', 'It sounds like that was said to someone else here.', 'Câu đó không phải nói với mình.', 'Cái đó nói với người khác.']) expect(aloud(`<say>${words}</say>`).said, words).toBe('')
  for (const words of ['That is for Peter to decide.', 'It is open to others now.', 'That is for someone else to decide.', 'It sounds like someone broke the build.', 'Is that for someone else?']) expect(aloud(`<say>${words}</say>`).said, words).toBe(words)
})

describe('what is said aloud', () => {
  it('has no marks, links or ids in it', () => {
    expect(sayable('**Site** is live at https://example.com/x (d12).\n- `npm test` passes\n1. [Docs](http://a.b) next')).toBe('Site is live at. npm test passes Docs next')
    expect(sayable('d12: the beta is ready')).toBe('the beta is ready')
  })
  it('calls a thing what a person does, not its number', () => {
    expect(sayable('Restart pump-7b2d tonight?')).toBe('Restart one pump tonight?')
    expect(sayable('The board SN-2024-0012-77 is dead.')).toBe('The board is dead.')
    expect(sayable('Its address is e2:e0:00:00:00:0c.')).toBe('Its address is.')
    expect(sayable('It is in commit 3f9ab21c now.')).toBe('It is in commit now.')
    for (const text of ['Use claude-opus-5-6 for it.', 'Grid 2 is done.', 'It is UTF-8.', 'Version 1.2 is out in 2026.', 'All 31 checks pass on the T480.', 'The sign-in page is up.', '12,000 people use it.']) expect(sayable(text)).toBe(text)
  })
  it('is whole sentences, no longer than a clip', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    expect(sayable(long).length).toBeLessThanOrEqual(MOST_LETTERS)
    expect(sayable(long)).toMatch(/is here\.$/)
    expect(sayable('word '.repeat(200)).length).toBeLessThanOrEqual(MOST_LETTERS)
    expect(sayable('Version 1.2 is out. Site has it.', 20)).toBe('Version 1.2 is out.')
    // What they are asked is never what is cut.
    expect(sayable(`${long} Open it tonight?`)).toMatch(/^Sentence number 0 is here\. .* Open it tonight\?$/)
    expect(sayable(`${long} Open it tonight?`).length).toBeLessThanOrEqual(MOST_LETTERS)
  })
  it('is only a question when that is all that may be said', () => {
    expect(questionsIn('Opening it now. For everyone, or only the US?')).toBe('For everyone, or only the US?')
    expect(questionsIn('Opening it now.')).toBe('')
  })
})

// Two Pros in one office: one Chief hears the other's loudspeaker as its own person. "Not yet. It waits for the price from you." was sent as their no.
describe('what another Chief in the room would take for an answer is not said in front of anything', () => {
  it.each([
    ['No, that one still waits.', 'That one still waits.'], ['Yes, it is live.', 'It is live.'], ['Not yet. It waits for the price from you.', 'It waits for the price from you.'], ['Not yet: Site is busy, and gets it when it finishes.', 'Site is busy, and gets it when it finishes.'],
    ['Okay, Site knows.', 'Site knows.'], ['Sure. I can wait.', 'I can wait.'], ['All right, at three.', 'At three.'], ['Okay. Sent! Button edge. Order the longer one?', 'Sent! Button edge. Order the longer one?'], ['Site is done. Yes, all of it.', 'Site is done. All of it.'],
    ['Okay, yes, it is live.', 'It is live.'], ['Exactly! The blue one.', 'The blue one.'], ['Later, then. Two more wait.', 'Two more wait.'], ['Go ahead, I am listening.', 'I am listening.'],
    ['Ừ, ba giờ nhé.', 'Ba giờ nhé.'], ['Chưa: Site đang bận.', 'Site đang bận.'], ['Rồi, chưa gửi đâu.', 'Chưa gửi đâu.'], ['Dạ, xong rồi ạ, Site chạy tốt.', 'Site chạy tốt.'], ['Được rồi. Còn hai việc.', 'Còn hai việc.'], ['Không cần đâu, nó tự chạy.', 'Nó tự chạy.'], ['Đúng rồi, cái xanh.', 'Cái xanh.'],
    ['[calm] No, that one still waits.', '[calm] That one still waits.'], ['[cheerful] Okay, at three. [curious] Yes, open it now?', '[cheerful] At three. [curious] Open it now?'],
  ])('%s', (said, is) => { expect(withoutAnswer(said)).toBe(is); expect(withoutAnswer(is)).toBe(is) })
  it('and it knows what is nothing else', () => {
    for (const said of ['Okay.', 'Not yet.', 'Later, then.', 'Yes. No.', 'Ừ.', 'Được rồi.', 'Go ahead!']) expect(isAnswerAlone(said), said).toBe(true)
    for (const said of ['Sent!', 'It is live.', 'No, it waits.', 'Okay, at three.', '', '…', 'Not yet live.']) expect(isAnswerAlone(said), said).toBe(false)
  })
  // What is nothing else is another sentence altogether, and no part of one is taken for it.
  it.each(['Okay.', 'Yes.', 'Not yet.', 'Later, then.', 'Được, vậy nhé.', 'Ừ.', 'Yes?', 'No problem.', 'Sure thing, Site has it.', 'Nobody needs you.', 'Notes are in.', 'Okay then', 'Not yet live, and Site knows.', 'Later today Site goes on.', 'No. 5 is ready.', 'Có hai việc.', 'Không có gì cần tới.', 'Rồi nhé.', 'Đúng giờ thì nó chạy.', 'It said yes, and then no.', 'Shall I tell Site: yes, open it?', ''])('"%s" stays as it is', (said) => { expect(withoutAnswer(said)).toBe(said) })
})

it('its own view with no reason is said without one, and asked why it says what it goes by', () => {
  const d = { options: ['Yes, open it tonight', 'No, wait'], pick: 0, why: '', facts: ['Thirty-one checks passed.'], spoken: 'The beta is ready. Open it tonight?', because: 'Only you may open it.' }
  expect(viewSaid(d, 'en')).toBe("[calm] I'd open it tonight.")
  expect(viewSaid({ ...d, options: ['Có, mở tối nay', 'Không, chờ đã'] }, 'vi')).toBe('[calm] Nên mở tối nay.')
  expect(['en', 'vi'].map((tongue) => viewSaid({ ...d, pick: -1, why: '' }, tongue as 'en'))).toEqual(["[calm] I can't tell which is better.", '[calm] Chưa rõ cách nào hơn.'])
  // "I'd go with at seven." is no English.
  expect(['At seven', 'On the shady side', 'In the sunny bed', 'Paper bags', 'Onions'].map((one) => viewSaid({ ...d, options: [one, 'x'] }, 'en'))).toEqual(["[calm] I'd say at seven.", "[calm] I'd say on the shady side.", "[calm] I'd say in the sunny bed.", "[calm] I'd go with paper bags.", "[calm] I'd go with onions."])
  expect(whySaid(d, true, 'en')).toBe('[calm] It goes by what you chose before, with ones like it.')
  expect(whySaid({ ...d, spoken: 'Mở tối nay nhé?' }, true, 'vi')).toBe('[calm] Dựa theo những lần trước, với việc giống vậy.')
  // Why it is theirs to decide is another question, and the one before them stays the last word.
  expect(whySaid(d, false, 'en')).toBe('[calm] Only you may open it. Open it tonight?')
})

it('a reason of its own is said once, with nothing beside it, and never a second time', () => {
  const d = { options: ['Yes, open it tonight', 'No, wait'], pick: 0, why: 'Nobody has found a fault', facts: ['Build 11bc1b1d3e is green.'], spoken: 'The beta is ready. Open it tonight?', because: undefined }
  expect(whySaid(d, true, 'en', "I'd open it tonight.")).toBe('[calm] Nobody has found a fault.')
  expect(whySaid(d, true, 'en', viewSaid(d, 'en'))).toBeUndefined()
  // Nothing was written of why it is theirs: the model says it, and no fact in its place.
  expect(whySaid(d, false, 'en')).toBeUndefined()
})

// An agent whose computer is no longer known is no reason to say "your another computer".
it('says leave to run a command on a computer it no longer knows as on another one', () => {
  expect(leaveSaid([{ who: ['Shop'], machine: 'MacBook' }], 'vi')).toBe('Shop cần quyền chạy một lệnh trên MacBook. Không thể duyệt bằng giọng nói.')
  expect(leaveSaid([{ who: ['Shop', 'Docs'], machine: 'MacBook' }], 'vi')).toBe('Shop và Docs đều cần quyền chạy lệnh trên MacBook. Không thể duyệt bằng giọng nói.')
  expect(leaveSaid([{ who: ['Shop'] }], 'en')).toBe("Shop needs permission to run a command. I can't approve it by voice.")
  expect(leaveSaid([{ who: ['Shop', 'Docs'] }], 'en')).toBe("Shop and Docs each need permission to run a command. I can't approve those by voice.")
})

it('says of one in another app where to answer it, beside leave in Harness in one breath', () => {
  const docs = { who: ['Docs'], app: 'iTerm' }, shop = { who: ['Shop'], machine: 'MacBook' }
  expect(leaveSaid([docs], 'en')).toBe('Docs in iTerm needs you. Open it to answer.')
  expect(leaveSaid([docs], 'vi')).toBe('Docs trong iTerm đang chờ trả lời. Mở lên để trả lời nhé.')
  expect(leaveSaid([{ who: ['Docs', 'Site'], app: 'iTerm' }], 'en')).toBe('Docs and Site in iTerm need you. Open them to answer.')
  expect(leaveSaid([docs, { who: ['Site'], app: 'Cursor' }], 'en')).toBe('Docs in iTerm and Site in Cursor need you. Open them to answer.')
  expect(leaveSaid([docs, { who: ['Site'], app: 'Cursor' }], 'vi')).toBe('Docs trong iTerm và Site trong Cursor đều đang chờ trả lời. Mở lên để trả lời nhé.')
  expect(leaveSaid([{ who: ['Docs'], app: '' }], 'en')).toBe('Docs needs you. Open it to answer.')
  expect(leaveSaid([{ who: ['Docs'], app: '' }], 'vi')).toBe('Docs đang chờ trả lời. Mở lên để trả lời nhé.')
  expect(leaveSaid([docs, shop], 'en')).toBe("Shop needs permission to run a command on your MacBook. I can't approve it by voice. Docs in iTerm needs you. Open it to answer.")
  expect(leaveSaid([docs, shop], 'vi')).toBe('Shop cần quyền chạy một lệnh trên MacBook. Không thể duyệt bằng giọng nói. Docs trong iTerm đang chờ trả lời. Mở lên để trả lời nhé.')
})

it('says of those alone that they wait which do by now', () => {
  const said = `Hi. ${waitsSaid(['Docs', 'Site', 'Shop', 'Mail', 'Shelf'], 'en')} Fine.`
  expect(waitsYet(said, ['Docs', 'Site', 'Shop', 'Mail', 'Shelf'], 'en')).toBe(said)
  expect(waitsYet(said, ['Shelf', 'Shelf'], 'en')).toBe(`Hi. ${waitsSaid(['Shelf'], 'en')} Fine.`)
  expect(waitsYet(said, [], 'en')).toBe('Hi. Fine.')
  expect(waitsYet(waitsSaid(['Docs', 'Site'], 'vi'), ['Site'], 'vi')).toBe(waitsSaid(['Site'], 'vi'))
})
describe('whether a question offers to pass on what they had said', () => {
  it.each(['Shall I pass that on to Shop?', 'Want me to send this over to Shop?', 'Do you want me to tell Shop about that?', 'Shall I tell Shop that?', 'Should I let Shop know?', 'Would you like me to mention it to Shop?', 'So, shall I pass it along to Shop then?', 'Is that something for Shop?', 'Is this for Shop to know?', 'Shall I hand on that to Shop?',
    'Em chuyển chuyện đó cho Shop nhé?', 'Em báo Shop nhé?', 'Có cần em nhắn lại cho Shop không?', 'Em nói chuyện này với Shop nhé?', 'Chuyện đó dành cho Shop hả?', 'Có muốn em báo cho Shop biết chuyện đó không?'])('"%s" does', (question) => expect(passesOn(question, 'Shop')).toBe(true))
  it.each(['Shall I tell Shop to pass that on?', 'Shall I pass that on to Shop and Docs?', 'Shall I tell Shop: the page is dark?', 'Shall I ask Shop about that?', 'Did you tell Shop that?', 'Shall I send the menu to Shop?', 'Is that what Shop said?', 'Shall I pass that on to Docs?', 'Should I delete that for Shop?', 'Is Shop done with that?', 'Shall I tell Shop that you are away?',
    'Shop báo chuyện đó rồi hả?', 'Em bảo Shop xoá chuyện đó nhé?', 'Em gửi thực đơn cho Shop nhé?', 'Shop biết chuyện đó chưa?'])('"%s" does not', (question) => expect(passesOn(question, 'Shop')).toBe(false))
})
describe('a question that has its question word behind a small one is as open', () => {
  it.each(['Until when shall it stay open?', 'For how long do we keep them?', 'At what time do we open?', 'By when do you need it?', 'To whom does it go?'])('"%s" takes no yes', (question) => expect(takesYes(question)).toBe(false))
  it.each(['Shall I wait until they know when?', 'For now, shall we keep them?', 'In the menu too?', 'At noon?'])('"%s" takes one', (question) => expect(takesYes(question)).toBe(true))
})

// A whole question was cut to the reasons beside it: what was asked, and until when, were gone (2026-12-31).
describe('what is said shorter keeps the question, what there is to choose and its time', () => {
  const short = (text: string, said = ''): string => few(text, FEW, said)
  it.each([
    'For the harvest fair, clay bowls sell faster and glass bowls look finer. Which should it fire? By 7:40 tonight, or it goes with clay.',
    'Yes, the build passed. Pottery asks whether to fire clay or glass. It needs your answer by 7:40 tonight.',
    'Cho hội mùa, bát đất bán chạy hơn còn bát thủy tinh đẹp hơn. Nên nung loại nào? Trước 7 giờ 40 tối nay, không thì nó chọn bát đất.',
    'Pottery asks two things. Clay, or glass for the harvest fair? And the round label, or the square one?',
  ])('all of it: %s', (text) => { expect(short(text)).toBe(text) })
  it.each([
    ['Pottery asks: clay, or glass bowls for the harvest fair? Clay sells faster. Glass looks a good deal finer on the table. Otherwise it goes with clay at 7:40.', 'Pottery asks: clay, or glass bowls for the harvest fair? Otherwise it goes with clay at 7:40.'],
    ['Có câu hỏi của Pottery. Bát đất bán chạy hơn nhiều ở hội mùa. Bát thủy tinh thì đẹp hơn khi bày trên bàn. Nung bát đất hay bát thủy tinh? Trước 7 giờ 40 tối nay, không thì nó chọn bát đất.', 'Có câu hỏi của Pottery. Nung bát đất hay bát thủy tinh? Trước 7 giờ 40 tối nay, không thì nó chọn bát đất.'],
  ])('and the reasons go: %s', (text, said) => { expect(short(text)).toBe(said) })
  it('also behind what was said already, and where the room is less than what is needed: the question, then its time', () => {
    const said = 'For the harvest fair at the old mill, clay bowls sell faster and glass bowls look finer than any other.'
    expect(short('Clay sells faster, and it is cheaper to fire. Clay, or glass? By 7:40 tonight.', said)).toBe('Clay, or glass? By 7:40 tonight.')
    expect(sayable('Without an answer by 7:40 tonight it fires the clay ones first. Shall it fire the clay bowls, or the glass bowls, for the opening day?', 107)).toBe('Shall it fire the clay bowls, or the glass bowls, for the opening day?')
    const reasons = Array.from({ length: 6 }, (_, i) => `Reason ${i + 1} is that clay bowls sell faster.`).join(' ')
    expect(sayable(`${reasons} Clay, or glass? By 7:40 tonight, or it goes with clay. The oven is warm.`)).toMatch(/^Reason 1 .* Clay, or glass\? By 7:40 tonight, or it goes with clay\.$/)
  })
  it('and its time behind a question that was said already, in the same sentence with it, or in front of it', () => {
    expect(short('Clay sells faster at the fair. By 7:40 tonight, or it goes with clay.', 'Pottery asks: clay, or glass bowls?')).toBe('By 7:40 tonight, or it goes with clay.')
    expect(short('Bát đất bán chạy hơn ở hội mùa. Nó cần câu trả lời trước 7 giờ 40 tối nay.', 'Pottery hỏi nung bát đất hay bát thủy tinh.')).toBe('Nó cần câu trả lời trước 7 giờ 40 tối nay.')
    expect(short('Yes, the build passed. None was skipped. Pottery needs your answer on clay or glass by 7:40 tonight.')).toBe('Yes, the build passed. Pottery needs your answer on clay or glass by 7:40 tonight.')
    for (const all of ['Yes, the build passed. Pottery needs your word by 7:40 tonight. Clay, or glass?', 'Yes, the build passed. Pottery asks: clay, or glass? By 7:40 tonight, please. Shall I say clay?']) expect(short(all)).toBe(all)
  })
  it('and what answers them stays before a third question, and where less room is given', () => {
    const four = 'Yes, the build passed and is live. Docs asks: keep the old page up for the people who still have the link? Site asks: which of the two pictures goes on top of the menu page? Pottery asks: clay, or glass bowls for the harvest fair?'
    expect(short(four)).toMatch(/^Yes, the build passed and is live\. .*Pottery asks: clay, or glass bowls for the harvest fair\?$/)
    const left = 'Yes, the build passed and all the pictures load. Pottery asks whether to fire clay or glass bowls first for the harvest fair. It needs your answer by 7:40 tonight, or it goes with clay.'
    expect(few(left, { sentences: 2, letters: 140, clip: 140 }).length).toBeLessThanOrEqual(140)
  })
  // A time beside something else is no deadline of a question, and what answers them is not cut for it.
  it.each([
    ['All 31 passed. None was skipped. It took an hour. Is that enough?', 'All 31 passed. Is that enough?'], ['All 31 passed. None was skipped. It took an hour. What next?', 'All 31 passed. What next?'],
    ['Site is live since ten. It sells. The mail goes out by noon tomorrow.', 'Site is live since ten. It sells.'], ['All 31 checks passed. The release goes out by noon tomorrow. Shall I tell Docs?', 'All 31 checks passed. Shall I tell Docs?'],
    ['Thực đơn mới đã lên rồi. Site cần hai giờ nữa cho phần ảnh. Có báo Docs không?', 'Thực đơn mới đã lên rồi. Có báo Docs không?'], ['Docs đã xong phần mở đầu. Site còn chờ ảnh mới và chữ. Thấy thế nào?', 'Docs đã xong phần mở đầu. Thấy thế nào?'],
    ['Three wait for you. Docs asks whether to keep the old page for the people who still have the link. Site asks which of the two pictures goes on top of the menu page. Pumps needs your word on the new label.', 'Three wait for you. Docs asks whether to keep the old page for the people who still have the link.'],
  ])('and else is as short as before: %s', (text, said) => { expect(short(text)).toBe(said) })
})

it.each([['Tell Site not to print the menu.', 'Should I tell Site not to print the menu?'], ['Tell Site to print the menu.', 'Should I tell Site to print the menu?']])('what an agent is not to do is offered as that: "%s"', (words, said) => {
  expect(offerSaid('Site', words, 'en').replace(/^\[\w+\] /, '')).toBe(said)
})

it.each<[string, boolean]>([
  ['', false], ['Let me see what they asked', false], ['<say>', false], ['<say>[wa', false], ['<say>[calm] ', false], ['<say>S', true], ['[say] 42', true], ['[calm]', false], ['[calm] Si', true],
  ['It goes between <say> and </say>, so', false], ['<say>Site is live.</say>', true], ['<say></say>', false], ['<say></s', false],
])('the first word that they hear is in %j: %s', (wrote, is) => { expect(hasWord(wrote)).toBe(is) })

import { describe, expect, it } from 'vitest'
import { BLOCKED } from '../blocked.js'
import { aloud, type Behind, behindSaid, canceledSaid, countSaid, isAnswerAlone, leaveSaid, MOST_LETTERS, nothingSaid, outcomeSaid, questionsIn, sayable, takesYes, viewSaid, whySaid, withoutAnswer, withoutClaims, saysWaits, waitsSaid, waitsYet, passesOn } from './speech.js'

it('a yes answers a question that asks one thing, and none that asks what, which or how', () => {
  for (const question of ['For the US only?', 'Drop the label?', 'Shall I ask Site?', 'Hardware team adds it, yes?', 'Do you know what it costs?', 'Hỏi Docs nhé?', 'Bỏ nhãn đúng không?', 'Cần gì nữa không?', 'Mở cho mọi người, trừ châu Âu, chứ?']) expect(takesYes(question), question).toBe(true)
  for (const question of ['What would you like instead?', 'Which one, Site or Docs?', 'So which one?', 'If not that, what then?', 'How loud?', 'Keep it, or drop it?', 'Vậy muốn thế nào?', 'Cái nào?', 'Giữ hay bỏ?', 'What would you like to hear?']) expect(takesYes(question), question).toBe(false)
})

describe('what an agent took is said by code alone', () => {
  const always = ["I'm sending PM the go-ahead.", "I'll let the team know.", 'Got it, sending it now.', 'Will do.', 'Consider it done.', 'I am telling Docs now.', "Sure, I'll tell them.", "I'll stop it now.",
    'Đang báo cho Docs.', 'Vâng, sẽ nhắn cho Site.', 'Để em gửi cho Site.']
  const unlessSent = ['Sent.', 'Sent!', 'Done, they have it.', 'On its way.', 'Done, it is with Docs.', 'Xong, bên đó nhận rồi.', 'Sent to Site.', "I've told Site to wait.", 'I told Site.', 'Okay, I have passed that on to Docs.', "It's on its way.", 'Done.', 'Done!', 'All done.', 'Your answer has been sent.', 'That is sent.',
    'Site has been told.', 'Site now has your answer.', 'I just forwarded it.', 'Recorded.', 'Your answer went to Site.', 'Site has your answer.', 'I gave Site the go-ahead.', 'Docs knows your decision.',
    'Đã gửi.', 'Em đã gửi cho Site rồi.', 'Gửi rồi.', 'Xong.', 'Được rồi, đã báo Site.']
  const acting = ['Okay, opening it now.', 'Approved.', 'All set.', 'Ok, mở luôn tối nay.', 'Đã duyệt.', 'Đã dừng việc dọn dẹp đến mai.', 'The cleaning is stopped until tomorrow.', 'Opening it now.', 'Okay.', 'Sure thing.', 'All right.', 'Được rồi.', 'Site is on it.', 'Docs is starting it now.']
  const clean = { text: 'The site is live.', claimed: true }

  it.each([...always, ...unlessSent])('takes out "%s"', (claim) => {
    expect(withoutClaims(`${claim} The site is live.`)).toMatchObject(clean)
  })
  it.each([...always, ...unlessSent, ...acting])('takes out "%s" after an order or an answer', (claim) => {
    expect(withoutClaims(`${claim} The site is live.`, { acting: true })).toMatchObject(clean)
  })
  it('leaves what was sent before when that is what they ask, and never what is to come', () => {
    expect(withoutClaims('I told Site at ten. It has said nothing since.', { sentBefore: true })).toMatchObject({ text: 'I told Site at ten. It has said nothing since.', claimed: false })
    for (const claim of always) expect(withoutClaims(claim, { sentBefore: true }).text, claim).toBe('')
  })

  it.each([
    'I told you this morning: the beta is ready.', 'Site sent the invoice to the client yesterday.', 'The docs agent finished the page.', 'It says the tests pass.', 'They told the customer on Monday.',
    'Nobody has said yet.', 'Two things need you.', 'Site is done with the sign-in.', 'The deploy is not done yet.', 'Do you want it sent to Site?', 'Opening it tonight is a risk: euros are untested.', 'I would keep it closed.',
    'Bản beta xong rồi, đang chờ quyết định.', 'Xong rồi, bản beta đã lên.', 'Site báo là test đã qua.', 'Chưa ai nói gì.', 'Đang sửa trang giá.', 'Got it, nothing on Fridays.', 'Site has your logo on the new page.', 'I have two things for you.',
  ])('leaves "%s"', (fact) => {
    expect(withoutClaims(fact)).toMatchObject({ text: fact, claimed: false })
  })

  // "Never mind." after an order for "Site map" took the one for Site back as well.
  it.each(['en', 'vi'] as const)('a name in a longer name is not that one (%s)', (tongue) => {
    for (const [who, other] of [['Site map', 'Site'], ['Website', 'site'], ['My Docs', 'Docs'], ['Docs 2', 'Docs']] as const) {
      for (const said of [waitsSaid([who], tongue), waitsSaid([who, 'Mail'], tongue), waitsSaid(['Mail', who], tongue), waitsSaid([who], tongue, true), waitsSaid([who], tongue, false, 'Sent to Mail!')]) {
        expect([said, saysWaits(said, who), saysWaits(said, other), waitsYet(said, [other], tongue)]).toEqual([said, true, false, ''])
      }
    }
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

describe('"nothing needs you"', () => {
  const all: Behind = { agents: 0, starting: false }
  const at = new Date(2026, 11, 29, 10, 5).toISOString()
  const some: Behind[] = [{ agents: 30, starting: false }, { agents: 0, starting: true }, { agents: 12, starting: true }, { agents: 4, starting: false, since: at }, { agents: 0, starting: false, since: at }]
  it('is said only when every agent was looked at', () => {
    expect([nothingSaid(all, 'en'), countSaid([], all, 'en'), nothingSaid(all, 'vi'), countSaid([], all, 'vi'), behindSaid(all, 'en')]).toEqual(['[cheerful] Nothing needs you right now.', 'Nothing needs you.', '[cheerful] Hiện không có gì cần quyết.', 'Không có gì cần quyết.', ''])
    for (const left of some) for (const tongue of ['en', 'vi'] as const) for (const said of [nothingSaid(left, tongue), countSaid([], left, tongue)]) expect(said).not.toMatch(/nothing needs|không có gì cần/i)
    expect(nothingSaid(some[0], 'en')).toBe('Nothing so far. I am still reading 30 of your agents.')
    expect(nothingSaid(some[1], 'en')).toBe('Nothing so far. I am still reading your agents.')
    expect(nothingSaid(some[3], 'en')).toBe('Nothing so far. I could not look at your agents since 10:05.')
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

// A promise after a clause is one too: no model sends (design part 5, rule 3).
describe('a promise to tell an agent', () => {
  it.each(["Cleaner is deleting them, so I'll tell it to leave the 2022 ones alone.", "I'll tell Docs to keep the old video.", 'The demo moved, and we will let Shop know that it is Friday now.'])('"%s" is never so', (text) => expect(withoutClaims(text).claimed).toBe(true))
  it('nor in Vietnamese', () => expect(withoutClaims('Cleaner đang xoá ảnh, nên em sẽ báo nó giữ lại.').claimed).toBe(true))
})

// "Done, I've passed that on." was heard where nothing had gone: a claim was known only where a sentence begins with it.
describe('a sending that did not happen is not said, wherever in the sentence it stands', () => {
  const NEVER = [
    "Done, I've passed that on.", "Done, I've told them to go ahead.", "Done \u2014 I've told Shop.", 'Xong, em đã báo bên đó.', 'Rồi, em chuyển lời rồi.',
    "Done and I've let them know.", "Okay so I've passed it along.", "Yes, done: I've told Shop.", "Great, that's settled, and I've told Docs.", 'The blue one it is, so I told Shop.', "Sure thing, I've gone ahead and told them.", "All set \u2013 I just sent that to Shop.", "Absolutely, I've given them the go-ahead.",
    "No problem, that's been passed on.", 'Done, they know now.', "Done, Shop's got it.", 'Done, Shop has it.', "Perfect, your message is on its way.", 'That is a good plan, and your answer went to Shop.', "Of course, I've taken care of it.", "All good, I've let the team know.", 'Good, I have quietly told both of them.', "You got it, I'm passing that on now.", "The lamp is blue, and I'm telling Shop now.", 'Right, let me pass that on.', 'Good call - told them.', "I went ahead and told Shop.", "Alright then, they've been told.", 'Done, message sent.', "That works, I've pinged Shop.",
    'Xong rồi, em nhắn Shop rồi nhé.', 'Dạ, em đã chuyển lời cho bên đó.', 'Ok, em vừa báo Shop xong.', 'Đèn màu xanh, và em đã nhắn Shop.', 'Xong \u2014 đã báo bên đó.', 'Vâng, chuyển lời rồi nhé.', 'Rồi nhé, bên đó biết rồi.', 'Tốt quá, em cho Shop biết rồi.', 'Được, mình báo bên đó rồi.', 'Dạ xong, lời nhắn đã được chuyển.', 'Ừ, em có nói với Shop rồi.', 'Yên tâm, em gửi cho Docs rồi.',
    "Yes \u2014 done. I've passed it on.", 'Okay! Told them.', "Perfect. I've told them to go ahead then.", "I've made sure they know.", 'Okay, consider them told.', 'Yes, I did tell them.', "Done, they've been given the go-ahead.", 'Vâng, bên đó đã nhận được lời.', 'Xong, em đã duyệt và báo bên đó.', 'Got it, letting Docs know now.', 'Telling Shop to start.', 'Sure, asking Docs to go ahead.', 'No worries, Docs knows.', 'You bet, they know.', 'Leave it with me, they know now.', 'All right then, Docs has it.', 'Good, that has gone out to them.', 'It went over to Shop.', "This has gone through to Docs.", 'Không có gì, Docs biết rồi.', 'Để em lo, bên đó biết rồi.',
'Chuyển lời rồi nhé.', 'Chuyển lời rồi.', 'Vậy để tôi nhắn cho họ làm.', 'Vậy để tôi nhắn cho họ làm ngay.', 'Ừ thì để em nhắn Docs.', 'Thế thì em sẽ báo bên đó.', 'Rồi, để mình chuyển lời.', 'Đã nhận, để tôi chuyển lời cho agent đó.', "Sounds good, I'll get Docs going on it.", 'Dạ, em kêu Docs làm liền nha.', "They've got the green light, all of them.", "That's gone over to Docs, so forget about it for a while.", "Shop's been told, and they'll start with the big one.", 'Your yes is with Docs now.', "No problem, I'm getting that to Shop now.", "Just told Shop, and I mentioned you'd like it today.", "Docs heard it from me just now, so they're good to start.", "Everybody's in the loop now, so it's moving.", 'Going to Docs now, exactly the way you said it.', "Sent. Docs should be picking it up any minute.", "Consider it passed on. I'll tell you if Docs has questions.",
    'Xong rồi chị, bên Docs nhận được lời nhắn rồi ạ.', 'Vâng, Docs có thông tin rồi.', 'Dạ vâng, lời anh đã tới Shop rồi ạ.', 'Các bạn ấy được báo hết rồi chị ơi.', 'Dạ, Docs nắm được ý chị rồi ạ.', 'Ok anh, Docs đã được bật đèn xanh.',
        'Done, passed it on.', "Done. They've got it.", "All done, they've got the go-ahead.", "Done, that's with Shop now.", "Word's been passed on.", 'Done, go-ahead given.', "Done, they're going ahead.", 'Dạ em báo rồi.', 'Được rồi, em chuyển ngay.', 'Rồi, bên đó đã được báo.',
  ]
  it.each(NEVER)('"%s"', (claim) => {
    expect(withoutClaims(`${claim} The page is ready.`)).toMatchObject({ text: 'The page is ready.', claimed: true })
  })
  it.each([["I've told Shop, should Docs hear it too?", 'Should Docs hear it too?'], ['Em báo Shop rồi, báo cả Docs nhé?', 'Báo cả Docs nhé?'], ["I've told Shop, anything else?", ''], ["Done, I've passed that on \u2014 what is next?", ''], ['Em báo Shop rồi, cần gì nữa không?', '']])('nor in front of a question: "%s"', (said, left) => {
    expect(withoutClaims(said)).toMatchObject({ text: left, claimed: true })
  })
  // What an agent did, what Chief asks or offers, and what it told them themselves.
  it.each([
    'Done, Shop has told them.', 'Shop is done, and it has told the client.', 'Done: Shop sent the invoice.', "They've sent the invoice to the client.", 'Shop finished the letters and sent them out.', 'Shop says: I have sent the invoice.', 'Shop wrote, "I\'ve told the client."', 'Shop says that I sent the old file.', 'Should I pass that on?', 'Okay, should I tell Shop?', 'Okay, shall I pass that on to Docs?',
    'It is Friday, as I told you.', "Yes, I've told you all of it.", 'When you talk, I answer.', 'So the page is ready.', 'Done with the lamp, Shop is on the door.', 'Well, sending it is a risk.', 'The invite was sent by Mail.', 'The file I sent is the old one.', 'Shop has it.', 'Shop is on it.', "Mail sent the letter this morning, and it's all gone out.", 'It went out to the guests.', 'The letters have gone out, all twelve of them.', 'You already gave Docs the green light on Monday.', 'Docs is still waiting for your okay on the last page.', 'Mail got a reply from the supplier, and it is a yes.', 'Shop knows the guest already, they talked last week.', 'Docs handed the pictures over to Site, so the page is moving again.', 'Khách nhận được hàng rồi, chị ấy khen đẹp lắm ạ.', 'Docs chuyển bản nháp sang cho Mail rồi chị ạ.', 'Shop với Site tự nói chuyện với nhau rồi.', 'Hoá đơn gửi đi hết rồi ạ, không sót cái nào.', 'Mail vừa nhận được trả lời của bên giao, họ đồng ý rồi chị.', 'Letting guests know early is a good idea.', 'Asking Docs to wait would cost a day.', 'The price went over to forty.', 'It went over well with the guests.', 'The letter has gone out to the guests.', 'No problem, the page is live.', 'No worries, Shop closed the list.', 'Well done.', 'The order is with the courier.', 'Shop is open, and the order was delivered.', 'The message is with the printer, so it waits.', 'Good news: Shop finished the door.', 'Done, the page is live.', 'All done, Shop closed the list.', 'Xong rồi, trang đó mở rồi.', 'Rồi, Shop báo là mai xong.', 'Docs is done, and Shop told the client.', 'Shop asked whether I sent it.', 'Yes, Shop has it.', 'Yes, I know.', 'Yes, we have that already.', 'Sure, who knows.', 'Ừ, Shop có rồi.', 'And I answer about twice as fast.', 'It is with the printer now.', 'They know the price.', 'Shop has the lamp, and it is done.',
    'Xong rồi, Shop đã báo khách.', 'Shop làm xong rồi, đã gửi khách.', 'Shop nói em đã gửi hoá đơn.', 'Báo cáo xong rồi.', 'Dạ, báo cáo xong rồi.', 'Bảo trì xong rồi.', 'Em đã nói với anh sáng nay, bản beta xong rồi.', 'Nhắn Shop nhé?', 'Dạ, chuyển lời cho Shop nhé?',
  ])('"%s" stays', (told) => {
    expect(withoutClaims(told)).toMatchObject({ text: told, claimed: false })
  })
  it.each(['Mail knows.', 'Yep, they know.', 'Yes, Shop has it.', 'Docs biết rồi chị nhé, có gì mới em nói ngay.'])('"%s" may answer a question, and is none to a yes', (said) => {
    expect(withoutClaims(said)).toMatchObject({ text: said, claimed: false })
    expect(withoutClaims(said, { isWord: true })).toMatchObject({ text: '', claimed: true })
  })
  it('and what went before stays, where they ask about it', () => {
    for (const told of ["Yes, I've told Shop.", 'Dạ, em báo Shop rồi.', 'It is Friday, and I told Docs so.']) expect(withoutClaims(told, { sentBefore: true })).toMatchObject({ text: told, claimed: false })
  })
})

// An agent whose computer is no longer known is no reason to say "your another computer".
it('says leave to run a command on a computer it no longer knows as on another one', () => {
  expect(leaveSaid([{ who: ['Shop'], machine: 'MacBook' }], 'vi')).toBe('Shop cần quyền chạy một lệnh trên MacBook. Không thể duyệt bằng giọng nói.')
  expect(leaveSaid([{ who: ['Shop', 'Docs'], machine: 'MacBook' }], 'vi')).toBe('Shop và Docs đều cần quyền chạy lệnh trên MacBook. Không thể duyệt bằng giọng nói.')
  expect(leaveSaid([{ who: ['Shop'] }], 'en')).toBe("Shop needs permission to run a command. I can't approve it by voice.")
  expect(leaveSaid([{ who: ['Shop', 'Docs'] }], 'en')).toBe("Shop and Docs each need permission to run a command. I can't approve those by voice.")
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

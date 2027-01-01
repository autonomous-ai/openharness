import { describe, expect, it } from 'vitest'
import { asSaid, bareWords, callsChief, withJoin, withoutEnd, withoutLead, withLoose } from './lead.js'

const HEADS = ['Um, ', 'uh ', 'Oh, ', 'ah, ', 'Hmm, ', 'well, ', 'Well ', 'So, ', 'okay so ', 'And ', 'then ', 'hey ', 'Hey Chief, ', 'Chief, ', 'okay, ', 'Alright, ', 'right, ', 'okay Chief, ', 'um, well, ', 'Oh. ', 'look, ', 'ok ']
it.each(['tell Docs to wait', 'have the shop agent wait', 'another time', 'forget it', 'keep it closed', 'the blue one', 'is it done yet?', 'I need to look at it first', "that's Mia's call", 'how are the pictures in Docs', 'be quiet please', "let's do it", 'thank you'])('is taken off before "%s", in every form', (words) => {
  for (const head of HEADS) {
    // "Okay" and "well" alone may be part of what comes after them.
    if (/^(?:ok )$/.test(head) && !/^(?:tell|have|is|I|that|how|let|the)/.test(words)) continue
    expect(withoutLead(head + words), head).toBe(words)
  }
})
it('and before a single word', () => {
  for (const [said, rest] of [['um, later', 'later'], ['Well, thanks.', 'thanks.'], ['so bye', 'bye'], ['and agreed', 'agreed'], ['okay, again', 'again'], ['um, no', 'no'], ['uh, yes', 'yes'], ['à, không', 'không'], ['ừm, chưa', 'chưa'], ['so after dinner', 'after dinner'], ['alright, after lunch', 'after lunch'], ['please give me a minute', 'give me a minute'], ['okay, if Mia agrees', 'if Mia agrees']]) expect(withoutLead(said!), said).toBe(rest)
})
it('and in Vietnamese', () => {
  for (const words of ['bảo Docs chờ đi', 'để sau đi', 'mở nhưng chỉ tới chín giờ thôi', 'cái nào vậy']) for (const head of ['À, ', 'ừm, ', 'thì ', 'Em ơi, ', 'chief ơi, ', 'mà ']) expect(withoutLead(head + words), head + words).toBe(words)
})
it.each([
  'Uh-huh.', 'uh huh', 'Uh-uh.', 'mm-hmm', 'mhm', 'hm-hm', 'um', 'ừm',
  'and then the',
  'chief ơi', 'Chief ơi.', 'em ơi', 'chief à',
  'okay', 'Okay.', 'oh no', 'oh, no', 'so what', 'So what?', 'well done', 'hey', 'and', 'and?', 'please do', 'right now', 'then what', 'so far so good', 'so long', 'look at Docs', 'listen to Mia', 'good morning to you', 'right after lunch', 'okay, but only the front', 'okay but not tonight',
  'right, not tonight', 'alright, only if Mia agrees', 'so sorry about that', 'hey you', 'oh, no', 'Chief, stop.', 'chief', 'Hi Chief', 'yes, tell Shelf to wait', 'no, the other one', 'sure, go ahead', 'actually, make it white', 'I mean white', 'wait, not blue', 'rồi', 'ừ, mở đi', 'được, mở đi', 'fine by me', 'good enough for me', 'andy called', 'human beings', 'hide the label', 'soon enough', 'thinking about it',
])('and "%s" is left as it is', (words) => { expect(withoutLead(words)).toBe(words) })

it.each(['tell Docs to wait', 'have the shop agent wait', 'keep it closed', 'the blue one', 'forget it', 'later', 'after dinner', "that's Mia's call", 'let me think about it', 'one minute', 'how is Site doing', 'bye'])('what only ends it is taken off after "%s"', (words) => {
  for (const end of [', please', ' please.', ', thanks', ', thank you.', ', thanks a lot!', ', Chief', ' Chief.', ', okay?', ', okay', ', alright?', ', you know', ', will you?', ' then', ', then.', ', please, Chief', ', okay? Thanks'].filter((one) => !/Thanks$/.test(one))) expect(withoutEnd(words + end), words + end).toBe(words)
})
// "Làm đi em." was no yes, and "không em." put it off (2026-12-30).
it('and whom they say it to', () => {
  for (const [said, left] of [['Không em.', 'Không.'], ['Không em ơi.', 'Không.'], ['Không nhé em.', 'Không'], ['Ừ em.', 'Ừ.'], ['Ừ em nhé.', 'Ừ.'], ['Được rồi em ạ.', 'Được rồi.'], ['Không, em.', 'Không.'], ['Làm đi em.', 'Làm đi.'], ['Chốt luôn em.', 'Chốt luôn.'], ['Thôi em.', 'Thôi.'], ['Thôi khỏi em.', 'Thôi khỏi.'], ['Khoan đã em.', 'Khoan đã.'], ['Không cái nào hết em.', 'Không cái nào hết.'], ['Được chưa em?', 'Được chưa?'], ['Docs sao rồi em?', 'Docs sao rồi?'], ['Có gì chờ không em?', 'Có gì chờ không?'], ['Nói lại đi em.', 'Nói lại đi.'], ['Bảo Docs dừng đi em ơi.', 'Bảo Docs dừng đi.'], ['Không cần đâu em.', 'Không cần đâu.']]) expect(withoutEnd(said!), said).toBe(left)
  for (const said of ['Hỏi em.', 'Hỏi lại em.', 'Của em.', 'Gửi cho em.', 'Bảo em.', 'Tuỳ em.', 'Theo em.', 'Đi với em.', 'Chờ em.', 'Ý em.', 'Anh em.', 'Trẻ em.', 'Không phải em.', 'Đó là em.', 'Chào em.', 'Cảm ơn em.', 'Em.', 'Em ơi.', 'Đi em.', 'Sao em?', 'Nói đi em.', 'Cứ nói đi em.', 'Hỏi đi em.', 'Kể đi em ơi.', 'Có em Lan rồi.', 'Không, em Lan làm.', 'Tell them.', 'No them.']) expect(withoutEnd(said), said).toBe(said)
})
it('and in Vietnamese', () => { for (const words of ['bảo Docs chờ đi', 'để sau', 'bỏ qua cái này']) for (const end of [' nhé', ' nha.', ' ạ', ', em', ', chief ơi']) expect(withoutEnd(words + end), words + end).toBe(words) })
it.each([
  'please', 'thanks', 'Thank you.', 'hey Chief', 'Hi, Chief', 'okay', 'okay then', 'well then', 'yes please', 'no thanks', 'many thanks', 'not until then', 'back then', 'now and then', 'what then', 'tell Docs thanks', 'tell Docs thank you', 'say please', 'is it okay?', 'the beta is open, right?', 'it is done, right', 'stop now', 'are you okay?', 'who is the chief',
  'dạ', 'ừ nhé', 'mở đi', 'stop, Chief', 'tell the Chief',
])('and "%s" keeps its end', (words) => { expect(withoutEnd(words)).toBe(words) })
it('both at once', () => {
  expect(bareWords('Um, okay so, tell Docs to wait, okay?')).toBe('tell Docs to wait')
  expect(bareWords('Hey Chief, ask me again later, please.')).toBe('ask me again later')
  expect(bareWords('Okay, thanks.')).toBe('thanks.')
})
it('right after a question "okay" is a yes, and stays; a sound does not', () => {
  for (const words of ['okay, tomorrow', 'alright, the blue one', 'Good. Tell it to wait.', 'rồi, mai đi']) { expect(withoutLead(words, 'question'), words).toBe(words); expect(withoutLead(words), words).not.toBe(words) }
  expect(bareWords('um, okay, tomorrow then', 'question')).toBe('okay, tomorrow')
})
it('and what goes on from the half they had said keeps what joins it', () => {
  expect(bareWords('and then open it, please', 'half')).toBe('and then open it')
  expect(bareWords('um, wait', 'half')).toBe('wait')
})
it('what they said whole is told where only its lead and its end are missing', () => {
  expect(asSaid({ heard: 'do that', whole: 'Okay, do that, please.' })).toBe('Okay, do that, please.')
  expect(asSaid({ heard: 'okay do that', whole: 'um, okay do that' })).toBe('um, okay do that')
  expect(asSaid({ heard: 'the blue one', whole: 'um, the blue one, and how is Shelf' })).toBe('the blue one')
  expect(asSaid({ heard: 'the blue one' })).toBe('the blue one')
})
it('and "Chief" in what was taken off calls it', () => {
  expect(callsChief('tell Docs to wait', 'Hey Chief, tell Docs to wait')).toBe(true)
  expect(callsChief('how is it going', 'how is it going, Chief?')).toBe(true)
  expect(callsChief('the chief said so', 'um, the chief said so')).toBe(false)
  expect(callsChief('tell Docs to wait')).toBe(false)
})

// "Cho anh hỏi, Docs sao rồi?" got "Cứ từ từ nghĩ nhé, không vội.": "let me ask", which wants time (2026-12-30).
it('that a question comes is no part of it', () => {
  for (const [said, left] of [['Cho anh hỏi, Docs sao rồi?', 'Docs sao rồi?'], ['Cho anh hỏi Docs sao rồi', 'Docs sao rồi'], ['Em ơi, cho anh hỏi chút, hôm nay có mấy đơn?', 'hôm nay có mấy đơn?'], ['Cho hỏi, Docs xong chưa?', 'Docs xong chưa?'], ['Anh hỏi chút, bao nhiêu tiền?', 'bao nhiêu tiền?'], ['Cho mình hỏi là ai làm cái này?', 'ai làm cái này?'], ['May I ask, how is Docs?', 'how is Docs?'], ['Can I ask you something, is it tested?', 'is it tested?'], ['Let me ask you, how is Docs?', 'how is Docs?'], ['Quick question: how is Docs?', 'how is Docs?'], ['I have a question, who made this?', 'who made this?']]) expect(withoutLead(said!), said).toBe(left)
  for (const said of ['Cho anh hỏi vợ đã.', 'Để anh hỏi lại đã.', 'Để anh hỏi Docs sao rồi.', 'Cho anh hỏi.', 'Cho anh hỏi cái này chút.', 'Anh hỏi Docs xong chưa?', 'Let me ask my wife first, is that okay?', 'Can I ask Docs to stop?', 'May I ask Tom?', 'The question is, how much?']) expect(withoutLead(said), said).toBe(said)
})

it.each([
  ['And the other one?', 'And the other one?'], ['Um, and the other one?', 'and the other one?'], ['Then how long will that take?', 'Then how long will that take?'], ['So which one is better, please?', 'So which one is better'],
  ['Okay, the other one.', 'the other one.'], ['The other one.', 'The other one.'], ['Thì bao lâu?', 'Thì bao lâu?'], ['Vậy, bao lâu?', 'Vậy, bao lâu?'],
])('a word that joins it to what was just said is given back to whoever has to know that: "%s"', (whole, is) => { expect(withJoin({ heard: bareWords(whole), whole })).toBe(is) })
it('and nothing else is: a part stays that part, and a yes in front stays a yes', () => {
  expect(withJoin({ heard: 'okay, tomorrow', whole: 'um, okay, tomorrow then' })).toBe('okay, tomorrow')
  expect(withJoin({ heard: 'the blue one', whole: 'and the blue one, and how is Shelf' })).toBe('the blue one')
  expect(withJoin({ heard: 'the blue one' })).toBe('the blue one')
})

describe('a last word that the recognizer set apart', () => {
  const isChoice = (of: string): boolean => /pinwheel|first one/i.test(of)
  it.each([['The pinwheel. Then', 'The pinwheel, then.'], ['The pinwheel. Then.', 'The pinwheel, then.'], ['Yes. Please.', 'Yes, please.'], ['Tell Docs to wait. Thanks', 'Tell Docs to wait, thanks.'], ['The first one. So', 'The first one, so.'], ['Cái đầu. Nhé', 'Cái đầu, nhé.']])('"%s" is "%s"', (words, said) => { expect(withLoose(words, isChoice)).toBe(said) })
  it.each(['Then', 'The pinwheel, then.', 'The pinwheel. Then tell Docs', 'The pinwheel. And', 'What about the. Please', 'The pinwheel. Then?', 'The pinwheel. Then…', 'Is it the pinwheel? Then', 'Okay. So', 'Hi. So', 'Yes. Then', 'Tell Docs to wait. Then', 'I have two things. So', 'Okay. And then', 'No, wait. Okay.'])('"%s" stays as it is', (words) => { expect(withLoose(words, isChoice)).toBe(words) })
})

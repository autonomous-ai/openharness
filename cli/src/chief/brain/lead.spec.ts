import { expect, it } from 'vitest'
import { withoutLead } from './lead.js'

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
  'okay', 'Okay.', 'oh no', 'oh, no', 'so what', 'So what?', 'well done', 'hey', 'and', 'and?', 'please do', 'right now', 'then what', 'so far so good', 'so long', 'look at Docs', 'listen to Mia', 'good morning to you', 'right after lunch', 'okay, but only the front', 'okay but not tonight',
  'right, not tonight', 'alright, only if Mia agrees', 'so sorry about that', 'hey you', 'oh, no', 'Chief, stop.', 'chief', 'Hi Chief', 'yes, tell Shelf to wait', 'no, the other one', 'sure, go ahead', 'actually, make it white', 'I mean white', 'wait, not blue', 'rồi', 'ừ, mở đi', 'được, mở đi', 'fine by me', 'good enough for me', 'andy called', 'human beings', 'hide the label', 'soon enough', 'thinking about it',
])('and "%s" is left as it is', (words) => { expect(withoutLead(words)).toBe(words) })

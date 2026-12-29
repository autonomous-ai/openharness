import { expect, it } from 'vitest'
import { asSaid, bareWords, callsChief, withoutEnd, withoutLead } from './lead.js'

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

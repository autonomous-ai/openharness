import { expect, it } from 'vitest'
import { leaving, letsGo, saysDone } from './letgo.js'

const sign = { question: 'Put the warning sign up?', options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', yes: 0, no: 1, topic: 'Warning sign' }

it.each([
  'ignore it', 'you can ignore it', 'never mind', 'forget it', 'no need', 'not needed', 'it is not needed any more', "we don't need that", 'that is not necessary', "don't bother", "it's fixed already", "that's solved", 'the door is fixed', 'somebody did it already', "I've sent it already", 'forget the sign, the door is fine',
  'no sign needed', 'I think the door opens again, so you can ignore it', 'Yeah no, not needed, Docs has one', 'I said it is not needed', 'không cần nữa', 'khỏi cần', 'thôi khỏi', 'kệ nó đi', 'cửa sửa rồi, khỏi cần',
])('"%s" lets go of it', (words) => { expect(letsGo(words, sign)).toBe('now') })

it.each(['it is back to normal', 'the door works again', 'the door is fine now', "whoever asked that, it's back", 'ổn rồi', 'cửa chạy lại rồi', 'yes, but it is not needed'])('"%s" sounds like it, and is asked about once', (words) => { expect(letsGo(words, sign)).toBe('soon') })

it.each([
  'put it up', 'yes', 'no', 'leave it off', 'not tonight', "don't ignore it", 'should I ignore it?', 'is it fixed already?', 'the van is fixed', 'the lamp works again', 'forget the milk', 'skip the intro', 'skip it for now', 'put it up on the other door', 'I need it', 'we need that', 'it is not fixed', 'the door still sticks', 'open it',
  'wait until Monday', 'ignore it but put it up anyway', 'tell Docs to ignore it', 'chưa xong', 'dán lên đi',
])('"%s" does not', (words) => { expect(letsGo(words, sign)).toBeUndefined() })

const letter = { question: 'Send the welcome letter?', options: ['Yes, send it', 'No, hold it'], spoken: 'The welcome letter is ready. Send it?', yes: 0, no: 1, topic: 'Welcome letter' }
const fence = { question: 'Paint the fence now, or wait for the gardener?', options: ['Paint it now', 'Wait for the gardener'], spoken: 'The fence is dry. Paint it now, or wait for the gardener?', topic: 'Fence paint' }
const door = { question: 'Fix the door tonight?', options: ['Yes, fix it', 'No, leave it'], spoken: 'The door sticks. Fix it tonight?', yes: 0, no: 1, topic: 'Door' }
const signed = { question: 'Is the contract signed?', options: ['Yes', 'No'], spoken: 'The printer waits. Is the contract signed?', topic: 'Contract' }

it.each([
  'no need to ask, just send it', 'no need to ask', "don't worry", "don't worry, send it", "I don't need to see the letter", 'no need to show me the letter', 'no need to see it', 'no need for my approval', 'no need for changes', 'no need to hold it', 'no need to wait',
  'the letter is good now', 'the letter is fine now', 'the letter is fixed', 'it is good now', 'it is okay now', 'it is fine now', 'forget the letter for now', 'no need today', 'not needed today', 'not needed yet', 'Docs said the letter is not needed', 'if the letter is not needed any more, tell me',
  'được rồi', 'được rồi, gửi đi', 'anh xem xong rồi', 'thư ổn rồi', 'khỏi hỏi, gửi luôn đi', 'chưa cần', 'hôm nay khỏi',
])('"%s" is no letting go of a letter to be sent: it is good, or it is for later', (words) => { expect(letsGo(words, letter)).toBeUndefined() })
it.each(['no need to send it', 'the letter is not needed any more', "we don't need the letter", 'forget the letter', 'no need to send the letter', "I've sent it already", 'ignore it', 'no letter needed'])('"%s" is', (words) => { expect(letsGo(words, letter)).toBe('now') })

it.each(['no need to wait', 'no need to wait for the gardener', "we don't need to wait", "we don't need the gardener", 'forget the gardener', 'ignore the gardener', 'the gardener is not needed', 'no gardener needed', 'no need to paint it'])('of two things to do, "%s" is about one of them, and closes nothing', (words) => { expect(letsGo(words, fence)).toBeUndefined() })
it('and which of them is not needed is asked about once, where they do not say', () => {
  for (const words of ['no need', 'not needed', 'it is not needed', 'không cần']) expect(letsGo(words, fence), words).toBe('soon')
  for (const words of ['ignore it', 'never mind', 'it is taken care of', 'somebody did it already']) expect(letsGo(words, fence), words).toBe('now')
})
it('what is fixed is let go of where that was the trouble, or what was to be done', () => {
  for (const words of ['the door is fixed', 'it is fixed already', 'somebody fixed it']) expect([letsGo(words, door), letsGo(words, sign)], words).toEqual(['now', 'now'])
  expect(letsGo('the sign is fixed', sign)).toBeUndefined()
})
it('what stands before it is what it is to, and what they ask or order beside it is not lost', () => {
  for (const words of ['the page order, forget it', 'tell Docs to wait, no, forget it', 'open it tonight. never mind', 'tell Docs we do not need it, forget it', 'no need to tell Docs to wait', 'forget the sign, and how is the van?', 'ignore it, tell Docs to paint the van', 'site xong rồi', 'Site nhận được rồi', 'không, Docs ổn rồi']) expect(letsGo(words, sign), words).toBeUndefined()
  for (const words of ['the van is fixed, so ignore it', 'no need, Docs did it already', 'Docs did it already', 'not needed, Docs has one']) expect(letsGo(words, sign), words).toBe('now')
})
it('a yes before it is to what Chief had just asked: whether to put it up, or whether to leave it', () => {
  for (const words of ['yes, ignore it', 'yes, not needed']) expect([letsGo(words, sign), letsGo(words, sign, true)], words).toEqual(['soon', 'now'])
})
it('and a question of fact is answered by it', () => {
  for (const words of ['it is done already', 'that is settled', 'I did it already', 'somebody did it']) expect(letsGo(words, signed), words).toBeUndefined()
  expect(letsGo('ignore it', signed)).toBe('now')
})

const key = { question: 'Paste the new key into both windows?', options: ['Yes, I paste it', 'No, wait'], spoken: 'Two windows wait for the new key. Paste it into both?', yes: 0, no: 1, topic: 'New key' }
it.each([
  'I settled that hours ago', 'I resolved this hours ago', 'I already resolved that', "I've settled this one already", 'we settled that this morning', 'I did that an hour ago', 'I did this two hours ago', 'I answered that already', 'I decided that yesterday',
  'that was settled this morning', "it's been resolved", 'that one was done hours ago', 'I pasted it already', 'I pasted the key at three', 'I already gave my answer', 'no, I settled that hours ago', 'we dealt with that earlier', 'I have already done that',
  'giải quyết lâu rồi', 'mình làm rồi', 'cái này anh trả lời hồi nãy rồi', 'việc này xử lý từ sáng rồi',
])('"%s" is done, and lets go of it', (words) => { expect([letsGo(words, key), saysDone(words)]).toEqual(['now', true]) })
it.each(['ignore it', 'not needed', 'the window is fixed', "it's fixed already", 'paste it', 'did you do that already?', 'I want it done', 'I did not do that', 'I never settled that'])('"%s" is not that', (words) => { expect(saysDone(words)).toBe(false) })
// With more that wait it is for the next one. "This is not needed any more." had gone to its agent (2026-12-29).
it.each(['skip that one', 'Skip this one.', 'okay, skip that one', 'let us skip that one', 'skip it', 'skip that', 'bỏ qua', 'bỏ qua cái này'])('"%s" lets go of nothing: it stays in the list', (words) => { for (const d of [sign, letter, key]) expect(letsGo(words, d)).toBeUndefined() })
it.each(['I settled the rent hours ago', 'I washed it already', 'I will settle that in an hour', 'I settled that with Dana, she pastes it', 'I never settled that', 'I have not done that yet', 'chưa làm nữa'])('"%s" closes nothing', (words) => { expect(letsGo(words, key)).toBeUndefined() })

it('knows the one of two options that leaves it', () => {
  expect(leaving(sign)).toBe(1)
  expect(leaving({ options: ['Leave it', 'Fix it'] })).toBe(0)
  expect([leaving({ options: ['Blue', 'White'] }), leaving({ options: ['No', 'Not now'] }), leaving({ options: ['Fix it', 'Leave it', 'Ask'] })]).toEqual([undefined, undefined, undefined])
})

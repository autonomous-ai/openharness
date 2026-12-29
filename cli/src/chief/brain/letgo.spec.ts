import { expect, it } from 'vitest'
import { leaving, letsGo } from './letgo.js'

const sign = { question: 'Put the warning sign up?', options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', yes: 0, no: 1, topic: 'Warning sign' }

it.each([
  'ignore it', 'you can ignore it', 'never mind', 'forget it', 'skip it', 'no need', 'not needed', 'it is not needed any more', "we don't need that", 'that is not necessary', "don't bother", "it's fixed already", "that's solved", 'the door is fixed', 'somebody did it already', "I've sent it already", 'forget the sign, the door is fine',
  'no sign needed', 'I think the door opens again, so you can ignore it', 'Yeah no, not needed, Docs has one', 'I said it is not needed', 'không cần nữa', 'khỏi cần', 'thôi khỏi', 'kệ nó đi', 'cửa sửa rồi, khỏi cần',
])('"%s" lets go of it', (words) => { expect(letsGo(words, sign)).toBe('now') })

it.each(['it is back to normal', 'the door works again', 'the door is fine now', "whoever asked that, it's back", 'ổn rồi', 'cửa chạy lại rồi', 'ignore it but put it up anyway', 'yes, but it is not needed'])('"%s" sounds like it, and is asked about once', (words) => { expect(letsGo(words, sign)).toBe('soon') })

it.each([
  'put it up', 'yes', 'no', 'leave it off', 'not tonight', "don't ignore it", 'should I ignore it?', 'is it fixed already?', 'the van is fixed', 'the lamp works again', 'forget the milk', 'skip the intro', 'skip it for now', 'put it up on the other door', 'I need it', 'we need that', 'it is not fixed', 'the door still sticks', 'open it',
  'wait until Monday', 'tell Docs to ignore it', 'chưa xong', 'dán lên đi',
])('"%s" does not', (words) => { expect(letsGo(words, sign)).toBeUndefined() })

it('knows the one of two options that leaves it', () => {
  expect(leaving(sign)).toBe(1)
  expect(leaving({ options: ['Leave it', 'Fix it'] })).toBe(0)
  expect([leaving({ options: ['Blue', 'White'] }), leaving({ options: ['No', 'Not now'] }), leaving({ options: ['Fix it', 'Leave it', 'Ask'] })]).toEqual([undefined, undefined, undefined])
})

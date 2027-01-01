/** What code knows of an order where the judge wavers. */
import { describe, expect, it } from 'vitest'
import { settledAs, type Wanting } from './settled.js'

const OPEN = [0.4, 0, 0, 0.6], UNSURE = [0.52, 0.02, 0, 0.46], HELD = [0.3, 0.4, 0, 0.3], NOBODY = [0, 0, 0, 0]
const order = (said: string, message = said): Wanting => ({ past: [], said, to: 'Harbor', message })

// "Run only the payment tests.", with one agent there and no name in it, was asked back six times of six (2026-12-31).
describe('a plain order in their own words is decided', () => {
  it.each<[said: string, message?: string]>([
    ['Run only the payment tests.'], ['Make the button blue.'], ['Stop the build.'], ['Fix the login first.'], ['Please fix the login first.', 'Fix the login first.'], ['And use the short title.', 'Use the short title.'], ['Now check it on a phone.', 'Check it on a phone.'],
    ['Chạy mấy kiểm thử thanh toán thôi.'], ['Đổi nút sang màu xanh.'], ['Dừng bản dựng lại.'], ['Sửa cái đăng nhập trước đi.', 'Sửa cái đăng nhập trước.'],
  ])('"%s"', (said, message) => {
    for (const odds of [OPEN, UNSURE]) expect(settledAs(order(said, message), odds)).toBe('send')
  })
  it('but not where the judge hears that it is to wait, or nobody could say', () => {
    expect(settledAs(order('Stop the build.'), HELD)).toBe('unsure')
    expect(settledAs(order('Stop the build.'), [0.1, 0.8, 0, 0.1])).toBe('hold')
    expect(settledAs(order('Stop the build.'), NOBODY)).toBe('unsure')
  })
  it.each<[said: string, message?: string]>([
    ['Maybe run only the payment tests.'], ['Run only the payment tests?'], ['Run the payment tests, or all of them.'], ['Run the payment tests or all of them.'], ['Make it blue, I think.', 'Make it blue.'], ['Run the tests, but not yet.'], ['Stop the build, but don\'t send that yet.', 'Stop the build.'],
    ['Let me think about the build.'], ['Give me the short title.'], ['Wait with the payment tests.'], ['Hold the build for now.'], ['Tell the guests about it.'], ['Send that to the guests.'], ['Look at the payment tests.'], ['Stop.'], ['Open it.'], ['Run my tests by Mia first.'],
    ['The old font was nicer.', 'Use the old font.'], ['Run the payment tests.', 'Run all tests.'], ['Hay là đổi nút sang màu xanh.', 'Đổi nút sang màu xanh.'], ['Đổi nút hay để vậy ta.'], ['Đợi bản dựng xong đã.'], ['Chờ kiểm thử xong đã.'],
  ])('nor is this one: "%s"', (said, message) => {
    expect(settledAs(order(said, message), OPEN)).toBe('open')
  })
  it('nor an answer to a question of an agent, which the judge reads with it', () => {
    expect(settledAs({ said: 'Stop the build.', asks: { question: 'Go on with the build?', options: ['Yes', 'No'] } }, OPEN)).toBe('open')
  })
})

it('what is a question by its form, and an order by its reader, is decided: only that it is to wait holds it back', () => {
  const asked = order('Can Harbor come up with a name for the raffle?', 'Come up with a name for the raffle.')
  for (const odds of [OPEN, UNSURE, [0.07, 0, 0, 0.93]]) expect([settledAs(asked, odds), settledAs(asked, odds, true)]).toEqual([expect.not.stringMatching('send'), 'send'])
  expect([HELD, NOBODY, [0.1, 0.8, 0, 0.1], [0.1, 0, 0.8, 0.1]].map((odds) => settledAs(asked, odds, true))).toEqual(['unsure', 'unsure', 'hold', 'later'])
})

describe('when they are away', () => {
  const held = [0.1, 0.8, 0.1, 0]
  it.each(['Let it know I am out until noon.', "Tell Shop I'm away until Monday.", 'Please let Shop know that we are back after lunch.', 'Tell it I will be late today.', 'Báo nó là mình nghỉ tới trưa.'])('is a part of the message, and it goes: "%s"', (said) => {
    expect(settledAs({ said, message: 'They are out for now.' }, held)).toBe('send')
  })
  it.each(["Tell Shop I'm away until Monday, but not yet.", "Don't tell Shop I am out.", 'Tell Shop at noon that I am back.', "Let Shop know I'm out once I say so.", 'Tell Shop I am out. Do it at noon.', 'Chưa báo nó là mình nghỉ.', 'Tell Shop to wait until noon.'])('and a wait with the telling is for the judge: "%s"', (said) => {
    expect(settledAs({ said, message: 'They are out for now.' }, held)).toBe('hold')
  })
})

/** What they put right in the same breath counts, and its "không" is no "not" (slip.ts). */
import { describe, expect, it } from 'vitest'
import { changeOf, slipOf } from './slip.js'

describe('what stands in place of what', () => {
  it.each([
    ['kêu sóng cắt đoạn cuối à không đoạn đầu', 'đoạn cuối', 'đoạn đầu'],
    ['bảo quế xóa dòng thứ ba à không dòng thứ tư', 'dòng thứ ba', 'dòng thứ tư'],
    ['Tell Shop to cut the last part, uh no, the first part.', 'the last part', 'the first part'],
    ['Bảo Shop gửi cho Mai, à nhầm, Lan, rồi báo lại.', 'Mai', 'Lan'],
  ])('"%s"', (heard, was, now) => { expect(slipOf(heard)).toMatchObject({ was, now }) })
  it.each(['bảo Shop cắt đoạn cuối, à không, đừng cắt nữa', 'bảo Shop gửi đi à không cần đâu', 'bảo Shop gửi bản tin à không gửi nữa', 'Tell Shop to stop, no wait.', 'cắt đoạn cuối, không cắt đoạn đầu', 'Is it done, oh no?', 'à không đoạn đầu'])('"%s" puts nothing in its place', (heard) => { expect(slipOf(heard)).toBeUndefined() })
})

describe('what counts in the end, where they change their mind in an order', () => {
  it.each([
    ['Walnut starts at eight, I mean nine.', 'nine'],
    ['Walnut starts at eight. I meant nine.', 'nine'],
    ['Walnut, use tabs. Actually, spaces.', 'spaces'],
    ['Tell Walnut to use blue, scratch that, green.', 'green'],
    ['Tell Walnut to use blue, no, scratch that, green.', 'green'],
    ['Tell Walnut to keep the old menu, on second thought, use the new one.', 'use the new one'],
    ['Tell Walnut to run the tests twice, well, once is enough.', 'once is enough'],
    ['Tell Walnut to round to two decimals, actually make it three.', 'make it three'],
    ['Tell Walnut to check the March totals, or rather the April ones.', 'the April ones'],
    ['Cau bắt đầu lúc tám giờ, ý anh là chín giờ.', 'chín giờ'],
  ])('"%s": "%s"', (heard, now) => { expect(changeOf(heard)).toBe(now) })
  it.each(['Tell Walnut that I mean it.', 'Tell Walnut the page is actually fine.', 'Actually, tell Walnut to use blue.', 'I mean, how is Walnut?', 'Tell Walnut to use blue, scratch that.', 'Tell Walnut to use blue, on second thought.', 'Tell Walnut the soup went well, thanks.', 'Walnut works well, does it?',
    'What did you mean, I mean which one?'])('"%s" changes nothing', (heard) => { expect(changeOf(heard)).toBeUndefined() })
})

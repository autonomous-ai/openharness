/** What they put right in the same breath counts, and its "không" is no "not" (slip.ts). */
import { describe, expect, it } from 'vitest'
import { slipOf } from './slip.js'

describe('what stands in place of what', () => {
  it.each([
    ['kêu sóng cắt đoạn cuối à không đoạn đầu', 'đoạn cuối', 'đoạn đầu'],
    ['bảo quế xóa dòng thứ ba à không dòng thứ tư', 'dòng thứ ba', 'dòng thứ tư'],
    ['Tell Shop to cut the last part, uh no, the first part.', 'the last part', 'the first part'],
    ['Bảo Shop gửi cho Mai, à nhầm, Lan, rồi báo lại.', 'Mai', 'Lan'],
  ])('"%s"', (heard, was, now) => { expect(slipOf(heard)).toMatchObject({ was, now }) })
  it.each(['bảo Shop cắt đoạn cuối, à không, đừng cắt nữa', 'bảo Shop gửi đi à không cần đâu', 'bảo Shop gửi bản tin à không gửi nữa', 'Tell Shop to stop, no wait.', 'cắt đoạn cuối, không cắt đoạn đầu', 'Is it done, oh no?', 'à không đoạn đầu'])('"%s" puts nothing in its place', (heard) => { expect(slipOf(heard)).toBeUndefined() })
})

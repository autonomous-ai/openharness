import { describe, expect, it } from 'vitest'
import { placeOf } from './placeOf.js'

describe('where an error was thrown', () => {
  it('is the file and the line, and nothing of the message', () => {
    expect(placeOf(new TypeError('the barn is red\n    at barn.ts:1:1'))).toMatch(/^placeOf\.spec\.ts:\d+$/)
    expect(placeOf(new Error(''))).toMatch(/^placeOf\.spec\.ts:\d+$/)
  })
  it('is not known of what is no error', () => {
    expect(placeOf('the barn is red')).toBe('')
    expect(placeOf(Object.assign(new Error('x'), { stack: undefined }))).toBe('')
  })
})

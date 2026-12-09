import { describe, expect, it } from 'vitest'
import { inputFrame } from './input.js'

describe('input frames', () => {
  it('tells input frames from the rest', () => {
    const input: Array<[string, Record<string, unknown>]> = [['binary', {}], ['terminal_resize', {}], ['terminal_scroll', {}],
      ['terminal_open', { takeover: true }]]
    for (const [type, payload] of input) expect(inputFrame(type, payload), type).toBe(true)
    // An open with no takeover key is every open an older Desktop sends: a read, whatever the grant.
    const rest: Array<[string, Record<string, unknown>]> = [['terminal_open', {}], ['terminal_open', { takeover: false }],
      ['terminal_open', { takeover: 'true' }], ['terminal_ack', {}], ['observer_comment_post', {}]]
    for (const [type, payload] of rest) expect(inputFrame(type, payload), `${type} ${JSON.stringify(payload)}`).toBe(false)
  })
})

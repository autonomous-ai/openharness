import { describe, expect, it } from 'vitest'
import { answerLog, MAX_REASONS, reasonOf } from './answered.js'
import { ConnectorError } from './store.js'

describe('the connectors\' error-answer line (#5437)', () => {
  it('writes one line per server, status and reason a minute, and the next line counts those it stood for', () => {
    const lines: string[] = []
    let now = 1_000_000
    const answered = answerLog('bridge', line => lines.push(line), () => now)
    for (let n = 0; n < 50; n++) answered(401, 'grant refused')
    expect(lines).toEqual(['[connections] bridge answered 401: grant refused'])
    // Another status or reason is its own line at once.
    answered(502, 'TypeError ECONNREFUSED')
    answered(401, 'no length')
    expect(lines).toHaveLength(3)
    now += 59_999
    answered(401, 'grant refused')
    expect(lines).toHaveLength(3)
    now += 1
    answered(401, 'grant refused')
    expect(lines.at(-1)).toBe('[connections] bridge answered 401: grant refused (+50 since)')
    // The minute starts again from that line.
    now += 60_000
    answered(401, 'grant refused')
    expect(lines.at(-1)).toBe('[connections] bridge answered 401: grant refused')
  })

  it('keeps a bounded list of reasons, letting go of the one logged longest ago', () => {
    const lines: string[] = []
    let now = 0
    const answered = answerLog('page', line => lines.push(line), () => now)
    for (let n = 0; n < MAX_REASONS; n++) answered(400, `reason ${n}`)
    // reason 0 logs again after its minute: now the newest logged, it is kept when a new reason arrives.
    now = 60_000
    answered(400, 'reason 0')
    answered(400, 'one more')
    expect(lines).toHaveLength(MAX_REASONS + 2)
    answered(400, 'reason 0')
    expect(lines).toHaveLength(MAX_REASONS + 2)
    // reason 1, logged longest ago, was let go: it logs again inside its minute.
    answered(400, 'reason 1')
    expect(lines.at(-1)).toBe('[connections] page answered 400: reason 1')
  })

  it('names a thrown error by its kind only, never its words', () => {
    const secret = Object.assign(new Error('token sk-5437-secret at https://private.example/a /Users/someone/x'), { code: 'ECONNRESET' })
    expect(reasonOf(secret)).toBe('ECONNRESET')
    expect(reasonOf(new ConnectorError('claude_missing'))).toBe('claude_missing')
    expect(reasonOf('a string with words')).toBe('string')
  })
})

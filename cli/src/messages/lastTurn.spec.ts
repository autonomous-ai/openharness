import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { failedLine, failedReason } from './lastTurn.js'

/** The one list of these words (docs/naming-system.md). */
const { lastTurn: words } = JSON.parse(readFileSync(new URL('../lib/__fixtures__/state-words.json', import.meta.url), 'utf8')) as {
  lastTurn: { failed: string; reasons: Record<string, string>; waysOut: Record<string, string> }
}

describe('the words for a last turn that failed (#6228)', () => {
  it('are the list\'s, with the way out of a sign-out by its engine', () => {
    for (const [engine, wayOut] of Object.entries(words.waysOut)) {
      for (const [reason, said] of Object.entries(words.reasons)) {
        expect(failedReason(engine, reason), `${engine} ${reason}`).toBe(reason === 'signed_out' ? `${said}, ${wayOut}` : said)
      }
    }
    expect(failedReason('claude', 'signed_out')).toBe('signed out, run /login')
    expect(failedReason('codex', 'signed_out')).toBe('signed out, run codex login')
    expect(failedLine('signed out, run /login')).toBe(`${words.failed}: signed out, run /login`)
  })

  it('name no reason for a code or an engine not known here, as another computer may send', () => {
    for (const reason of [undefined, null, 1, '', 'quota', 'toString', '__proto__', 'signed out, another\'s words', ['signed_out'], { signed_out: true }]) {
      expect(failedReason('claude', reason)).toBeUndefined()
    }
    for (const engine of [undefined, null, '', 'amp', 'constructor', 'Claude', ['claude']]) expect(failedReason(engine, 'signed_out')).toBeUndefined()
    expect(failedLine(undefined)).toBe(words.failed)
  })
})

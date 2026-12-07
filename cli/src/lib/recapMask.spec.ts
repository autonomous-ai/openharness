/**
 * A stored recap read back: each field was cut where it was made (the full text at 8192 bytes, the body at 250, the
 * headline at 180), so a key split at that cut is dropped, not shown in part. Every secret here is fake, joined at run
 * time.
 */
import { describe, expect, it } from 'vitest'
import { FULL_TEXT_MAX_BYTES, maskFullText, maskRecapLine, maskRecapText, maskStoredTurn } from './recapMask.js'

// Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const FRAGMENT = KEY.slice(0, 7)

describe('stored recap masks', () => {
  it('a full text at its cap ending mid-key shows no fragment', () => {
    const end = ` ${FRAGMENT}…`
    const text = 'a'.repeat(FULL_TEXT_MAX_BYTES - Buffer.byteLength(end)) + end
    expect(Buffer.byteLength(text)).toBe(FULL_TEXT_MAX_BYTES)
    const masked = maskFullText(text)
    expect(masked).not.toContain(FRAGMENT)
    expect(masked.endsWith('…')).toBe(true)
  })

  it('a short full text ending in an ellipsis masks a whole key and keeps its last word', () => {
    expect(maskFullText(`use ${KEY} then stop…`)).toBe('use [secret] then stop…')
  })

  it('a stored body cut mid-key shows no fragment', () => {
    expect(maskRecapText(`ok ${FRAGMENT}…`)).toBe('ok…')
  })

  it('a stored headline cut mid-key shows no fragment', () => {
    expect(maskRecapLine(`ok ${FRAGMENT} +`)).toBe('ok +')
  })

  it('a stored turn masks its recap, text and full text, never its ask', () => {
    const turn = maskStoredTurn({ recap: `ok ${KEY}`, text: `ok ${KEY}`, ask: KEY, fullText: `ok ${KEY}` })
    expect(turn).toEqual({ recap: 'ok [secret]', text: 'ok [secret]', ask: KEY, fullText: 'ok [secret]' })
  })

  it('a stored turn gains no field', () => {
    // Typed as a stored turn is (`RecentTurn`), whose recap fields are all optional.
    const turn: { ask: string; recap?: string } = { ask: 'x' }
    expect(maskStoredTurn(turn)).toEqual({ ask: 'x' })
  })
})

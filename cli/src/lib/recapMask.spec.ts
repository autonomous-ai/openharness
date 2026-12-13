/**
 * A stored recap read back: each field was cut where it was made (the full text at 8192 bytes, the body at 250, the
 * headline at 180), so a key split at that cut is dropped, not shown in part. Every secret here is fake, joined at run
 * time.
 */
import { describe, expect, it } from 'vitest'
import { deriveTurnBody, deriveTurnSummary } from './deviceRecap.js'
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

  // #4993: cableSession.spec.ts's restored answer is a run of about 8,150 newlines before its last line, and the tail
  // cut's regex was quadratic in that run: about 110 ms at 8 KB, 7 s at 64 KB.
  it.each([
    ['newlines', '\n'],
    ['spaces', ' '],
  ])('a full text after a 64 KB run of %s is masked in under 200 ms', (_, ws) => {
    const run = ws.repeat(64 * 1024)
    const start = performance.now()
    const masked = maskFullText('The answer.' + run + 'Its last line a…')
    const ms = performance.now() - start
    expect(masked).toBe('The answer.' + run + 'Its last line…')
    expect(ms).toBeLessThan(200)
  })

  it('a stored body cut mid-key shows no fragment', () => {
    expect(maskRecapText(`ok ${FRAGMENT}…`)).toBe('ok…')
  })

  it('a stored headline cut mid-key shows no fragment', () => {
    expect(maskRecapLine(`ok ${FRAGMENT} +`)).toBe('ok +')
  })

  it('a stored headline that was one run cut keeps nothing, not its marker alone', () => {
    expect(maskRecapLine(`${FRAGMENT} +`)).toBe('')
  })

  // As the recap writer cut them (deviceRecap.ts `clip`): at a space when one falls past 60% of the budget, else inside
  // the run that crosses it.
  const headlineOf = (text: string) => deriveTurnSummary(text)!.split('\n\n')[0]

  it('a headline or body cut at a word keeps its last word', () => {
    const words = 'the build passed on every platform and the release notes are ready '.repeat(6)
    const headline = headlineOf(words)
    const body = deriveTurnBody(words)
    expect(headline.endsWith(' +')).toBe(true)
    expect(body.endsWith('…')).toBe(true)
    expect(maskRecapLine(headline)).toBe(headline)
    expect(maskRecapText(body)).toBe(body)
  })

  it('a headline or body cut inside a key drops the key\'s part', () => {
    // The key's run starts at 80 (the headline's last space before its cut, under 108) and at 100 (the body's, under 150),
    // and each cut leaves the key's first 7 or 8 characters, which no shape matches.
    const headline = headlineOf(`${'word '.repeat(16)}${'x'.repeat(90)}=${KEY} end`)
    const body = deriveTurnBody(`${'word '.repeat(20)}${'x'.repeat(140)}=${KEY} end`)
    expect(headline).toContain(`=${FRAGMENT} +`)
    expect(body).toContain(`=${KEY.slice(0, 8)}…`)
    expect(maskRecapLine(headline)).toBe(`${'word '.repeat(16).trimEnd()} +`)
    expect(maskRecapText(body)).toBe(`${'word '.repeat(20).trimEnd()}…`)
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

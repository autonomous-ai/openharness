import { describe, expect, it } from 'vitest'
import { screenFor } from '../../engines/screens.js'
import { CLAUDE_TRUST_PROMPT } from '../../lib/__fixtures__/takeoverScreens.js'
import { cutScreen, SCREEN_BOUNDS } from './screenRead.js'

const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

describe('cutScreen', () => {
  it('keeps the last 60 rows that show, trailing blank rows dropped', () => {
    const rows = Array.from({ length: 100 }, (_, i) => `r${i + 1}`)
    const blank = Array.from({ length: 5 }, () => '\u001b[0m   ')
    const cut = cutScreen([...rows, ...blank].join('\n'), SCREEN_BOUNDS)
    expect(cut.split('\n')).toEqual(rows.slice(40))
  })

  it('keeps at most 64 KB, in whole rows from the end', () => {
    const rows = Array.from({ length: 50 }, (_, i) => `r${i + 1}`.padEnd(2_000, 'x'))
    const cut = cutScreen(rows.join('\n'), SCREEN_BOUNDS)
    expect(bytes(cut)).toBeLessThanOrEqual(65_536)
    const kept = cut.split('\n')
    expect(kept.at(-1)).toBe(rows[49])
    expect(rows).toContain(kept[0])
  })

  it('cuts one row longer than 64 KB to its last 64 KB on a character boundary', () => {
    const cut = cutScreen('€'.repeat(30_000), SCREEN_BOUNDS)
    expect(bytes(cut)).toBeLessThanOrEqual(65_536)
    expect(bytes(cut)).toBeGreaterThan(65_536 - 3)
    expect(cut).not.toContain('\uFFFD')
    expect(cut).toBe('€'.repeat(cut.length))
  })

  it('keeps the ANSI the screen readers expect', () => {
    const cut = cutScreen(CLAUDE_TRUST_PROMPT, SCREEN_BOUNDS)
    expect(cut).toBe(CLAUDE_TRUST_PROMPT)
    expect(screenFor('claude').inspect(cut).dialog).toBe('trust')
  })

  it('SCREEN_BOUNDS is 60 rows, 64 KB and 2 s', () => {
    expect(SCREEN_BOUNDS).toEqual({ rows: 60, bytes: 65_536, timeoutMs: 2_000 })
  })
})

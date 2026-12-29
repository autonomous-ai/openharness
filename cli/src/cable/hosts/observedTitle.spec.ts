import { describe, expect, it } from 'vitest'
import { observedTitle } from './observedTitle.js'

// Joined at run time so no whole fake key sits on one source line (push protection).
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const leaks = (text: string, key: string) =>
  Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))
// Puts KEY at character 57, so a cut at 64 keeps its first 7 characters, too few for any shape to match.
const atCut = (words: string) => `${words.padEnd(56, '.')} ${KEY} and more`

describe('observedTitle', () => {
  it.each([
    ['Tho', 'Tho'],
    ['  Fix \t\n login   screen ', 'Fix login screen'],
    ['x'.repeat(70), 'x'.repeat(64)],
    [`${'x'.repeat(63)}😀tail`, 'x'.repeat(63)],
    [`${'x'.repeat(62)}😀tail`, `${'x'.repeat(62)}😀`],
    [`${'x'.repeat(63)} yz`, 'x'.repeat(63)],
    ['😀'.repeat(40), '😀'.repeat(32)],
    ['Thơ "gà" \\ 数学 🙂', 'Thơ "gà" \\ 数学 🙂'],
  ])('cleans %j to %j', (value, result) => {
    expect(observedTitle(value)).toBe(result)
  })

  it.each([
    '',
    ' \t\n ',
    'Th\u0007o',
    'Th\u007fo',
    'Th\u0000o',
    7,
    null,
    undefined,
    true,
    { text: 'Tho' },
    ['Tho'],
  ])('gives none for %j', (value) => {
    expect(observedTitle(value)).toBeUndefined()
  })

  it.each([
    ['a Claude app title', atCut('Set up the deploy key for staging')],
    ['a Codex thread name', atCut('codex: rotate the OpenAI key')],
    ['an Orca tab title', atCut('Orca · api keys')],
  ])('masks a key before the 64 cut in %s', (_, value) => {
    expect(value.indexOf(KEY)).toBe(57)
    const title = observedTitle(value)
    expect(leaks(title!, KEY)).toBe(false)
    // Cut before the mask the 64 cut goes through.
    expect(title).toBe(value.slice(0, 56))
  })

  it('masks a whole key in a short title', () => {
    expect(observedTitle(`use ${KEY} here`)).toBe('use [secret] here')
  })
})

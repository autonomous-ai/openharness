import { describe, expect, it } from 'vitest'
import { clarifyText, replyAge, replyQuote, replyText, type ReplyCard } from './noticeReply.js'

const NOW = 1_700_000_000_000
const card = (over: Partial<ReplyCard> = {}): ReplyCard => ({
  id: '0a1b2c3d', line: 'Waiting · Merge it? · Suggest: merge', at: NOW - 5 * 60_000, ...over,
})

const CLARIFY = 'Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is '
  + 'going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this '
  + 'right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial '
  + 'this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.'

describe('the text of a reply', () => {
  it("is the person's words, then the notice quoted", () => {
    expect(replyText('Yes, merge it', card(), NOW)).toBe(
      'Yes, merge it\n\nMy reply to your dial notice 0a1b2c3d, asked 5 min ago:\n'
      + '> "Waiting · Merge it? · Suggest: merge"',
    )
  })

  it("keeps the person's words as they are", () => {
    expect(replyText('First.\n"Second" \\ third', card(), NOW)).toBe(
      'First.\n"Second" \\ third\n\nMy reply to your dial notice 0a1b2c3d, asked 5 min ago:\n'
      + '> "Waiting · Merge it? · Suggest: merge"',
    )
  })

  it('is, for Clarify, its fixed text, then the notice quoted', () => {
    expect(clarifyText(card(), NOW)).toBe(
      `${CLARIFY}\n\nYour dial notice 0a1b2c3d, asked 5 min ago:\n> "Waiting · Merge it? · Suggest: merge"`,
    )
  })

  const full = `Waiting · ${'a'.repeat(452)} · Suggest: rebase`

  it('Reply quotes the whole text, 480 letters whole', () => {
    expect([...full]).toHaveLength(480)
    expect(replyText('ok', card({ full }), NOW).endsWith(`> ${JSON.stringify(full)}`)).toBe(true)
  })

  it('Clarify quotes the whole text', () => {
    expect(clarifyText(card({ full }), NOW).endsWith(`> ${JSON.stringify(full)}`)).toBe(true)
  })

  it('a card with none quotes its line, as today', () => {
    expect(replyText('ok', card(), NOW).endsWith('> "Waiting · Merge it? · Suggest: merge"')).toBe(true)
  })

  it('a quote is cut at 480 letters, never 120', () => {
    expect(replyQuote('a'.repeat(600))).toBe(`> ${JSON.stringify(`${'a'.repeat(479)}…`)}`)
  })

  // Diego, 2026-12-01: the question is asked again in the agent's own app, and nothing rings.
  it('says to ring nobody', () => {
    const text = clarifyText(card(), NOW)
    expect(text).not.toContain('ring my dial again')
    expect(text).not.toContain('--waiting')
  })
})

describe('the age of a notice', () => {
  it.each([
    [0, 'just now'],
    [59, 'just now'],
    [59.999, 'just now'],
    [60, '1 min ago'],
    [119, '1 min ago'],
    [120, '2 min ago'],
    [3_599, '59 min ago'],
    [3_600, '1 h ago'],
    [7_199, '1 h ago'],
    [23 * 3_600, '23 h ago'],
    [24 * 3_600, '24 h ago'],
  ])('of %d s is %s', (seconds, age) => {
    expect(replyAge(NOW - seconds * 1_000, NOW)).toBe(age)
  })

  it.each([1, 30_000, 86_400_000])('is just now when the clock was set back by %d ms', (ms) => {
    expect(replyAge(NOW + ms, NOW)).toBe('just now')
  })
})

describe("a notice's line in the prompt", () => {
  // What an app, a terminal or a model may take for the end of a line.
  const LINE_ENDS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u

  const LINES: ReadonlyArray<[name: string, line: string, cleaned: string]> = [
    ['a double quote', 'say "yes"', 'say "yes"'],
    ['a backslash', 'a\\b', 'a\\b'],
    ['a backslash at its end', 'a\\', 'a\\'],
    ['a newline', 'one\ntwo', 'one two'],
    ['a newline that opens a quote of its own', 'one"\n> "two', 'one" > "two'],
    ['a carriage return', 'one\r\ntwo\rthree', 'one two three'],
    ['the end of a paste', 'a\x1b[201~b', 'a [201~b'],
    ['a null, a delete and a C1 control', 'a\x00b\x7fc\x9bd', 'a b c d'],
    ['a next-line control', 'a\u0085b', 'a b'],
    ['a backtick', 'run `ls`', 'run `ls`'],
    ['U+2028', 'one\u2028two', 'one two'],
    ['U+2029', 'one\u2029two', 'one two'],
    ['an RTL mark', 'one\u200ftwo', 'one\u200ftwo'],
    ['half a letter', 'one\ud83dtwo', 'one\ud83dtwo'],
    ['a slash command', '/clear', '/clear'],
    ['a slash command after a newline', '\n/clear', '/clear'],
    ['a shell command', '!rm', '!rm'],
    ['a heading', '# x', '# x'],
    ['a file', '@file', '@file'],
    ['239 bytes of two-byte letters', `${'é'.repeat(119)}a`, `${'é'.repeat(119)}a`],
    ['480 emojis', '😀'.repeat(480), '😀'.repeat(480)],
    ['481 emojis', '😀'.repeat(481), `${'😀'.repeat(479)}…`],
    ['one space', ' ', ''],
  ]

  describe.each([
    { name: 'Voice', first: 'Yes, go on', of: (line: string) => replyText('Yes, go on', card({ line }), NOW) },
    { name: 'Clarify', first: CLARIFY, of: (line: string) => clarifyText(card({ line }), NOW) },
  ])('of $name', ({ first, of }) => {
    it.each(LINES)('is one closed quote on one line: %s', (_, line, cleaned) => {
      const quote = of(line).split('\n').at(-1)!
      expect(quote.slice(0, 3)).toBe('> "')
      expect(quote.at(-1)).toBe('"')
      expect(JSON.parse(quote.slice(2))).toBe(cleaned)
      expect(quote).not.toMatch(/[\u0000-\u001f]/)
      expect(quote).toBe(replyQuote(line))
    })

    it.each(LINES)('the quote is last: %s', (_, line) => {
      const lines = of(line).split(LINE_ENDS)
      expect(lines).toHaveLength(4)
      expect(lines.map((each) => each.startsWith('>'))).toEqual([false, false, false, true])
    })

    it.each(LINES)("the person's words, or Clarify's text, come first: %s", (_, line) => {
      expect(of(line).split(LINE_ENDS)[0]).toBe(first)
    })
  })
})

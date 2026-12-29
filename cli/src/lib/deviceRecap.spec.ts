import { describe, expect, it } from 'vitest'
import { deriveAnswerCard, deriveLongRecap, deriveTurnBody, deriveTurnSummary, extendShortRecap, LONG_RECAP_MAX_BYTES } from './deviceRecap.js'

// An agent outside Harness (in Rex, Orca, a terminal) is heard by its transcript's last answer, which was sent to the dial
// raw: its headline read `**Kết quả**` (2026-11-25).
describe('deriveAnswerCard', () => {
  const answer = '## Kết quả\n\n- **SJC**: 149,1 triệu đồng/lượng\n- `PNJ` tăng nhẹ.\n\nXem [bảng giá](https://example.com).'
  it("cuts the answer as a Harness agent's turn is cut: no markdown in the headline or the text under it", () => {
    const card = deriveAnswerCard(answer)!
    const [recap, body] = deriveTurnSummary(answer)!.split('\n\n')
    expect(card).toEqual({ recap, text: body, fullText: answer })
    for (const shown of [card.recap, card.text]) expect(shown).not.toMatch(/\*\*|`|##|\]\(/)
    expect(card.recap).toContain('SJC: 149,1 triệu đồng/lượng')
  })
  it('none for an answer with no prose', () => {
    expect(deriveAnswerCard('  \n  ')).toBeNull()
  })
})

describe('device recap minimum', () => {
  it.each(['Yes.', 'No.', 'Done.', 'Tests pass.', "It isn't external."])(
    'extends %s with the following explanation', opening => {
      const source = `${opening} The remaining explanation is much longer than the space available below the companion on this display.`
      const recap = deriveTurnSummary(source)!.split('\n\n')[0]
      expect(recap.startsWith(opening + ' ')).toBe(true)
      expect(recap.length).toBeGreaterThanOrEqual(20)
      expect(recap.length).toBeLessThanOrEqual(180)
    })
  it('keeps complete sentences once their combined length is at least 20', () => {
    const opening = 'Fixed. All tests pass.'
    expect(deriveTurnSummary(opening + ' ' + 'Additional explanation '.repeat(8))!.split('\n\n')[0]).toBe(opening)
  })
  it('does not invent text when the entire answer is short', () => {
    expect(deriveTurnSummary('Yes.')!.split('\n\n')[0]).toBe('Yes.')
  })
  it('uses the larger reading area without cutting a complete sentence', () => {
    const source = 'The update is installed. Voice input now sends to the selected agent. The new layout keeps the result in the center.'
    expect(source.length).toBeGreaterThan(80)
    expect(deriveTurnSummary(source)!.split('\n\n')[0]).toBe(source)
    expect(extendShortRecap('The update is installed. Voice input now sends to the selected agent.', source)).toBe(source)
    expect(extendShortRecap('The update is installed. Voice input now sends to the +', source)).toBe(source)
    expect(extendShortRecap('The update is installed.', 'An unrelated update is installed.')).toBe('The update is installed.')
  })
  it('repairs a cached short recap only from its own matching body', () => {
    expect(extendShortRecap('Yes.', 'Yes. The fix is installed.')).toBe('Yes. The fix is installed.')
    expect(extendShortRecap('No.', 'Yes. The fix is installed.')).toBe('No.')
    expect(extendShortRecap('The fix is installed.', 'The fix is installed. All checks passed.')).toBe('The fix is installed. All checks passed.')
  })
})

describe('deriveLongRecap', () => {
  it('strips markdown and collapses whitespace', () => {
    expect(deriveLongRecap('## Kết quả\n\n- **SJC**: 149 triệu\n\n```sh\nls\n```\nDone.')).toBe('Kết quả SJC: 149 triệu Done.')
  })
  it('keeps code and the underscores inside words, and drops only the emphasis around them', () => {
    expect(deriveLongRecap('Name it `MAX_SIZE`, not *max_size*; see __init__ and _this_ word.'))
      .toBe('Name it MAX_SIZE, not max_size; see init and this word.')
    expect(deriveLongRecap('Set AI_AGENT and `__init__.py` stays as it is.')).toBe('Set AI_AGENT and __init__.py stays as it is.')
  })
  it('clips long text at a word boundary with an ellipsis, within the char and byte caps', () => {
    const long = Array.from({ length: 600 }, (_, i) => `từ${i}`).join(' ')
    const out = deriveLongRecap(long)!
    expect(out.length).toBeLessThanOrEqual(1200)
    expect(out.endsWith('…')).toBe(true)
    expect(out.slice(0, -1).endsWith(' ')).toBe(false)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(LONG_RECAP_MAX_BYTES)
  })
  it('drops control characters and lone surrogates, which JSON writes as six bytes each', () => {
    expect(deriveLongRecap('a\x00\x1b\x07b \ud800c\x7f d')).toBe('ab c d')
    expect(deriveLongRecap('\x00\x01')).toBeNull()
    expect(deriveLongRecap('ok 😀 fine')).toBe('ok 😀 fine')
  })
  it('keeps short text whole and returns null for nothing', () => {
    expect(deriveLongRecap('All good.')).toBe('All good.')
    expect(deriveLongRecap('  ')).toBeNull()
  })
})

// #4993: `stripMarkdown`'s line-start `\s*` crossed line breaks, so every line start of a blank run rescanned the rest
// of it: 437 ms for the 8 KB answer of cableSession.spec.ts's restored long text, about 28 s at 64 KB.
describe('whitespace runs (#4993)', () => {
  it.each([['newlines', '\n'], ['spaces', ' ']])(
    'derives the long text of a 64 KB run of %s before the last word in under 200 ms', (_name, ws) => {
      const text = 'The answer.' + ws.repeat(64 * 1024) + 'Its last line a…'
      const started = performance.now()
      const long = deriveLongRecap(text)
      const ms = performance.now() - started
      expect(long).toBe('The answer. Its last line a…')
      expect(ms).toBeLessThan(200)
    })
})

// #4993's sweep, the same shape in the link pattern: `!?\[([^\]]*)\]\([^)]*\)` was retried from every `[` before the
// same `]` (or before a `](` with no `)` after it), each scan running to it: 101 ms for 8 KB of `[`, about 6 s at 64 KB.
describe('runs of link brackets (#4993)', () => {
  it.each([['[', '['], ['[a](', '[a](']])('derives the long text of 64 KB of %s in under 200 ms', (_name, piece) => {
    const text = piece.repeat(64 * 1024 / piece.length)
    const started = performance.now()
    const long = deriveLongRecap(text)
    const ms = performance.now() - started
    expect(long).toBe(text.slice(0, 1199) + '…')
    expect(ms).toBeLessThan(200)
  })
})

describe('derivations against their code at 6bd578ced4 (#4993)', () => {
  // #4993's oracle: the derivations as they were before the line-start patterns stopped crossing line breaks.
  // Remove it only with the property tests below.
  const base = (() => {
    const RECAP_MAX_CHARS = 180
    const RECAP_MIN_CHARS = 20
    const BODY_MAX_CHARS = 250

    function deriveTurnSummary(text: string): string | null {
      const stripped = stripMarkdown(text)
      const body = stripped.replace(/\s+/g, ' ').trim()
      if (!body) return null
      const recap = clip(firstProseOpening(stripped) || body, RECAP_MAX_CHARS, ' +')
      return `${recap}\n\n${deriveTurnBody(text)}`
    }

    function deriveTurnBody(text: string): string {
      return clip(stripMarkdown(text).replace(/\s+/g, ' ').trim(), BODY_MAX_CHARS)
    }

    function deriveAnswerCard(answer: string): { recap: string; text: string; fullText: string } | null {
      const stripped = stripMarkdown(answer)
      const flat = stripped.replace(/\s+/g, ' ').trim()
      if (!flat) return null
      const recap = clip(firstProseOpening(stripped) || flat, RECAP_MAX_CHARS, ' +')
      return { recap, text: deriveTurnBody(answer) || recap, fullText: answer }
    }

    const LONG_RECAP_MAX_CHARS = 1200
    const LONG_RECAP_MAX_BYTES = 3600

    function deriveLongRecap(text: string): string | null {
      const flat = stripMarkdown(text)
        .replace(/[\x00-\x08\x0b\x0e-\x1f\x7f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
        .replace(/\s+/g, ' ').trim()
      let max = LONG_RECAP_MAX_CHARS
      let out = clip(flat, max)
      while (out && Buffer.byteLength(out, 'utf8') > LONG_RECAP_MAX_BYTES) {
        max = Math.floor(max * 0.9)
        out = clip(flat, max)
      }
      return out || null
    }

    function clip(text: string, max: number, marker = '…'): string {
      const t = text.trim()
      if (t.length <= max) return t
      const head = t.slice(0, max - marker.length)
      const space = head.lastIndexOf(' ')
      return `${(space > max * 0.6 ? head.slice(0, space) : head).replace(/[\s,;:–—-]+$/, '')}${marker}`
    }

    function stripMarkdown(text: string): string {
      return text
        .replace(/```[\s\S]*?```/g, '\n')         // fenced code
        .replace(/^\s*\|.*\|\s*$/gm, '')           // table rows
        .replace(/^\s{0,3}#{1,6}\s*/gm, '')        // headings — the marker, not the words
        .replace(/^\s*[-*+]\s+/gm, '')            // bullet markers
        .replace(/^\s*\d+\.\s+/gm, '')            // ordered-list markers
        .replace(/^\s*>\s?/gm, '')                // block quotes
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')  // links and images → their label
        .split(/(`[^`\n]*`)/)
        .map((part) => part.startsWith('`') && part.endsWith('`') && part.length > 1 ? part.slice(1, -1)
          : part.replace(/[*~`]/g, '').replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, ''))
        .join('')
        .replace(/[ \t]+/g, ' ')
        .trim()
    }

    function firstProseOpening(stripped: string): string {
      const candidates: string[] = []
      for (const line of stripped.split(/\n+/)) {
        for (const piece of line.split(/(?<=[.!?])\s+/)) {
          const candidate = piece.trim()
          if (candidate.length < 3 && !BARE_ACKNOWLEDGMENT.test(candidate)) continue
          if (/^[^\p{L}\p{N}]+$/u.test(candidate)) continue   // punctuation or symbols only
          candidates.push(candidate)
        }
      }
      const start = Math.max(0, candidates.findIndex((c) =>
        c.length > LABEL_MAX_CHARS || /[.!?]$/.test(c) || BARE_ACKNOWLEDGMENT.test(c)))
      const opening = candidates.slice(start)
      let prefix = ''
      let complete = ''
      let useful = false
      for (const sentence of opening) {
        const next = prefix ? `${prefix} ${sentence}` : sentence
        if (next.length > RECAP_MAX_CHARS) break
        prefix = next
        useful ||= !BARE_ACKNOWLEDGMENT.test(sentence)
        if (useful && prefix.length >= RECAP_MIN_CHARS && /[.!?]$/.test(sentence)) complete = prefix
      }
      return complete || opening.join(' ').replace(/:$/, '')
    }

    const LABEL_MAX_CHARS = 24
    const BARE_ACKNOWLEDGMENT = /^(?:yes|no|ok|okay|sure|done|right|correct)[.!?]*$/i

    return { deriveTurnSummary, deriveTurnBody, deriveAnswerCard, deriveLongRecap }
  })()
  const current = { deriveTurnSummary, deriveTurnBody, deriveAnswerCard, deriveLongRecap }
  type Derivations = typeof base

  // mulberry32: a fixed seed gives the same corpus on every machine, so a failure is found again by its seed alone.
  function seededRandom(seed: number): () => number {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = Math.imul(a ^ (a >>> 15), a | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  // A failing input is mostly invisible white space: every code unit outside printable ASCII is written as \uXXXX.
  const show = (text: string): string =>
    `"${text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`

  // Every JS white space but the line breaks \r, U+2028 and U+2029; '\n' three times, so blank lines are common.
  const SPACES = ['\n', '\n', '\n', ' ', '\t', '\v', '\f', '\u00a0', '\u1680', '\u2000', '\u200a', '\u202f', '\u205f',
    '\u3000', '\ufeff']
  const MARKERS = ['#', '##', '######', '#######', '-', '*', '+', '>', '1.', '12.', '|', '| a | b |', '```', '`', '**',
    '__', '_', '~~']
  const WORDS = ['word', 'x', 'Done.', 'Yes.', 'Kết quả:', 'Here is what I found:', 'a_b', 'MAX_SIZE', '😀', '\ud800',
    '\x01', '…', '[label](https://example.com)', '![img](u)', 'ThisIsAVeryLongUnbrokenToken/path/to/file.ts',
    'The update is installed and every check passes on all three platforms today.']
  function recapTexts(rand: () => number, count: number): string[] {
    const int = (low: number, high: number) => low + Math.floor(rand() * (high - low + 1))
    const pick = (list: string[]) => list[Math.floor(rand() * list.length)]
    const texts: string[] = []
    for (let i = 0; i < count; i++) {
      const pieces = rand() < 0.1 ? int(200, 499) : int(1, 40)
      let text = ''
      for (let p = 0; p < pieces; p++) {
        const kind = rand()
        if (kind < 0.45) {
          const length = rand() < 0.05 ? int(20, 59) : int(1, 4)
          for (let c = 0; c < length; c++) text += pick(SPACES)
        } else text += pick(kind < 0.7 ? MARKERS : WORDS)
      }
      texts.push(text)
    }
    return texts
  }
  const all = (m: Derivations, t: string) =>
    [m.deriveTurnSummary(t), m.deriveTurnBody(t), m.deriveAnswerCard(t), m.deriveLongRecap(t)] as const
  // The card's fullText is the raw answer by design, so a CRLF answer's differs from its LF form's.
  const derived = (m: Derivations, t: string) => {
    const card = m.deriveAnswerCard(t)
    return [m.deriveTurnSummary(t), m.deriveTurnBody(t), card && [card.recap, card.text], m.deriveLongRecap(t)]
  }

  it('keeps the outputs of a marker indented by white space other than a line break', () => {
    for (const [text, body] of [
      ['Intro line here.\n\u00a0- item one', 'Intro line here. item one'],
      ['Intro line here.\n\u3000- item one', 'Intro line here. item one'],
      ['Intro line here.\n\v- item one', 'Intro line here. item one'],
      ['\ufeff# Heading\nBody text is here.', 'Heading Body text is here.'],
      ['Before.\n| a | b |\u00a0\nAfter.', 'Before. After.'],
    ]) {
      expect(all(current, text), `input ${show(text)}`).toEqual(all(base, text))
      expect(deriveTurnBody(text), `input ${show(text)}`).toBe(body)
    }
  })

  it('derives an answer with CRLF line breaks as its LF form', () => {
    expect(deriveTurnSummary('Results:\r\n- The price rose.')).toBe('The price rose.\n\nResults: The price rose.')
  })

  it.each([['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']])(
    'keeps one extra %s break before a marker in the headline, and the body as today', (_name, sep) => {
      const t = 'Results:' + sep + sep + '- The price rose.'
      expect(deriveTurnSummary(t), show(t)).toBe('Results:' + sep + sep + 'The price rose.\n\nResults: The price rose.')
      expect(base.deriveTurnSummary(t), show(t)).toBe('Results:' + sep + 'The price rose.\n\nResults: The price rose.')
      for (const m of [current, base]) {
        expect(m.deriveTurnBody(t), show(t)).toBe('Results: The price rose.')
        expect(m.deriveLongRecap(t), show(t)).toBe('Results: The price rose.')
      }
    })

  // The body changes where a fence meets a lone break: the fence leaves a `\n`, which the line-start patterns ate, so an
  // inline code span ran across the lone break and kept the `_` in it. Now the `\n` stays and the span ends there, as in
  // the LF form.
  it.each([['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']])(
    'derives the body of a fence after a lone %s break as its LF form does', (_name, sep) => {
      const t = ['Note `x', '```sh', 'ls', '```', '- _y_` done.'].join(sep)
      const lf = t.replaceAll(sep, '\n')
      for (const m of [current, base]) {
        expect(m.deriveTurnBody(lf), show(lf)).toBe('Note x y done.')
        expect(m.deriveLongRecap(lf), show(lf)).toBe('Note x y done.')
      }
      expect(deriveTurnBody(t), show(t)).toBe('Note x y done.')
      expect(deriveLongRecap(t), show(t)).toBe('Note x y done.')
      expect(base.deriveTurnBody(t), show(t)).toBe('Note x _y_ done.')
      expect(base.deriveLongRecap(t), show(t)).toBe('Note x _y_ done.')
    })

  it('matches its code at 6bd578ced4 on 2,000 generated texts with LF line breaks', () => {
    let long = 0
    let none = 0
    for (const t of recapTexts(seededRandom(4993), 2000)) {
      const expected = all(base, t)
      expect(all(current, t), `input ${show(t)}`).toEqual(expected)
      if ((expected[3]?.length ?? 0) > 1000) long++
      if (expected[0] === null) none++
    }
    // The corpus must reach the clip and the empty answer; when a floor fails, change the share of long texts.
    expect(long).toBeGreaterThanOrEqual(20)
    expect(none).toBeGreaterThanOrEqual(20)
  })

  it('matches its code at 6bd578ced4 on every text of up to 5 link brackets, words and line breaks', () => {
    // A link's parts alone and in every order: a `[` with no `]`, a `]` with no `(`, a `](` with no `)`, an image's `!`.
    const pieces = ['[', ']', '(', ')', '!', 'a', '\n']
    let texts = ['']
    for (let length = 1; length <= 5; length++) {
      texts = texts.flatMap((t) => pieces.map((piece) => t + piece))
      for (const t of texts) expect(all(current, t), `input ${show(t)}`).toEqual(all(base, t))
    }
  })

  it('derives the CRLF form of 2,000 generated texts as their LF form', () => {
    for (const t of recapTexts(seededRandom(4993), 2000)) {
      const crlf = t.replaceAll('\n', '\r\n')
      expect(derived(current, crlf), `input ${show(crlf)}`).toEqual(derived(base, t))
    }
  })
})

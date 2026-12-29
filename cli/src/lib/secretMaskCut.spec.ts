/**
 * `maskCut`: a text someone else cut may end in part of a key no shape matches any more, so the run at its cut is
 * dropped before the rest is masked. Every secret here is fake, joined at run time.
 */
import { describe, expect, it } from 'vitest'
import { maskSecrets } from './secretMask.js'
import { cutMasked, maskCut } from './secretMaskCut.js'

// Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const BEARER = 'Authorization: Bearer F4keT0kenF4keT0ken'
const END = fake('-----END ', 'PRIVATE KEY-----')

describe('maskCut', () => {
  it('drops the part of a key at a tail cut', () => {
    expect(maskCut(`use ${KEY.slice(0, 7)}`, { tail: true })).toEqual({ text: 'use', count: 0 })
  })

  it("keeps the cutter's ellipsis", () => {
    expect(maskCut(`use ${KEY.slice(0, 7)}…`, { tail: true }).text).toBe('use…')
  })

  it('masks a run a shape still matches whole, never drops it', () => {
    expect(maskCut(`use ${KEY}`, { tail: true })).toEqual({ text: 'use [secret]', count: 1 })
    // `sk-` and 22 characters still match.
    expect(maskCut('key=' + KEY.slice(0, 25), { tail: true }).text).toBe('key=[secret]')
  })

  it('drops the part of a key at a head cut', () => {
    expect(maskCut(`${KEY.slice(-7)} and more`, { head: true }).text).toBe('and more')
  })

  it('masks the rest', () => {
    expect(maskCut(`${BEARER} then ${KEY.slice(0, 7)}`, { tail: true }).text).toBe('Authorization: Bearer [secret] then')
  })

  it('a text ending in white space drops nothing', () => {
    expect(maskCut('done. ', { tail: true }).text).toBe('done. ')
  })

  it('one run cut mid-key leaves nothing', () => {
    expect(maskCut(KEY.slice(0, 7), { tail: true }).text).toBe('')
    expect(maskCut(`${KEY.slice(0, 7)}…`, { tail: true }).text).toBe('…')
  })

  it('keeps a whole masked key followed by punctuation at a tail cut', () => {
    expect(maskCut(`use ${KEY}.`, { tail: true }).text).toBe('use [secret].')
    expect(maskCut(`key="${KEY}"`, { tail: true }).text).toBe('key="[secret]"')
    expect(maskCut(`run \`${KEY}\`),`, { tail: true }).text).toBe('run `[secret]`),')
  })

  it('keeps a whole masked key after punctuation at a head cut', () => {
    expect(maskCut(`"${KEY}", more`, { head: true }).text).toBe('"[secret]", more')
  })

  it('a head cut inside a private key drops it through its END line', () => {
    expect(maskCut(`AbC123+/xyz\nQwE456==\n${END}\nthen done`, { head: true })).toEqual({ text: 'then done', count: 0 })
  })

  it('its END line may be over two rows', () => {
    expect(maskCut(`AbC123+/xyz\nQwE456==\n${END.replace(' KEY', '\nKEY')}\nthen done`, { head: true })).toEqual({ text: 'then done', count: 0 })
  })

  it('a head cut before a whole private key masks it', () => {
    const pem = fake('-----BEGIN ', 'PRIVATE KEY-----\nAbC123\n', END)
    expect(maskCut(`cut words ${pem} end`, { head: true }).text).toBe('words [secret] end')
  })

  it('no flag is maskSecrets', () => {
    expect(maskCut(`a ${KEY}`, {})).toEqual(maskSecrets(`a ${KEY}`))
  })
})

// #4993: the tail cut's regex retried from every position of a run before the last word, quadratic in the run: about
// 110 ms at 8 KB and 7 s at 64 KB. The bound is far under that, so load alone cannot fail it.
describe('maskCut on whitespace runs (#4993)', () => {
  const RUN = 64 * 1024

  it.each([
    ['newlines', '\n'],
    ['spaces', ' '],
  ])('cuts the tail after a 64 KB run of %s before the last word in under 200 ms', (_, ws) => {
    const run = ws.repeat(RUN)
    const start = performance.now()
    const cut = maskCut('The answer.' + run + 'Its last line a…', { tail: true })
    const ms = performance.now() - start
    expect(cut).toEqual({ text: 'The answer.' + run + 'Its last line…', count: 0 })
    expect(ms).toBeLessThan(200)
  })

  it('keeps a whole masked key after a 64 KB run, in under 200 ms', () => {
    const run = ' '.repeat(RUN)
    const start = performance.now()
    const cut = maskCut('use' + run + KEY + '.', { tail: true })
    const ms = performance.now() - start
    expect(cut).toEqual({ text: 'use' + run + '[secret].', count: 1 })
    expect(ms).toBeLessThan(200)
  })
})

// #4993's oracle: maskCut as it was at 6bd578ced4, its tail cut still the regex. Remove it only with the test below
// that compares against it.
const base = (() => {
  const ELLIPSIS = '…'
  const TAIL_MASKED = /\[secret\][.,;:!?()[\]{}"'`]*$/
  const HEAD_MASKED = /^[.,;:!?()[\]{}"'`]*\[secret\]/
  const PRIVATE_KEY_END = /-----END[A-Z ]*PRIVATE KEY(?: BLOCK)?-----\s*/

  function maskCut(text: string, cut: { head?: boolean; tail?: boolean }): { text: string; count: number } {
    const before = cut.head && text.startsWith(ELLIPSIS) ? ELLIPSIS : ''
    const after = cut.tail && text.endsWith(ELLIPSIS) ? ELLIPSIS : ''
    let body = text.slice(before.length, text.length - after.length)
    let head = cut.head
    const end = head ? PRIVATE_KEY_END.exec(body) : null
    if (end && !body.slice(0, end.index).includes('-----BEGIN')) {
      body = body.slice(end.index + end[0].length)
      head = false
    }
    const { text: masked, count } = maskSecrets(body)
    let rest = masked
    if (head) rest = rest.replace(/^\S+\s*/, (run) => (HEAD_MASKED.test(run) ? run : ''))
    if (cut.tail) rest = rest.replace(/\s*\S+$/, (run) => (TAIL_MASKED.test(run) ? run : ''))
    return { text: before + rest + after, count }
  }

  return { maskCut }
})()

/** mulberry32: the corpus is the same on every run and machine, so a failure is reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** [text] with every code unit outside printable ASCII as `\uXXXX`, so a failing input's invisible white space reads. */
function show(text: string): string {
  return `'${text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}'`
}

// Every code unit JS `\s` matches (the set `String.prototype.trim` removes), line breaks and the BOM included.
const WHITE_SPACE = [
  '\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004',
  '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
  '\ufeff',
]
// Words, keys whole and cut at either end, masks with punctuation, the cutter's ellipsis, surrogates whole and alone,
// and code units JS does not count as white space (U+0085, U+180E, U+200B).
const PIECES = [
  'a', 'word', '.', ',', '"', '`', KEY, KEY.slice(0, 7), KEY.slice(-7), BEARER, '[secret]', '[secret].', '"[secret]",',
  '…', '😀', '\ud83d', '\ude00', '\u0085', '\u180e', '\u200b', fake('-----BEGIN ', 'PRIVATE KEY-----'), END,
  'AbC123+/xyz',
]

function maskTexts(rand: () => number, count: number): string[] {
  const pick = (items: string[]) => items[Math.floor(rand() * items.length)]
  return Array.from({ length: count }, () => {
    let text = rand() < 0.2 ? '…' : ''
    for (let pieces = Math.floor(rand() * 14); pieces > 0; pieces--) {
      if (rand() < 0.45) {
        const length = rand() < 0.05 ? 20 + Math.floor(rand() * 40) : 1 + Math.floor(rand() * 3)
        for (let i = 0; i < length; i++) text += pick(WHITE_SPACE)
      } else {
        text += pick(PIECES)
      }
    }
    return rand() < 0.3 ? text + '…' : text
  })
}

describe('maskCut against its code at 6bd578ced4 (#4993)', () => {
  it('drops nothing from a text ending in any white space', () => {
    for (const t of ['', ' ', 'done. ', 'done.\u00a0', 'a\u3000', 'a\u2028', 'a\ufeff']) {
      expect(maskCut(t, { tail: true }), show(t)).toEqual({ text: t, count: 0 })
      expect(base.maskCut(t, { tail: true }), show(t)).toEqual({ text: t, count: 0 })
    }
  })

  it('drops the last run by code unit, as the regex did', () => {
    const cases: [string, string][] = [
      ['use 😀', 'use'],
      ['use \ud83d', 'use'],
      ['use \ude00', 'use'],
      ['a\u200bb', ''],
      ['  abc', ''],
      ['abc', ''],
      ['a \u0085b', 'a'],
    ]
    for (const [t, kept] of cases) {
      expect(maskCut(t, { tail: true }).text, show(t)).toBe(kept)
      expect(base.maskCut(t, { tail: true }).text, show(t)).toBe(kept)
    }
  })

  it('matches its code at 6bd578ced4 on 2,000 generated texts, cut at the head, the tail, both and neither', () => {
    const cuts: { head?: boolean; tail?: boolean }[] = [{}, { head: true }, { tail: true }, { head: true, tail: true }]
    let dropped = 0
    let keptMask = 0
    let masked = 0
    for (const t of maskTexts(seededRandom(4993), 2000)) {
      for (const cut of cuts) {
        const was = base.maskCut(t, cut)
        expect(maskCut(t, cut), `${JSON.stringify(cut)} ${show(t)}`).toEqual(was)
        if (was.count > 0) masked++
        if (!cut.tail) continue
        if (was.text.length < base.maskCut(t, { ...cut, tail: false }).text.length) dropped++
        else if (/\[secret\][.,;:!?()[\]{}"'`]*…?$/.test(was.text)) keptMask++
      }
    }
    // The corpus reaches each branch of the tail cut often, not once by luck.
    expect(dropped).toBeGreaterThanOrEqual(100)
    expect(keptMask).toBeGreaterThanOrEqual(50)
    expect(masked).toBeGreaterThanOrEqual(100)
  })
})

describe('cutMasked', () => {
  it('keeps a text within its bound whole', () => {
    expect(cutMasked('use [secret] now', 16, '…')).toBe('use [secret] now')
  })

  it('cuts by code point, the ellipsis within the bound', () => {
    expect(cutMasked('🙂'.repeat(10), 5, '…')).toBe(`${'🙂'.repeat(4)}…`)
    expect(cutMasked('🙂'.repeat(10), 5)).toBe('🙂'.repeat(5))
  })

  it('never ends in part of a mask', () => {
    expect(cutMasked('use [secret] now', 8, '…')).toBe('use…')
    expect(cutMasked('use [secret] now', 8)).toBe('use')
    expect(cutMasked('use [secret] now', 12)).toBe('use [secret]')
    expect(cutMasked('use [secret] now', 13, '…')).toBe('use [secret]…')
  })

  it('cuts a bracket that is no mask where it falls', () => {
    expect(cutMasked('a [b] c d e', 4)).toBe('a [b')
  })
})

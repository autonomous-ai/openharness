import { describe, expect, it } from 'vitest'
import { cleanText, cutText, shownLines, shownOneLine, statusWords } from './cleanText.js'

describe('cleanText', () => {
  it('shows no bidi override and no zero-width mark, so one name cannot pass for another (#6008)', () => {
    expect(cleanText('spare\u202Eexe.doc', 40)).toBe('spareexe.doc')
    expect(cleanText('sp\u200Ba\u200Dr\u2060e\uFEFF', 40)).toBe('spare')
  })

  it('never cuts an emoji in half (#6008)', () => {
    expect(cleanText('ab😀c', 3)).toBe('ab')
    expect(cleanText('ab😀c', 4)).toBe('ab😀')
    expect(cutText('ab', -1)).toBe('')
  })

  it('one line: a line break or hidden mark and the white space around it as one space, its own spaces kept, trimmed (#6008)', () => {
    expect(shownOneLine('one\ntwo')).toBe('one two')
    expect(shownOneLine(' \u200B ')).toBe('')
    expect(shownOneLine(' a \u200B b\u2028c ')).toBe('a b c')
    // Its own plain spaces stay: a step's command and its "  (when)".
    expect(shownOneLine('harness wait kid  (until it ends)\nNext: rm')).toBe('harness wait kid  (until it ends) Next: rm')
    expect(shownOneLine('sp\u202Eare\u200B \u200B kid')).toBe('spare kid')
    expect(statusWords(`${' \u202E'.repeat(300)}${'x'.repeat(600)}`)).toBe('x'.repeat(500))
    expect(statusWords(7)).toBe('')
  })

  it('several lines: each shown, a tab as a space, each line break kept (#6008)', () => {
    expect(shownLines('one\u202E\n\u001b[2Jtwo\tthree\r')).toBe('one\n[2Jtwo three')
  })
})

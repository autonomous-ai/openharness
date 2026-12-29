import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screen } from './screen.js'
import { submission } from './submission.js'

/** Claude Code 2.1.358 with pictures in its box (#6162), real screens (__fixtures__/README.md). */
const shown = (name: string, size = '80x24') => readFileSync(new URL(`./__fixtures__/pictures-${name}-2.1.358-${size}.txt`, import.meta.url), 'utf8')
const read = (name: string, prompt = '', size?: string) => submission.read(shown(name, size), prompt)
const pictures = (name: string, size?: string) => read(name, '', size).pictures
const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const WORDS = 'compare these made-up pictures'
/** What was pasted for `two-paste`, and for `two-tall`: that one is short enough to go in as words. */
const LONG = 'a made-up line of fifty letters, one after another. '.repeat(24).trim()
const TALL = `${LONG.slice(0, 780).trim()} the last`

describe('the marks in its box', () => {
  it.each(['80x24', '40x24'])('are read by their numbers, at %s', (size) => {
    expect(pictures('box-empty', size)).toEqual({ marks: [], rest: '' })
    expect(pictures('one', size)).toMatchObject({ marks: [1], rest: '' })
    expect(pictures('ten', size)).toMatchObject({ marks: TEN, rest: '' })
    expect(pictures('two-words', size)).toMatchObject({ marks: [1, 2], rest: expect.stringMatching(/^[0-9a-f]{16}$/) })
  })

  it('are read where a row breaks inside one', () => {
    expect(pictures('ten', '44x24')).toMatchObject({ marks: TEN, rest: '' })
  })

  it.each(['80x24', '40x24'])('leave a person\'s draft before them as it was, at %s', (size) => {
    const alone = pictures('draft-alone', size)!
    expect(alone).toMatchObject({ marks: [], rest: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(pictures('draft-one', size)).toMatchObject({ marks: [1], rest: alone.rest })
    expect(pictures('two-words', size)!.rest).not.toBe(alone.rest)
  })

  // The queue's hint draws its first letter under the cursor and the rest dim: no words of anybody.
  it('are none in the empty box over a queued message, whose own two stand in the conversation', () => {
    expect(pictures('waiting')).toEqual({ marks: [], rest: '' })
  })

  it('are not told where the box shows only the end of what it holds', () => {
    expect(pictures('two-tall', '40x24')).toBeNull()
    for (const name of ['capped-draft-2.1.339-60x40', 'capped-draft-renamed-2.1.339-100x27', 'tall-draft-bypass-2.1.337-60x12']) {
      expect(submission.read(readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8'), '').pictures, name).toBeNull()
    }
  })

  it.each(['80x24', '40x24'])('are not told where the box says that it goes on below, at %s', (size) => {
    const typed = '[Image #][Image #]' + Array.from({ length: 30 }, (_, n) => `made-up line ${n + 1}`).join('\n')
    for (const name of ['over-middle', 'over-top']) {
      expect(read(name, typed, size), name).toMatchObject({ box: 'maybe', pictures: null })
    }
  })

  // 0.3 s after Ctrl+U or Enter the box is drawn under `Waiting for permission…`, the dialog not drawn yet (draft-plan-clearing and
  // -sending, real screens of a plan's dialog). Read as a box, a take-out's wait for the box ends there, and the next message goes
  // into the dialog's gap.
  it('Claude Code\'s frame between a prompt and its permission dialog reads as no box', () => {
    for (const name of ['draft-plan-clearing-2.1.358-80x24', 'draft-plan-sending-2.1.358-80x24']) {
      expect(submission.read(readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8'), ''), name).toMatchObject({ box: 'unreadable', pictures: null })
    }
    expect(pictures('box-empty')).toEqual({ marks: [], rest: '' })
  })

  // What a connected IDE has open stands in the box as a chip: nobody typed it, and it changes as they select something else.
  it.each(['80x24', '40x24'])('are read beside an IDE\'s chip, which is nothing the box holds, at %s', (size) => {
    expect(pictures('ide-box-empty', size)).toMatchObject({ marks: [], rest: '' })
    expect(pictures('ide-one', size)).toMatchObject({ marks: [1], rest: '' })
    expect(pictures('ide-two', size)).toMatchObject({ marks: [1, 2], rest: '' })
    expect(pictures('ide-selected-two', size)).toMatchObject({ marks: [1, 2], rest: '' })
  })
})

describe('a message beside an IDE\'s chip', () => {
  const inPlaceOfTheMark = (text: string, prompt = text) => submission.read(shown('ide-one').replace('[Image #1]', text), prompt)

  it.each(['80x24', '40x24'])('is its own with its marks, whatever the chip says, at %s', (size) => {
    for (const name of ['ide-two', 'ide-selected-two']) {
      expect(read(name, '[Image #][Image #]', size), name).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
      expect(read(name, '[Image #]', size).box, name).toBe('other')
    }
    expect(read('ide-box-empty', '[Image #][Image #]', size)).toMatchObject({ box: 'empty', draft: false, nativeDraft: 'clear' })
  })

  it('is its own with words, and somebody else\'s are not', () => {
    expect(inPlaceOfTheMark(WORDS)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(inPlaceOfTheMark(`[Image #1] ${WORDS}`, '[Image #]' + WORDS)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(inPlaceOfTheMark('half a draft', WORDS)).toMatchObject({ box: 'other', draft: false, nativeDraft: 'clear' })
  })

  // Copied from a screen, say: then it is a part of what was typed.
  it('is its own where it begins with such a chip itself, and no IDE is there', () => {
    const quoted = `[⧉ In notes.md] ${WORDS}`
    expect(submission.read(shown('one').replace('[Image #1]', quoted), quoted)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
  })
})

describe('Backspace under its permission, press by press', () => {
  it.each([['one', '1', '80x24'], ['one', '1', '40x24'], ['two', '3', '80x24'], ['ten', '19', '80x24'], ['ten', '19', '40x24']])(
    'has no box once %s are out, after press %s, at %s, and the permission in its place', (marks, press, size) => {
      const after = `permission-over-${marks}-backspace-${press}`
      expect(read(after, '', size)).toMatchObject({ box: 'unreadable', pictures: null })
      expect(screen.inspect(shown(after, size)).messageHold).toBe('permission_open')
    })

  // Marks alone are a draft the permission waits behind (#6218), to the last press but one.
  it.each([['permission-over-one', '80x24'], ['permission-over-one', '40x24'], ['permission-over-ten', '80x24'], ['permission-over-ten', '40x24'],
    ['permission-over-ten-backspace-6', '80x24'], ['permission-over-two-backspace-2', '80x24']])('holds a message as a draft does while a mark stands: %s, at %s', (name, size) => {
    expect(screen.inspect(shown(name, size)).messageHold).toBe('draft_open')
  })
})

describe('a message with pictures against the box', () => {
  it.each(['80x24', '40x24'])('is its own with its marks and its words, at %s', (size) => {
    expect(read('two-words', '[Image #][Image #]' + WORDS, size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('two-words', `[Image #1] [Image #2] ${WORDS}`, size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('ten', '[Image #][Image #][Image #][Image #][Image #][Image #][Image #][Image #][Image #][Image #]', size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
  })

  it('is not with other marks, or another count of them', () => {
    for (const prompt of [`[Image #7][Image #8]${WORDS}`, `[Image #2][Image #1]${WORDS}`, '[Image #]' + WORDS, '[Image #][Image #][Image #]' + WORDS, WORDS]) {
      expect(read('two-words', prompt).box, prompt).toBe('other')
    }
    expect(read('one', '[Image #][Image #]')).toMatchObject({ box: 'other', draft: false, nativeDraft: 'clear' })
  })

  it.each(['80x24', '40x24'])('could be its own when its words are drawn as a label, at %s', (size) => {
    expect(read('two-paste', '[Image #][Image #]' + LONG, size).box).toBe('maybe')
    expect(read('two-paste', '[Image #]' + LONG, size).box).toBe('other')
    expect(read('two-paste', '[Image #][Image #]' + `${LONG}\n${LONG}`, size).box).toBe('other')
  })

  it('counts the lines of the words alone for a label', () => {
    const lines = Array.from({ length: 24 }, (_, n) => `line ${n + 1} is a made-up line of some fifty letters.`).join('\n')
    expect(read('two-paste-lines', '[Image #][Image #]' + lines).box).toBe('maybe')
    expect(read('two-paste-lines', '[Image #][Image #]' + `${lines}\n`).box).toBe('other')
  })

  it('could be its own in a box too short for its marks, and is never told taken there', () => {
    expect(read('two-tall', '[Image #][Image #]' + TALL, '40x24')).toMatchObject({ box: 'maybe', nativeDraft: 'unreadable' })
    expect(read('two-tall', '[Image #][Image #]another message', '40x24').box).toBe('other')
  })
})

it('quotes one path with spaces and apostrophes as a single paste', () => {
  expect(submission.policy.pictures?.quote("/data/O'Brien's work/picture-01.png")).toBe(String.raw`'/data/O'\''Brien'\''s work/picture-01.png'`)
})

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { withPictures } from '../kit/submission.js'
import { submissionReading } from '../worker/submissionProtocol.js'
import { composerRows } from './composer.js'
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
    expect(pictures('box-empty', size)).toEqual({ marks: [], rest: '', cursor: 0 })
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
    expect(pictures('waiting')).toEqual({ marks: [], rest: '', cursor: 0 })
  })

  it('are not told where the box shows only the end of what it holds', () => {
    expect(pictures('two-tall', '40x24')).toBeNull()
    for (const name of ['capped-draft-2.1.339-60x40', 'capped-draft-renamed-2.1.339-100x27', 'tall-draft-bypass-2.1.337-60x12']) {
      expect(submission.read(readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8'), '').pictures, name).toBeNull()
    }
  })

  it.each(['80x24', '40x24'])('are not told where the box says that it goes on below, at %s', (size) => {
    const typed = withPictures(2, Array.from({ length: 30 }, (_, n) => `made-up line ${n + 1}`).join('\n'))
    for (const name of ['over-middle', 'over-top']) {
      expect(read(name, typed, size), name).toMatchObject({ box: 'maybe', pictures: null })
    }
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
      expect(read(name, withPictures(2, ''), size), name).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
      expect(read(name, withPictures(1, ''), size).box, name).toBe('other')
    }
    expect(read('ide-box-empty', withPictures(2, ''), size)).toMatchObject({ box: 'empty', draft: false, nativeDraft: 'clear' })
  })

  it('is its own with words, and somebody else\'s are not', () => {
    expect(inPlaceOfTheMark(WORDS)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(inPlaceOfTheMark(`[Image #1] ${WORDS}`, withPictures(1, WORDS))).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(inPlaceOfTheMark('half a draft', WORDS)).toMatchObject({ box: 'other', draft: false, nativeDraft: 'clear' })
  })

  // Copied from a screen, say: then it is a part of what was typed.
  it('is its own where it begins with such a chip itself, and no IDE is there', () => {
    const quoted = `[⧉ In notes.md] ${WORDS}`
    expect(submission.read(shown('one').replace('[Image #1]', quoted), quoted)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
  })
})

describe('Backspace under its permission, press by press', () => {
  const seen = (name: string, size?: string) => { const { marks, cursor } = pictures(name, size)!; return { marks: marks.length, cursor } }

  // A mark, then the space before it, which only the cursor's cell tells.
  it('shows each press over two marks', () => {
    expect(['permission-over-two', 'permission-over-two-backspace-1', 'permission-over-two-backspace-2'].map((name) => seen(name)))
      .toEqual([{ marks: 2, cursor: 21 }, { marks: 1, cursor: 11 }, { marks: 1, cursor: 10 }])
  })

  it('shows each press over ten, on whatever row the cursor stands', () => {
    expect(['permission-over-ten', 'permission-over-ten-backspace-1', 'permission-over-ten-backspace-2'].map((name) => seen(name, '40x24').marks)).toEqual([10, 9, 9])
    for (const [size, presses] of [['80x24', ['', '-backspace-1', '-backspace-2', '-backspace-5', '-backspace-6']], ['40x24', ['', '-backspace-1', '-backspace-2']]] as const) {
      const cells = presses.map((press) => seen(`permission-over-ten${press}`, size).cursor!)
      expect(cells, size).toEqual([...new Set(cells)].sort((one, other) => other - one))
    }
    // The space it wrapped at keeps a row of its own: the cursor stands two cells in from the edge, under the marks.
    expect(seen('permission-over-ten-backspace-5')).toEqual({ marks: 7, cursor: 80 })
    expect(seen('permission-over-ten-backspace-6')).toEqual({ marks: 7, cursor: 76 })
  })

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

// The protocol's check would throw the whole reading away for a cell below the first, a message's without pictures too.
it.each([['the prompt\'s own sign', '\u001b[7m❯\u001b[27m half'], ['the blank behind it', '❯\u001b[7m \u001b[27mhalf']])('tells no cursor where %s is drawn reversed', (_what, row) => {
  const rule = '─'.repeat(40), capture = ['● Done.', '', rule, row, rule, '  ? for shortcuts'].join('\n')
  expect(composerRows(capture)).toMatchObject({ rows: ['half'], cursor: null })
  const reading = submission.read(capture, 'half')
  expect(reading).toMatchObject({ box: 'own', draft: true, pictures: { marks: [], cursor: null } })
  expect(submissionReading(reading)).toBe(true)
})

describe('a message with pictures against the box', () => {
  it.each(['80x24', '40x24'])('is its own with its marks and its words, at %s', (size) => {
    expect(read('two-words', withPictures(2, WORDS), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('two-words', `[Image #1] [Image #2] ${WORDS}`, size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('ten', withPictures(10, ''), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
  })

  it('is not with other marks, or another count of them', () => {
    for (const prompt of [`[Image #7][Image #8]${WORDS}`, `[Image #2][Image #1]${WORDS}`, withPictures(1, WORDS), withPictures(3, WORDS), WORDS]) {
      expect(read('two-words', prompt).box, prompt).toBe('other')
    }
    expect(read('one', withPictures(2, ''))).toMatchObject({ box: 'other', draft: false, nativeDraft: 'clear' })
  })

  it.each(['80x24', '40x24'])('could be its own when its words are drawn as a label, at %s', (size) => {
    expect(read('two-paste', withPictures(2, LONG), size).box).toBe('maybe')
    expect(read('two-paste', withPictures(1, LONG), size).box).toBe('other')
    expect(read('two-paste', withPictures(2, `${LONG}\n${LONG}`), size).box).toBe('other')
  })

  it('counts the lines of the words alone for a label', () => {
    const lines = Array.from({ length: 24 }, (_, n) => `line ${n + 1} is a made-up line of some fifty letters.`).join('\n')
    expect(read('two-paste-lines', withPictures(2, lines)).box).toBe('maybe')
    expect(read('two-paste-lines', withPictures(2, `${lines}\n`)).box).toBe('other')
  })

  it('could be its own in a box too short for its marks, and is never told taken there', () => {
    expect(read('two-tall', withPictures(2, TALL), '40x24')).toMatchObject({ box: 'maybe', nativeDraft: 'unreadable' })
    expect(read('two-tall', withPictures(2, 'another message'), '40x24').box).toBe('other')
  })
})

it('takes pictures one right after another', () => {
  expect(submission.policy.pictures).toEqual({ apartMs: 0, dropsKeys: false })
})

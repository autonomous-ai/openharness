import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { withPictures } from '../kit/submission.js'
import { submission } from './submission.js'

/** Codex 0.180.0 with pictures in its box (#6162), real screens (__fixtures__/README.md). */
const shown = (name: string, size = '80x24') => readFileSync(new URL(`./__fixtures__/pictures-${name}-0.180.0-${size}.txt`, import.meta.url), 'utf8')
const read = (name: string, prompt = '', size?: string) => submission.read(shown(name, size), prompt)
const pictures = (name: string, size?: string) => read(name, '', size).pictures
const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const WORDS = 'compare these made-up pictures'
/** What was pasted for `two-paste`, and for `two-tall`: that one is short enough to go in as words. */
const LONG = 'a made-up line of fifty letters, one after another. '.repeat(24).trim()
const TALL = `${LONG.slice(0, 780).trim()} the last`

describe('the marks in its box', () => {
  it.each(['80x24', '40x24'])('are read by their numbers, at %s, no cursor drawn', (size) => {
    expect(pictures('box-empty', size)).toEqual({ marks: [], rest: '', cursor: null })
    expect(pictures('one', size)).toEqual({ marks: [1], rest: '', cursor: null })
    // The eighth is wrapped inside at 80 columns, the fourth at 40.
    expect(pictures('ten', size)).toEqual({ marks: TEN, rest: '', cursor: null })
  })

  it.each(['80x24', '40x24'])('are read with nothing of the person\'s in its status line, at %s', (size) => {
    expect(pictures('no-status-box-empty', size)).toEqual({ marks: [], rest: '', cursor: null })
    expect(pictures('no-status-one', size)).toEqual({ marks: [1], rest: '', cursor: null })
    expect(read('no-status-two-words', withPictures(2, WORDS), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending', pictures: { marks: [1, 2] } })
  })

  // The footer shows the thread's title, which begins with the marks of its first message: `[Image #1][Image #2]compare…`.
  it.each(['80x24', '40x24'])('are the box\'s alone, never the footer\'s, at %s', (size) => {
    for (const name of ['back-after-esc', 'back-after-no']) {
      expect(pictures(name, size), name).toEqual({ ...pictures('two-words', size), marks: [1, 2] })
      expect(read(name, withPictures(2, WORDS), size).box, name).toBe('own')
    }
    const titled = shown('box-empty', size).replace('~/work', '~/work · [Image #1][Image #2]compare these made-up pi…')
    expect(titled).not.toBe(shown('box-empty', size))
    expect(submission.read(titled, withPictures(2, ''))).toMatchObject({ box: 'empty', draft: false, nativeDraft: 'clear', pictures: { marks: [], rest: '' } })
  })

  it.each(['80x24', '40x24'])('leave a person\'s draft before them as it was, at %s', (size) => {
    const alone = pictures('draft-alone', size)!
    expect(alone).toMatchObject({ marks: [], rest: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(pictures('draft-one', size)).toMatchObject({ marks: [1], rest: alone.rest })
  })

  it.each(['80x24', '40x24'])('are none where the clipboard held a stranger\'s words, at %s', (size) => {
    expect(pictures('clipboard-words', size)).toMatchObject({ marks: [], rest: expect.stringMatching(/^[0-9a-f]{16}$/) })
  })

  // Codex puts a space behind a mark it made of a pasted path. The first Backspace takes it and changes nothing on screen.
  it('stay the same as a press takes the space behind one made of a path: no reading can count that press', () => {
    expect(pictures('path')).toEqual({ marks: [1], rest: '', cursor: null })
    expect(pictures('path-backspace-1')).toEqual(pictures('path'))
  })

  // Its `›` then stands on the first row still in sight, as if the box began there; only its footer is gone.
  it('are not told where the box is taller than the pane', () => {
    expect(pictures('two-tall', '40x24')).toBeNull()
  })

  it.each(['80x24', '40x24'])('are out of sight while an approval stands in the box\'s place, and there after its Esc, at %s', (size) => {
    expect(pictures('approval-over-one', size)).toBeNull()
    expect(pictures('approval-over-one-esc', size)).toEqual({ marks: [1], rest: '', cursor: null })
  })
})

describe('a message with pictures against the box', () => {
  it.each(['80x24', '40x24'])('is its own with its marks and its words, at %s', (size) => {
    expect(read('two-words', withPictures(2, WORDS), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('two-words', `[Image #1][Image #2]${WORDS}`, size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('ten', withPictures(10, ''), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
  })

  it('is not with other marks, or another count of them', () => {
    for (const prompt of [`[Image #7][Image #8]${WORDS}`, withPictures(1, WORDS), withPictures(3, WORDS), WORDS]) {
      expect(read('two-words', prompt).box, prompt).toBe('other')
    }
    expect(read('one', withPictures(2, ''))).toMatchObject({ box: 'other', draft: false, nativeDraft: 'clear' })
  })

  it.each(['80x24', '40x24'])('is its own when its label counts the words behind the marks, at %s', (size) => {
    expect(read('two-paste', withPictures(2, LONG), size)).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending' })
    expect(read('two-paste', withPictures(2, `${LONG}.`), size)).toMatchObject({ box: 'other', draft: false })
    expect(read('two-paste', withPictures(1, LONG), size).box).toBe('other')
  })

  it('could be its own in a box too short for its marks, and is never told taken there', () => {
    expect(read('two-tall', withPictures(2, TALL), '40x24')).toMatchObject({ box: 'maybe', nativeDraft: 'unreadable' })
    expect(read('two-tall', withPictures(2, 'another message'), '40x24').box).toBe('other')
  })
})

it('takes no picture within 300 ms of the last, nor while it starts', () => {
  expect(submission.policy.pictures).toEqual({ apartMs: 300, dropsKeys: true })
})

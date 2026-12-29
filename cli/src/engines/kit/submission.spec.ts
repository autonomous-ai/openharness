import { describe, expect, it } from 'vitest'
import { heldBefore, picturesBehind, sentBehind } from './submission.js'

/** Which turn a message with pictures is (#6162). What the engines record is read from real rows in lib/sessionInput.spec.ts. */
const kept = (name: string) => `/data/pasted/file-1b4e28ba-${name}`

/** How many pictures a message carries: its caller knows, and passes it. */
const count = (sent: string) => sent.split('[Image #]').length - 1

describe('a message with pictures behind what its box already held', () => {
  it.each([
    ['a draft', 'a draft [Image #1] [Image #2] run', '[Image #][Image #]run'],
    // Neither engine puts a blank between a draft and the mark behind it.
    ['a draft with no blank at its end', 'a draft[Image #1][Image #2]run', '[Image #][Image #]run'],
    ['a picture of the person\'s', '[Image #1] [Image #2] run', '[Image #]run'],
    ['a picture of the person\'s, and ours alone', '[Image #1][Image #2]', '[Image #]'],
    ['a draft, the words inside Claude Code\'s marks around a paste', 'a draft [Image #1]\n\n<pasted_content id="1c18">\nrun\n</pasted_content id="1c18">\n', '[Image #]run'],
  ])('is sent: %s', (_held, prompt, sent) => {
    expect(sentBehind(prompt, sent, count(sent))).toBe(true)
  })

  it.each([
    ['fewer pictures', '[Image #1] run', '[Image #][Image #]run'],
    ['no picture', 'a draft run', '[Image #]run'],
    ['other words', 'a draft [Image #1] walk', '[Image #]run'],
    ['words between its pictures and its own', 'a draft [Image #1] never run', '[Image #]run'],
    ['words behind it', 'a draft [Image #1] run, or not', '[Image #]run'],
    // One picture at the end of a prompt may be anyone's: said to be sent, one lost would never be seen again.
    ['a prompt that ends in a picture, which may be the person\'s own', 'what is this? [Image #1]', '[Image #]'],
  ])('is not known: %s', (_other, prompt, sent) => {
    expect(sentBehind(prompt, sent, count(sent))).toBe(false)
  })

  it('stands behind just what comes before its first picture', () => {
    expect(heldBefore('a draft [Image #1] [Image #2] run', '[Image #][Image #]run', 2)).toBe('a draft ')
    expect(heldBefore('[Image #1] [Image #2] run', '[Image #]run', 1)).toBe('[Image #1] ')
    expect(heldBefore('[Image #1] run', '[Image #]run', 1)).toBe('')
    expect(heldBefore('[Image #1] run', '[Image #][Image #]run', 2)).toBeNull()
    expect(heldBefore('a draft run', 'run')).toBe('a draft ')
  })
})

// An engine reads a command only at the start of its box: its pictures go behind its words.
describe('a command with pictures', () => {
  it('stands behind what comes before its words, its marks right behind them', () => {
    expect(heldBefore('/review this [Image #1]', '/review this[Image #]', 1)).toBe('')
    expect(heldBefore('/review [Image #1] [Image #2]', '/review[Image #][Image #]', 2)).toBe('')
    expect(heldBefore('$skill go\n[Image #1]', '$skill go[Image #]', 1)).toBe('')
    expect(heldBefore('/review this', '/review this[Image #]', 1)).toBeNull()
    expect(heldBefore('/review this [Image #1] and more', '/review this[Image #]', 1)).toBeNull()
    expect(heldBefore('/review this [Image #1]', '/review this[Image #][Image #]', 2)).toBeNull()
    expect(heldBefore('[Image #1] /review this', '/review this[Image #]', 1)).toBeNull()
  })

  it('is sent behind pictures its box held', () => {
    expect(sentBehind('[Image #1] /review this [Image #2]', '/review this[Image #]', 1)).toBe(true)
    expect(sentBehind('a draft /review this', '/review this[Image #]', 1)).toBe(false)
  })
})

// Only a message that carries pictures is read for marks: anyone may type one, or a path an engine makes a mark of.
describe('a message without pictures', () => {
  it.each([
    ['a kept file named as a picture, alone', '[Image #1]', kept('logo.png')],
    ['a kept file, a picture of the person\'s before it', '[Image #1] [Image #2]', kept('logo.png')],
    ['two kept files, and nothing else', '[Image #1] [Image #2]', `${kept('logo.png')}\n${kept('photo.JPG')}`],
    ['a mark the person typed, a few letters behind a draft', 'a draft[Image #3]ok', '[Image #3]ok'],
  ])('is judged as before: %s', (_what, prompt, sent) => {
    expect(sentBehind(prompt, sent)).toBe(false)
  })

  it('stands behind what comes before its words, marks and all', () => {
    expect(heldBefore('a draft [Image #3] run', '[Image #3] run')).toBe('a draft ')
    expect(heldBefore('[Image #1] [Image #3] run', '[Image #3] run')).toBe('[Image #1] ')
    expect(sentBehind('a draft [Image #3] look at this', '[Image #3] look at this')).toBe(true)
  })
})

// Both engines make a mark of a picture's path that is all of a paste, and leave one under words as text (2.1.358, 0.180.0).
describe('a kept file named as a picture, behind a message\'s pictures', () => {
  it.each([
    ['alone', '[Image #1][Image #2]', '[Image #]' + kept('logo.png')],
    ['two, a picture of the person\'s before them', '[Image #1] [Image #2] [Image #3] [Image #4]', `[Image #]${kept('a logo.PNG')}\n${kept('b.jpeg')}`],
    ['three, a blank line behind them', '[Image #1][Image #2][Image #3][Image #4]', `[Image #]${kept('a.png')}\n${kept('b.jpeg')}\n${kept('c.webp')}\n`],
    ['on Windows', '[Image #1][Image #2]', '[Image #]C:\\data\\pasted\\file-3f9a1c07-logo.gif'],
  ])('is sent as a mark in its place: %s', (_how, prompt, sent) => {
    expect(sentBehind(prompt, sent, 1)).toBe(true)
  })

  it.each([
    ['no mark for it', '[Image #1] Use this logo', `[Image #]Use this logo\n${kept('logo.png')}`],
    ['under words, where its path stays', '[Image #1] [Image #2] Use this logo', `[Image #]Use this logo\n${kept('logo.png')}`],
    ['not named as a picture', '[Image #1][Image #2]', '[Image #]' + kept('notes.txt')],
    ['beside one that is not', '[Image #1][Image #2][Image #3]', `[Image #]${kept('notes.txt')}\n${kept('logo.png')}`],
    ['fewer marks than files', '[Image #1][Image #2]', `[Image #]${kept('logo.png')}\n${kept('photo.jpg')}`],
    ['no mark behind the picture', '[Image #1]', '[Image #]' + kept('logo.png')],
    ['a file nobody kept', '[Image #1][Image #2]', '[Image #]/data/logo.png'],
    ['a kept file\'s name alone, or in words', '[Image #1][Image #2]', '[Image #]see file-1b4e28ba-logo.png'],
    ['a folder named as a kept file', '[Image #1][Image #2]', '[Image #]/data/file-1b4e28ba-logo.png/notes'],
    ['words under it', '[Image #1][Image #2]', `[Image #]${kept('logo.png')}\nrun it`],
    ['a prompt that ends in a picture, which may be the person\'s own', 'what is this? [Image #1][Image #2]', '[Image #]' + kept('logo.png')],
  ])('is not known: %s', (_how, prompt, sent) => {
    expect(sentBehind(prompt, sent, count(sent))).toBe(false)
  })
})

describe('the marks behind a command\'s words', () => {
  it('are counted from the end, however many stand before other words', () => {
    expect(picturesBehind('/review this[Image #][Image #]')).toEqual({ words: '/review this', count: 2 })
    expect(picturesBehind('/review [Image #1][Image #]')).toEqual({ words: '/review [Image #1]', count: 1 })
    for (const none of ['', '[Image #]', '/review', 'words[Image #]', '/review[Image #] on']) expect(picturesBehind(none)).toBeNull()
    const started = performance.now()
    expect(picturesBehind(`/review ${'[Image #]'.repeat(60_000)} on`)).toBeNull()
    expect(performance.now() - started).toBeLessThan(500)
  })
})

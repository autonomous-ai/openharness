import { describe, expect, it } from 'vitest'
import { heldBefore, sentBehind, withPictures } from './submission.js'

/** Which turn a message with pictures is (#6162). What the engines record is read from real rows in lib/sessionInput.spec.ts. */
const kept = (name: string) => `/data/pasted/file-1b4e28ba-${name}`

describe('a message with pictures behind what its box already held', () => {
  it.each([
    ['a draft', 'a draft [Image #1] [Image #2] run', withPictures(2, 'run')],
    // Neither engine puts a blank between a draft and the mark behind it.
    ['a draft with no blank at its end', 'a draft[Image #1][Image #2]run', withPictures(2, 'run')],
    ['a picture of the person\'s', '[Image #1] [Image #2] run', withPictures(1, 'run')],
    ['a picture of the person\'s, and ours alone', '[Image #1][Image #2]', withPictures(1, '')],
    ['a draft, and ours alone, by its number', 'a draft [Image #3]', '[Image #3]'],
    ['a draft, the words inside Claude Code\'s marks around a paste', 'a draft [Image #1]\n\n<pasted_content id="1c18">\nrun\n</pasted_content id="1c18">\n', withPictures(1, 'run')],
  ])('is sent: %s', (_held, prompt, sent) => {
    expect(sentBehind(prompt, sent)).toBe(true)
  })

  it.each([
    ['fewer pictures', '[Image #1] run', withPictures(2, 'run')],
    ['no picture', 'a draft run', withPictures(1, 'run')],
    ['other words', 'a draft [Image #1] walk', withPictures(1, 'run')],
    ['words between its pictures and its own', 'a draft [Image #1] never run', withPictures(1, 'run')],
    ['another picture, by its number', 'a draft [Image #1] run', '[Image #2]run'],
    ['words behind it', 'a draft [Image #1] run, or not', withPictures(1, 'run')],
    // One picture at the end of a prompt may be anyone's: said to be sent, one lost would never be seen again.
    ['a prompt that ends in a picture, which may be the person\'s own', 'what is this? [Image #1]', withPictures(1, '')],
  ])('is not known: %s', (_other, prompt, sent) => {
    expect(sentBehind(prompt, sent)).toBe(false)
  })

  it('stands behind just what comes before its first picture', () => {
    expect(heldBefore('a draft [Image #1] [Image #2] run', withPictures(2, 'run'))).toBe('a draft ')
    expect(heldBefore('[Image #1] [Image #2] run', withPictures(1, 'run'))).toBe('[Image #1] ')
    expect(heldBefore('[Image #1] run', withPictures(1, 'run'))).toBe('')
    expect(heldBefore('[Image #1] run', withPictures(2, 'run'))).toBeNull()
    expect(heldBefore('a draft run', 'run')).toBe('a draft ')
  })
})

// Both engines make a mark of a picture's path that is all of a paste, and leave one under words as text (2.1.358, 0.180.0).
describe('a kept file named as a picture', () => {
  it.each([
    ['alone', '[Image #1]', kept('logo.png')],
    ['alone behind a picture', '[Image #1][Image #2]', withPictures(1, kept('logo.png'))],
    ['alone, a picture of the person\'s before it', '[Image #1] [Image #2]', kept('logo.png')],
    ['two, and nothing else', '[Image #1] [Image #2]', `${kept('logo.png')}\n${kept('photo.JPG')}`],
  ])('is sent as a mark in its place: %s', (_how, prompt, sent) => {
    expect(sentBehind(prompt, sent)).toBe(true)
  })

  it.each([
    ['no mark for it', 'Use this logo', `Use this logo\n${kept('logo.png')}`],
    ['under words, where its path stays', '[Image #1] Use this logo', `Use this logo\n${kept('logo.png')}`],
    ['not named as a picture', '[Image #1]', kept('notes.txt')],
    ['beside one that is not', '[Image #1]', `${kept('notes.txt')}\n${kept('logo.png')}`],
    ['fewer marks than files', '[Image #1]', `${kept('logo.png')}\n${kept('photo.jpg')}`],
    ['no mark behind the picture', '[Image #1]', withPictures(1, kept('logo.png'))],
    ['a file nobody kept', '[Image #1]', '/data/logo.png'],
    ['a prompt that ends in a picture, which may be the person\'s own', 'what is this? [Image #1]', kept('logo.png')],
  ])('is not known: %s', (_how, prompt, sent) => {
    expect(sentBehind(prompt, sent)).toBe(false)
  })
})

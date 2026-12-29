import { expect, it } from 'vitest'
import { FEELINGS, openFeelings } from './feeling.js'

it('is taken off the words, and put back for the voice alone', () => {
  const feelings = openFeelings()
  const words = feelings.words('[playful] Site is live, and it sells. [concerned] Docs has failed twice.')
  expect(words).toBe('Site is live, and it sells. Docs has failed twice.')
  expect(feelings.aloud(words)).toEqual({ text: '[playful] Site is live, and it sells. [concerned] Docs has failed twice.', feeling: 'concerned' })
  // Also when only a part of it is said, and in pieces: each piece begins with what it is said in.
  expect(feelings.aloud('Site is live, and it sells.')).toEqual({ text: '[playful] Site is live, and it sells.', feeling: 'playful' })
  expect(feelings.aloud('The orders came in.', 'playful')).toEqual({ text: '[playful] The orders came in.', feeling: 'playful' })
  for (const feeling of FEELINGS) expect(feelings.aloud(feelings.words(`[${feeling}] Well.`)).text).toBe(`[${feeling}] Well.`)
})

it('is one of a few, and what else stands in brackets is gone', () => {
  const feelings = openFeelings()
  for (const text of ['[laughs loudly] It is live.', '[Whispers] It is live.', '[secret] It is live.']) {
    expect(feelings.words(text)).toBe('It is live.')
    expect(feelings.aloud('It is live.').text).toBe('[cheerful] It is live.')
  }
  expect(feelings.aloud(feelings.words('[Calm] It is live.')).text).toBe('[calm] It is live.')
})

it('fits what is said: bad news is never cheerful, and a question is curious', () => {
  const feelings = openFeelings()
  expect(feelings.aloud(feelings.words('[cheerful] The build failed again.')).text).toBe('[concerned] The build failed again.')
  expect(feelings.aloud(feelings.words('[excited] Site is live. The mail is stuck.')).text).toBe('[excited] Site is live. [concerned] The mail is stuck.')
  expect(feelings.aloud(feelings.words('[happy] Nothing failed today.')).text).toBe('[happy] Nothing failed today.')
  expect(feelings.aloud('Open it tonight?').text).toBe('[curious] Open it tonight?')
  expect(feelings.aloud('Bản dựng bị lỗi rồi.').text).toBe('[concerned] Bản dựng bị lỗi rồi.')
  expect(feelings.aloud('')).toEqual({ text: '' })
})

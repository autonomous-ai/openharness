import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { DIAL_USAGE_METRICS, DIAL_VOICE_FAILURES } from './dialUsage.js'

// The CLI's devices and gateway name what they count from their copy; the report route takes only names from this one.
it('keeps the client and server dial vocabulary identical', () => {
  expect(readFileSync(new URL('../../../cli/src/lib/dialUsageContract.ts', import.meta.url), 'utf8'))
    .toBe(readFileSync(new URL('./dialUsage.ts', import.meta.url), 'utf8'))
})

// #6372: the causes a CLI sends once it tells speech from silence; the two of the older check stay for the CLIs before it.
it.each(['too_short', 'silent', 'speech_no_words', 'no_speech', 'no_words'])('names a voice failed %s', (cause) => {
  expect(DIAL_VOICE_FAILURES).toContain(cause)
  expect(DIAL_USAGE_METRICS).toContain(`dial_voice_failed_${cause}`)
})

// #6459: a tap on a card of an agent no list holds opens nothing, and is no failed open.
it('names a tap on a card of an agent no list holds', () => {
  expect(DIAL_USAGE_METRICS).toContain('dial_open_unlisted')
})

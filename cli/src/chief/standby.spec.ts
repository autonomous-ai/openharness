import { expect, it } from 'vitest'
import { openFeelings } from './brain/feeling.js'
import { SAID } from './brain/speech.js'
import { STANDBY } from './standby.js'

it('has each sentence just as the devices are given it, so that its sound is found again', () => {
  for (const all of Object.values(STANDBY)) {
    expect(new Set(all).size).toBe(all.length)
    for (const text of all) { const feelings = openFeelings(); expect(feelings.aloud(feelings.words(text)).text).toBe(text) }
  }
  expect(STANDBY.en).toContain(SAID.away.en)
})

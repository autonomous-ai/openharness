/** Always voice, never UI: Chief is talked to like a person, and not used like a device (2026-12-30). Nothing that Chief says by code, or an agent on its line, asks
 *  them to tap, press or swipe, or to look at a screen. */
import { expect, it } from 'vitest'
import { STANDBY } from '../standby.js'
import { OWN } from './line/says.js'
import { OF_ITSELF_SAID } from './opening.js'
import { leftSaid, thoseSaid } from './picking.js'
import { prompt } from './prompts.js'
import { hardToSay, SAID } from './speech.js'
import { KEPT_SAID } from './testing/onScreen.js'

const HAND_OR_EYE = /\b(?:tap|press|swipe|touch|click|button|keyboard)\b|\bhold (?:it|the light)\b|\byour (?:\w+ )?screen\b|\b(?:look|see) (?:at|on|before)\b|chạm|bấm|nhấn|vuốt|giữ đèn|trên màn hình|\bxem (?:lại|trên|ở)\b/iu
const TONGUES = ['en', 'vi'] as const

it('nothing that is said by code asks for a hand or an eye', () => {
  const all = [
    ...Object.values(SAID).flatMap((one) => Object.values(one)), ...Object.values(STANDBY).flat(), ...OF_ITSELF_SAID, ...Object.values(OWN).flatMap((one) => Object.values(one)),
    ...TONGUES.flatMap((tongue) => [leftSaid(1, true, tongue), leftSaid(3, false, tongue), thoseSaid(3, 0, tongue), thoseSaid(3, 4, tongue), hardToSay('Docs', tongue)]),
  ]
  expect(all.length).toBeGreaterThan(100)
  // What is open on an agent's own screen is told, and nothing asked for: a form of several questions at once can be answered nowhere else.
  const its = [...[OWN.keyboard, OWN.screen].flatMap((one) => Object.values(one)), ...KEPT_SAID]
  expect(all.filter((one) => HAND_OR_EYE.test(one) && !its.includes(one))).toEqual([])
})

// Its list of how he works stays, for who asks: a join had once taken a day's work out of a prompt with no spec red.
it('and the model of the talk is told so, before it reads how he works', () => {
  const talk = prompt('talk'), rule = talk.indexOf('Never ask them to tap, press, swipe or look at a screen: say it, or ask it.')
  expect(rule).toBeGreaterThan(-1)
  expect(rule).toBeLessThan(talk.indexOf('They talk to you as to a person'))
})

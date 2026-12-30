import { expect, it } from 'vitest'
import { dialHeard } from './dialHeard.js'

// The words are the firmware's: last_words.c of the round dial, and of the Pro and the Max.
it.each([
  ['PANIC', 'crash'], ['INTERRUPT WATCHDOG', 'crash'], ['TASK WATCHDOG', 'crash'], ['WATCHDOG', 'crash'], ['CPU LOCKUP', 'crash'],
  ['power-on', 'power'], ['BROWNOUT', 'power'],
  ['software (esp_restart)', 'restart'], ['usb', 'restart'], ['external pin', 'restart'], ['deep sleep', 'restart'], ['sdio', 'restart'], ['jtag', 'restart'],
  ['unknown', undefined], ['a word of a later firmware', undefined],
])('reads the reset reason %s as %s', (word, reset) => {
  for (const level of ['I', 'W']) expect(dialHeard(`${level} (2321) boot: reset reason: ${word}`)).toEqual({ up: 2321, reset })
})

it('reads how long the dial has been up from any other line', () => {
  expect(dialHeard('I (2320) pro_cable: session up: A Mac')).toEqual({ up: 2320 })
  expect(dialHeard('I (603160) ram: glass sleeps=lock:2,button:0')).toEqual({ up: 603160 })
})

it('takes a reason replayed from the start before for no reason of this one', () => {
  expect(dialHeard('W (2511) boot: last: I (2321) boot: reset reason: power-on')).toEqual({ up: 2511 })
})

it.each(['', 'reset reason: PANIC', 'E: no time', 'I (x) boot: reset reason: PANIC', ' I (5) boot: reset reason: PANIC'])('reads nothing from %j', (line) => {
  expect(dialHeard(line)).toBeUndefined()
})

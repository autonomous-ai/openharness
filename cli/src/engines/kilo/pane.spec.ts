/** Kilo's pane, read off real screens of 7.8.40 (`__fixtures__/`, cleaned): it draws OpenCode's `┃` box. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'

const fixture = (name: string): string => readFileSync(new URL(`./__fixtures__/${name}-7.8.40-110x34.txt`, import.meta.url), 'utf8')
const read = (capture: string) => {
  const { pane, teamHold, messageHold } = legacyScreen('kilo', capture)
  return { pane, teamHold, messageHold }
}
const IDLE = { pane: { idle: true, plan: false, dialog: false, draft: false }, teamHold: null, messageHold: null }
const DRAFT = { pane: { idle: false, plan: false, dialog: false, draft: true }, teamHold: 'team_waiting_draft', messageHold: null }
const PLACEHOLDER = '\u001b[38;2;166;160;155mAsk anything... "Fix broken tests"'

describe('Kilo\'s pane', () => {
  it('is idle on its first screen, a placeholder in its box', () => {
    expect(read(fixture('first'))).toEqual(IDLE)
  })

  it('holds a draft', () => {
    expect(read(fixture('draft'))).toEqual(DRAFT)
  })

  it.each([
    ['working'],
    // Waiting for the network, whose words leave no room: `esc interrupt` is broken onto two rows.
    ['no-network'],
  ])('waits while a turn runs, `esc interrupt` under its box (%s)', (name) => {
    expect(read(fixture(name))).toEqual({ pane: { idle: false, plan: false, dialog: false, draft: false }, teamHold: 'team_waiting_idle', messageHold: null })
  })

  // Made from the capture.
  it('waits while a turn runs, whatever is drawn under its footer', () => {
    expect(read(`${fixture('working').trimEnd()}\n\n  A made-up row`).pane.idle).toBe(false)
  })

  it('is idle after a turn, its answer above its empty box', () => {
    expect(read(fixture('after-turn'))).toEqual(IDLE)
  })

  // Made from the first screen: the placeholder's words as a person types them, and beside typed text.
  it('reads the placeholder\'s words in the colour of typed text as a draft', () => {
    const first = fixture('first')
    expect(first.split(PLACEHOLDER)).toHaveLength(2)
    expect(read(first.replace(PLACEHOLDER, PLACEHOLDER.replace('166;160;155', '250;250;249')))).toEqual(DRAFT)
    expect(read(first.replace(PLACEHOLDER, `${PLACEHOLDER}\u001b[38;2;250;250;249m and more`))).toEqual(DRAFT)
  })
})

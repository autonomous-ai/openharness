import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screen } from '../engines/claude/screen.js'
import { AT_C } from './__fixtures__/quotaStops.js'
import { matchRow, pickAnswer } from '../lib/questionController.js'
import { LIMIT_MENU_STOP, limitMenu, limitMenuWait, MENU_LINES, menuCard } from './limitMenu.js'

/** #5324's real captures of Claude Code 2.1.346's menu after a turn that ended on a weekly limit, on a computer at UTC: its
 *  error line says `resets Dec 17 at 3:50pm (UTC)`. */
const CAPTURES = ['usage-limit-menu-2.1.346-100x30.txt', 'usage-limit-menu-2.1.346-80x24.txt', 'usage-limit-menu-2.1.346-60x20.txt']
/** The pane question each capture is, as the core announces it (lib/questionController.ts `announce`). */
const asked = (name: string): { q: string; options: string[] } => {
  const read = screen.inspect(readFileSync(new URL(`../engines/claude/__fixtures__/${name}`, import.meta.url), 'utf8'))
  const view = read.question?.kind === 'question' ? read.question : null
  return { q: view?.question ?? '', options: view?.rows.map((row) => row.label) ?? [] }
}
const utc = (): number => 0
/** AT_C is Mon Dec 14 03:00 UTC: the reset, Thu Dec 17 15:50 UTC, is within the week. */
const RESETS = Date.UTC(2026, 11, 17, 15, 50)

describe("Claude Code's usage-limit menu (#5326)", () => {
  // At 60 columns the wait row wraps, and the screen reader joins its real wrap (#5529): its time is read there too.
  it.each<[string, number | undefined]>([[CAPTURES[0], RESETS], [CAPTURES[1], RESETS], [CAPTURES[2], RESETS]])(
    '%s is the menu, each row its key, the wait row read at its reset', (name, resets) => {
    const question = asked(name)
    const menu = limitMenu(question, AT_C, utc)
    expect(menu).toEqual({
      labels: { stop: question.options[0], wait: question.options[1], upgrade: question.options[2] },
      ...(resets !== undefined && { resets }),
    })
    // The labels are the pane's own words: the core types a row only when they are what it reads again.
    expect(menu!.labels.stop).toBe('Stop and wait for limit to reset')
    expect(menu!.labels.upgrade).toBe('Upgrade your plan')
  })

  it('its card: three short choices, the time in the dial\'s clock, and the dial\'s quota line', () => {
    const menu = limitMenu(asked(CAPTURES[0]), AT_C, utc)!
    expect(menuCard(menu, AT_C, { h24: true, offsetMin: utc })).toEqual({
      opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Thu 15:50' },
        { key: 'upgrade', label: 'Upgrade' }],
      line: 'Usage limit reached · Resets Thu 15:50',
    })
    // On a 12-hour computer seven hours east, as the quota row says it (quotaLine).
    expect(menuCard(menu, AT_C, { h24: false, offsetMin: () => 420 })).toEqual({
      opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Thu 10:50 PM' },
        { key: 'upgrade', label: 'Upgrade' }],
      line: 'Usage limit reached · Resets Thu 10:50 PM',
    })
  })

  it('a wait row whose time cannot be read still waits, and names no time', () => {
    const menu = limitMenu({ q: 'What do you want to do?', options: ['Stop and wait for limit to reset',
      'Wait here, then continue automatically', 'Upgrade your plan'] }, AT_C, utc)!
    expect(menu.resets).toBeUndefined()
    expect(menuCard(menu, AT_C, { h24: true, offsetMin: utc })).toEqual({
      opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue' }, { key: 'upgrade', label: 'Upgrade' }],
      line: 'Usage limit reached',
    })
  })

  it.each<[string, { q: string; options: string[] }]>([
    ['another question with three rows', { q: 'What do you want to do?', options: ['Run the tests', 'Open a pull request', 'Stop here'] }],
    ['the menu with two rows', { q: 'What do you want to do?', options: ['Stop and wait for limit to reset', 'Upgrade your plan'] }],
    ['the rows under another question', { q: 'Which cache should the session store use?',
      options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 3:50pm', 'Upgrade your plan'] }],
    ['the menu with a fourth row', { q: 'What do you want to do?', options: ['Stop and wait for limit to reset',
      'Wait here, then continue automatically at 3:50pm', 'Upgrade your plan', 'Type something else'] }],
  ])('%s is not the menu', (_, question) => {
    expect(limitMenu(question, AT_C, utc)).toBeNull()
  })

  // Sent with no request id, so the core types it only where these words are the question's and a row's
  // (lib/questionController.ts).
  it.each([...CAPTURES, 'in the older words'])('%s: the answer that closes it names its question, and its first row alone', (name) => {
    const { q, options } = name.endsWith('.txt') ? asked(name)
      : { q: 'What do you want to do?', options: ['Stop and wait for the limit to reset', 'Wait here, then continue automatically', 'Upgrade your plan'] }
    const picked = pickAnswer(LIMIT_MENU_STOP, q, new Set())
    expect(matchRow(options.map((label, at) => ({ number: String(at + 1), label, checked: false })), picked!.value)?.number).toBe('1')
    expect(pickAnswer(LIMIT_MENU_STOP, 'Which cache should the session store use?', new Set())).toBeNull()
  })

  // The core types it only where every row is the pane's own, read again: a narrow pane shows the wait row's first line alone.
  it.each([...CAPTURES, ...CAPTURES.map((name) => name.replace('346', '351'))])('%s: the answer that waits there names every row as it was read', (name) => {
    const { q, options } = asked(name)
    expect(limitMenuWait(options)).toEqual({ answers: { [q]: options[1] }, expectedQuestions: [{ key: q, q, options, multi: false }] })
  })

  it.each<[string, string[]]>([
    ['another dialog of the same question', ['Run the tests', 'Wait here, then continue automatically at 3:50pm', 'Stop here']],
    ['the menu with another second row', ['Stop and wait for limit to reset', 'Buy more', 'Upgrade your plan']],
    ['the menu with two rows', ['Stop and wait for limit to reset', 'Upgrade your plan']], ['nothing', []],
  ])('and there is none for %s', (_, options) => { expect(limitMenuWait(options)).toBeNull() })

  it('the lines a pick leaves on the row', () => {
    expect(MENU_LINES).toEqual({ upgrade: 'Upgrade on your computer.', closed: 'Not sent: the menu closed on your computer.' })
  })
})

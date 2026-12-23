import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screen } from '../engines/claude/screen.js'
import { AT_C } from './__fixtures__/quotaStops.js'
import { limitMenu, limitMenuAnswer, MENU_LINES, menuCard } from './limitMenu.js'

/** #5324's real captures of Claude Code 2.1.346's menu after a turn that ended on a weekly limit, on a computer at UTC: its
 *  error line says `resets Dec 17 at 3:50pm (UTC)`. */
const CAPTURES = ['usage-limit-menu-2.1.346-100x30.txt', 'usage-limit-menu-2.1.346-80x24.txt', 'usage-limit-menu-2.1.346-60x20.txt']
/** #6018's real captures of Claude Code 2.1.357's menu for an account at its weekly limit and out of usage credits: its third
 *  row is `Add funds to continue with usage credits`, and at 60 columns its wait row wraps onto two lines. */
const FUNDS = ['usage-limit-menu-funds-2.1.357-100x30.txt', 'usage-limit-menu-funds-2.1.357-80x24.txt',
  'usage-limit-menu-funds-2.1.357-60x20.txt']
/** The pane question each capture is, as the core announces it (lib/questionController.ts `announce`). */
const asked = (name: string): { q: string; options: string[] } => {
  const read = screen.inspect(readFileSync(new URL(`../engines/claude/__fixtures__/${name}`, import.meta.url), 'utf8'))
  const view = read.question?.kind === 'question' ? read.question : null
  return { q: view?.question ?? '', options: view?.rows.map((row) => row.label) ?? [] }
}
const utc = (): number => 0
/** AT_C is Mon Dec 14 03:00 UTC: the reset, Thu Dec 17 15:50 UTC, is within the week. */
const RESETS = Date.UTC(2026, 11, 17, 15, 50)
const Q = 'What do you want to do?'
const STOP = 'Stop and wait for limit to reset'
const WAIT = 'Wait here, then continue automatically at Dec 17 at 3:50pm'
/** Each form of the menu (#6018): its first two rows are always these, and what comes after them varies. */
const FORMS: Array<[string, string[]]> = [
  ['plan upgrade (2.1.346, 2.1.351)', [STOP, WAIT, 'Upgrade your plan']],
  ['usage credits (#6018\'s pane, 2.1.357)', [STOP, WAIT, 'Switch to usage credits']],
  ['funds for usage credits (2.1.357 capture)', [STOP, WAIT, 'Add funds to continue with usage credits']],
  ["an organization's (its admin asked)", [STOP, WAIT, 'Request usage credits from your admin']],
  ['two rows', [STOP, WAIT]],
  ['four rows', [STOP, WAIT, 'Switch to usage credits', 'Upgrade your plan']],
]

describe("Claude Code's usage-limit menu (#5326)", () => {
  // At 60 columns the wait row wraps, and the screen reader joins its real wrap (#5529): its time is read there too.
  it.each<[string, number | undefined]>([[CAPTURES[0], RESETS], [CAPTURES[1], RESETS], [CAPTURES[2], RESETS]])(
    '%s is the menu, its first two rows to stop and wait, the wait row read at its reset', (name, resets) => {
    const question = asked(name)
    const menu = limitMenu(question, AT_C, utc)
    expect(menu).toEqual({
      labels: { stop: question.options[0], wait: question.options[1] }, others: ['Upgrade your plan'],
      ...(resets !== undefined && { resets }),
    })
    // The labels are the pane's own words: the core types a row only when they are what it reads again.
    expect(menu!.labels.stop).toBe('Stop and wait for limit to reset')
  })

  // #6018: an account out of usage credits, as Claude Code 2.1.357 drew it, its reset `Dec 26 at 8am` read at UTC.
  it.each(FUNDS)('%s is the menu, its third row the pane\'s own words', (name) => {
    expect(limitMenu(asked(name), AT_C, utc)).toEqual({
      labels: { stop: 'Stop and wait for limit to reset', wait: 'Wait here, then continue automatically at Dec 26 at 8am' },
      others: ['Add funds to continue with usage credits'], resets: Date.UTC(2026, 11, 26, 8),
    })
  })

  it.each(FORMS)('the menu of %s is known by its question and first two rows, the rows after them its other choices', (_, rows) => {
    expect(limitMenu({ q: Q, options: rows }, AT_C, utc)).toEqual({ labels: { stop: STOP, wait: WAIT }, others: rows.slice(2), resets: RESETS })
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
      opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Thu 10:50 pm' },
        { key: 'upgrade', label: 'Upgrade' }],
      line: 'Usage limit reached · Resets Thu 10:50 pm',
    })
  })

  // #6018: the card's last choice says what the menu's row says, short to fit the Pro. Its key stays `upgrade`, the one a
  // released dial knows for it (firmware needs.c ht_need_keys).
  it.each<[string, string[], Array<{ key: string; label: string }>]>([
    ['plan upgrade', ['Upgrade your plan'], [{ key: 'upgrade', label: 'Upgrade' }]],
    ['usage credits', ['Switch to usage credits'], [{ key: 'upgrade', label: 'Use credits' }]],
    ['funds for usage credits', ['Add funds to continue with usage credits'], [{ key: 'upgrade', label: 'Add funds' }]],
    ['a row no form of ours knows, in its own words', ['Request usage credits from your admin'],
      [{ key: 'upgrade', label: 'Request usage credits from your admin' }]],
    ['a row no form of ours knows, too long for the Pro', ['Ask the owner of this organization to raise its monthly limit'],
      [{ key: 'upgrade', label: 'Other choices' }]],
    ['two rows: none', [], []],
    ['four rows: one choice for both', ['Switch to usage credits', 'Upgrade your plan'], [{ key: 'upgrade', label: 'Other choices' }]],
  ])('its card for %s', (_, others, last) => {
    const { opts } = menuCard({ labels: { stop: STOP, wait: WAIT }, others, resets: RESETS }, AT_C, { h24: true, offsetMin: utc })
    expect(opts).toEqual([{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Thu 15:50' }, ...last])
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
    ['the menu with no wait row', { q: 'What do you want to do?', options: ['Stop and wait for limit to reset', 'Upgrade your plan'] }],
    ['the rows under another question', { q: 'Which cache should the session store use?',
      options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 3:50pm', 'Upgrade your plan'] }],
    // #6018: an agent's own question that only looks like it.
    ["an agent's own look-alike", { q: 'What do you want to do?', options: ['Stop and wait for the build to finish',
      'Wait here, then continue automatically once it passes', 'Switch to usage credits'] }],
    ['its first row alone', { q: 'What do you want to do?', options: ['Stop and wait for limit to reset'] }],
    ['its first two rows the other way round', { q: 'What do you want to do?',
      options: ['Wait here, then continue automatically at 3:50pm', 'Stop and wait for limit to reset', 'Switch to usage credits'] }],
    ['its first row over another second', { q: 'What do you want to do?',
      options: ['Stop and wait for limit to reset', 'Switch to usage credits', 'Upgrade your plan'] }],
    ['more rows than the menu has choices', { q: 'What do you want to do?', options: ['Stop and wait for limit to reset',
      'Wait here, then continue automatically at 3:50pm', ...Array.from({ length: 7 }, (_, n) => `Choice ${n + 3}`)] }],
    // An agent's own question (AskUserQuestion) always takes typed text, or several rows: in the menu's very words, it is
    // still the agent's (#6018).
    ["an agent's own question in its very words, which takes typed text", { q: 'What do you want to do?', canText: true,
      options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 3:50pm', 'Switch to usage credits'] }],
    ["an agent's own question in its very words, of several rows", { q: 'What do you want to do?', multi: true,
      options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 3:50pm', 'Switch to usage credits'] }],
  ])('%s is not the menu', (_, question) => {
    expect(limitMenu(question, AT_C, utc)).toBeNull()
  })

  // The core types it only where every row is the pane's own, read again: a narrow pane shows the wait row's first line alone.
  it.each([...CAPTURES, ...CAPTURES.map((name) => name.replace('346', '351')), ...FUNDS, 'in the older words'])('%s: the answer to its first or its second row names every row as it was read', (name) => {
    const { q, options } = name.endsWith('.txt') ? asked(name)
      : { q: 'What do you want to do?', options: ['Stop and wait for the limit to reset', 'Wait here, then continue automatically', 'Upgrade your plan'] }
    const expectedQuestions = [{ key: q, q, options, multi: false }]
    expect(limitMenuAnswer(options, 'stop')).toEqual({ answers: { [q]: options[0] }, expectedQuestions })
    expect(limitMenuAnswer(options, 'wait')).toEqual({ answers: { [q]: options[1] }, expectedQuestions })
  })

  it.each(FORMS)('the menu of %s: stop answers its first row and wait its second, naming every row', (_, rows) => {
    const expectedQuestions = [{ key: Q, q: Q, options: rows, multi: false }]
    expect(limitMenuAnswer(rows, 'stop')).toEqual({ answers: { [Q]: 'Stop and wait for limit to reset' }, expectedQuestions })
    expect(limitMenuAnswer(rows, 'wait')).toEqual({ answers: { [Q]: 'Wait here, then continue automatically at Dec 17 at 3:50pm' },
      expectedQuestions })
  })

  // #6018: Harness never picks a row after the first two, the credits row least of all: whatever asks for one gets none.
  it.each(FORMS)('the menu of %s: no row after its first two is ever answered', (_, rows) => {
    for (const key of ['upgrade', 'others', 'credits', '2'] as never[]) expect(limitMenuAnswer(rows, key)).toBeNull()
  })

  it.each<[string, string[]]>([
    ['another dialog of the same question', ['Run the tests', 'Wait here, then continue automatically at 3:50pm', 'Stop here']],
    ['the menu with another second row', ['Stop and wait for limit to reset', 'Buy more', 'Upgrade your plan']],
    ['the menu with two rows', ['Stop and wait for limit to reset', 'Upgrade your plan']], ['nothing', []],
  ])('and there is none for %s', (_, options) => { expect([limitMenuAnswer(options, 'stop'), limitMenuAnswer(options, 'wait')]).toEqual([null, null]) })

  // A pick of the card's last choice spends nothing from the dial: it sends the person to the computer.
  it('the lines a pick leaves on the row', () => {
    expect(MENU_LINES).toEqual({ upgrade: 'Choose on your computer.', closed: 'Not sent: the menu closed on your computer.' })
  })
})

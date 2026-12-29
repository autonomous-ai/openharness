import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screenFor } from './screens.js'
import { stripAnsi } from './kit/pane.js'
import { permissionCard } from './kit/questionPane.js'

const capture = readFileSync(new URL('./codex/__fixtures__/approval-command-wide-0.180.0-90x24.txt', import.meta.url), 'utf8')
const rows = [{ number: '1', label: 'Yes', checked: false }, { number: '2', label: 'No', checked: false }]
const whole = (command: string) => permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '2' }).whole

// Codex counts each of these marks as one cell and tmux draws two, so the row's end is off the pane.
it('a command\'s width is counted as the pane draws it: one whose row runs on is not whole', () => {
  const view = screenFor('codex').inspect(capture).question
  if (view?.kind !== 'question') throw new Error('no question read')
  expect(view.whole).toBe(false)
  expect(view.rows.filter((row) => !row.onComputer).map((row) => row.number)).toEqual(['3'])
  // The same command without them is.
  const plain = screenFor('codex').inspect(stripAnsi(capture).replace(/\u270c/g, 'v')).question
  expect(plain).toMatchObject({ whole: true })
})

it('a reason whose row runs on: the command under it is not whole', () => {
  const pane = readFileSync(new URL('./codex/__fixtures__/approval-command-reason-wide-0.180.0-90x34.txt', import.meta.url), 'utf8')
  const read = (text: string) => {
    const view = screenFor('codex').inspect(text).question
    if (view?.kind !== 'question') throw new Error('no question read')
    return { whole: view.whole, free: view.rows.filter((row) => !row.onComputer).map((row) => row.number) }
  }
  expect(read(pane)).toEqual({ whole: false, free: ['3'] })
  expect(read(stripAnsi(pane).replace(/[\u0995\u09be]/g, 'v'))).toEqual({ whole: true, free: ['1', '2', '3'] })
})

it.each(['\u0605', '\u070f', '\u00ad', '\u3164', '\ufeff', 'x\ufe0f', '\u26a0\ufe0f\ufe0f'])('a reason with %j over a command: not whole', (text) => {
  const pane = stripAnsi(capture).replace(/\u270c/g, 'v')
  const read = (said: string) => screenFor('codex').inspect(pane.replace('Print it?', () => said)).question
  expect(read(`Print ${text} it?`)).toMatchObject({ whole: false })
  // An emoji's own mark is counted as it is drawn.
  expect(read('\u26a0\ufe0f Print it \u2764\ufe0f\u200d\u{1f525} 1\ufe0f\u20e3?')).toMatchObject({ whole: true })
})

it('a command Claude Code says it has not shown is not whole', () => {
  const pane = readFileSync(new URL('./claude/__fixtures__/permission-command-unshown-2.1.357-90x34.txt', import.meta.url), 'utf8')
  const view = screenFor('claude').inspect(pane).question
  if (view?.kind !== 'question') throw new Error('no question read')
  expect(view.whole).toBe(false)
  expect(view.rows.filter((row) => !row.onComputer).map((row) => row.number)).toEqual(['2'])
})

// By cursor position in tmux 3.3a, 3.4 and 3.7c, against unicode-width 0.2.1, Codex 0.180.0's own.
it.each(['\u261d', '\u270d', '\u3248', '\u{1f590}', '\u{1f1fb}', '\u{1f44d}\u{1f3fd}', '\u0995\u09be', '\uff76\uff9e', '\u{11a84}',
  '\u2630', '\u4dc0', '\u{1d306}', '\u{1fae9}', '\u0939\u093f'])('%s is counted one way by an engine and another by a pane', (text) => {
  expect(whole(`echo ${text}`)).toBe(false)
})

it.each(['\u2713 done', '\u2714 \u2717', '\u2192 \u21d2 \u279c', '\u2022 \u2026 \u2014', 'ch\u1ea1y l\u1ec7nh', 'cha\u0323y', '\u{1f44d} \u{1f680} \u{1f389} \u2705', '\ud55c\uae00 \u65e5\u672c\u8a9e \u30ac', '\u0e19\u0e49\u0e33'])('%s is counted alike', (text) => {
  expect(whole(`git commit -m '${text}'`)).toBe(true)
})

// A pane fills a row with plain spaces: any other blank at a row's end is the command's own, a word of it to a shell.
describe.each([['a no-break space', '\u00a0'], ['an em space', '\u2003'], ['a wide space', '\u3000'], ['a line separator', '\u2028'], ['a byte order mark', '\ufeff']])(
  'a row that ends in %s is not whole', (_name, blank) => {
    const read = (engine: 'claude' | 'codex', pane: string) => {
      const view = screenFor(engine).inspect(pane).question
      if (view?.kind !== 'question') throw new Error('no question read')
      return view
    }
    const held = (engine: 'claude' | 'codex', pane: string, row: string) => {
      expect(pane.split(row).length, row).toBeGreaterThan(1)
      // Padded as a pane pads a row, whole; then with the blank before its padding.
      expect(read(engine, pane.replace(row, `${row}   `)).whole).toBe(true)
      const view = read(engine, pane.replace(row, `${row}${blank}   `))
      expect(view.whole).toBe(false)
      expect(view.rows.filter((r) => !r.onComputer).map((r) => r.label)).toEqual([expect.stringMatching(/^No\b/)])
      expect(view.command).toContain(`<U+${blank.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`)
    }
    const own = (engine: string, name: string) => stripAnsi(readFileSync(new URL(`./${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8'))
    const row = (pane: string, start: string) => pane.split('\n').find((line) => line.startsWith(start))!.trimEnd()

    it.each([
      ['codex', 'a command of two rows', 'low-command-0.180.0-80x24', '  $ '],
      ['codex', 'an edit', 'approval-patch-0.180.0-80x24', '  Destination: '],
      ['claude', 'a command', 'low-permission-2.1.358-80x14', ' touch notes.txt'],
      ['claude', 'an edit', 'permission-edit-2.1.357-100x30', ' notes'],
      ['claude', 'a new file', 'permission-create-2.1.357-100x30', ' new.txt'],
    ] as const)('%s, %s', (engine, _what, name, start) => {
      const pane = own(engine, name)
      held(engine, pane, row(pane, start))
    })
  })


/**
 * #6253: a phone that opens the agent narrows its pane, and Codex's own rows then stand over two lines. Its approval of a
 * command or of edits is read the same at every width.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController } from '../../lib/questionController.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { QuestionView } from '../facets/screen.js'
import { cells } from '../kit/questionPane.js'
import { screenFor } from '../screens.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
/** A real sweep of 0.180.0, one pane a width. */
const sweep = (name: string) => Object.entries(JSON.parse(fixture(`approval-sweep-${name}-0.180.0-36to200x40.json`)) as Record<string, string>)
const read = (pane: string): QuestionView => {
  const view = screenFor('codex').inspect(pane).question
  if (view?.kind !== 'question') throw new Error('no question read')
  return view
}
const free = (view: QuestionView) => view.rows.filter((row) => !row.onComputer).map((row) => row.label)
/** The widths of [panes] whose card isn't [question], whole, with every one of [choices] free. */
const notWhole = (panes: Array<[string, string]>, question: string, choices: string[]) => panes.filter(([, pane]) => {
  const view = read(pane)
  return view.question !== question || view.whole !== true || JSON.stringify(free(view)) !== JSON.stringify(choices)
}).map(([width]) => width)

const YES = 'Yes, proceed (y)', NO = 'No, and tell Codex what to do differently (esc)'
const always = (command: string) => `Yes, and don't ask again for commands that start with \`${command}\` (p)`
/** Whether no choice of [view] but its No is free; under a command of more rows than one its words may be cut, as before. */
const onlyNoFree = (view: QuestionView) => free(view).every((label) => label === NO || label === 'No, and tell Codex what to do\u2026')

const WIDTHS = Array.from({ length: 85 }, (_, i) => i + 36)
/** [text] over rows of [width] cells: broken [between] its words, and a word longer than a row wherever that is full. */
function wrap(text: string, width: number, first: string, rest: string, between = /(?<=\s)(?=\S)/): string[] {
  const rows: string[] = []
  let row = first, empty = true
  const next = () => { rows.push(row.trimEnd()); row = rest; empty = true }
  for (let word of text.split(between)) {
    if (!empty && cells(row + word.trimEnd()) > width) next()
    while (cells(row + word.trimEnd()) > width) {
      const room = width - row.length
      row += word.slice(0, room)
      word = word.slice(room)
      next()
    }
    row += word
    empty = false
  }
  return [...rows, row.trimEnd()]
}
/** Codex's text in a pane [width] wide: two cells short of its edge, broken at blanks. */
const text = (words: string, width: number, first = '  ') => wrap(words, width - 2, first, '  ')
/** Its choices, up to the pane's edge, broken after a `/` or a word's `-` too, and its footer. */
const asks = (choices: string[], width: number) => [
  ...choices.flatMap((choice, i) => wrap(choice, width, `${i ? ' ' : '\u203a'} ${i + 1}. `, '     ', /(?<=\s)(?=\S)|(?<=\/|\w-)(?=\w)/)), '',
  ...wrap('Press enter to confirm or esc to cancel', width, '  ', '  ')]
/** Codex 0.180.0's approval of [command] in a pane [width] wide. [above]: the rows over it, [reason]: the model's,
 *  [choices]: its rows. */
function drawn(width: number, command: string, { above = ['\u2022 Running'], reason = 'A made-up reason', choices = [YES, always(command), NO] }:
  { above?: string[]; reason?: string; choices?: string[] } = {}): string {
  return [...above, '', '', ...text('Would you like to run the following command?', width), '', '  Environment: local', '', ...text(`Reason: ${reason}`, width), '',
    ...command.split('\n').flatMap((row, i) => text(row, width, i ? '  ' : '  $ ')), '', '', ...asks(choices, width)].join('\n')
}

const TOUCH = 'touch notes.txt', PYTHON = 'python3 scripts/check.py --all --verbose', CP = 'cp docs/plans/garden-beds.md docs/plans/garden-beds-old.md'

describe('Codex\'s own rows over two lines are read whole (#6253)', () => {
  it('a command at every width its one row fits, real screens', () => {
    for (const [name, command, from] of [['touch', TOUCH, 36], ['python', PYTHON, 46], ['cp', CP, 64]] as const) {
      expect(notWhole(sweep(name).filter(([width]) => Number(width) >= from), `Approve Shell command: ${command}`, [YES, always(command), NO]), name).toEqual([])
    }
  })

  it('its edits at every width, real screens', () => {
    expect(notWhole(sweep('edits'), 'Approve edits: /tmp/garden/notes.txt', [YES, "Yes, and don't ask again for these files (a)", NO])).toEqual([])
  })

  it('a real pane as a phone opened it', () => {
    expect(notWhole([['48', fixture('approval-command-narrow-0.180.0-48x45.txt')]], `Approve Shell command: ${TOUCH}`,
      [YES, always(TOUCH), NO])).toEqual([])
  })

  it('the helper draws a command as the real screens do', () => {
    const dialog = (pane: string) => pane.slice(pane.indexOf('  Would you like')).split('\n').map((row) => row.trimEnd()).join('\n').trimEnd()
    for (const [name, command, reason] of [['touch', TOUCH, 'Make a made-up notes file?'], ['python', PYTHON, 'Run the made-up checks?'],
      ['cp', CP, 'Keep a copy of the made-up plan?']]) {
      for (const [width, pane] of sweep(name)) expect(dialog(drawn(Number(width), command, { reason })), `${name} ${width}`).toBe(dialog(pane))
    }
  })

  it.each(['npm test', 'git push origin main'])('a command at every width, drawn: %s', (command) => {
    const panes = [...WIDTHS, 140, 160, 200].map((width): [string, string] => [String(width), drawn(width, command)])
    expect(notWhole(panes, `Approve Shell command: ${command}`, [YES, always(command), NO])).toEqual([])
    expect(notWhole(panes.map(([width, pane]) => [width, pane.split('\n').map((row) => row.padEnd(Number(width))).join('\n')]),
      `Approve Shell command: ${command}`, [YES, always(command), NO])).toEqual([])
  })
})

describe('a command over two rows is read where its two rows settle every break (#6253)', () => {
  /** The card of [command] put on one row: Yes and No free, the choice that names it there, answered on the computer. */
  const onOneRow = (view: QuestionView, command: string, what: string) => {
    expect(view, what).toMatchObject({ question: `Approve Shell command: ${command}`, command, whole: true })
    expect(view.rows.map((row) => [row.label, row.onComputer === true]), what).toEqual([[YES, false], [always(command), true], [NO, false]])
  }
  /** Whether [shown] is [command] with its pane's breaks left in, as a card that was whole before shows it. */
  const withBreaks = (shown: string, command: string) => {
    const rows = shown.split('\n').map((row) => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    return rows.length > 1 && new RegExp(`^${rows.join(' *')}$`).test(command)
  }

  it.each([['python', PYTHON, [38, 39, 40, 41, 42, 43, 44, 45]], ['cp', CP, [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 53, 54, 55, 58, 59, 60, 61]]] as const)(
    'real screens: %s', (name, command, widths) => {
      const panes = Object.fromEntries(sweep(name))
      for (const width of widths) onOneRow(read(panes[width]), command, String(width))
    })

  // With and without a line break of its own: its choice then names the first line only, and settles nothing.
  it('real screens at 42 and 48 columns: exactly the command, or not whole', () => {
    const screens = JSON.parse(fixture('approval-two-rows-0.180.0-42and48x40.json')) as Record<string, Record<string, string>>
    let settled = 0
    for (const [command, panes] of Object.entries(screens)) {
      for (const [width, pane] of Object.entries(panes)) {
        const view = read(pane)
        if (view.whole) { onOneRow(view, command, `${width} ${command}`); settled++ }
        else expect(free(view).length === 1 && onlyNoFree(view), `${width} ${command}`).toBe(true)
        if (command.includes('\n')) expect(view.whole, `${width} ${command}`).toBe(false)
      }
    }
    expect(settled).toBeGreaterThan(0)
  })

  // Recorded from the reader before #6253: what it read whole is read the same, the breaks its pane made included.
  it('every width that was whole before is as it was, real screens', () => {
    const start = 'cp docs/plans/garden-beds.md', edits = "Yes, and don't ask again for these files (a)"
    const BEFORE: Array<[string, Array<[number, number]>, string, string]> = [
      ['touch', [[51, 200]], TOUCH, always(TOUCH)], ['python', [[50, 66], [72, 75], [89, 200]], PYTHON, always(PYTHON)],
      ['cp', [[50, 50], [62, 63]], `${start}\ndocs/plans/garden-beds-old.md`, always(CP)],
      ['cp', [[51, 52]], `${start}\ndocs/plans/garden-beds-old.md`, always(`${start} docs/ plans/garden-beds-old.md`)],
      ['cp', [[56, 57]], `${start}\ndocs/plans/garden-beds-old.md`, always(`${start} docs/plans/ garden-beds-old.md`)],
      ['cp', [[64, 67], [92, 93], [119, 200]], CP, always(CP)], ['edits', [[52, 200]], '/tmp/garden/notes.txt', edits],
    ]
    for (const [name, widths, command, second] of BEFORE) {
      const panes = sweep(name).filter(([width]) => widths.some(([from, to]) => Number(width) >= from && Number(width) <= to))
      expect(notWhole(panes, `Approve ${name === 'edits' ? 'edits' : 'Shell command'}: ${command}`, [YES, second, NO]), name).toEqual([])
    }
  })

  it.each([42, 48])('at %i columns an answer goes in at Yes and is refused at the choice that names it', async (width) => {
    const command = 'npm run build -- --mode production --out dist/site', pane = drawn(width, command)
    onOneRow(read(pane), command, String(width))
    const answer = async (label: string) => {
      const apply = vi.fn(async () => { shown = ''; return true })
      let shown = pane
      const controller = new AskQuestionController({ getSession: () => ({ agentId: 'agent', sessionId: 'session', engine: 'codex', active: true }) as RegisteredSession,
        capture: async () => shown, acquireControl: () => () => {}, wait: async () => {}, readQuestion: async (_session, text) => screenFor('codex').inspect(text).question,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }) })
      return { result: await controller.answer({ sessionId: 'session', answers: { [read(pane).question]: label } }), typed: apply.mock.calls.length }
    }
    for (const label of [always(command), `${always(command)} (answer on the computer)`]) {
      expect(await answer(label)).toMatchObject({ result: { ok: false }, typed: 0 })
    }
    expect(await answer(YES)).toEqual({ result: { ok: true }, typed: 1 })
  })

  it.each([
    ['three rows', 'git commit -m "Add the garden beds page to the site" --no-verify --signoff --quiet', [42, 48]],
    ['a path broken after a `/` and a `-`', 'cat docs/plans/2026/december/garden-beds-and-paths.md docs/notes/garden-beds.md', [42]],
    ['letters two cells wide', 'echo "\u5e8a\u306e\u8a08\u753b \u5e8a\u306e\u4e00\u89a7 \u5e8a\u306e\u5730\u56f3" --out docs/beds.txt --all', [42, 48]],
    ['two blanks in it', 'echo "the garden  beds and the paths" --out docs/beds.txt', []],
    ['two blanks where a row breaks', 'echo "the garden beds and paths"  --out docs/beds.txt', []],
    ['a line break in its quotes', 'echo "the garden beds and paths\nand more"', []],
    ['a line break between two commands', 'echo "the garden beds and paths" --out\necho done', []],
  ] as Array<[string, string, number[]]>)('drawn, exactly the command or not whole: %s', (what, command, sure) => {
    const choices = what === 'a line break in its quotes' ? [YES, NO] : [YES, always(command.split('\n')[0]), NO]
    for (const width of WIDTHS) {
      const view = read(drawn(width, command, { choices }))
      if (view.whole) expect(view.command === command || (width >= 50 && withBreaks(view.command!, command)), `${width} ${view.command}`).toBe(true)
      else expect(free(view).length === 1 && onlyNoFree(view), String(width)).toBe(true)
    }
    for (const width of sure) onOneRow(read(drawn(width, command)), command, String(width))
  })

  it.each([
    ['only its start', 'npm run build'], ['other words', 'npm run build -- --mode production --out dist/size'], ['a blank less', 'npm runbuild -- --mode production --out dist/site'],
  ])('a choice that names %s settles nothing', (_what, start) => {
    for (let width = 36; width < 50; width++) {
      const view = read(drawn(width, 'npm run build -- --mode production --out dist/site', { choices: [YES, always(start), NO] }))
      expect(view.whole !== true && free(view).length === 1 && onlyNoFree(view), String(width)).toBe(true)
    }
  })

  it('a quote left open settles nothing', () => {
    for (const width of [42, 48, 60]) expect(free(read(drawn(width, 'echo "the garden beds and paths --out docs/beds.txt --all --quiet'))).length, String(width)).toBe(1)
  })

  it('a choice with a row out of its column settles nothing', () => {
    const pane = Object.fromEntries(sweep('python'))[42], moved = pane.replace(/\n {5}(?=\S*[^\n]*` \(p\))/, '\n      ')
    expect(moved).not.toBe(pane)
    expect(free(read(moved))).toEqual([NO])
  })
})

describe('a card that isn\'t sure says so, and offers only No', () => {
  const onlyNo = (view: QuestionView) => view.whole !== true && onlyNoFree(view)

  // Codex says the command twice, and only where both break at one place does nothing say what stands there.
  it('a command its pane breaks over two rows, real screens', () => {
    const unsure = (name: string) => sweep(name).filter(([, pane]) => read(pane).whole !== true)
    for (const [, pane] of [...unsure('python'), ...unsure('cp')]) {
      expect(read(pane).question).toMatch(/^Not the whole command: /)
      expect(free(read(pane)).length === 1 && onlyNoFree(read(pane))).toBe(true)
    }
    expect(unsure('python').map(([width]) => Number(width))).toEqual([36, 37])
    expect(unsure('cp').map(([width]) => Number(width))).toEqual([47, 48, 49])
  })

  // Joined with a blank after a `/` or a `-`, it would name another command than Codex's row does.
  it.each([
    ['its quotes are Codex\'s own', "printf 'one/two three-four'", 'printf "one/two three-four"'],
    ['the command stands over two rows', 'cat a-long-file-name-in-the-garden-of-made-up-things.txt', 'cat a-long-file-name-in-the-garden-of-made-up-things.txt'],
  ])('a choice broken after a `/` or a `-` is free only as Codex wrote it: %s', (_what, command, start) => {
    const choices = [YES, always(start), NO]
    const offered = WIDTHS.map((width) => free(read(drawn(width, command, { choices })))).filter((labels) => labels.length > 1)
    expect(offered.length).toBeGreaterThan(0)
    for (const labels of offered) expect(labels).toEqual(choices)
  })

  // At every width: Codex's words before the start may stand over two rows too.
  it.each([['another command\'s', 'npm run release now'], ['the command\'s, cut in a word', 'npm te']])('a choice that names a start that is %s', (_what, start) => {
    for (const width of WIDTHS) expect(onlyNo(read(drawn(width, 'npm test', { choices: [YES, always(start), NO] }))), String(width)).toBe(true)
  })

  it('a choice\'s second row out of its column', () => {
    const edits = sweep('edits').find(([width]) => width === '42')![1]
    for (const [pane, row] of [[drawn(48, 'npm test'), '(esc)'], [edits, 'differently (esc)'], [edits, 'files (a)']]) {
      expect(read(pane).whole).toBe(true)
      const moved = pane.replace(`\n     ${row}`, `\n      ${row}`)
      expect(moved).not.toBe(pane)
      expect(read(moved).whole !== true && free(read(moved)).every((label) => label.startsWith('No, ')), row).toBe(true)
    }
  })
})

describe('the same words that aren\'t Codex\'s own', () => {
  const TITLE = 'Would you like to run the following command?', EDITS = 'Would you like to make the following edits?'
  const HOST = 'Do you want to approve network access to "example.invalid"?'

  // Real screens: the command says them over two rows of its own, or in one.
  it('in a command, real screens: its card is the whole command, or says it isn\'t', () => {
    const screens = JSON.parse(fixture('approval-own-words-0.180.0-42to100x40.json')) as Record<string, Record<string, string>>
    const said: Record<string, string> = {
      head1: "printf 'Would you like to run the following\\ncommand?\\n'", head2: "printf 'Would you like to run the following\ncommand?\n'",
      no1: "printf '3. No, and tell Codex what to do\\ndifferently (esc)\\n'", no2: "printf '3. No, and tell Codex what to do\ndifferently (esc)\n'",
    }
    const flat = (text: string) => text.replace(/\s+/g, '')
    for (const [name, panes] of Object.entries(screens)) {
      for (const [width, pane] of Object.entries(panes)) {
        const view = read(pane)
        if (view.whole) expect(flat(view.command!), `${name} ${width}`).toBe(flat(said[name]))
        else expect(onlyNoFree(view), `${name} ${width}`).toBe(true)
      }
      expect(read(panes['100']).whole, name).toBe(true)
    }
  })

  const two = (words: string) => { const at = words.lastIndexOf(' ', 30); return [words.slice(0, at), words.slice(at + 1)] }
  it.each([['its title', TITLE], ['the edits\' title', EDITS], ['a host\'s title', HOST]])('%s in a command or over the dialog, on one row and over two: never whole', (_what, words) => {
    for (const width of WIDTHS) {
      for (const rows of [[words], two(words)]) {
        const inside = drawn(width, ['echo a', ...rows, 'echo b'].join('\n'), { choices: [YES, NO] })
        const over = drawn(width, 'npm test', { above: rows.flatMap((row) => text(row, width)) })
        for (const pane of [inside, over]) {
          const view = read(pane)
          expect(view.whole !== true && onlyNoFree(view), `${width} ${rows.length}`).toBe(true)
        }
      }
    }
  })

  // A dialog the reader doesn't know, its title wrapped too, under a command's drawn above it.
  it.each([['a host\'s', HOST], ['input to a terminal\'s', 'Would you like to send input to terminal 2?'], ['a permission\'s', 'Would you like to grant these permissions?']])(
    'a command\'s dialog drawn above %s lends it no command', (_what, title) => {
      for (const width of WIDTHS) {
        const view = read([...text(TITLE, width), '', '  $ ls', '', ...text(title, width), '', ...asks([YES, NO], width)].join('\n'))
        expect(view.whole !== true && onlyNoFree(view), String(width)).toBe(true)
      }
    })

  it.each([
    ['its title a third row under it', ['  Would you like to make the following', '  edits?', '  edits?']],
    ['its title\'s second row out of its column', ['  Would you like to make the following', '   edits?']],
    ['other words over two rows', ['  Would you like to make the following', '  edits now?']],
  ])('an approval of edits with %s', (_what, title) => {
    const [, pane] = sweep('edits').find(([width]) => width === '42')!
    expect(read(pane).whole).toBe(true)
    const other = pane.replace(/ {2}Would you like to make the following *\n {2}edits\? */, title.join('\n'))
    expect(other).not.toBe(pane)
    expect(read(other).whole).not.toBe(true)
    expect(onlyNoFree(read(other))).toBe(true)
  })

  it('an approval of edits with other words in its description\'s second row', () => {
    const [, pane] = sweep('edits').find(([width]) => width === '36')!
    const other = pane.replace(/\n {2}edits *\n {2}Destination:/, '\n  other\n  Destination:')
    expect(other).not.toBe(pane)
    expect(onlyNoFree(read(other)) && read(other).whole !== true).toBe(true)
  })
})

// What the mask hides on a wide pane, no width shows a part of: in the command, or in the choice that names its start.
describe('a key in the command stays hidden at every width', () => {
  const letters = 'q7Rk2ZtV9mXw4LpB8cNd6HsJ3fGy5TaE1uKoP0iY'
  const KEYS: Array<[string, string, string]> = [
    ['a known shape', `deploy ${['sk', letters].join('-')} now`, letters], ['at its end', `deploy --all ${['sk', letters].join('-')}`, letters],
    ['a token', `curl -H "Authorization: Bearer ${letters}" https://example.invalid/a`, letters],
    ['a variable', `API_TOKEN=${letters} npm test`, letters], ['a password in an address', `git clone https://me:${letters.slice(0, 24)}@example.invalid/a`, letters.slice(0, 24)],
  ]
  it.each(KEYS)('%s', (_what, command, key) => {
    const parts = Array.from({ length: key.length - 7 }, (_, i) => key.slice(i, i + 8))
    for (const width of WIDTHS) {
      const view = read(drawn(width, command)), shown = JSON.stringify([view.question, view.command, view.rows.map((row) => row.label)])
      expect(parts.filter((part) => shown.includes(part)), String(width)).toEqual([])
      expect(view.whole, String(width)).not.toBe(true)
    }
  })
})

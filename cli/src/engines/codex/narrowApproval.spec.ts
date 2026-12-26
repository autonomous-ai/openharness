/**
 * #6253: a phone that opens the agent narrows its pane, and Codex's own rows then stand over two lines. Its approval of a
 * command or of edits is read the same at every width.
 */
import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AskQuestionController } from '../../lib/questionController.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { QuestionView } from '../facets/screen.js'
import { stripAnsi } from '../kit/pane.js'
import { cells, locateQuestionPane } from '../kit/questionPane.js'
import { screenFor } from '../screens.js'

vi.mock('node:os', async (original) => { const os = await original<typeof import('node:os')>(); return { ...os, userInfo: vi.fn(os.userInfo) } })
/** The person's shell, which Codex runs a command in; null as on Windows. */
const inShell = (shell: string | null) => vi.mocked(userInfo).mockReturnValue({ username: 'me', uid: 1, gid: 1, homedir: '/home/me', shell } as ReturnType<typeof userInfo>)
beforeEach(() => { inShell('/bin/zsh') })

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
/** Whether [shown] is [command] with its pane's breaks left in, as a card that was whole before shows it. */
const withBreaks = (shown: string, command: string) => {
  const rows = shown.split('\n').map((row) => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return rows.length > 1 && new RegExp(`^${rows.join(' *')}$`).test(command)
}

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

// The folder in the recordings of `cp`, which is made up: by its name alone here, as `scripts/ci-plan.py` takes a path under it for one of ours.
const FOLDER = 'docs', BEDS = `${FOLDER}/plans/garden-beds.md`, OLD_BEDS = `${FOLDER}/plans/garden-beds-old.md`
const TOUCH = 'touch notes.txt', PYTHON = 'python3 scripts/check.py --all --verbose', CP = `cp ${BEDS} ${OLD_BEDS}`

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
  // Not here: `cp` at 51, 52, 56 and 57, whose choice said a blank Codex didn't write. Its command is read on one row now.
  it('every width that was whole before is as it was, real screens', () => {
    const start = `cp ${BEDS}`, edits = "Yes, and don't ask again for these files (a)"
    const BEFORE: Array<[string, Array<[number, number]>, string, string]> = [
      ['touch', [[51, 200]], TOUCH, always(TOUCH)], ['python', [[50, 66], [72, 75], [89, 200]], PYTHON, always(PYTHON)],
      ['cp', [[50, 50], [62, 63]], `${start}\n${OLD_BEDS}`, always(CP)],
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
    ['a path broken after a `/` and a `-`', 'cat text/plans/2026/december/garden-beds-and-paths.md text/notes/garden-beds.md', [42]],
    ['letters two cells wide', 'echo "\u5e8a\u306e\u8a08\u753b \u5e8a\u306e\u4e00\u89a7 \u5e8a\u306e\u5730\u56f3" --out text/beds.txt --all', [42, 48]],
    ['two blanks in it', 'echo "the garden  beds and the paths" --out text/beds.txt', []],
    ['two blanks where a row breaks', 'echo "the garden beds and paths"  --out text/beds.txt', []],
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

  // Its choice names the command's start only, and breaks after a `/` at 71 and 72 columns.
  it('a command left over two rows is whole only with its choice as Codex wrote it', () => {
    const command = 'rsync text/plans.md text/notes.md /srv/garden/site/public cat text/readme.md', choices = [YES, always('rsync text/plans.md'), NO]
    const whole = WIDTHS.filter((width) => {
      const view = read(drawn(width, command, { choices }))
      if (view.whole) expect(free(view), `${width} ${view.command}`).toEqual(choices)
      else expect(free(view).length === 1 && onlyNoFree(view), String(width)).toBe(true)
      return view.whole
    })
    expect(whole).toContain(70)
    expect(whole).toContain(80)
    expect(whole.filter((width) => width === 71 || width === 72)).toEqual([])
  })

  // Codex says a `"…"` its own way in its choice, `'…'`, and one with a quote in it as it was written. At 58 and 59 columns
  // the first breaks at one place in both, which settles nothing.
  it.each<[string, string, string, number[]]>([
    ['a break in its quotes', 'git commit -m "Add the garden beds page and the paths" text/x', 'git commit -m \'Add the garden beds page and the paths\' text/x', [42, 48, 51, 52, 53, 54, 55, 56, 57]],
    ['a quote in its quotes', 'git commit -m "say \\"hi\\" now"', 'git commit -m "say \\"hi\\" now"', WIDTHS],
  ])('%s: whole, on one row', (_what, command, said, widths) => {
    for (const width of widths) {
      const view = read(drawn(width, command, { choices: [YES, always(said), NO] }))
      expect(view, String(width)).toMatchObject({ command, whole: true })
      expect(free(view).filter((label) => label !== always(said)), String(width)).toEqual([YES, NO])
    }
  })

  it('words in quotes on one row, its choice broken after a `/` or a `-`: whole, as Codex wrote it', () => {
    const command = 'git add "text/garden-beds/paths.md"', said = always('git add \'text/garden-beds/paths.md\'')
    for (const width of WIDTHS.filter((one) => one >= `  $ ${command}  `.length)) {
      const view = read(drawn(width, command, { choices: [YES, said, NO] }))
      expect({ whole: view.whole, command: view.command, free: free(view) }, String(width)).toEqual({ whole: true, command, free: [YES, said, NO] })
    }
  })

  // Where Codex's own words of the choice take two rows and its title one, such a card was whole with the pane's break.
  it.each([
    ['one break in both', 'git commit -m "Add the garden beds page and the paths" text/x', 'git commit -m \'Add the garden beds page and the paths\' text/x', [58, 59]],
    ['quotes the choice leaves out', 'cat "text/plans/2026/december/garden-beds.md" "text/notes/beds.md"', 'cat text/plans/2026/december/garden-beds.md text/notes/beds.md', [52, 53, 58, 59, 60]],
  ] as Array<[string, string, string, number[]]>)('%s: as it was, and the choice is the computer\'s', (_what, command, said, widths) => {
    for (const width of widths) {
      const view = read(drawn(width, command, { choices: [YES, always(said), NO] }))
      expect(view.whole, String(width)).toBe(true)
      expect(withBreaks(view.command!, command), String(width)).toBe(true)
      expect(free(view), String(width)).toEqual([YES, NO])
    }
  })

  // Its choice is read with one blank where Codex wrote two.
  it('a quote in its quotes and two blanks before them: whole at no width', () => {
    const command = 'git commit -m  "say \\"hi\\" now"'
    expect(WIDTHS.filter((width) => read(drawn(width, command, { choices: [YES, always(command), NO] })).whole)).toEqual([])
  })

  it.each([
    ['bash desktop/tool/check_native_window.sh /path/to/flutter --tab-performance', 'bash desktop/tool/check_native_window.sh /path/to/flutter', [58]],
    ['cat "text/plans/2026/december/garden-beds.md" "text/notes/beds.md"', 'cat text/plans/2026/december/garden-beds.md text/notes/beds.md', [50, 51, 54, 55, 56, 57, 61, 62, 63, 69]],
  ] as Array<[string, string, number[]]>)('a choice cut where the pane breaks a run, over a command of two rows: not whole, as it was: %s', (command, said, widths) => {
    for (const width of widths) {
      const view = read(drawn(width, command, { choices: [YES, always(said), NO] }))
      expect(view.whole !== true && free(view).length === 1, String(width)).toBe(true)
    }
  })

  it('a quote in quotes after two backslashes is one too, and two backslashes end their quotes', () => {
    const quoted = 'tool a\\\\"b \\"c\\" d" text/plans/garden-beds-and-paths.md text/x', ended = 'grep -rn "\\\\" text/plans/garden-beds.md text/notes/beds.md'
    // With its pane's break at the widths it was so before.
    const broken = WIDTHS.filter((width) => {
      const view = read(drawn(width, quoted))
      return view.whole && view.command !== quoted
    })
    expect(broken).toEqual([52, 53, 58, 59, 60])
    for (let width = 52; width < 65; width++) expect(read(drawn(width, ended, { choices: [YES, always('grep -rn'), NO] })).whole, String(width)).toBe(true)
  })

  it('a choice that quotes other words settles nothing', () => {
    const command = 'git commit -m "Add the garden beds page and the paths" text/x'
    for (const said of ['Add the garden beds page and the maths', 'Add the garden beds page and the paths\''].map((words) => `git commit -m '${words}' text/x`)) {
      for (let width = 36; width < 67; width++) {
        const view = read(drawn(width, command, { choices: [YES, always(said), NO] }))
        expect(view.whole !== true && free(view).length === 1 && onlyNoFree(view), `${width} ${said}`).toBe(true)
      }
    }
  })

  it('a choice that says other words in the same letters settles nothing: an apostrophe ends its own quotes', () => {
    const command = 'echo "it\'s a garden" text/plans/beds.md', other = 'echo \'it\'s a garden\' text/plans/beds.md'
    const over = (named: string) => WIDTHS.map((width) => read(drawn(width, command, { choices: [YES, always(named), NO] }))).filter((view) => view.command === command && view.whole)
    expect(over(command).length).toBeGreaterThan(0)
    expect(over(other)).toEqual([])
  })

  it('a quote left open settles nothing', () => {
    for (const width of [42, 48, 60]) expect(free(read(drawn(width, 'echo "the garden beds and paths --out text/beds.txt --all --quiet'))).length, String(width)).toBe(1)
  })

  // The dialog has to be known for sure first, as for a command on one row.
  it.each<[string, (pane: string) => string]>([
    ['another title over it', (pane) => `  Would you like to make the following edits?\n\n${pane}`],
    ['a row that isn\'t Codex\'s over the command', (pane) => pane.replace('  $ cp', '  Cwd: /elsewhere\n\n  $ cp')],
    ['a second command', (pane) => pane.replace('  $ cp', '  $ ls\n\n  $ cp')],
    ['a blank of another kind where the command breaks', (pane) => pane.replace(`     garden-beds.md ${FOLDER}/`, `     garden-beds.md\u00a0${FOLDER}/`)],
  ])('%s settles nothing, a real screen', (_what, change) => {
    const pane = Object.fromEntries(sweep('cp'))[42]
    expect(read(pane)).toMatchObject({ whole: true, command: CP })
    expect(change(pane)).not.toBe(pane)
    const view = read(change(pane))
    expect(view.whole !== true && free(view).length === 1 && onlyNoFree(view)).toBe(true)
  })

  it('has the mark of all its dialog says, its reason too', () => {
    const [one, other] = ['A made-up reason', 'Another reason'].map((reason) => read(drawn(42, PYTHON, { reason })))
    expect([one.whole, other.whole, one.command]).toEqual([true, true, other.command])
    expect(one.mark).not.toBe(other.mark)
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
    const offered = WIDTHS.map((width) => free(read(drawn(width, command, { choices })))).filter((labels) => labels.length > 2)
    expect(offered.length).toBeGreaterThan(0)
    for (const labels of offered) expect(labels).toEqual(choices)
  })

  // At every width: Codex's words before the start may stand over two rows too.
  it.each([['another command\'s', 'npm run release now'], ['the command\'s, cut in a word', 'npm te']])('a choice that names a start that is %s', (_what, start) => {
    for (const width of WIDTHS) expect(onlyNo(read(drawn(width, 'npm test', { choices: [YES, always(start), NO] }))), String(width)).toBe(true)
  })

  // Up to 51 columns one of Codex's own rows takes two; from 52 the card is as it was before #6253.
  it.each([
    ['long', '/tmp/garden/beds-and-paths/december/the-garden-beds-and-paths.txt', true], ['short', '/tmp/garden/beds/2026/notes-of-december.txt', false],
    ['with a blank', '/tmp/garden/beds and paths/december/notes.txt', true],
  ] as const)('a destination over more rows than one beside Codex\'s own over two: %s', (_what, path, both) => {
    const [narrow, wide]: number[][] = [[], []]
    for (const [width, pane] of sweep('edits').map(([at, screen]): [number, string] => [Number(at), screen])) {
      const rows = text(`Destination: ${path}`, width), named = rows.filter((row) => row !== '  Destination:')
      const other = pane.replace(/ {2}Destination:\s+\S+/, rows.join('\n')).split('\n').map((row) => row.padEnd(width)).join('\n')
      const view = read(other)
      expect(other).not.toBe(pane)
      if (named.length === 1) expect(view, String(width)).toMatchObject({ command: path, whole: true })
      else if (width < 52) { narrow.push(width); expect(view.whole !== true && free(view).length === 1 && onlyNoFree(view), String(width)).toBe(true) }
      else { wide.push(width); expect(view, String(width)).toMatchObject({ command: path, whole: true }) }
    }
    expect(narrow.length).toBeGreaterThan(0)
    expect(wide.length > 0).toBe(both)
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
    ['an address over three rows in the choice', 'git clone https://me:a1-madeupwordsandmoreofthem-12words3456@example.invalid/a/b-c text/x', 'madeupwordsandmoreofthem'],
    ...['Authorization: Bearer', 'Authorization: Basic', 'Authorization: token', 'Authorization:', 'Bearer'].flatMap((words, i) => [16, 20, 24, 40].map((length): [string, string, string] =>
      [`words ${i + 1}, ${length} letters`, `curl -H '${words} ${letters.slice(0, length)}' https://example.invalid/a/b-c`, letters.slice(0, length)])),
  ]
  it.each(KEYS)('%s', (_what, command, key) => {
    const parts = Array.from({ length: key.length - 7 }, (_, i) => key.slice(i, i + 8))
    for (const width of WIDTHS) {
      const view = read(drawn(width, command)), shown = JSON.stringify([view.question, view.command, view.rows.map((row) => row.label)])
      expect(parts.filter((part) => shown.includes(part)), String(width)).toEqual([])
      expect(view.whole, String(width)).not.toBe(true)
      // Nor is it known again at another width (#6255).
      expect(screenFor('codex').inspect(drawn(width, command), width).question, String(width)).toMatchObject({ drawn: { width, rows: null } })
    }
  })
})

// Where a command breaks between two words, Codex's choice says one blank for any number: the same words to a shell, but
// not everywhere, nor to every shell. Where that isn't sure, no break is joined with one.
describe('one blank for two where a command breaks (#6253)', () => {
  const said = (command: string) => [YES, always(command.replace(/ {2,}/g, ' ')), NO]
  /** The widths at which [command] is read on one row where the pane has it over more. */
  const joined = (command: string, choices = said(command)) => WIDTHS.filter((width) => {
    const pane = drawn(width, command, { choices }), view = read(pane)
    if (view.whole !== true) expect(onlyNoFree(view) && free(view).length === 1, String(width)).toBe(true)
    return view.whole === true && !view.command!.includes('\n') && !pane.includes(`$ ${command}\n`)
  })
  const PLAIN = ['npm run build -- --mode production --out dist/site', 'npm run build -- --mode production  --out dist/site']

  it.each(['/bin/sh', '/bin/bash', '/bin/zsh', '/opt/homebrew/bin/bash'])('between two words, in %s: read, with one', (shell) => {
    inShell(shell)
    for (const command of PLAIN) {
      expect(joined(command).length).toBeGreaterThan(0)
      for (const width of joined(command)) expect(read(drawn(width, command, { choices: said(command) })).command).toBe(PLAIN[0])
    }
  })

  it.each([['PowerShell', '/usr/local/bin/pwsh'], ['no shell of the person\'s, as on Windows', null], ['a shell of another kind', '/usr/local/bin/fish']])('between two words, in %s: not read', (_what, shell) => {
    inShell(shell)
    for (const command of PLAIN) expect(joined(command)).toEqual([])
  })

  it('is asked only as Codex\'s own screen is read', () => {
    const pane = drawn(42, PLAIN[0], { choices: said(PLAIN[0]) })
    vi.mocked(userInfo).mockClear()
    locateQuestionPane(pane)
    expect(userInfo).not.toHaveBeenCalled()
    read(pane)
    expect(userInfo).toHaveBeenCalled()
  })

  it('the person\'s shell not known: not read', () => {
    vi.mocked(userInfo).mockImplementation(() => { throw new Error('no entry') })
    for (const command of PLAIN) expect(joined(command)).toEqual([])
  })

  it('in quotes a blank is Codex\'s own: read in any shell, and two never as one', () => {
    for (const shell of ['/bin/zsh', null]) {
      inShell(shell)
      const choices = (words: string) => [YES, always(`echo '${words}'`), NO]
      const [one, two] = ['the garden beds and the paths', 'the garden beds  and the paths']
      expect(joined(`echo "${one}"`, choices(one)).length, String(shell)).toBeGreaterThan(0)
      for (const width of WIDTHS) {
        const view = read(drawn(width, `echo "${two}"`, { choices: choices(two) }))
        if (view.whole) expect(view.command === `echo "${two}"` || withBreaks(view.command!, `echo "${two}"`), String(width)).toBe(true)
      }
    }
  })

  it('what stands in plain quotes is no doubt: a quote after a backslash, a bracket, a mark', () => {
    for (const [command, choice] of [['git commit -m "Add (beds) & paths [new] #12" text/x', 'git commit -m \'Add (beds) & paths [new] #12\' text/x'],
      ['git commit -m "say \\"hi\\" to the beds" text/x', 'git commit -m "say \\"hi\\" to the beds" text/x']]) {
      const choices = [YES, always(choice), NO]
      expect(joined(command, choices).length, command).toBeGreaterThan(0)
      for (const width of joined(command, choices)) expect(read(drawn(width, command, { choices })).command).toBe(command)
    }
  })

  it.each([
    ['after a backslash', 'cp text/plans/garden\\ beds/paths.md text/plans/old/paths.md', 'cp text/plans/garden\\  beds/paths.md text/plans/old/paths.md'],
    ['in a here-document', 'cat <<EOF text/plans/garden.md text/plans/beds.md', 'cat <<EOF text/plans/garden.md  text/plans/beds.md'],
    ['in `${\u2026}`', 'x=${y:-text/plans/garden/beds text/plans/paths} npm run build', 'x=${y:-text/plans/garden/beds  text/plans/paths} npm run build'],
    ['in `$\'\u2026\'`', 'echo $\'text/plans/garden/it\\\'s beds text/plans/paths\' text/x', 'echo $\'text/plans/garden/it\\\'s beds  text/plans/paths\' text/x'],
    ['in quotes in quotes', 'echo "$(ls "text/plans/garden beds/of the paths")" text/x', 'echo "$(ls "text/plans/garden  beds/of the paths")" text/x'],
    ['before a comment', 'ls text/plans/garden text/plans/beds text/plans/paths # the', 'ls text/plans/garden  text/plans/beds text/plans/paths # the'],
    ['beside backticks', 'ls text/plans/`date`/garden text/plans/beds text/plans/paths', 'ls text/plans/`date`/garden  text/plans/beds text/plans/paths'],
    ['in quotes in backticks', 'echo "`ls "text/plans/garden beds/of the paths"`" text/x', 'echo "`ls "text/plans/garden  beds/of the paths"`" text/x'],
    ['in brackets', '[[ "garden beds" =~ (garden beds) ]] && cat text/plans/garden.md', '[[ "garden beds" =~ (garden  beds) ]] && cat text/plans/garden.md'],
    ['in an index', 'm[garden beds]=1 && cat text/plans/garden.md text/plans/beds.md', 'm[garden  beds]=1 && cat text/plans/garden.md text/plans/beds.md'],
    ['beside a variable', 'printf "<%s>" "$BASH_EXECUTION_STRING" garden beds text/plans', 'printf "<%s>" "$BASH_EXECUTION_STRING" garden  beds text/plans'],
    ['between two quotes, each with an apostrophe', 'printf "<%s>" "it\'s $x" garden\\ beds text/x "it\'s"', 'printf "<%s>" "it\'s $x" garden\\  beds text/x "it\'s"'],
    ['after an apostrophe, beside a variable', 'printf "<%s>" "it\'s $x garden beds isn\'t" text/plans/x', 'printf "<%s>" "it\'s $x garden  beds isn\'t" text/plans/x'],
    ['in `${\u2026}` between two apostrophes', 'x="it\'s $HOME"; y=${z:-garden beds}; echo "$y" "it\'s"', 'x="it\'s $HOME"; y=${z:-garden  beds}; echo "$y" "it\'s"'],
    ['after a quote in `$\'\u2026\'` and before a comment', 'printf "<%s>" $\'it\\\'s\' text/garden\\ beds text/x # \'', 'printf "<%s>" $\'it\\\'s\' text/garden\\  beds text/x # \''],
  ])('%s: not read, with one or with two', (_what, one, two) => {
    for (const command of [one, two]) expect(joined(command)).toEqual([])
  })
})

// What #6258 holds a command's yes for, on the narrow panes above.
describe('a command over two rows whose yes is the computer\'s (#6258)', () => {
  const numbers = (view: QuestionView) => view.rows.filter((row) => !row.onComputer).map((row) => row.number)
  // The mark further down: row 1 may be out of sight, and a row of the command in its place.
  // Real screens: at 42 columns the card puts the command on one row, at 50 and 62 it shows it as drawn.
  it.each(['42', '50', '62'])('at %s columns, Codex\'s mark off row 1: the same words, and only its No from afar', (width) => {
    const pane = stripAnsi(Object.fromEntries(sweep('cp'))[width])
    const [top, moved] = [pane, pane.replace('\u203a 1.', '  1.').replace('  2. Yes', '\u203a 2. Yes')].map(read)
    expect(top.whole).toBe(true)
    expect(numbers(top)).toContain('1')
    expect([moved.question, moved.command, numbers(moved)]).toEqual([top.question, top.command, ['3']])
    expect(moved.whole).toBe(false)
  })

  // Real screens at every width: one request, named by the same rows wherever the cursor stands.
  it.each(['cp', 'python', 'touch'])('its mark off row 1: the same request, with the same choices: %s', (name) => {
    const said = (view: QuestionView) => JSON.stringify([view.question, view.mark, view.rows.map((row) => row.label)])
    const others = sweep(name).filter(([, drawn]) => {
      const pane = stripAnsi(drawn), top = read(pane)
      return ['2', '3'].some((row) => {
        const moved = pane.replace('\u203a 1.', '  1.').replace(`  ${row}. `, `\u203a ${row}. `)
        return top.whole && said(read(moved)) !== said(top)
      })
    }).map(([width]) => width)
    expect(others).toEqual([])
  })

  it('a reason whose row may run on over it: not whole, put on one row or not', () => {
    for (const command of [PYTHON, TOUCH]) {
      const view = read(drawn(42, command, { reason: 'Check \u270c it' }))
      expect(view.question).toMatch(/^Not the whole command: /)
      expect(numbers(view)).toEqual(['3'])
    }
  })

  it('its edits too', () => {
    const edits = sweep('edits').find(([width]) => width === '42')![1]
    expect(numbers(read(edits))).toEqual(['1', '2', '3'])
    const moved = edits.replace(/^\u001b\[[\d;]*m\u203a|\u203a(?= 1\.)/m, ' ')
    expect(moved).not.toBe(edits)
    expect(numbers(read(moved))).toEqual(['3'])
  })
})


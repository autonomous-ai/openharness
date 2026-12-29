/**
 * #6063: each rule that keeps an approval's yes on the computer, one test a rule, so that undoing any one of them turns a
 * test red. Panes are the engines' own captures (claude/__fixtures__/permission-*-2.1.357, codex/__fixtures__/*) with one
 * line changed, or made up in their layouts; every name is made up and every key fake, joined at run time.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from './facets/screen.js'
import { locateQuestionPane } from './kit/questionPane.js'
import { screenFor } from './screens.js'

type Engine = 'claude' | 'codex'
const read = (engine: Engine, pane: string): QuestionView | null => {
  const view = screenFor(engine).inspect(pane).question
  return view?.kind === 'question' ? view : null
}
const free = (view: QuestionView | null) => view?.rows.filter((row) => !row.onComputer).map((row) => `${row.number}. ${row.label}`) ?? []
/** Whether only a No (or Cancel) may be pressed from afar. */
const onlyNo = (view: QuestionView | null) => view !== null && free(view).every((row) => /^\d\. (?:No|Cancel)\b/.test(row))
/** Whether every row, a yes among them, may be pressed from afar. */
const allFree = (view: QuestionView | null) => view !== null && view.rows.every((row) => !row.onComputer)
const own = (engine: Engine, name: string) => readFileSync(new URL(`./${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')
/** [name]'s capture with the line that reads [from], SGR aside, drawn as [to]. */
const swap = (engine: Engine, name: string, from: string, to: string) => {
  const lines = own(engine, name).split('\n'), at = lines.findIndex((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() === from)
  expect(at).toBeGreaterThanOrEqual(0)
  return [...lines.slice(0, at), to, ...lines.slice(at + 1)].join('\n')
}
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))

const frame = (w: number) => '\u2500'.repeat(w), rule = (w: number) => '\u254c'.repeat(w)
/** Claude Code 2.1.357's command dialog: its frame, heading, the model's words, the command, its rows. */
function claude({ command, rows = ['Yes', 'No'], w = 80 }: { command: string[]; rows?: string[]; w?: number }): string {
  const box = (lines: string[]) => lines.length === 1 ? [` ${lines[0]}`] : lines.map((line) => ` \u2502 ${line}`)
  return ['\u25cf Working', '', frame(w), ' Bash command', ' List', rule(w), ...box(command), rule(w), ' Do you want to proceed?',
    ...rows.map((row, i) => `${i ? '   ' : ' \u276f '}${i + 1}. ${row}`), '', ' tab to amend \u00b7 esc to cancel'].join('\n')
}
/** Codex 0.180.0's command dialog: its title, environment, reason, the command, its rows. */
function codex({ command, title = '  Would you like to run the following command?', rows = ['Yes, proceed (y)', 'No, and tell Codex what to do differently (esc)'] }:
  { command: string[]; title?: string; rows?: string[] }): string {
  return ['    \u25b8 Running \u2026', '', title, '', '  Environment: local', '', '  Reason: List', '',
    ...command.map((line, i) => `  ${i ? '' : '$ '}${line}`), '', '', ...rows.map((row, i) => `${i ? ' ' : '\u203a'} ${i + 1}. ${row}`), '',
    '  Press enter to confirm or esc to cancel'].join('\n')
}

const PLAN = 'plan-implementation-0.178.0-100x30.txt'
const MCP = 'mcp-tool-approval-0.178.0-100x30.txt'
const EDITS = 'approval-patch-0.180.0-80x24.txt'

describe('a Codex dialog it knows by its title is read only as Codex draws it', () => {
  it.each<[string, string]>([['its plan', PLAN], ['an MCP tool', MCP], ['its edits', EDITS]])('Codex: %s as drawn keeps its yes', (_, name) => {
    expect(allFree(read('codex', own('codex', name)))).toBe(true)
  })

  it('Codex: a plan under a second plan title is not known', () => {
    expect(onlyNo(read('codex', swap('codex', PLAN, '  • Fix the bug', '  Implement this plan?')))).toBe(true)
  })

  it('Codex: a plan whose rows are not its own, word for word, is not known', () => {
    const pane = swap('codex', PLAN, '\u203a 1. Yes, implement this plan          Switch to Default and start coding',
      '\u203a 1. Yes, run all of it now            Switch to Default and start coding')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  it.each([['a `$` row', '  $ touch REAL'], ['a hidden-rows line', '  [\u2026 3 lines] ^a view all']])('Codex: a plan with %s under its title is not known', (_, row) => {
    expect(onlyNo(read('codex', swap('codex', PLAN, '  Implement this plan?', `  Implement this plan?\n\n${row}`)))).toBe(true)
  })

  it('Codex: an MCP tool with no `Field n/m` row over its title is not known', () => {
    expect(onlyNo(read('codex', swap('codex', MCP, '  Field 1/1', '')))).toBe(true)
  })

  it('Codex: an MCP tool under a second `Field n/m` row is not known', () => {
    expect(onlyNo(read('codex', swap('codex', MCP, '\u2022 Calling fake.publish({"version":"1.2.0"})', '  Field 1/1')))).toBe(true)
  })

  // A two-column row's description wraps under it: those lines are the dialog's own, not a row cut short.
  it('Codex: an MCP tool whose descriptions wrap at 60 columns keeps its yes', () => {
    expect(allFree(read('codex', own('codex', 'mcp-tool-approval-0.178.0-60x20.txt')))).toBe(true)
  })
})

describe('a Codex command is whole only in its own layout', () => {
  it('Codex: a command in its own layout keeps its yes', () => {
    expect(read('codex', codex({ command: ['touch REAL'] }))).toMatchObject({ command: 'touch REAL', whole: true })
  })

  it('Codex: a command without its "No, and tell Codex" row is not whole', () => {
    const view = read('codex', codex({ command: ['touch REAL'], rows: ['Yes, proceed (y)', 'No, stop here (esc)'] }))
    expect(view?.whole).toBeFalsy()
    expect(onlyNo(view)).toBe(true)
  })

  it('Codex: a title out of its own column is not its own', () => {
    const view = read('codex', codex({ command: ['touch REAL'], title: '   Would you like to run the following command?' }))
    expect(view?.whole).toBeFalsy()
    expect(onlyNo(view)).toBe(true)
  })

  it('Codex: a lone `$` row under the command is a second `$` row', () => {
    const view = read('codex', codex({ command: ['touch REAL', '$'] }))
    expect(view?.whole).toBeFalsy()
    expect(onlyNo(view)).toBe(true)
  })
})

describe('Codex edits name one destination, alone', () => {
  it('Codex: edits under a second edits title are not whole', () => {
    const pane = swap('codex', EDITS, '• Added release.txt (+1 -0)', '  Would you like to make the following edits?\n\n\u2022 Added release.txt (+1 -0)')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  it('Codex: edits with a second Destination row are not whole', () => {
    expect(onlyNo(read('codex', swap('codex', EDITS, '  Description: Apply proposed file edits', '  Destination: /work/other.txt')))).toBe(true)
  })

  it('Codex: edits with a row after the destination are not whole', () => {
    expect(onlyNo(read('codex', swap('codex', EDITS, '  Destination: /work/release.txt', '  Destination: /work/release.txt\n\n  Files: 2')))).toBe(true)
  })

  it('Codex: a destination cut with `\u2026` is not whole', () => {
    expect(onlyNo(read('codex', swap('codex', EDITS, '  Destination: /work/release.txt', '  Destination: /work/rel\u2026')))).toBe(true)
  })
})

describe('a Claude Code subject is read from its own rows, under its own question', () => {
  const EDIT = 'permission-edit-2.1.357-100x30.txt', FETCH = 'permission-fetch-2.1.357-100x30.txt'
  const READ = 'permission-read-2.1.357-100x30.txt', TOOL = 'permission-mcp-2.1.357-100x30.txt'
  const NOTEBOOK = 'permission-notebook-2.1.357-100x30.txt'
  it.each([EDIT, FETCH, READ, TOOL, NOTEBOOK])('Claude Code: %s as drawn keeps its yes', (name) => {
    expect(allFree(read('claude', own('claude', name)))).toBe(true)
  })

  it('Claude Code: a subject over a third dashed rule is not whole', () => {
    expect(onlyNo(read('claude', swap('claude', EDIT, ' 1 +new line', ` 1 +new line\n${rule(100)}`)))).toBe(true)
  })

  it.each<[string, string, string]>([
    ['an edit', EDIT, ' Do you want to make this edit to notes.txt?'],
    ['a fetch', FETCH, ' Do you want to allow Claude to fetch this content?'],
    ['a read', READ, ' Do you want to proceed?'],
    ['a tool', TOOL, ' Do you want to proceed?'],
  ])('Claude Code: %s under another kind\'s question is not whole', (_, name, asked) => {
    const other = asked === ' Do you want to proceed?' ? ' Do you want to make this edit to notes.txt?' : ' Do you want to proceed?'
    expect(onlyNo(read('claude', swap('claude', name, asked, other)))).toBe(true)
  })

  it('Claude Code: a file named over two rows that aren\'t its wrap is not whole', () => {
    expect(onlyNo(read('claude', swap('claude', EDIT, ' notes.txt', ' notes.txt\n and more words')))).toBe(true)
  })

  it('Claude Code: a fetch with a second row under its host is not whole', () => {
    const pane = swap('claude', FETCH, ' Claude wants to fetch content from example.invalid', ' Claude wants to fetch content from example.invalid\n and more words')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it('Claude Code: a read whose box holds a second call is not whole', () => {
    expect(onlyNo(read('claude', swap('claude', READ, ' Read(/srv/outside/notes.txt)', ' Read(/srv/outside/notes.txt)\n Read(/srv/other/a.txt)')))).toBe(true)
  })

  it('Claude Code: a notebook without its cell row is not whole', () => {
    expect(onlyNo(read('claude', swap('claude', NOTEBOOK, ' Replace cell contents for cell c1', ' Replace its contents')))).toBe(true)
  })

  it('Claude Code: a fetch whose "don\'t ask again" row names another host is not whole', () => {
    const pane = swap('claude', FETCH, "   2. Yes, and don't ask again for example.invalid", "   2. Yes, and don't ask again for other.invalid")
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it('Claude Code: a tool named behind a gutter is not whole', () => {
    expect(onlyNo(read('claude', swap('claude', TOOL, ' fake \u2014 Publish Tool: (MCP)', ' \u2502 fake \u2014 Publish Tool: (MCP)')))).toBe(true)
  })
})

describe('what the mask hides is not seen, so a card with it is not whole', () => {
  it('Claude Code: a command in its own layout keeps its yes', () => {
    expect(read('claude', claude({ command: ['touch REAL'] }))).toMatchObject({ command: 'touch REAL', whole: true })
  })

  it('Claude Code: a key in one row of a command is masked, and the card not whole', () => {
    const view = read('claude', claude({ command: ['touch REAL', `export TOKEN=${KEY}`] }))
    expect(view?.command).not.toContain(KEY)
    expect(onlyNo(view)).toBe(true)
  })

  it('Codex: a key in a command of one row is masked, and the card not whole', () => {
    const view = read('codex', codex({ command: [`curl -H 'x: ${KEY}' example.invalid`] }))
    expect(view?.command).not.toContain(KEY)
    expect(onlyNo(view)).toBe(true)
  })

  it('Claude Code: a key in a row of a command card is masked, and the card not whole', () => {
    const view = read('claude', claude({ command: ['touch REAL'], rows: ['Yes', `Yes, allow reading from /work/${KEY} during this session`, 'No'] }))
    expect(view?.rows.map((row) => row.label).join('\n')).not.toContain(KEY)
    expect(onlyNo(view)).toBe(true)
  })
})

/** Claude Code 2.1.357's command dialog with its choices drawn row by row as given: a label's wrap sits at column 6. */
function claudeDrawn(choices: string[], w = 80): string {
  return ['\u25cf Working', '', frame(w), ' Bash command', ' List', rule(w), ' touch REAL', rule(w), ' Do you want to proceed?', ...choices, '',
    ' tab to amend \u00b7 esc to cancel'].join('\n')
}
const wrap = (line: string) => `      ${line}`

describe('a row is whole only with what hangs under it read as its own', () => {
  it('Claude Code: a command whose rows are drawn plainly keeps its yes', () => {
    expect(read('claude', claudeDrawn([' \u276f 1. Yes', '   2. Yes, allow all edits', '   3. No']))).toMatchObject({ command: 'touch REAL', whole: true })
  })

  // A row's wrap may hold a footer's words: the rows read on past it, to a row cut short below.
  it('Claude Code: footer words in a folder\'s wrap don\'t end the rows, and a cut row under them gives no yes', () => {
    const pane = claudeDrawn([' \u276f 1. Yes', '   2. Yes, and always allow access to', wrap(`/work/${'f'.repeat(50)}/enter to confirm from this project`),
      '   3. Yes, allow all edits', wrap('stray words'), '   4. No'])
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // A wrap that reads as a row (`3. stray`) is its row's: read as row 3, the No, it would hide what hangs after it.
  it('Claude Code: a row whose wrap reads as a row, then words not its own, gives no yes', () => {
    const pane = claudeDrawn([' \u276f 1. Yes', '   2. Yes, allow all edits', wrap('3. stray'), wrap('more stray'), '   3. No'])
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // A folder whose wrap starts like a row (`12. chapter`) is read whole, as its row's (the reader's own reading: the
  // mask after it may still cut a wrap it can't place).
  it('Claude Code: a folder whose wrap starts like a row is read whole, in its label', () => {
    const folder = `/work/${'a'.repeat(33)} 12. chapter`
    const pane = claudeDrawn([' \u276f 1. Yes', `   2. Yes, and always allow access to ${folder.split(' 12.')[0]}`, wrap('12. chapter from this project'), '   3. No'])
    const view = locateQuestionPane(pane, 'claude')?.view as QuestionView | null
    expect(view).toMatchObject({ command: 'touch REAL', whole: true })
    expect(view?.rows[1].label).toBe(`Yes, and always allow access to ${folder} from this project`)
  })

  it('Claude Code: two spaces in a command\'s row cut it', () => {
    expect(onlyNo(read('claude', claudeDrawn([' \u276f 1. Yes', '   2. Yes, allow  all edits', '   3. No'])))).toBe(true)
  })

  it('Claude Code: two spaces in the words hanging under a command\'s row cut it', () => {
    const pane = claudeDrawn([' \u276f 1. Yes', `   2. Yes, allow ${'a'.repeat(59)}`, wrap('words  apart'), '   3. No'])
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // What hangs is the label's next words, in order: a word it already has, again, is not.
  it('Claude Code: a row with one of its own words hanging under it again gives no yes', () => {
    expect(onlyNo(read('claude', claudeDrawn([' \u276f 1. Yes', '   2. Yes, allow all edits', wrap('edits'), '   3. No'])))).toBe(true)
  })
})

describe('a title, a width and a gutter are each the dialog\'s own', () => {
  it('Codex: an MCP tool whose one `Field n/m` row is not right over its title is not known', () => {
    const lines = own('codex', MCP).split('\n'), plain = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd()
    const field = lines.findIndex((line) => plain(line) === '  Field 1/1'), calling = lines.findIndex((line) => plain(line).startsWith('\u2022 Calling'))
    expect(Math.min(field, calling)).toBeGreaterThanOrEqual(0)
    const pane = lines.flatMap((line, i) => i === field ? [''] : i === calling ? ['  Field 1/1', line] : [line]).join('\n')
    expect(pane.match(/Field 1\/1/g)?.length).toBe(1)
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  // Built: a file over two rows, the second without Claude Code's gutter.
  it('Claude Code: a file wrapped onto a row without its gutter is not whole', () => {
    const pane = [frame(80), ' Create file', ` \u2502 ${'a'.repeat(76)}`, 's/notes.txt', rule(80), '  1 x', rule(80), ' Do you want to create notes.txt?',
      ' \u276f 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No', '', ' tab to amend \u00b7 esc to cancel'].join('\n')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })
})

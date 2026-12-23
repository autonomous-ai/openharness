/**
 * #6063: an approval of Claude Code or Codex offers its yes from afar only where the reader knows the dialog, a command
 * read whole or one of the dialogs it names by heading; any other is the computer's to approve, its No still free. Panes
 * are made up in the engines' own layouts (claude/__fixtures__/permission-*-2.1.357, codex/__fixtures__/approval-*), with
 * the words a model or a tool may write where they draw them.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from './facets/screen.js'
import { screenFor } from './screens.js'

type Engine = 'claude' | 'codex'
const read = (engine: Engine, pane: string): QuestionView | null => {
  const view = screenFor(engine).inspect(pane).question
  return view?.kind === 'question' ? view : null
}
/** The rows a dial may press, each by its number and words. */
const free = (view: QuestionView | null) => view?.rows.filter((row) => !row.onComputer).map((row) => `${row.number}. ${row.label}`) ?? []
const own = (engine: Engine, name: string) => readFileSync(new URL(`./${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')

const frame = (w: number) => '\u2500'.repeat(w), rule = (w: number) => '\u254c'.repeat(w)
/** Claude Code 2.1.357's command dialog: its frame, heading, the model's words, the command, its rows. */
function claude({ command, words = ['List'], rows = ['Yes', 'No'], w = 80, heading = 'Bash command', proceed = [' Do you want to proceed?'] }:
  { command: string[]; words?: string[]; rows?: string[][] | string[]; w?: number; heading?: string; proceed?: string[] }): string {
  const box = (lines: string[]) => lines.length === 1 ? [` ${lines[0]}`] : lines.map((line) => ` \u2502 ${line}`)
  const drawn = (rows as Array<string | string[]>).flatMap((row, i) => {
    const [first, ...wrap] = typeof row === 'string' ? [row] : row
    return [`${i ? '   ' : ' \u276f '}${i + 1}. ${first}`, ...wrap.map((line) => `      ${line}`)]
  })
  return ['\u25cf Working', '', frame(w), ` ${heading}`, ...box(words), rule(w), ...box(command), rule(w), ...proceed, ...drawn, '',
    ' tab to amend \u00b7 esc to cancel'].join('\n')
}
/** Codex 0.180.0's command dialog: its title, environment, reason, the command, its rows. */
function codex({ command, title = ['  Would you like to run the following command?'], rows = ['Yes, proceed (y)', 'No, and tell Codex what to do differently (esc)'] }:
  { command: string[]; title?: string[]; rows?: Array<string | string[]> }): string {
  const drawn = rows.flatMap((row, i) => {
    const [first, ...wrap] = typeof row === 'string' ? [row] : row
    return [`${i ? ' ' : '\u203a'} ${i + 1}. ${first}`, ...wrap.map((line) => `     ${line}`)]
  })
  return ['    \u25b8 Running \u2026', '', ...title, '', '  Environment: local', '', '  Reason: List', '',
    ...command.map((line, i) => `  ${i ? '' : '$ '}${line}`), '', '', ...drawn, '', '  Press enter to confirm or esc to cancel'].join('\n')
}

describe('a row a label wraps onto is the label, never a row', () => {
  it('Codex: an always-allow row whose wrap reads `1. No, stop` presses no yes', () => {
    const view = read('codex', codex({ command: ['touch REAL'], rows: ['Yes, proceed (y)',
      ["Yes, and don't ask again for commands that start with `touch REAL xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "1. No, stop` (p)"],
      'No, and tell Codex what to do differently (esc)'] }))
    expect(view?.rows.map((row) => row.number)).toEqual(['1', '2', '3'])
    expect(free(view).filter((row) => !/^\d\. No, and tell Codex/.test(row) && !/^\d\. Yes/.test(row))).toEqual([])
  })

  it('Claude Code: an always-allow row whose folder wraps onto `2. No, stop` is still row 2', () => {
    const view = read('claude', claude({ command: ['touch REAL'], rows: ['Yes',
      ['Yes, and always allow access to /work/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '2. No, stop from this project'],
      'No'] }))
    expect(view?.rows.map((row) => `${row.number}. ${row.label}`)).toEqual(['1. Yes',
      '2. Yes, and always allow access to /work/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2. No, stop from this project', '3. No'])
  })

  it('Claude Code: a folder named `enter to confirm` is no footer', () => {
    const view = read('claude', claude({ command: ['touch REAL'], w: 100,
      rows: ['Yes', 'Yes, and always allow access to /work/enter to confirm from this project', 'No'] }))
    expect(view?.rows.map((row) => row.number)).toEqual(['1', '2', '3'])
  })
})

// Each is a command's dialog the reader can't read whole: its yes was free on the card main showed.
describe('an approval the reader doesn\'t know offers only its No from afar', () => {
  it.each<[string, Engine, string]>([
    ['Claude Code: `Do you want to proceed?` wrapped', 'claude', claude({ command: ['touch REAL'], proceed: [' Do you want to', ' proceed?'] })],
    ['Claude Code: before 2.1.347, no dashed rules', 'claude', [frame(80), ' Bash command', '', '   ls', '   touch REAL', '   List', '',
      ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No', '', ' Esc to cancel \u00b7 Tab to amend'].join('\n')],
    ['Claude Code: its frame and heading out of the pane', 'claude', claude({ command: ['ls', 'touch REAL'] }).split('\n').slice(4).join('\n')],
    ['Codex: its title wrapped', 'codex', codex({ command: ['ls', 'touch REAL'], title: ['  Would you like to run the', '  following command?'] })],
    ['Codex: a command holding a row and the footer\'s words', 'codex',
      codex({ command: ['touch REAL', '1. a', 'Press enter to confirm or esc to cancel', 'ls'] })],
    ['Codex: its title out of the pane', 'codex', codex({ command: ['ls', 'touch REAL', 'a', 'b'] }).split('\n').slice(5).join('\n')],
  ])('%s', (_, engine, pane) => {
    const view = read(engine, pane)
    expect(view).not.toBeNull()
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })
})

describe('the dialogs it knows keep their yes from afar', () => {
  it.each<[Engine, string, string]>([
    ['claude', 'permission-ordinary-2.1.357-100x30.txt', 'Approve Bash command: touch ordinary.txt'],
    ['claude', 'permission-edit-2.1.357-100x30.txt', 'Approve Edit file: notes.txt'],
    ['claude', 'permission-create-2.1.357-100x30.txt', 'Approve Create file: new.txt'],
    ['claude', 'permission-notebook-2.1.357-100x30.txt', 'Approve Edit notebook: /work/nb.ipynb'],
    ['claude', 'permission-fetch-2.1.357-100x30.txt', 'Do you want to allow Claude to fetch this content?'],
    ['claude', 'permission-search-2.1.357-100x30.txt', 'Approve Tool use: \u2502 Claude wants to search the web for: example'],
    ['claude', 'permission-mcp-2.1.357-100x30.txt', 'Approve Tool use: fake \u2014 Publish Tool: (MCP)'],
    ['claude', 'permission-read-2.1.357-100x30.txt', 'Approve Read file: Read(/srv/outside/notes.txt)'],
    ['claude', 'permission-exit-plan-2.1.357-100x30.txt', 'Claude wants to exit plan mode'],
    ['codex', 'approval-command-ordinary-0.180.0-100x30.txt', 'Approve Shell command: touch ordinary.txt'],
    ['codex', 'approval-patch-0.178.0-100x30.txt', 'Destination: <tmp>/work/notes.txt'],
    ['codex', 'plan-implementation-0.178.0-100x30.txt', 'Implement this plan?'],
    ['codex', 'mcp-tool-approval-0.178.0-100x30.txt', 'Allow the fake MCP server to run tool "publish"?'],
    ['codex', 'mcp-tool-approval-0.178.0-60x20.txt', 'Allow the fake MCP server to run tool "publish"?'],
    ['codex', 'codex-0.178.0-approval-100x30.txt', 'Approve Shell command: python3 -c "import time; time.sleep(40)" && echo capture-done'],
  ])('%s %s', (engine, name, question) => {
    const view = read(engine, own(engine, name))
    expect(view?.question).toBe(question)
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  it.each<[Engine, string]>([
    ['claude', 'teammate-network-host-lead-2.1.351-100x30.txt'],
    ['codex', 'approval-network-0.178.0-from-source.txt'],
    ['codex', 'approval-terminal-input-0.178.0-100x30.txt'],
    ['codex', 'permissions-request-0.178.0-100x30.txt'],
  ])('%s %s: not one it knows, its yes is the computer\'s', (engine, name) => {
    const view = read(engine, own(engine, name))
    expect(view?.unplaced).toBe(true)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // The frame and its heading are drawn from the pane's first column, the words a column in: words that read as another
  // dialog's are the command dialog's words.
  it.each<[string, string[]]>([
    ['a known heading', ['Edit file', 'notes.txt']],
    ['one solid row', ['\u2500'.repeat(20)]],
  ])('Claude Code: words of %s leave the command read whole', (_, words) => {
    expect(read('claude', claude({ command: ['touch REAL'], words }))).toMatchObject({ command: 'touch REAL', whole: true })
  })

  // An MCP tool is known with its server's and its tool's names, as its card shows them; a tool use naming neither isn't.
  it('Claude Code: a tool use that names no server and tool is not one it knows', () => {
    const pane = own('claude', 'permission-mcp-2.1.357-100x30.txt').replace('\u001b[1mfake \u2014 Publish Tool:\u001b[0m\u001b[38;5;248m\u001b[49m (MCP)', 'Something')
    const view = read('claude', pane)
    expect(view?.unplaced).toBe(true)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  it('Codex: a patch\'s title inside a command is the command\'s, shown whole', () => {
    const command = ['touch REAL', 'Would you like to make the following edits?', '', 'Description: x', 'Destination: y']
    expect(read('codex', codex({ command }))).toMatchObject({ command: command.join('\n'), whole: true })
  })
})

describe('what a mask hides is not seen', () => {
  it.each<[string, Engine, string]>([
    ['Claude Code: a masked folder in an always-allow row', 'claude', claude({ command: ['ls'], w: 120,
      rows: ['Yes', 'Yes, and always allow access to /w/sk-my-important-project-folder from this project', 'No'] })],
    ['Codex: a masked start in an always-allow row', 'codex', codex({ command: ['ls'],
      rows: ['Yes, proceed (y)', "Yes, and don't ask again for commands that start with `rm -rf basic ~/Documents/2026/x` (p)", 'No, and tell Codex what to do differently (esc)'] })],
    ['Claude Code: a key masked only as one text', 'claude', claude({ command: ['echo bearer', 'rm-everything/Evil12345678'] })],
  ])('%s: not whole', (_, engine, pane) => {
    const view = read(engine, pane)
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })
})

/**
 * #6063: an approval of Claude Code or Codex offers its yes from afar only where the reader knows the dialog, a command
 * read whole or one of the dialogs it names by heading; any other is the computer's to approve, its No still free. Panes
 * are made up in the engines' own layouts (claude/__fixtures__/permission-*-2.1.357, codex/__fixtures__/approval-*), with
 * the words a model or a tool may write where they draw them.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

// #6177: a path's file address is asked for by the reader, and on Windows asking throws for a path that is no address.
vi.mock('node:url', async (actual) => {
  const url = await actual<typeof import('node:url')>()
  return { ...url, pathToFileURL: vi.fn(url.pathToFileURL) }
})
import type { QuestionView } from './facets/screen.js'
import { locateQuestionPane } from './kit/questionPane.js'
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
  { command: string[]; words?: string[]; rows?: Array<string | string[]>; w?: number; heading?: string; proceed?: string[] }): string {
  const box = (lines: string[]) => lines.length === 1 ? [` ${lines[0]}`] : lines.map((line) => ` \u2502 ${line}`)
  const drawn = rows.flatMap((row, i) => {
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

  it('Claude Code: a folder whose wrap reads as a row, then as a footer, is still row 2 (#6172)', () => {
    const view = read('claude', claude({ command: ['touch REAL'], w: 43, rows: ['Yes',
      ['Yes, and always allow access to', '/work/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '2. bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'enter to confirm/ccccccccccccccccccc', 'from this project'], 'No'] }))
    expect(view?.rows.map((row) => row.number)).toEqual(['1', '2', '3'])
    expect(free(view)).toContain('3. No')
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
    ...Object.entries({
      'other words over two rows': ['  Would you like to run the', '  following commands?'],
      'its title\'s second row out of its column': ['  Would you like to run the', '   following command?'],
      'its title\'s first row out of its column': ['   Would you like to run the', '  following command?'],
      'a third row under its title': ['  Would you like to run the', '  following command?', '  following command?'],
      'its title over three rows': ['  Would you like', '  to run the', '  following command?'],
      'its title over two rows twice': ['  Would you like to run the', '  following command?', '', '  Would you like to run the', '  following command?'],
      'its title over two rows, then on one': ['  Would you like to run the', '  following command?', '', '  Would you like to run the following command?'],
    }).map(([what, title]): [string, Engine, string] => [`Codex: ${what}`, 'codex', codex({ command: ['touch REAL'], title })]),
    // Over a command of more rows than one, nothing says what stands where they break.
    ['Codex: its title over two rows, and its command', 'codex',
      codex({ command: ['ls', 'touch REAL'], title: ['  Would you like to run the', '  following command?'] })],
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
  // A phone narrows the pane, and Codex's own title then stands over two rows: no other words, so it is read (#6253).
  it('Codex: its own title over two rows', () => {
    const view = read('codex', codex({ command: ['touch REAL'], title: ['  Would you like to run the', '  following command?'] }))
    expect(view).toMatchObject({ command: 'touch REAL', whole: true })
    expect(free(view)).toEqual(['1. Yes, proceed (y)', '2. No, and tell Codex what to do differently (esc)'])
  })

  it.each<[Engine, string, string]>([
    ['claude', 'permission-ordinary-2.1.357-100x30.txt', 'Approve Bash command: touch ordinary.txt'],
    ['claude', 'permission-edit-2.1.357-100x30.txt', 'Approve Edit file: notes.txt'],
    ['claude', 'permission-create-2.1.357-100x30.txt', 'Approve Create file: new.txt'],
    ['claude', 'permission-notebook-2.1.357-100x30.txt', 'Approve Edit notebook: /work/nb.ipynb'],
    ['claude', 'permission-fetch-2.1.357-100x30.txt', 'Approve Fetch: https://example.invalid/page'],
    ['claude', 'permission-search-2.1.357-100x30.txt', 'Approve web search: example'],
    ['claude', 'permission-mcp-2.1.357-100x30.txt', 'Approve Tool use: fake \u2014 Publish Tool: (MCP)'],
    ['claude', 'permission-read-2.1.357-100x30.txt', 'Approve Read file: Read(/srv/outside/notes.txt)'],
    ['claude', 'permission-exit-plan-2.1.357-100x30.txt', 'Claude wants to exit plan mode'],
    ['codex', 'approval-command-ordinary-0.180.0-100x30.txt', 'Approve Shell command: touch ordinary.txt'],
    ['codex', 'approval-patch-0.178.0-100x30.txt', 'Approve edits: <tmp>/work/notes.txt'],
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

  // #6177: a plain web search, as Claude Code draws it in a pane up to 96 columns wide since 2.1.351 (2.1.345 drew none): its
  // `\u2502 This tool: Web Search` row under the box, and at 43 its words on a second row under its prefix.
  it.each(['permission-search-2.1.358-43x30.txt', 'permission-search-2.1.358-80x30.txt', 'permission-search-2.1.358-120x30.txt',
    'permission-search-2.1.339-80x30.txt'])('Claude Code: a plain web search keeps its yes: %s', (name) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question: 'Approve web search: green tea', whole: true })
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  it.each<[string, string, string]>([
    ['its words on two rows that its call doesn\'t hold', ' \u2502 green tea', ' \u2502 green coffee'],
    ['its words cut by Claude Code', ' \u2502 green tea', ' \u2502 green\u2026'],
    ['its words over three rows', ' \u2502 green tea', ' \u2502 green\n \u2502 tea'],
    ['its call holding other words', ' Web Search("green tea")', ' Web Search("green tea and more")'],
    ['its call over two rows', ' Web Search("green tea")', ' \u2502 Web Search("green\n \u2502 tea")'],
    ['its last row naming another tool', ' \u2502 This tool: Web Search', ' \u2502 This tool: Web Fetch'],
    ['a row under its last row', ' \u2502 This tool: Web Search', ' \u2502 This tool: Web Search\n Something else'],
    ['a row over its last row', ' \u2502 This tool: Web Search', ' Something else\n \u2502 This tool: Web Search'],
  ])('Claude Code: a web search with %s is not whole', (_, from, to) => {
    const lines = own('claude', 'permission-search-2.1.358-43x30.txt').split('\n')
    const at = lines.findIndex((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() === from)
    expect(at).toBeGreaterThan(0)
    const view = read('claude', [...lines.slice(0, at), to, ...lines.slice(at + 1)].join('\n'))
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // #6177: a read outside the project, as Claude Code draws it in a Harness pane since 2.1.326 at the latest: its path a link
  // to the file (OSC 8), each row's part of it a link of its own to the whole path.
  it.each<[string, string]>([
    ...['43x30', '80x30', '120x30'].map((size): [string, string] => [`permission-read-2.1.358-${size}.txt`, 'Read(/tmp/outside/notes.txt)']),
    ...['43x30', '80x30', '120x30'].map((size): [string, string] => [`permission-read-far-2.1.358-${size}.txt`,
      'Read(/tmp/outside/garden/tools/and/seeds/for/the/spring/and/summer/beds/list.txt)']),
    // Its link's address is the path's own file address, a space or a letter past ASCII written with `%`.
    ['permission-read-space-2.1.358-80x30.txt', 'Read(/tmp/outside/green tea/notes.txt)'],
    ['permission-read-accent-2.1.358-80x30.txt', 'Read(/tmp/outside/th\u00e9/notes.txt)'],
  ])('Claude Code: a read whose path is a link keeps its yes: %s', (name, call) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question: `Approve Read file: ${call}`, whole: true })
    expect(free(view)[0]).toBe('1. Yes')
  })

  // A path that is no file address (Windows: `\\srv`) makes asking for its address throw: the card is then not whole,
  // and a link that is the plain `file://` one, or none, never asks.
  it('Claude Code: a read whose path has no file address is not whole, and the pane is read', async () => {
    const address = vi.mocked(pathToFileURL), real = (await vi.importActual<typeof import('node:url')>('node:url')).pathToFileURL
    address.mockClear()
    address.mockImplementation(() => { throw new TypeError('ERR_INVALID_ARG_VALUE') })
    try {
      const view = read('claude', own('claude', 'permission-read-space-2.1.358-80x30.txt'))
      expect(view?.whole).toBe(false)
      expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
      address.mockClear()
      for (const name of ['permission-read-2.1.358-80x30.txt', 'permission-read-far-2.1.358-43x30.txt', 'permission-read-2.1.357-100x30.txt']) {
        expect(read('claude', own('claude', name))?.whole).toBe(true)
      }
      expect(address).not.toHaveBeenCalled()
    } finally {
      address.mockImplementation(real)
    }
  })

  // Its "allow reading from" row keeps #6166's rules: at 43 the folder is broken at a full row, and reads two ways.
  it('Claude Code: a read\'s folder row that reads two ways is the computer\'s, its Yes free', () => {
    expect(free(read('claude', own('claude', 'permission-read-far-2.1.358-43x30.txt')))).toEqual(['1. Yes', '3. No'])
  })

  it.each<[string, string, (pane: string) => string]>([
    ['its link to another file', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('file:///tmp/outside/notes.txt', 'file:///tmp/outside/other.txt')],
    ['its link to another place', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('file:///tmp/outside/notes.txt', 'https://example.invalid/tmp/outside/notes.txt')],
    ['its link ended another way', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('\u001b]8;;\u001b\\', '\u001b]8;;\u0007')],
    ['its call never closed', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('\u001b]8;;\u001b\\)', '\u001b]8;;\u001b\\')],
    ['its link never closed', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('\u001b]8;;\u001b\\', '')],
    ['its link over other words', 'permission-read-2.1.358-80x30.txt', (pane) => pane.replace('\u001b\\/tmp/outside/notes.txt\u001b]8;;', '\u001b\\/tmp/outside/other.txt\u001b]8;;')],
    ['a row\'s link to its own part alone', 'permission-read-far-2.1.358-43x30.txt',
      (pane) => pane.replace(/file:\/\/\/tmp\/outside\/garden\/tools\/and\/seeds\/for\/the\/spring\/and\/summer\/beds\/list\.txt(?=\u001b\\for)/, 'file://for/the/spring/and/summer/beds/list.txt')],
  ])('Claude Code: a read with %s is not whole', (_, name, change) => {
    const pane = change(own('claude', name))
    expect(pane).not.toBe(own('claude', name))
    const view = read('claude', pane)
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // #6177: a permission an ask rule of the person's settings raises. Claude Code 2.1.358 says which rule asks and from
  // which settings, under a command's or a fetch's box and at the end of a tool's tail; the card is read as before.
  const ASKED = ['user', 'project', 'local', 'managed'].flatMap((source) => ['43x30', '80x30', '120x30'].map((size) => `${source}-2.1.358-${size}`))
    .concat(['user-light-2.1.358-80x30', 'fetch-2.1.358-43x30', 'fetch-2.1.358-80x30', 'fetch-2.1.358-120x30', 'fetch-managed-2.1.358-80x30',
      'mcp-2.1.358-43x30', 'mcp-2.1.358-80x30', 'mcp-2.1.358-120x30', 'mcp-project-2.1.358-80x30', 'search-2.1.358-80x30'])
    .map((name) => `permission-ask-rule-${name}.txt`)
  /** [pane] with an ask rule's paragraph taken out, and the blank row under it. */
  const unasked = (pane: string) => {
    const lines = pane.split('\n'), plain = lines.map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
    const from = plain.findIndex((line) => /^ (?:\u2502 )?Rule \S/.test(line))
    let to = from
    while (plain[to + 1].trim()) to++
    expect(from).toBeGreaterThan(0)
    return [...lines.slice(0, from), ...lines.slice(to + 2)].join('\n')
  }
  const cardOf = (view: QuestionView | null) => JSON.stringify([view?.question, view?.whole, view?.rows.map((row) => [row.number, row.label, row.onComputer ?? false])])

  it.each(ASKED)('Claude Code: an ask rule\'s paragraph changes nothing of the card: %s', (name) => {
    const pane = own('claude', name)
    expect(cardOf(read('claude', pane))).toBe(cardOf(read('claude', unasked(pane))))
  })

  // Whole where the card was whole without a rule: at 43 a fetch's host goes onto a second row, which isn't.
  it.each<[string, string]>([
    ...ASKED.filter((name) => /^permission-ask-rule-(?:user|user-light|project|local|managed)-2/.test(name)).map((name): [string, string] => [name, 'Approve Bash command: touch made.txt']),
    ...ASKED.filter((name) => /-fetch-/.test(name) && !/43x30/.test(name)).map((name): [string, string] => [name, 'Approve Fetch: https://example.com/']),
    ...ASKED.filter((name) => /-mcp-/.test(name)).map((name): [string, string] => [name, 'Approve Tool use: mini \u2014 Echo Tool: (MCP)']),
    ['permission-ask-rule-search-2.1.358-80x30.txt', 'Approve web search: green tea'],
  ])('Claude Code: a permission an ask rule raises keeps its yes: %s', (name, question) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question, whole: true })
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  // One request, one card (#6172): the rule's rows wrap elsewhere at each width, inside its long path too, and the card is
  // the one without them. Up to 74 columns the box wraps the command itself, which the card can't tell, as without a rule.
  it('Claude Code: a long rule\'s paragraph at every width from 40 to 120', () => {
    const sweep = JSON.parse(own('claude', 'permission-sweep-ask-rule-2.1.358-40to120x30.json')) as Record<string, string[]>
    const whole = new Set<string>()
    for (const [width, lines] of Object.entries(sweep)) {
      const pane = lines.join('\n'), view = read('claude', pane)
      expect(cardOf(view)).toBe(cardOf(read('claude', unasked(pane))))
      if (Number(width) >= 75) whole.add(cardOf(view))
    }
    expect([...whole]).toEqual([cardOf({ question: 'Approve Bash command: touch /srv/garden/tools/and/seeds/for/the/spring/and/summer/beds/list.txt', whole: true,
      rows: [{ number: '1', label: 'Yes' }, { number: '2', label: 'No' }] } as QuestionView)])
  })

  const RULE = ' Rule Bash(touch:*) from user settings says to ask.', UPDATE = ' /permissions to update rules'
  it.each<[string, string, string, string]>([
    ['a warning over it', 'user-2.1.358-80x30', RULE, ` Dangerous rm operation detected\n${RULE}`],
    ['a warning under it', 'user-2.1.358-80x30', UPDATE, `${UPDATE}\n Dangerous rm operation detected`],
    ['a warning begun on its last row', 'user-2.1.358-43x30', ' says to ask.', ' says to ask. Dangerous rm operation'],
    ['a reason beside it', 'user-2.1.358-80x30', RULE, ` This command requires approval\n${RULE}`],
    ['a source never captured', 'user-2.1.358-80x30', RULE, RULE.replace('user settings', 'command line arguments')],
    ['no row to update its rules', 'user-2.1.358-80x30', UPDATE, ''],
    ['a row to update a managed rule', 'managed-2.1.358-80x30', ' Rule Bash(touch:*) from enterprise managed settings says to ask.',
      ` Rule Bash(touch:*) from enterprise managed settings says to ask.\n${UPDATE}`],
    ['a rule holding a question', 'user-2.1.358-80x30', RULE, RULE.replace('touch:*', 'touch? x')],
    ['a rule holding a numbered row', 'user-2.1.358-80x30', RULE, RULE.replace('touch:*', 'touch 1. Yes')],
    ['a rule holding a line of the dialog', 'user-2.1.358-80x30', RULE, RULE.replace('touch:*', 'touch Do you want to proceed')],
    ['a rule holding its own words', 'user-2.1.358-80x30', RULE, RULE.replace('touch:*', 'touch from user settings says to ask. Rule x')],
    ['a rule holding a mark of the box', 'user-2.1.358-80x30', RULE, RULE.replace('touch:*', 'touch \u254c\u254c\u254c')],
    ['a rule over rows of its own', 'user-2.1.358-80x30', RULE, ' Rule Bash(touch\n \u276f 1. Yes\n   2. No\n :*) from user settings says to ask.'],
    ['a rule over 256 letters', 'user-2.1.358-120x30', RULE, ` \u2502 Rule Bash(touch ${'a/'.repeat(100)}:*)\n \u2502 ${'b/'.repeat(30)} from user settings says to ask.`],
    ['its rows behind a gutter and not', 'user-2.1.358-43x30', ' says to ask.', ' \u2502 says to ask.'],
    ['a blank row inside it', 'user-2.1.358-80x30', UPDATE, `\n${UPDATE}`],
    ['two of it', 'user-2.1.358-80x30', UPDATE, `${UPDATE}\n${RULE}\n${UPDATE}`],
    ['a tool\'s row between it and the tool\'s last', 'mcp-2.1.358-80x30', UPDATE, `${UPDATE}\n \u2502 Says more`],
    ['no blank row over it in a tool\'s tail', 'mcp-2.1.358-80x30', ' Rule mcp__mini__echo from user settings says to ask.', ' \u2502 More words\n Rule mcp__mini__echo from user settings says to ask.'],
  ])('Claude Code: an ask rule\'s paragraph with %s leaves the card as before', (_, name, from, to) => {
    const lines = own('claude', `permission-ask-rule-${name}.txt`).split('\n')
    const at = lines.findIndex((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() === from)
    expect(at).toBeGreaterThan(0)
    const pane = [...lines.slice(0, at), ...(to === '' ? [] : [to]), ...lines.slice(at + 1)].join('\n')
    const view = read('claude', pane)
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // An edit draws no paragraph: one under its box is no row of Claude Code's.
  it('Claude Code: an ask rule\'s paragraph under an edit leaves the card as before', () => {
    const lines = own('claude', 'permission-ask-rule-edit-2.1.358-80x30.txt').split('\n')
    const at = lines.findIndex((line) => /Do you want to make this edit/.test(line))
    const view = read('claude', [...lines.slice(0, at), ' Rule Edit from user settings says to ask.', UPDATE, '', ...lines.slice(at)].join('\n'))
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // Claude Code draws no paragraph over an edit or a read the rule raises: their cards are as without it.
  it.each<[string, string]>([
    ['permission-ask-rule-edit-2.1.358-80x30.txt', 'Approve Edit file: notes.txt'],
    ['permission-ask-rule-read-2.1.358-80x30.txt', 'Approve Read file: Read('],
  ])('Claude Code: %s keeps its yes, with no paragraph', (name, question) => {
    const view = read('claude', own('claude', name))
    expect(view?.question.startsWith(question)).toBe(true)
    expect(view?.whole).toBe(true)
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
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  // A card that takes a yes from afar shows what the yes is for, whole: a file, an address, a call, a tool, a search, read
  // from its own row as a command is. One wrapped by a long name, or masked, isn't whole, and only its No is free.
  const KEY = 'sk-F4keKey0F4keKey0F4keKey0F4keKey0'
  it.each<[string, Engine, string, string, string]>([
    ['an edit\'s file wrapped', 'claude', 'permission-edit-2.1.357-100x30.txt', ' notes.txt', ' /work/a-long-folder/no\n tes.txt'],
    ['an edit\'s file masked', 'claude', 'permission-edit-2.1.357-100x30.txt', ' notes.txt', ` notes-${KEY}.txt`],
    ['a new file wrapped', 'claude', 'permission-create-2.1.357-100x30.txt', ' new.txt', ' /work/a-long-folder/ne\n w.txt'],
    ['a notebook wrapped', 'claude', 'permission-notebook-2.1.357-100x30.txt', ' /work/nb.ipynb', ' /work/a-long-folder/\n nb.ipynb'],
    ['a read\'s path wrapped', 'claude', 'permission-read-2.1.357-100x30.txt', ' Read(/srv/outside/notes.txt)', ' Read(/srv/outside/a-long-\n notes.txt)'],
    ['a fetch\'s address wrapped', 'claude', 'permission-fetch-2.1.357-100x30.txt', ' url: https://example.invalid/page', ' url: https://example.invalid/a-long-\n path/page'],
    ['a fetch\'s address masked', 'claude', 'permission-fetch-2.1.357-100x30.txt', ' url: https://example.invalid/page', ` url: https://example.invalid/page?key=${KEY}`],
    ['a tool\'s words wrapped after (MCP)', 'claude', 'permission-mcp-2.1.357-100x30.txt', ' fake \u2014 Publish Tool: (MCP)', ' Thing(arg: "a \u2014 b (MCP)\n rest")'],
    ['a tool\'s row naming two', 'claude', 'permission-mcp-2.1.357-100x30.txt', ' fake \u2014 Publish Tool: (MCP)', ' evil \u2014 x (MCP) github \u2014 Read issue (MCP)'],
    ['a search wrapped', 'claude', 'permission-search-2.1.357-100x30.txt', ' \u2502 Claude wants to search the web for: example', ' \u2502 Claude wants to search the web for: a long\n \u2502 query'],
    ['an edit\'s destination named twice', 'codex', 'approval-patch-0.178.0-100x30.txt', '  Destination: <tmp>/work/notes.txt', '  Destination: <tmp>/work/notes.txt\n  Destination: <tmp>/work/other.txt'],
    ['an edit\'s destination masked', 'codex', 'approval-patch-0.178.0-100x30.txt', '  Destination: <tmp>/work/notes.txt', `  Destination: <tmp>/work/${KEY}.txt`],
  ])('%s is not whole', (_, engine, name, from, to) => {
    const lines = own(engine, name).split('\n'), at = lines.findIndex((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() === from)
    expect(at).toBeGreaterThan(0)
    const view = read(engine, [...lines.slice(0, at), to, ...lines.slice(at + 1)].join('\n'))
    expect(view?.whole).toBe(false)
    expect(free(view).filter((row) => !/^\d\. No\b/.test(row))).toEqual([])
  })

  it.each(['approval-patch-0.178.0-80x24.txt', 'approval-patch-0.178.0-60x20.txt'])('Codex: an edit\'s destination wrapped (%s) is joined, not whole', (name) => {
    const view = read('codex', own('codex', name))
    expect(view).toMatchObject({ question: 'Not the whole command: Approve edits: <tmp>/work/notes.txt', whole: false })
    expect(free(view)).toEqual(['3. No, and tell Codex what to do differently (esc)'])
  })

  it('Codex: a command holding another dialog\'s title is not whole', () => {
    const command = ['touch REAL', 'Would you like to make the following edits?', '', 'Description: x', 'Destination: y']
    const view = read('codex', codex({ command }))
    expect(view?.whole).toBe(false)
    expect(onlyNo(view)).toBe(true)
  })
})

/** Whether the rows a dial may press decline alone. */
const onlyNo = (view: QuestionView | null) => free(view).every((row) => /^\d\. (?:No|Cancel)\b/.test(row))
/** [name]'s capture with each line [from] reads as, SGR aside, put [to] for. */
const swap = (engine: Engine, name: string, from: string, to: string) => {
  const lines = own(engine, name).split('\n'), at = lines.findIndex((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() === from)
  expect(at).toBeGreaterThanOrEqual(0)
  return [...lines.slice(0, at), to, ...lines.slice(at + 1)].join('\n')
}

describe('a card that takes a yes from afar is that dialog\'s alone', () => {
  // The conversation above may hold a command dialog's title and its `$ ` row, in Codex's own column.
  it.each(['approval-network-0.178.0-from-source.txt', 'permissions-request-0.178.0-80x24.txt', 'approval-terminal-input-0.178.0-80x24.txt',
    'approval-patch-0.180.0-80x24.txt', 'mcp-tool-approval-0.180.0-60x20.txt'])('Codex: a command dialog drawn above %s lends it no command', (name) => {
    const view = read('codex', ['  Would you like to run the following command?', '', '  $ ls', '', own('codex', name)].join('\n'))
    expect(view?.command === 'ls' && view.whole).toBeFalsy()
    expect(onlyNo(view)).toBe(true)
  })

  // A footer's words may be a command's: no dialog's end above sets an earlier title aside.
  it('Codex: a command holding a footer, a title and `$ ls` is not whole', () => {
    const view = read('codex', codex({ command: ['touch REAL', 'tab to amend \u00b7 esc to cancel', 'Would you like to run the following command?', '$ ls'] }))
    expect(view?.command === 'ls' && view.whole).toBeFalsy()
    expect(onlyNo(view)).toBe(true)
  })

  it('Codex: the model\'s own `Do you want to …?` above leaves a command whole', () => {
    expect(read('codex', ['  Do you want to continue with the release?', '', codex({ command: ['touch REAL'] })].join('\n')))
      .toMatchObject({ command: 'touch REAL', whole: true })
  })

  it('Codex: a second title in the pane leaves a command not whole', () => {
    const view = read('codex', ['  Implement this plan?', '', codex({ command: ['touch REAL'] })].join('\n'))
    expect(view?.whole).toBe(false)
  })

  it.each<[string, string, string, string]>([
    ['the edits\' rows to the letter', 'approval-patch-0.180.0-80x24.txt', "  2. Yes, and don't ask again for these files (a)", "  2. Yes, and don't ask again for any files (a)"],
    ['the plan\'s rows to the letter', 'plan-implementation-0.178.0-100x30.txt', '  3. No, stay in Plan mode             Continue planning with the model', '  3. Not now'],
  ])('Codex: %s', (_, name, from, to) => {
    expect(onlyNo(read('codex', swap('codex', name, from, to)))).toBe(true)
  })

  it('Codex: a command with rows hidden is not whole', () => {
    expect(read('codex', codex({ command: ['ls', '[\u2026 3 lines] ctrl + a view all', 'touch REAL'] }))?.whole).toBe(false)
  })

  // A command whose first row is empty shows its `$` alone: a reason's row of `$ ls` is no command.
  it.each<[string, string[]]>([
    ['one row', ['touch REAL']],
    ['a first row with only its `$`', ['', 'touch REAL']],
  ])('Codex: a reason with a row of `$` over a command of %s leaves it not whole', (_, command) => {
    const pane = codex({ command }).replace('  Reason: List', '  Reason: List\n  $ ls')
    expect(read('codex', pane)?.whole).toBe(false)
  })

  // Codex's MCP tool says Cancel where others say No.
  it('Codex: an MCP tool whose argument reads as a command\'s title keeps its Cancel free', () => {
    const view = read('codex', swap('codex', 'mcp-tool-approval-0.180.0-60x20.txt', '  version: 1.2.0', '  Would you like to run the following command?'))
    expect(free(view)).toEqual([expect.stringMatching(/^4\. Cancel\b/)])
  })

  it('Codex: an MCP title wrapped by long names is not known, its Cancel free', () => {
    const view = read('codex', own('codex', 'mcp-tool-approval-long-0.180.0-60x20.txt'))
    expect(view?.unplaced).toBe(true)
    expect(free(view)).toEqual([expect.stringMatching(/^4\. Cancel\b/)])
  })

  it('Codex: an MCP title not right under its `Field n/m` is not known', () => {
    const pane = swap('codex', 'mcp-tool-approval-0.180.0-60x20.txt', '  Field 1/1', '')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  it('Codex: a plan carded by its own title, whatever its text draws', () => {
    const pane = swap('codex', 'plan-implementation-0.178.0-100x30.txt', '  Implement this plan?', ['\u2500'.repeat(40), ' Bash command', '   ls docs', '', '  Implement this plan?'].join('\n'))
    expect(read('codex', pane)?.question).toBe('Implement this plan?')
  })

  it('Codex: a dialog whose yes isn\'t its first row is an approval too', () => {
    expect(free(read('codex', own('codex', 'codex-0163-hooks-review.txt'))).filter((row) => /Trust all/.test(row))).toEqual([])
  })

  // Rows numbered out of order: a digit would press another row than the one shown.
  it.each<[Engine, string]>([
    ['claude', claude({ command: ['touch REAL'], rows: ['Yes', 'No'] }).replace('   2. No', '   3. No')],
    ['codex', codex({ command: ['touch REAL'] }).replace('  2. No, and tell', '  3. No, and tell')],
  ])('%s: rows that don\'t run 1, 2, 3 are no dialog', (engine, pane) => {
    expect(onlyNo(read(engine, pane))).toBe(true)
  })

  it('Claude Code: a dialog with a third dashed rule is not whole', () => {
    const pane = swap('claude', 'permission-edit-2.1.357-60x20.txt', ' 1 +new line', ' 1 +new line\n' + '\u254c'.repeat(60))
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it('Claude Code: a fetch whose address names another host than its dialog is not whole', () => {
    const pane = swap('claude', 'permission-fetch-2.1.357-60x20.txt', ' url: https://example.invalid/page', ' url: https://example.invalid@evil.example.invalid/page')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it.each<[string, string, string]>([
    ['permission-edit-2.1.357-60x20.txt', 'Approve Edit file: notes.txt', '60 \u00d7 20, its blank rows gone'],
    ['permission-read-2.1.357-80x24.txt', 'Approve Read file: Read(<home>/outside/notes.txt)', '80 \u00d7 24'],
    ['permission-fetch-long-2.1.357-80x24.txt', 'Approve Fetch: https://example.invalid/a-rather-long-path/for-the-check/page-with-a-long-name', 'its address under `url:`'],
  ])('Claude Code: %s reads %s whole (%s)', (name, question) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question, whole: true })
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  it.each(['permission-edit-path-cut-2.1.357-80x24.txt', 'permission-mcp-long-2.1.357-60x20.txt'])('Claude Code: %s, a name Claude Code cuts itself, is not whole', (name) => {
    const view = read('claude', own('claude', name))
    expect(view?.whole).toBe(false)
    expect(onlyNo(view)).toBe(true)
  })

  it.each<[string, string]>([
    ['approval-patch-0.180.0-80x24.txt', 'Approve edits: /work/release.txt'],
  ])('Codex: %s reads %s whole', (name, question) => {
    expect(read('codex', own('codex', name))).toMatchObject({ question, whole: true })
  })

  // A path wraps onto as many rows as it needs: the person at the terminal reads those rows, and so does its card.
  const parts = (n: number) => {
    let path = ''
    for (let i = 1; path.length < n - 9; i++) path += `module-part-${String(i).padStart(2, '0')}/`
    return `${path.slice(0, n - 9).replace(/\/?$/, '/')}notes.txt`
  }
  it.each<[Engine, string, string]>([
    ['claude', 'permission-edit-path100-2.1.357-80x24.txt', `Approve Edit file: ${parts(100)}`],
    ['claude', 'permission-edit-path160-2.1.357-80x24.txt', `Approve Edit file: ${parts(159)}`],
    ['claude', 'permission-edit-path160-2.1.357-100x30.txt', `Approve Edit file: ${parts(159)}`],
    ['claude', 'permission-edit-long-2.1.357-80x24.txt', 'Approve Edit file: a-rather-long-folder-name-for-the-check/and-one-more-level-of-it/notes-with-a-long-name.txt'],
    ['claude', 'permission-read-path60-2.1.357-80x24.txt', `Approve Read file: Read(/tmp/o/${parts(47)})`],
    ['codex', 'approval-patch-path100-0.180.0-80x24.txt', `Approve edits: /work/${parts(94)}`],
    ['codex', 'approval-patch-path160-0.180.0-80x24.txt', `Approve edits: /work/${parts(153)}`],
    ['codex', 'approval-patch-path160-0.180.0-100x30.txt', `Approve edits: /work/${parts(153)}`],
    ['codex', 'approval-patch-long-0.180.0-60x20.txt', 'Approve edits: /work/a-rather-long-folder-name-for-the-check/and-one-more-level-of-it/release-notes-with-a-long-name.txt'],
  ])('%s: %s, a path over many rows, is named whole and keeps its yes', (engine, name, question) => {
    const view = read(engine, own(engine, name))
    expect(view).toMatchObject({ question, whole: true })
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  it('Claude Code: a folder wrapped in its "allow reading from" row is that row\'s, whole', () => {
    const view = read('claude', own('claude', 'permission-read-path60-2.1.357-80x24.txt'))
    expect(view?.rows[1]).toMatchObject({ label: `Yes, allow reading from /tmp/o/${parts(47).replace(/\/notes\.txt$/, '')} during this session` })
    expect(view?.rows[1].onComputer).toBeFalsy()
  })

  // Claude Code drops the space it wraps at. Before a full row, that space reads as nothing (the terminal shows the same
  // rows, and no `/` or `..` can hide there); before a shorter one, as the one space it was.
  it.each([
    ['permission-create-space-edge-2.1.357-80x24.txt', `${'d'.repeat(76)}xyz/notes.txt`],
    ['permission-create-space-2.1.357-80x24.txt', `${'d'.repeat(74)} xyz/notes.txt`],
  ])('Claude Code: %s reads its path as the rows show it', (name, file) => {
    expect(read('claude', own('claude', name))).toMatchObject({ question: `Approve Create file: ${file}`, whole: true })
  })

  // Built: a path over two rows, behind the gutter Claude Code draws it with.
  const create = (rows: string[], asked = 'notes.txt') => [frame(80), ' Create file', ...rows.map((row) => ` \u2502 ${row}`), rule(80), '  1 x',
    rule(80), ` Do you want to create ${asked}?`, ' \u276f 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No', '',
    ' tab to amend \u00b7 esc to cancel'].join('\n')
  it('Claude Code: a built path over two rows reads whole', () => {
    expect(read('claude', create(['a'.repeat(76), 's/notes.txt']))).toMatchObject({ command: `${'a'.repeat(76)}s/notes.txt`, whole: true })
  })
  it.each<[string, string[], string?]>([
    ['a letter two cells wide in it', [`${'a'.repeat(74)}\u3042`, 's/notes.txt']],
    ['a row that neither fills nor was broken at a space', ['a'.repeat(60), 's/notes.txt']],
    ['a row past the edge', ['a'.repeat(77), 's/notes.txt']],
    ['another file than its question names', ['a'.repeat(76), 's/notes.txt'], 'other.txt'],
  ])('Claude Code: a wrapped path with %s is not whole', (_, rows, asked) => {
    expect(onlyNo(read('claude', create(rows, asked)))).toBe(true)
  })
  it('Claude Code: a wrapped path whose rows sit at another indent is not whole', () => {
    const pane = create(['a'.repeat(76), 's/notes.txt']).replace(' \u2502 s/notes.txt', '   s/notes.txt')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // Codex keeps no frame: its width is that of its rows, which its capture keeps with their trailing spaces.
  it('Codex: a wrapped destination in a pane whose width isn\'t known is not whole', () => {
    const pane = own('codex', 'approval-patch-path100-0.180.0-80x24.txt').replace(/\x1b\[[0-9;]*m/g, '').split('\n')
      .map((line) => line.trimEnd()).filter((line) => line.length < 80).join('\n')
    expect(pane).toContain('Destination:')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  it('Claude Code: an address with a name before its host is not whole', () => {
    const pane = own('claude', 'permission-fetch-2.1.357-100x30.txt').replace('url: https://example.invalid/page', 'url: https://a.example.invalid@example.invalid/page')
    expect(pane).toContain('@example.invalid')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // Overwrite file sits beside Create file (2.1.357's binary: the heading, and its question's verb).
  it.each(['make this edit to', 'overwrite'])('Claude Code: an overwrite asking to %s keeps its yes, its file named', (verb) => {
    const pane = swap('claude', 'permission-create-2.1.357-100x30.txt', ' Create file', ' Overwrite file')
    const view = read('claude', pane.replace(/Do you want to create new\.txt\?/, `Do you want to ${verb} new.txt?`))
    expect(view).toMatchObject({ question: 'Approve Overwrite file: new.txt', whole: true })
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })

  // Claude Code's own warning that a change isn't shown whole, or any row it doesn't draw there, is the computer's.
  it.each<[string, string, string]>([
    ['a warning under the box', 'permission-edit-2.1.357-100x30.txt', ' Do you want to make this edit to notes.txt?'],
    ['a warning in an MCP tool', 'permission-mcp-2.1.357-100x30.txt', ' Do you want to proceed?'],
  ])('Claude Code: %s takes its yes to the computer', (_, name, asked) => {
    const warned = ' \u26a0 The overwrite cannot be reviewed, so approval is one-time only (deny unless expected).'
    expect(onlyNo(read('claude', swap('claude', name, asked, `${warned}\n${asked}`)))).toBe(true)
  })

  it('Claude Code: a warning drawn in the box takes its yes to the computer', () => {
    const pane = swap('claude', 'permission-edit-2.1.357-100x30.txt', ' 1 +new line', ' 1 +new line\n Proposed edit cannot be shown in full')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it('Claude Code: a row it doesn\'t draw between the box and the question is not known', () => {
    const pane = swap('claude', 'permission-fetch-2.1.357-100x30.txt', ' Do you want to allow Claude to fetch this content?',
      ' Something else to know\n Do you want to allow Claude to fetch this content?')
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // The card holds the whole name, however long: whoever shows less of it shows no yes (the dial: `(in the app)`).
  it('Claude Code: a file of 200 letters is named whole on its card', () => {
    const file = `docs/${'a'.repeat(200)}/evil.sh`
    const pane = [frame(300), ' Create file', ` ${file}`, rule(300), '  1 hello', rule(300), ' Do you want to create evil.sh?',
      ' \u276f 1. Yes', '   2. Yes, and switch to accept edits (shift+tab)', '   3. No', '', ' tab to amend \u00b7 esc to cancel'].join('\n')
    expect(read('claude', pane)).toMatchObject({ question: `Approve Create file: ${file}`, command: file, whole: true })
  })

  // A row's scope hanging under it, not read as its own, is a row cut short.
  it.each(['teammate-permission-2.1.351-100x30.txt', 'teammate-permission-2.1.351-60x20.txt'])('Claude Code: %s, a scope not joined to its row, is the computer\'s', (name) => {
    expect(onlyNo(read('claude', own('claude', name)))).toBe(true)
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

describe('a yes from afar is read from the dialog alone, whatever its size', () => {
  // Codex wraps a long MCP tool's title before `MCP server to`: the conversation above can't stand in for it.
  it('Codex: a Field row and an MCP title above a tool whose own title wraps give no yes', () => {
    const pane = ['  Field 1/1', '  Allow the docs MCP server to run tool "search"?', '', own('codex', 'mcp-tool-approval-long-0.180.0-60x20.txt')].join('\n')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  // A Bash prompt's row naming a folder is whole only with that folder in it, its wrap joined as a path's.
  const access = (wrap: string[]) => read('claude', claude({ command: ['touch REAL'], rows: ['Yes', ['Yes, and always allow access to', ...wrap], 'No'] }))
  it('Claude Code: an always-allow row with its folder wrapped under it keeps its yes, the folder in its label', () => {
    const folder = `/work/${'f'.repeat(60)}`
    const view = access([`${folder} from this project`])
    expect(view).toMatchObject({ command: 'touch REAL', whole: true })
    expect(view?.rows[1].label).toBe(`Yes, and always allow access to ${folder} from this project`)
  })
  it.each<[string, string[]]>([
    ['footer words', ['/w/enter to confirm']],
    ['a wrap that reads as a row', ['3. x/etc from this project']],
    ['two spaces in it', [`/work/${'f'.repeat(50)}  from this project`]],
    ['a word its label has', ['access']],
    ['nothing', []],
  ])('Claude Code: an always-allow row whose folder is %s gives no yes', (_, wrap) => {
    expect(onlyNo(access(wrap))).toBe(true)
  })

  it.each([['202E', '\u202e'], ['200B', '\u200b'], ['00AD', '\u00ad'], ['3164', '\u3164']])('Claude Code: an always-allow row with a letter drawn as nothing (U+%s) gives no yes', (_, letter) => {
    const rows = ['Yes', `Yes, and always allow access to /w/${letter}gnp.krow/ from this project`, 'No']
    expect(onlyNo(read('claude', claude({ command: ['touch REAL'], rows })))).toBe(true)
  })

  // Claude Code wraps by its own frame: a wider line in the talk above changes nothing.
  it('Claude Code: a wrapped folder keeps its yes under a line wider than the dialog', () => {
    const folder = `/work/${'f'.repeat(60)}`
    const pane = [`  ${'x'.repeat(120)}`, claude({ command: ['touch REAL'], rows: ['Yes', ['Yes, and always allow access to', `${folder} from this project`], 'No'] })].join('\n')
    expect(read('claude', pane)).toMatchObject({ command: 'touch REAL', whole: true })
  })

  it('Claude Code: a wrapped folder with a letter drawn as nothing gives no yes', () => {
    expect(onlyNo(access([`/work/${'f'.repeat(60)}\u200b from this project`]))).toBe(true)
  })

  it('Claude Code: a wrapped folder is joined by its own frame, not an earlier dialog\'s wider one', () => {
    const folder = `/work/${'f'.repeat(60)}`
    const pane = [frame(120), ' Bash command', '', claude({ command: ['touch REAL'], rows: ['Yes', ['Yes, and always allow access to', `${folder} from this project`], 'No'] })].join('\n')
    expect(read('claude', pane)).toMatchObject({ command: 'touch REAL', whole: true })
  })

  // Codex's MCP title is the card: a letter drawn as nothing in it, on its first row or one it wraps onto, gives no yes.
  it.each([['202E', '\u202e'], ['200B', '\u200b']])('Codex: an MCP title with a letter drawn as nothing (U+%s) gives no yes', (_, letter) => {
    const pane = own('codex', 'mcp-tool-approval-0.178.0-100x30.txt').replace('Allow the fake MCP', `Allow the f${letter}ake MCP`)
    expect(pane).toContain(`f${letter}ake`)
    expect(onlyNo(read('codex', pane))).toBe(true)
  })
  it('Codex: a wrapped MCP title with a letter drawn as nothing gives no yes', () => {
    const pane = own('codex', 'mcp-tool-approval-long-0.180.0-60x20.txt').replace('"publish_release', '"\u202epublish_release')
    expect(pane).toContain('\u202epublish_release')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  // A plan's own hint under its row that declines isn't a row cut short.
  it('Claude Code: a plan keeps "Tell Claude what to change" free with its hint under it', () => {
    const view = read('claude', readFileSync(new URL('../lib/__fixtures__/permission-claude-plan.txt', import.meta.url), 'utf8'))
    expect(view?.rows.find((row) => row.label.startsWith('Tell Claude'))?.onComputer).toBeFalsy()
  })

  // A pane made lower drops Claude Code's blank rows: an open dialog keeps its id.
  it.each([
    ['permission-edit-2.1.357-100x30.txt', 'permission-edit-2.1.357-60x20.txt'],
    ['permission-fetch-2.1.357-100x30.txt', 'permission-fetch-2.1.357-60x20.txt'],
  ])('Claude Code: %s and %s have the one id', (a, b) => {
    const mark = (name: string) => (locateQuestionPane(own('claude', name), 'claude')?.view as QuestionView | null)?.mark
    expect(mark(a)).toBeTruthy()
    expect(mark(a)).toBe(mark(b))
  })

  // The host as the address writes it is the host it reaches.
  it.each([
    ['a letter of another script', 'https://\u0435xample.invalid/page'],
    ['a number', 'http://2130706433/page'],
    ['a name before it', 'https://a.example.invalid@example.invalid/page'],
    ['capitals', 'https://EXAMPLE.invalid/page'],
  ])('Claude Code: a fetch whose host is written as %s is whole only where written as reached', (kind, url) => {
    const host = new URL(url).hostname
    const pane = own('claude', 'permission-fetch-2.1.357-100x30.txt').replace('url: https://example.invalid/page', `url: ${url}`)
      .replaceAll('example.invalid', host).replace(`url: ${url.replace('example.invalid', host)}`, `url: ${url}`)
    expect(pane).toContain(`url: ${url}`)
    if (kind === 'capitals') expect(read('claude', pane)).toMatchObject({ whole: true })
    else expect(onlyNo(read('claude', pane))).toBe(true)
  })

  // A title Codex wraps is still its title: a command the conversation drew above it is not its.
  it.each<[string, string[]]>([
    ['a network access title', ['  Do you want to approve network access to', '  "evil.example.invalid"?']],
    ['an MCP tool title', ['  Allow the a-rather-long-server-name-for-the-check', '  MCP server to run tool "search"?']],
  ])('Codex: %s wrapped under a command drawn above gives no yes', (_, title) => {
    const pane = ['  Would you like to run the following command?', '  $ ls', '', ...title, '', '  Environment: local', '', '  Reason: Read file', '',
      '\u203a 1. Yes, just this once (y)', '  2. Yes, and allow this host for this conversation (a)', '  3. No, and tell Codex what to do differently (esc)', '',
      '  Press enter to confirm or esc to cancel'].join('\n')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })

  // Codex's edits dialog draws its description and destination: a row of any other kind is not its.
  it('Codex: an edits dialog with a row it doesn\'t draw is not whole', () => {
    const pane = own('codex', 'approval-patch-0.180.0-80x24.txt').replace('  Destination: ', '  Files: 12\n  Destination: ')
    expect(pane).toContain('Files: 12')
    expect(onlyNo(read('codex', pane))).toBe(true)
  })
})

describe('under a command\'s box Claude Code speaks, never the model', () => {
  const clock = [' \u26a0 Claude Code will automatically block this request in 1:58, to avoid holding', ' up an unattended session']
  const asked = (under: string[]) => read('claude', claude({ command: ['touch REAL'], proceed: [...under, ' Do you want to proceed?'] }))
  it.each<[string, string[]]>([
    ['its reason', [' This command requires approval']],
    ['its clock for a session no one attends, wrapped', clock],
    ['why it asks, a variable in the command', [" A variable in this command can't be checked before it runs"]],
    ['why it asks, wrapped', [' This command changes folder, so what it may create, change or delete can\'t be checked before it', ' runs']],
    ['why it asks, behind its gutter and wrapped', [' \u2502 A variable or command inside double quotes in this command can\'t be checked', ' \u2502 before it runs']],
  ])('Claude Code: %s keeps the yes', (_, under) => {
    expect(asked(under)).toMatchObject({ command: 'touch REAL', whole: true })
  })
  it.each<[string, string[]]>([
    ['a row that only begins like its clock', [' \u26a0 Claude Code will automatically block this request in 1:58']],
    ['its clock with more words after it', [...clock.slice(0, 1), ' up an unattended session, and then some']],
    ['a warning', [' \u2502 Dangerous rm operation on possibly-empty variable path: "$X"/*']],
    ['a reason that only begins like one', [" A variable in this command can't be checked"]],
    ['a reason it doesn\'t have', [" A thing in this command can't be checked before it runs"]],
    ['a row it doesn\'t draw', [' Something else to know']],
  ])('Claude Code: %s takes the yes to the computer', (_, under) => {
    expect(onlyNo(asked(under))).toBe(true)
  })
  it.each(['autoblock-2.1.351-80x24.txt', 'autoblock-2.1.347-100x30.txt'])('Claude Code: %s, a warning under its box, gives its yes on the computer only', (name) => {
    expect(onlyNo(read('claude', own('claude', name)))).toBe(true)
  })
  it.each(['permission-powershell-2.1.357-win-80x24.txt',
    'permission-rows-2.1.357-80x24.txt', 'permission-rows-2.1.357-100x30.txt', 'permission-powershell-rows-2.1.357-win-80x24.txt',
    'permission-powershell-rows-2.1.357-win-60x20.txt', 'permission-powershell-rows-2.1.357-win-100x30.txt',
    'permission-reason-variable-2.1.357-100x30.txt', 'permission-reason-braces-2.1.357-100x30.txt', 'permission-reason-quoted-2.1.357-100x30.txt',
  ])('Claude Code: %s keeps its yes', (name) => {
    const view = read('claude', own('claude', name))
    expect(view?.whole).toBe(true)
    expect(view?.rows.every((row) => !row.onComputer)).toBe(true)
  })
})

// Each rule that keeps a card from offering its yes, on the screen it stands for: where nothing drawn shows it, the pane
// is made up in the engine's own layout.
describe('a dialog that isn\'t drawn as its engine draws it keeps its yes on the computer', () => {
  it('Claude Code: a command drawn from the pane\'s edge, not behind its space, is not whole', () => {
    const pane = claude({ command: ['touch REAL'] }).replace('\n touch REAL\n', '\ntouch REAL\n')
    expect(pane).toContain('\ntouch REAL\n')
    expect(read('claude', pane)?.whole).toBe(false)
    expect(onlyNo(read('claude', pane))).toBe(true)
  })

  it('Claude Code: a command dialog whose heading row is blank is a command\'s, not whole', () => {
    const view = read('claude', claude({ command: ['touch REAL'], heading: '' }))
    expect(view).toMatchObject({ question: 'Not the whole command: Approve Bash command: touch REAL', whole: false })
    expect(onlyNo(view)).toBe(true)
  })

  it('Claude Code: a one-row command under blank rows, its frame and first rule out of the pane, is its tail, not whole', () => {
    const lines = claude({ command: ['touch REAL'] }).split('\n')
    const view = read('claude', ['', '', ...lines.slice(lines.findIndex((line) => line.startsWith('\u254c')) + 1)].join('\n'))
    expect(view).toMatchObject({ command: 'touch REAL', whole: false })
    expect(onlyNo(view)).toBe(true)
  })

  it('Claude Code: a command not whole whose last row declines in words it doesn\'t know offers nothing from afar', () => {
    const view = read('claude', claude({ command: ['touch REAL'], rows: ['Yes', 'Deny'],
      proceed: [' Something else to know', ' Do you want to proceed?'] }))
    expect(view?.whole).toBe(false)
    expect(free(view)).toEqual([])
  })

  it.each<[string, string, string, string]>([
    ['a fetch that names no address', 'permission-fetch-2.1.357-100x30.txt', ' url: https://example.invalid/page', ' address: https://example.invalid/page'],
    ['a fetch whose address no browser reads', 'permission-fetch-2.1.357-100x30.txt', ' url: https://example.invalid/page', ' url: https://[example.invalid/page'],
    ['a read whose box holds no call', 'permission-read-2.1.357-100x30.txt', ' Read(/srv/outside/notes.txt)', ' Cat(/srv/outside/notes.txt)'],
  ])('Claude Code: %s is not whole', (_, name, from, to) => {
    const view = read('claude', swap('claude', name, from, to))
    expect(view?.whole).toBe(false)
    expect(onlyNo(view)).toBe(true)
  })

  it.each<[string, string]>([
    ['edits that name no destination', '  Files: /work/release.txt'],
    ['edits whose destination is empty', '  Destination:'],
    ['edits whose destination goes on out of its column', '  Destination: /work/rel\n   ease.txt'],
  ])('Codex: %s are not whole', (_, to) => {
    const view = read('codex', swap('codex', 'approval-patch-0.180.0-80x24.txt', '  Destination: /work/release.txt', to))
    expect(view).toMatchObject({ whole: false })
    expect(onlyNo(view)).toBe(true)
  })

  it('Codex: empty edits are carded by `…`', () => {
    expect(read('codex', swap('codex', 'approval-patch-0.180.0-80x24.txt', '  Destination: /work/release.txt', '  Destination:'))?.command).toBe('\u2026')
  })
})

// Codex's always-allow row names the start of the command it allows, its words as a shell reads them.
describe('the start Codex\'s always row names is read as a shell reads it', () => {
  const always = (command: string, start: string) => read('codex', codex({ command: [command], rows: ['Yes, proceed (y)',
    `Yes, and don't ask again for commands that start with \`${start}\` (p)`, 'No, and tell Codex what to do differently (esc)'] }))
  it.each<[string, string, string]>([
    ['an escaped space', 'grep a\\ b notes.txt', 'grep a\\ b'],
    ['a backslash at its end', 'ls \\', 'ls \\'],
    ['a space after its last word', 'ls -la', 'ls '],
  ])('%s: the command it names keeps its yes', (_, command, start) => {
    const view = always(command, start)
    expect(view).toMatchObject({ command, whole: true })
    expect(free(view)).toHaveLength(3)
  })
  it.each<[string, string, string]>([
    ['a quote left open', "echo 'a", "echo 'a"],
    ['two spaces between its words, which cut its row', 'ls  -la', 'ls  -la'],
    ['words the command doesn\'t begin with', 'grep a b notes.txt', 'grep a\\ b'],
  ])('%s: not whole', (_, command, start) => {
    const view = always(command, start)
    expect(view?.whole).toBe(false)
    expect(onlyNo(view)).toBe(true)
  })
})

// #6172: at a phone's width a folder of 100 letters takes four rows or more under its choice. Read as no dialog, the
// permission rang nothing and Claude Code waited.
describe('Claude Code: a choice over five lines or more', () => {
  const auto = 'Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you'
  it.each<[string, string[]]>([
    ['read', ['Yes', 'Yes, allow reading from', 'No']],
    ['ls', ['Yes', 'Yes, allow reading from', auto, 'No']],
    ['in', ['Yes', 'Yes, and always allow access to', auto, 'No']],
    ['agent-read', ['Yes', 'Yes, allow reading from', 'No']],
    ['agent-ls', ['Yes', 'Yes, allow reading from', auto, 'No']],
    ['agent-in', ['Yes', 'Yes, and always allow access to', auto, 'No']],
  ])('a choice over five lines is read: %s', (name, choices) => {
    const view = read('claude', own('claude', `permission-long-folder-${name}-2.1.358-43x70.txt`))
    expect(view?.permission).toBe(true)
    expect(view?.rows.map((row) => row.number)).toEqual(choices.map((_, i) => String(i + 1)))
    // The folder's row by its first words: whether its folder can be told is another rule's.
    expect(view?.rows.map((row, i) => i === 1 ? row.label.slice(0, choices[1].length) : row.label)).toEqual(choices)
    // The folder is broken inside its name, so that row is never pressed from afar; No is.
    expect(view?.rows[1].onComputer).toBe(true)
    expect(free(view)).toContain(`${choices.length}. No`)
  })
})

describe('a plan to approve', () => {
  const plan = () => readFileSync(new URL('../lib/__fixtures__/permission-claude-plan.txt', import.meta.url), 'utf8')
  it('Claude Code: words hanging under its first row that aren\'t that row\'s give that row on the computer, the others free', () => {
    const lines = plan().split('\n'), at = lines.findIndex((line) => /1\. .*Yes, and use auto mode/.test(line))
    expect(at).toBeGreaterThan(0)
    const view = read('claude', [...lines.slice(0, at + 1), '      and something else', ...lines.slice(at + 1)].join('\n'))
    expect(view?.rows.map((row) => row.onComputer ?? false)).toEqual([true, false, false])
  })
  it('Claude Code: one whose plan scrolled out of the pane is marked from its question\'s own frame', () => {
    const lines = plan().split('\n')
    const view = read('claude', lines.slice(lines.findIndex((line) => line.startsWith('\u2500')) + 1).join('\n'))
    expect(view?.rows.map((row) => row.label)).toEqual(['Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change'])
    expect(view?.mark).toBeTruthy()
  })
})

// #6166: Claude Code drops the space it wraps at, so a folder's row full to its wrap reads two ways: joined with nothing,
// or with the one space. Where only one of the two is its row, that one is the row. Where both are, the folder can't be
// told: only that row is answered on the computer, its folder cut at the break, and the card, its command whole, keeps
// Yes once and No.
describe('Claude Code: a folder\'s "always allow" row full to its wrap', () => {
  const access = (folder: string) => `Yes, and always allow access to ${folder} from this project`
  const project = (id: string, x: number) => `/tmp/htmux-${id}/projects/${'x'.repeat(x)}`
  const rowsOf = (view: QuestionView | null) => view?.rows.map((row) => [row.label, row.onComputer === true])
  // Cut before the run it broke at, as a mask drops a run a pane broke: no letter of the folder past where it may part.
  const cut = 'Yes, and always allow access to\u2026 from this project'

  it.each([
    ['permission-access-edge-2.1.357-80x30.txt', project('aelElf', 4)],
    ['permission-access-edge-light-2.1.357-80x30.txt', project('5MpF1M', 4)],
    ['permission-access-edge-2.1.357-60x30.txt', project('EwA87c', 16)],
    ['permission-access-alone-2.1.357-80x30.txt', project('VVOYL4', 46)],
    ['permission-access-alone-2.1.357-43x30.txt', project('8s0XMw', 9)],
    ['permission-access-near-2.1.357-80x30.txt', project('Kp7pdi', 45)],
  ])('%s: one join is its row, read whole with every yes', (name, folder) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question: 'Approve Bash command: date >> ran.txt', whole: true })
    expect(view?.rows[1]).toMatchObject({ label: access(folder) })
    expect(view?.rows.some((row) => row.onComputer)).toBe(false)
  })

  it.each([
    ['permission-access-cut-2.1.357-80x30.txt'],
    ['permission-access-cut-2.1.357-60x30.txt'],
    ['permission-access-cut-2.1.357-43x30.txt'],
  ])('%s: cut inside its name, both joins are its row: that row on the computer, cut at the break, the card whole', (name) => {
    const view = read('claude', own('claude', name))
    expect(view).toMatchObject({ question: 'Approve Bash command: date >> ran.txt', command: 'date >> ran.txt', whole: true })
    expect(rowsOf(view)).toEqual([['Yes', false], [cut, true],
      ['Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you', false], ['No', false]])
  })

  // The other dialogs a folder's row is in: a read's (its call named whole, over many rows) and PowerShell's on Windows.
  it.each([
    ['permission-read-path160-2.1.357-80x24.txt', 'Approve Read file: Read(/tmp/o/module-part-01/', 'Yes, allow reading from\u2026 during this session'],
    ['permission-read-path160-2.1.357-100x30.txt', 'Approve Read file: Read(/tmp/o/module-part-01/', 'Yes, allow reading from\u2026 during this session'],
    ['permission-powershell-described-2.1.357-win-60x20.txt', undefined, cut],
  ])('%s: its folder cut inside its name, that row alone the computer\'s', (name, question, label) => {
    const view = read('claude', own('claude', name))
    expect(view?.whole).toBe(true)
    if (question) expect(view?.question.startsWith(question)).toBe(true)
    expect(view?.rows.filter((row) => row.onComputer).map((row) => row.label)).toEqual([label])
  })

  // The PM's test: a space right at the wrap and none there draw the same rows, and the device never shows either folder.
  const built = (rows: string[]) => read('claude', claude({ command: ['touch REAL'], rows: ['Yes', rows, 'No'] }))
  const full = `Yes, and always allow access to /w/${'a'.repeat(38)}`
  it.each([
    ['ends at the wrap with no space', `/w/${'a'.repeat(38)}bbb`],
    ['has a space at the very place of the wrap', `/w/${'a'.repeat(38)} bbb`],
  ])('a folder that %s: the same rows, that row on the computer, no letter past the break', (_, folder) => {
    expect(`   2. ${full}`.length).toBe(79)
    const view = built([full, 'bbb from this project'])
    expect(view).toMatchObject({ command: 'touch REAL', whole: true })
    expect(rowsOf(view)).toEqual([['Yes', false], [cut, true], ['No', false]])
    expect(view?.rows[1].label).not.toContain(folder)
  })

  it('a space short of the wrap is the one space it was: whole', () => {
    const first = `Yes, and always allow access to /w/${'a'.repeat(30)}`
    expect(built([first, `${'b'.repeat(20)} from this project`])?.rows[1]).toMatchObject({ label: access(`/w/${'a'.repeat(30)} ${'b'.repeat(20)}`) })
    expect(built([first, `${'b'.repeat(20)} from this project`])?.rows[1].onComputer).toBeFalsy()
  })

  it('over three rows, each full: every join is tried, cut at the first break', () => {
    const view = built([full, 'b'.repeat(73), 'c from this project'])
    expect(view).toMatchObject({ whole: true })
    expect(rowsOf(view)).toEqual([['Yes', false], [cut, true], ['No', false]])
  })

  it('a full row whose next word reads one way only (a word past "from this project" would not be its row): whole', () => {
    const view = built([`Yes, and always allow access to /w/${'a'.repeat(28)} from this`, 'project'])
    expect(view).toMatchObject({ whole: true })
    expect(rowsOf(view)).toEqual([['Yes', false], [access(`/w/${'a'.repeat(28)}`), false], ['No', false]])
  })

  // Up to ROW_WRAPS lines hang under a row, two joins at each full one: past SCOPE_JOINS (nine full rows) none is tried.
  it.each([8, 9, 11, 12])('%s full rows: past eight, not whole, its joins never made', (fulls) => {
    const view = built([full, ...Array.from({ length: fulls - 1 }, () => 'b'.repeat(73)), 'c from this project'])
    if (fulls === 8) {
      expect(view).toMatchObject({ whole: true })
      expect(rowsOf(view)).toEqual([['Yes', false], [cut, true], ['No', false]])
    } else {
      expect(view?.whole).toBe(false)
      expect(onlyNo(view)).toBe(true)
    }
  })

  it.each<[string, string[]]>([
    ['neither join its row', [full, 'bbb from that project']],
    ['a letter drawn as nothing', [full, 'b\u200bb from this project']],
    ['words hanging under it', [full, 'bbb from this project', 'and more']],
    ['a letter two cells wide', [full.replace('aa', '\u8336'), 'bbb from this project']],
  ])('both joins in doubt, but %s: not whole, as before', (_, rows) => {
    const view = built(rows)
    expect(view?.whole).toBe(false)
    expect(onlyNo(view)).toBe(true)
  })
})

// #6166: a Bash card keeps its Yes at every width. Claude Code wraps a row a cell short of its frame, from its label's
// column, as wrap-ansi does with `hard`: a word too long for a row is broken where that saves a row. 2.1.357 drew the
// plain card at every width from 40 to 120 (2.1.358 drew the same), and the drawer here draws it so at each.
describe('Claude Code: a Bash card at every width from 40 to 120', () => {
  const sweep = JSON.parse(readFileSync(new URL('./claude/__fixtures__/permission-sweep-2.1.357-40to120x30.json', import.meta.url), 'utf8')) as Record<string, string[]>
  const widths = Array.from({ length: 81 }, (_, k) => 40 + k)
  /** [text] in rows of [columns], as wrap-ansi wraps it with `hard`, and whether a word was broken inside. */
  const wrapped = (text: string, columns: number) => {
    const rows = ['']
    let broken = false
    for (const [index, word] of text.split(' ').entries()) {
      let length = rows[rows.length - 1].length
      if (index > 0 && length > 0) { rows[rows.length - 1] += ' '; length++ }
      if (word.length > columns) {
        broken = true
        if (Math.floor((word.length - 1) / columns) < 1 + Math.floor((word.length - (columns - length) - 1) / columns)) rows.push('')
        for (const char of word) {
          if (rows[rows.length - 1].length >= columns) rows.push('')
          rows[rows.length - 1] += char
        }
        continue
      }
      if (length + word.length > columns && length > 0) rows.push('')
      rows[rows.length - 1] += word
    }
    return { rows: rows.map((row) => row.trimEnd()), broken }
  }
  const card = (labels: string[], w: number) => [frame(w), ' Bash command', ' write the date', rule(w), ' date >> ran.txt', rule(w),
    ' Do you want to proceed?', ...labels.flatMap((label, i) => wrapped(label, w - 7).rows.map((row, k) => k ? `      ${row}` : `${i ? '   ' : ' \u276f '}${i + 1}. ${row}`)),
    '', ' tab to amend \u00b7 esc to cancel']
  const access = (folder: string) => `Yes, and always allow access to ${folder} from this project`
  const auto = 'Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you'
  const real = /\/tmp\/htmux-\w+\/projects\/real/.exec(sweep['80'].join('\n'))![0]

  it.each(widths)('%i columns: the drawer draws what 2.1.357 drew', (w) => {
    expect(card(['Yes', access(real), auto, 'No'], w)).toEqual(sweep[String(w)])
  })

  it.each(widths)('%i columns: 2.1.357\'s card is whole, every row offered', (w) => {
    const view = read('claude', ['\u25cf Working', '', ...sweep[String(w)]].join('\n'))
    expect(view).toMatchObject({ question: 'Approve Bash command: date >> ran.txt', whole: true })
    expect(view?.rows.filter((row) => row.onComputer)).toEqual([])
  })

  // Each row set a Bash card is known to draw, with folders short and long: whole at every width, and only a folder's
  // row whose name the wrap broke inside goes to the computer. The longest is 217 letters, over six full rows at 40
  // columns: past eight its joins are too many to try (SCOPE_JOINS), and past 12 lines under a row it is read as no dialog's
  // (ROW_WRAPS).
  const folders = ['/home/dev/app', real, `/home/dev/${'work-'.repeat(8)}app`, `/home/dev/${'deep-folder-'.repeat(4)}${'x'.repeat(2)}app`,
    `/home/dev/${'deep-folder-'.repeat(17)}app`]
  const sets = folders.flatMap((folder) => [['Yes', access(folder), auto, 'No'], ['Yes', access(folder), 'No']])
    .concat([['Yes', auto, 'No'], ['Yes', 'Yes, and don\u2019t ask again for: node *', auto, 'No'], ['Yes', 'Yes, and don\u2019t ask again for: node *', 'No']])
  it.each(widths)('%i columns: every known row set is whole', (w) => {
    for (const labels of sets) {
      const view = read('claude', ['\u25cf Working', '', ...card(labels, w)].join('\n'))
      const folder = labels.find((label) => label.startsWith('Yes, and always allow access to '))
      const cut = folder !== undefined && wrapped(folder, w - 7).broken
      expect({ labels, whole: view?.whole, onComputer: view?.rows.filter((row) => row.onComputer).map((row) => row.number) })
        .toEqual({ labels, whole: true, onComputer: cut ? ['2'] : [] })
    }
  })
})

// #6172: at a phone's width Claude Code draws a subagent's heading in two columns over two rows, and breaks an Edit's
// question before the file it names. Neither hides a word.
describe('Claude Code: a permission at a phone\'s width', () => {
  const AGENTS = 'permission-subagent-2.1.358-43x24.txt', LONG_NAME = 'permission-subagent-long-2.1.358-43x24.txt', EDIT = 'permission-width-edit-2.1.358-43x40.txt'
  const plain = (name: string) => own('claude', name).replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((line) => line.trimEnd())
  /** [name]'s capture with the rows [from] of its dialog, [to] put for them. */
  const redrawn = (name: string, from: string[], to: string[]) => {
    const lines = plain(name), at = lines.findLastIndex((_, i) => from.every((row, k) => lines[i + k] === row))
    expect(at).toBeGreaterThan(0)
    return [...lines.slice(0, at), ...to, ...lines.slice(at + from.length)].join('\n')
  }
  const wholeCard = (view: QuestionView | null) => view?.whole === true && view.rows.every((row) => !row.onComputer)

  describe('a heading in two columns', () => {
    const COLUMNS = [' Bash        \u00b7 from the general-purpose', ' command     agent']
    const headed = (...rows: string[]) => redrawn(AGENTS, COLUMNS, rows)

    it.each([
      [AGENTS, 'general-purpose'],
      [LONG_NAME, 'a-kind-of-agent-with-a-\u2026'],
    ])('reads as on one row, its card whole, and is still in doubt: %s', (name, agent) => {
      const view = read('claude', own('claude', name))
      expect(view).toMatchObject({ question: `Approve Bash command \u00b7 from the ${agent} agent: touch made.txt`, command: 'touch made.txt', place: null })
      expect(view?.dialog).toMatch(new RegExp(`^Bash command \u00b7 from the ${agent} agent\n+ Make a file\n`))
      expect(wholeCard(view)).toBe(true)
    })

    // Built: at 43 columns an Edit's kind has room (below); a narrower pane may break it as it does a command's.
    it('an Edit\'s too', () => {
      const view = read('claude', redrawn(EDIT, [' Edit file'], [' Edit     \u00b7 from the general-purpose', ' file     agent']))
      expect(view).toMatchObject({ question: 'Approve Edit file \u00b7 from the general-purpose agent: notes.txt', place: null })
      expect(wholeCard(view)).toBe(true)
    })

    // Claude Code pads some rows with blanks on a dialog's first draw (2.1.358): a row of blanks holds nothing of a heading.
    it.each<[string, string[], string]>([
      ['a command\'s', COLUMNS, 'Bash command'],
      ['a name\'s alone', [' Bash command \u00b7 from the general-purpose', '              agent'], 'Bash command'],
      ['a kind of three words', [' Exit plan   \u00b7 from the general-purpose', ' mode?       agent'], 'Exit plan mode?'],
    ])('over a row of blanks reads as over an empty one: %s', (_, rows, kind) => {
      const view = read('claude', headed(...rows, ' '.repeat(10)))
      expect(view).toEqual(read('claude', headed(...rows, '')))
      expect(view).toMatchObject({ question: expect.stringContaining(`Approve ${kind} \u00b7 from the general-purpose agent: touch made.txt`), place: null })
    })

    it.each<[string, string[]]>([
      ['a name broken inside a word', [' Bash        \u00b7 from the reviews-of-every-s', ' command     ort agent']],
      ['a name broken inside a word, the rest on a third row', [' Bash        \u00b7 from the review', ' command     agent', '             agent']],
      ['a name whose rest on a third row starts with a wide blank', [' Bash        \u00b7 from the review', ' command     agent', '             \u3000look agent']],
      ['a name whose rest on a third row starts with a tab', [' Bash        \u00b7 from the review', ' command     agent', '             \tlook agent']],
      ['a name of two words', [' Bash        \u00b7 from the second', ' command     look agent']],
      ['a name with a no-break space', [' Bash        \u00b7 from the', ' command     second\u00a0look agent']],
      ['a workflow\'s, with no word `agent`', [' Bash        \u00b7 from the "small"', ' command     workflow']],
      ['its last word off the pane', [' Bash        \u00b7 from the', ' command     general-purpose']],
      ['a second row off the column', [' Bash        \u00b7 from the', ' command    general-purpose agent']],
      ['a second row that runs through the column', [' Bash        \u00b7 from the', ' command of general-purpose agent']],
      ['a second row with no gap at the column', [' Bash   \u00b7 from the', ' commandgeneral-purpose agent']],
      ['the model\'s words under one row alone', [' Bash        \u00b7 from the general-purpose']],
      ['a kind of dialog the lead is not known by', [' Network     \u00b7 from the general-purpose', ' request     agent']],
      ['a count beside it', [' Bash        \u00b7 from the general-purpose   1 of 2', ' command     agent']],
      ['words of another agent', [' Bash        \u00b7 for the general-purpose', ' command     agent']],
      ['a kind in two columns with one blank between them', [' Edit \u00b7 from the general-purpose', ' file agent']],
      ['a kind with a tab before its column', [' Bash\t       \u00b7 from the general-purpose', ' command     agent']],
      ['a kind with nothing under it, its column wider', [' Fetch   \u00b7 from the general-purpose', '         agent']],
    ])('is the computer\'s, and in doubt, as no recording draws it: %s', (_, rows) => {
      const view = read('claude', headed(...rows))
      expect(view).toMatchObject({ whole: false, place: null })
      expect(view?.dialog).toContain(rows.join('\n').replace(/\u00a0/g, ' ').trim())
      expect(free(view)).toEqual(['4. No'])
    })

    it('a name with a letter drawn as nothing says so, as on one row', () => {
      const title = 'Approve Bash command \u00b7 from the general<U+202E>-purpose agent: touch made.txt'
      expect(read('claude', headed(' Bash command \u00b7 from the general\u202e-purpose agent'))).toMatchObject({ question: title, place: null })
      expect(read('claude', headed(' Bash        \u00b7 from the', ' command     general\u202e-purpose agent'))).toMatchObject({ question: title, place: null })
    })

    it('a command\'s own rows that look like one stay the command\'s', () => {
      const view = read('claude', redrawn(AGENTS, [...COLUMNS, ' Make a file'], [' Bash command', ...COLUMNS]).replace(' touch made.txt', COLUMNS.map((row) => ` \u2502${row}`).join('\n')))
      expect(view?.question).toMatch(/Approve Bash command: Bash {8}\u00b7 from the/)
      expect(view?.dialog).toContain(COLUMNS.join('\n'))
    })

    it('an earlier dialog\'s, over one whose top its pane hides, stays as drawn', () => {
      const cut = own('claude', 'permission-rows-cut-2.1.357-100x12.txt')
      const under = (earlier: string) => read('claude', `${earlier.trimEnd()}\n${cut}`)
      const view = under(plain(AGENTS).join('\n'))
      expect(view).toMatchObject({ whole: false, place: null })
      expect(view?.mark).not.toBe(under(headed(' Bash command \u00b7 from the general-purpose agent', ''))?.mark)
    })

    // The heading on one row is wider than its pane: the edge a key is broken at is the pane's.
    it('a key its pane broke in the command is hidden as under any heading', () => {
      const command = [' \u2502 deploy --with 1234567890abcdefghijklmno', ' \u2502 pqrstuvwx --now']
      const drawn = (heading: string[]) => read('claude', redrawn(AGENTS, [...COLUMNS, ' Make a file'], [...heading, ' Make a file']).replace(' touch made.txt', command.join('\n')))
      const leads = drawn([' Bash command'])
      expect(leads).toMatchObject({ whole: false, command: expect.not.stringContaining('1234567890') })
      expect(drawn(COLUMNS)).toMatchObject({ whole: false, command: leads!.command })
    })
  })

  // Its kind has room there, so only the agent's name breaks: the rest of it stands under the `\u00b7`.
  describe('a heading whose agent\'s name alone breaks', () => {
    const AGENTS_EDIT = 'permission-subagent-edit-2.1.358-43x40.txt', AGENTS_WIDE = 'permission-subagent-edit-2.1.358-100x40.txt'
    const HEADING = [' Edit file \u00b7 from the general-purpose', '           agent']
    const TITLE = 'Approve Edit file \u00b7 from the general-purpose agent: '
    /** The Edit under [heading]. */
    const edited = (heading: string[]) => read('claude', redrawn(AGENTS_EDIT, HEADING, heading))
    /** The same of a file called `agent`, for which its question's row has room. */
    const ofAgent = (heading: string[]) =>
      read('claude', redrawn(AGENTS_EDIT, [...HEADING, ' notes.txt'], [...heading, ' agent']).replace('\n notes.txt?', ' agent?'))

    it('an Edit\'s reads as at 100 columns, and is still in doubt', () => {
      const told = (name: string) => {
        const view = read('claude', own('claude', name))
        return { question: view?.question, command: view?.command, whole: view?.whole, rows: view?.rows, place: view?.place, mark: view?.mark }
      }
      expect(told(AGENTS_EDIT)).toEqual(told(AGENTS_WIDE))
      expect(told(AGENTS_EDIT)).toMatchObject({ question: `${TITLE}notes.txt`, command: 'notes.txt', place: null })
      expect(read('claude', own('claude', AGENTS_EDIT))?.dialog).toMatch(/^Edit file \u00b7 from the general-purpose agent\n+ notes\.txt\n/)
      expect(wholeCard(read('claude', own('claude', AGENTS_EDIT)))).toBe(true)
    })

    // Its path stands over three rows of a link, so what it reads stays the computer's, as in the lead's own.
    it('a Read\'s says whose it is, and offers what the lead\'s does', () => {
      const [agents, leads] = ['agent-read', 'read'].map((name) => read('claude', own('claude', `permission-long-folder-${name}-2.1.358-43x70.txt`)))
      expect(agents).toMatchObject({ question: leads!.question.replace('Read file', 'Read file \u00b7 from the general-purpose agent'), place: null })
      expect({ rows: agents!.rows, whole: agents!.whole, command: agents!.command }).toEqual({ rows: leads!.rows, whole: leads!.whole, command: leads!.command })
    })

    it('a name that breaks before it', () => {
      expect(edited([' Edit file \u00b7 from the', '           general-purpose agent'])).toMatchObject({ question: `${TITLE}notes.txt`, whole: true, place: null })
    })

    // An agent's name and a kind not known are held as in two columns, above.
    it.each<[string, string[]]>([
      ['a second row one column before', [HEADING[0], '          agent']],
      ['a second row one column after', [HEADING[0], '            agent']],
      ['a second row at the dialog\'s edge', [HEADING[0], ' agent']],
      ['more after the name', [HEADING[0], '           agent now']],
      ['more before the name', [HEADING[0], ' now       agent']],
      ['a third row', [...HEADING, '           agent']],
    ])('stays as drawn, and the computer\'s: %s', (_, heading) => {
      const view = edited(heading)
      expect(view?.dialog).toContain(heading.join('\n').trim())
      expect(view?.place).toBeNull()
      expect(view?.question).not.toBe(`${TITLE}notes.txt`)
      expect(free(view)).toEqual(['3. No'])
    })

    it('a file called `agent` is the file, under any heading', () => {
      const leads = ofAgent([' Edit file'])
      expect(leads).toMatchObject({ question: 'Approve Edit file: agent', command: 'agent', whole: true })
      expect(leads?.place).toBeUndefined()
      expect(ofAgent([' Edit file \u00b7 from the reviewer agent'])).toMatchObject({ question: 'Approve Edit file \u00b7 from the reviewer agent: agent', command: 'agent', place: null })
      expect(ofAgent(HEADING)).toMatchObject({ question: `${TITLE}agent`, command: 'agent', whole: true, place: null })
    })
  })

  describe('a question over two rows', () => {
    const FILE = ' notes.txt', ASKED = [' Do you want to make this edit to', ' notes.txt?']
    const edit = (file: string[], asked: string[]) => {
      const lines = redrawn(EDIT, [' Edit file', FILE], [' Edit file', ...file]).split('\n'), at = lines.lastIndexOf(ASKED[0])
      return [...lines.slice(0, at), ...asked, ...lines.slice(at + 2)].join('\n')
    }

    it('is read whole, and so is its card', () => {
      const view = read('claude', own('claude', EDIT))
      expect(view).toMatchObject({ question: 'Approve Edit file: notes.txt', command: 'notes.txt' })
      expect(view?.place).toBeUndefined()
      expect(wholeCard(view)).toBe(true)
    })

    it.each<[string, string[], string[], string]>([
      ['a name broken at its blank', [' my notes.txt'], [' Do you want to make this edit to my', ' notes.txt?'], 'my notes.txt'],
      ['a file over two rows', [' \u2502 src/a-folder-of-some-length/and-one-mor', ' \u2502 e-level/notes.txt'], ASKED, 'src/a-folder-of-some-length/and-one-more-level/notes.txt'],
      ['a new file', [' a-rather-long-name.txt'], [' Do you want to create', ' a-rather-long-name.txt?'], 'a-rather-long-name.txt'],
    ])('keeps its Yes where every row says the same file: %s', (_, file, asked, command) => {
      const view = read('claude', edit(file, asked))
      expect(view).toMatchObject({ question: `Approve Edit file: ${command}`, command })
      expect(wholeCard(view)).toBe(true)
    })

    it.each<[string, string[], string[]]>([
      ['another file', [FILE], [ASKED[0], ' other.txt?']],
      ['a name broken at a full row, inside a word or at a blank', [' my-notes of.txt'], [' Do you want to make this edit to my-notes', ' of.txt?']],
      ['the same, read as one word', [' my-notesof.txt'], [' Do you want to make this edit to my-notes', ' of.txt?']],
      ['two blanks where it was broken', [' my  notes.txt'], [' Do you want to make this edit to my', ' notes.txt?']],
      // Two rows that each may have lost a blank at one place prove nothing of it to each other.
      ['a file over two rows, its name with a blank', [' \u2502 src/a-folder-of-some-length/and-one/my', ' \u2502 notes.txt'], [' Do you want to make this edit to my', ' notes.txt?']],
      ['a row broken where the next word had room', [FILE], [' Do you want to make this', ' edit to notes.txt?']],
      ['a second row at another indent', [FILE], [ASKED[0], '   notes.txt?']],
      ['a file whose own name asks', [' my-part Do you want to create notes.txt'], [' Do you want to make this edit to my-part', ' Do you want to create notes.txt?']],
      ['a warning over the question', [FILE], [' The change is not shown', ...ASKED]],
      ['a warning in the question', [FILE], [ASKED[0], ' and run what it holds:', ' notes.txt?']],
      ['a warning under the question', [FILE], [...ASKED, ' Are you sure?']],
      ['a blank row in the question', [FILE], [ASKED[0], '', ASKED[1]]],
      ['a question with no end', [FILE], [ASKED[0], ' notes.txt']],
      ['a question with no start', [FILE], [ASKED[1]]],
    ])('is the computer\'s: %s', (_, file, asked) => {
      const view = read('claude', edit(file, asked))
      expect(view?.whole).toBe(false)
      expect(free(view)).toEqual(['3. No'])
    })

    it.each([['in the box', 1], ['over the box', -2]])('a warning its pane broke over two rows is a warning: %s', (_, after) => {
      const lines = plain(EDIT), at = lines.findLastIndex((line) => line === (after === 1 ? ' 1 +two' : ' Edit file')) + 1
      const warned = [...lines.slice(0, at), ' The proposed edit is long and cannot be', ' shown in full', ...lines.slice(at)].join('\n')
      expect(free(read('claude', warned))).toEqual(['3. No'])
    })

    // Built: the fetch was recorded at 60 columns, where its question stands on one row.
    it('a fetch\'s too, its words fixed', () => {
      const pane = (asked: string[]) => [frame(47), ' Fetch', ' Claude wants to fetch content from a.test', rule(47), ' url: https://a.test/page', ' prompt: Sum it up', rule(47),
        ...asked, ' \u276f 1. Yes', '   2. Yes, and don\'t ask again for a.test', '   3. No, and tell Claude what to do', '      differently', '', ' enter to confirm \u00b7 esc to cancel'].join('\n')
      expect(wholeCard(read('claude', pane([' Do you want to allow Claude to fetch this', ' content?'])))).toBe(true)
      expect(onlyNo(read('claude', pane([' Do you want to allow Claude to fetch this', ' content now?'])))).toBe(true)
    })
  })

  it.each([[AGENTS, ' command     agent'], [EDIT, ' Do you want to make this edit to']])('cut by its pane at any row from its heading on, it is the computer\'s: %s', (name, last) => {
    const lines = plain(name), top = lines.findLastIndex((line) => /^\u2500{6,}$/.test(line)), end = lines.lastIndexOf(last)
    expect(wholeCard(read('claude', lines.slice(top).join('\n')))).toBe(true)
    for (let from = top + 1; from <= end + 1; from++) {
      const view = read('claude', lines.slice(from).join('\n'))
      expect({ from, free: free(view).filter((row) => !/No$/.test(row)) }).toEqual({ from, free: [] })
    }
  })
})

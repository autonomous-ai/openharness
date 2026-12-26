/**
 * One rule for every engine's permission card (#6251), the rule Claude Code's, Codex's and agy's cards keep: a card
 * offers its approving rows from afar only where its reader knows the dialog whole, and every other approving row is
 * answered on the computer; the row that declines stays free. The engines read here (lib/questionPane.ts) all go through
 * one door, `parseEngineQuestionPane`, so an engine added later has the rule without its reader doing anything.
 *
 * Panes are the real captures in __fixtures__ (`permission-<engine>.txt`, `question-<engine>.txt`), and Amp's layout as
 * engines/amp/askQuestion.spec.ts captured it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AgentEngine } from '../engines/types.js'
import type { QuestionView } from '../engines/facets/screen.js'
import { legacyScreen } from './legacyScreen.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

const card = (engine: AgentEngine, pane: string): QuestionView => {
  const view = legacyScreen(engine, pane).question
  if (view?.kind !== 'question') throw new Error(`${engine}: no card`)
  return view
}

/** Each row as `<label> · computer` or `<label> · free`. */
const where = (view: QuestionView) => view.rows.map((row) => `${row.label} · ${row.onComputer ? 'computer' : 'free'}`)

const AMP = `
╭─ Approval Required ──────────────────────────────────────────────────────────╮
│                                                                              │
│ shell_command:                                                             █ │
│   {                                                                        █ │
│     "command": "echo probe123",                                            █ │
│     "workdir": "/work/amp-probe"                                           █ │
│   }                                                                        █ │
│                                                                              │
│ ‣ Allow Once                                                                 │
│   Reject with feedback                                                       │
│   Allow All for This Session                                                 │
│   Allow All for Every Session                                                │
│                                                                              │
╰──────────── ↑/↓/j/k move · Enter select · Ctrl+E/Ctrl+Y scroll · Esc cancel ─╯
 ┃ run the shell command: echo probe123
`

describe("one rule for every engine's permission card", () => {
  const CASES: Array<[AgentEngine, string, string[]]> = [
    ['commandcode', fixture('permission-commandcode.txt'), ['Yes · computer',
      "Yes, don't ask again for this exact command in this project · computer", 'No, tell Command Code what to do differently · free']],
    ['copilot', fixture('permission-copilot.txt'), ['Yes · computer',
      'Yes, and approve all URLs from "https://example.com" for the rest of the running session · computer',
      'Yes, and approve all URLs from "https://example.com" permanently · computer',
      'No, and tell Copilot what to do differently (Esc to stop) · free']],
    ['cursor', fixture('permission-cursor.txt'), ['Run (once) · computer', 'Add Shell(curl) to allowlist? · computer',
      'Run Everything · computer', 'Skip & tell the agent what to do instead · free']],
    ['devin', fixture('permission-devin.txt'), ['Yes (Approve once) · computer', 'Yes, allow `curl` commands · computer',
      'Yes, always allow `curl` commands in `work-devin` · computer',
      'Yes, always allow `curl` commands in all projects · computer', 'No · free']],
    ['grok', fixture('permission-grok.txt'), ["Yes, and don't ask again for anything (always-approve mode) · computer",
      'Yes, proceed · computer', 'No, reject (type to add feedback) · free']],
    ['hermes', fixture('permission-hermes.txt'), ['Allow once · computer', 'Allow for this session · computer', 'Deny · free']],
    ['muse', fixture('permission-muse.txt'), ['Yes, proceed (y) · computer',
      "Yes, don't ask again this session (p)  example.com:443 (https) · computer",
      'No, and tell Muse Code what to do differently (esc) · free']],
    ['opencode', fixture('permission-opencode.txt'), ['Allow once · computer', 'Allow always · computer', 'Reject · free']],
    ['kilo', fixture('kilo-7.11.3-120x40.txt'), ['Allow once · computer', 'Allow always · computer', 'Reject · free']],
    ['amp', AMP, ['Allow Once · computer', 'Reject with feedback · free', 'Allow All for This Session · computer',
      'Allow All for Every Session · computer']],
  ]

  it.each(CASES)('%s: a permission, its approving rows answered on the computer, its No free', (engine, pane, rows) => {
    const view = card(engine, pane)
    expect(view.permission).toBe(true)
    expect(view.unplaced).toBe(true)
    expect(where(view)).toEqual(rows)
  })

  // A model's own question asks nothing to run: its rows stay the person's to answer from anywhere.
  it.each<[AgentEngine, string]>([
    ['commandcode', 'question-commandcode.txt'], ['copilot', 'question-copilot.txt'], ['devin', 'question-devin.txt'],
    ['grok', 'question-grok.txt'], ['hermes', 'question-hermes.txt'], ['muse', 'question-muse.txt'],
    ['opencode', 'question-opencode.txt'],
  ])("%s: the model's question keeps its rows free", (engine, name) => {
    const view = card(engine, fixture(name))
    expect(view.permission).toBeFalsy()
    expect(view.unplaced).toBeUndefined()
    expect(view.rows.some((row) => row.onComputer)).toBe(false)
  })
})

describe('the row that declines stays free where it is the one row that does; else no row is pressed from afar', () => {
  const plain = (line: string) => line.replace(/\u001b\[[0-9;:]*[A-Za-z]/g, '')
  /** [pane] with [lines] put in after its first line that holds [after], or in place of it with [replace]. */
  const splice = (pane: string, after: string, lines: string[], replace = false) => {
    const rows = pane.split('\n')
    const at = rows.findIndex((row) => plain(row).includes(after))
    if (at < 0) throw new Error(`no line with ${after}`)
    rows.splice(replace ? at : at + 1, replace ? 1 : 0, ...lines)
    return rows.join('\n')
  }
  const boxed = (text: string) => `│ ${text.padEnd(64)} │`
  const hermes = fixture('permission-hermes.txt'), muse = fixture('permission-muse.txt'), grok = fixture('permission-grok.txt')
  const asked = splice(hermes, 'Initializing agent...', ['Would you like to run the following command?'])
  const PANES: Array<[AgentEngine, string, string[]]> = [
    ['hermes', splice(hermes, 'https://api.coingecko.com/api/v3/simple',
      Array.from({ length: 14 }, (_, i) => boxed(`-H 'x-row-${String(i + 1).padStart(2, '0')}: value'`))), ['Deny']],
    ['muse', splice(muse, '$ curl -s https://example.com',
      Array.from({ length: 14 }, (_, i) => `    row ${String(i + 1).padStart(2, '0')} of the command`)),
    ['No, and tell Muse Code what to do differently (esc)']],
    ['grok', splice(grok, '┃  Fetch Bitcoin price from CoinGecko', ['┃  1 (a) Stop, then check the price'], true), []],
    ['grok', splice(grok, 'curl -s https://api.coingecko.com', ['┃  2 (x) No'], true), []],
    ['grok', splice(grok, '┃  Fetch Bitcoin price from CoinGecko', ['┃  y (x) No, stop'], true), []],
    ['hermes', splice(hermes, 'Security scan', [boxed('4. Type something.')], true), []],
    ['hermes', splice(hermes, 'Security scan', [boxed('2. Type your own answer')], true), []],
    ['hermes', splice(hermes, 'Security scan', [boxed('4. No')], true), []],
    ['hermes', asked, []],
    ['hermes', splice(asked, 'Security scan', [boxed('2. No')], true), []],
  ]

  it.each(PANES)('%s: a permission, free %j', (engine, pane, rows) => {
    const view = card(engine, pane)
    expect([view.permission, view.rows.filter((row) => !row.onComputer).map((row) => row.label), view.typeRow]).toEqual([true, rows, null])
  })
})

/** [words] as a terminal link. */
const link = (words: string) => `\u001b]8;;https://example.com\u001b\\${words}\u001b]8;;\u001b\\`

describe('a list walked to from afar is answered from afar only with its highlight on its first row', () => {
  /** [pane] with the options line's [label] drawn on the background [rgb], and [base] after it. */
  const paint = (pane: string, label: string, rgb: string, base: string) => pane.split('\n').map((line) =>
    line.includes('enter') && line.includes(label) ? line.replace(label, `\u001b[48;2;${rgb}m${label}\u001b[48;2;${base}m`) : line).join('\n')
  const plain = (pane: string) => pane.replace(/\u001b\[[0-9;:]*[A-Za-z]/g, '')
  const kilo = fixture('kilo-7.11.3-120x40.txt'), opencode = fixture('permission-opencode.txt')
  const PANES: Array<[AgentEngine, string, string[]]> = [
    ['kilo', kilo, ['Reject']],
    ['kilo', paint(paint(kilo, 'Allow once', '28;25;23', '28;25;23'), 'Reject', '204;167;0', '28;25;23'), []],
    ['kilo', plain(kilo), []],
    // On the second, its last a link, and the same word beside the list.
    ['kilo', ['', '  ┃  △ Permission required', '  ┃    ← Access external directory /private/etc', '  ┃',
      `  ┃\u001b[48;2;40;40;40m Allow once \u001b[48;2;204;167;0m Allow always \u001b[48;2;40;40;40m${link(' Reject ')}\u001b[49m  \u001b[48;2;204;167;0mReject\u001b[49m`, ''].join('\n'), []],
    ['opencode', opencode, ['Reject']],
    ['opencode', paint(paint(opencode, 'Allow once', '30;30;30', '30;30;30'), 'Allow always', '245;167;66', '30;30;30'), []],
    ['opencode', plain(opencode), []],
    ['amp', AMP, ['Reject with feedback']],
    ['amp', AMP.replace('‣ Allow Once', '  Allow Once').replace('  Reject with feedback', '‣ Reject with feedback'), []],
    ['amp', AMP.replace('‣ Allow Once', '  Allow Once'), []],
    ['amp', AMP.replace('‣ Allow Once', '  Allow Once')
      .replace('  Reject with feedback', '‣ Reject with feedback') + ' ‣ Allow Once\n   Reject with feedback\n press Enter select\n', []],
    ['kilo', kilo.split('\n').map((line) => !(line.includes('enter') && line.includes('Allow once')) ? line
      : '😀'.repeat(28) + line.replace('\u001b[48;2;204;167;0m', '\u001b[48;2;28;25;23m')
        .replace('\u001b[38;2;166;160;155mAllow always', '\u001b[48;2;204;167;0m\u001b[38;2;12;10;9mAllow always\u001b[48;2;28;25;23m')).join('\n'), []],
  ]

  it.each(PANES.map(([engine, pane, rows]) => ({ engine, pane, rows })))('$engine, free $rows', ({ engine, pane, rows }) => {
    const view = card(engine, pane)
    expect([view.permission, view.rows.filter((row) => !row.onComputer).map((row) => row.label)]).toEqual([true, rows])
  })
})

describe("Kilo's and OpenCode's card is found by its answers, at every width", () => {
  const PANES: Array<[string, AgentEngine]> = [
    ['opencode-1.19.6-120x40', 'opencode'], ['opencode-1.19.6-80x40', 'opencode'], ['opencode-1.19.6-40x40', 'opencode'],
    ['opencode-2.5.1-120x40', 'opencode'], ['opencode-2.5.1-70x40', 'opencode'],
    ['kilo-7.11.3-120x40', 'kilo'], ['kilo-7.11.3-80x40', 'kilo'], ['kilo-7.11.3-40x40', 'kilo'],
  ]
  it.each(PANES)('%s', (name, engine) => {
    const view = card(engine, fixture(`${name}.txt`))
    const always = name.includes('2.5.1') ? 'Always allow' : 'Allow always'
    expect([view.permission, where(view)]).toEqual([true, ['Allow once · computer', `${always} · computer`, 'Reject · free']])
  })

  // Its rows and its words are the dialog's own.
  const LIST = ['1. Blue', '2. Red', '3. Type your own answer']
  it.each<[string, string[]]>([
    ['opencode-2.5.1-120x40', LIST], ['opencode-1.19.6-120x40', LIST],
    ['opencode-1.19.6-120x40', [...LIST, '↑↓ select  enter submit  esc dismiss']],
    ['opencode-1.19.6-80x40', ['Ok   x enter confirm', ...LIST]],
    ['opencode-1.19.6-120x40', ['△ Permission required', 'something else']],
  ])('%s: its own rows and words', (name, words) => {
    const lines = fixture(`${name}.txt`).split('\n'), at = lines.findLastIndex((line) => /\$ .*(?:touch|pwd)/.test(line.replace(/\u001b\[[0-9;:]*m/g, '')))
    const own = card('opencode', lines.join('\n'))
    const view = card('opencode', [...lines.slice(0, at + 1), ...words.map((word) => `  ┃  ${word}`), ...lines.slice(at + 1)].join('\n'))
    expect([view.permission, view.question, view.typeRow, where(view)]).toEqual([true, own.question, null, where(own)])
  })

  it('answers this reader does not know are answered on the computer', () => {
    const lines = fixture('opencode-2.5.1-120x40.txt').replace('Reject', 'Refuse').split('\n'), at = lines.findLastIndex((line) => line.includes('pwd'))
    const view = card('opencode', [...lines.slice(0, at + 1), ...LIST.map((word) => `  ┃  ${word}`), ...lines.slice(at + 1)].join('\n'))
    expect([view.typeRow, view.rows.every((row) => row.onComputer)]).toEqual([null, true])
  })

  // The dialog stands in the box's place: under it are its own keys and a column beside it.
  const under = ['  ┃', '  ┃  Build · Stand-in', '  ╹▀▀▀▀▀▀▀▀▀▀▀▀', '   ctrl+p commands']
  it.each(PANES)('%s: no card with the box under it', (name, engine) => {
    const lines = fixture(`${name}.txt`).trimEnd().split('\n')
    const talk = [...lines, '', '  ┃', '  ┃  Ask anything', ...under].join('\n'), box = [...lines, ...under].join('\n')
    expect([talk, box].map((pane) => legacyScreen(engine, pane).question)).toEqual([null, null])
  })
})

describe("Amp's dialog is read off its own box, by its corners", () => {
  const second = AMP.replace('‣ Allow Once', '  Allow Once').replace('  Allow All for This Session', '‣ Allow All for This Session')
  const beside = (pane: string, text: string) => pane.split('\n').map((line) => /^[╭│╰]/.test(line) ? text + line : line).join('\n')
  const rows = ['Allow Once', 'Reject with feedback', 'Allow All for This Session', 'Allow All for Every Session']
  const box = (pane: string) => pane.split('\n').filter((line) => /^[╭│╰]/.test(line)).join('\n')
  const PANES: Array<[string, string[]]> = [
    [`${AMP} ‣ Allow Once\n   Allow All\n   Reject with feedback\n ╰ enter select\n`, ['Reject with feedback']],
    [beside(AMP, 'some words │ here  '), ['Reject with feedback']],
    [beside(AMP, '日本語 😀  '), ['Reject with feedback']],
    [beside(second, 'some words  '), []],
    [beside(AMP, 'chao ban  ').replace('chao ban  ╭', 'cha\u0300o ba\u0323n  ╭'), ['Reject with feedback']],
    [AMP.replace('echo probe123",     ', 'echo ╭─ Approval Required ─╮",').replace('echo ╭─ Approval Required ─╮",                                       █', 'echo ╭─ Approval Required ─╮",             █'), []],
    [beside(AMP, 'some words here  ').replace('some words here  │ ‣', '⚠️me words here  │ ‣'), []],
    [beside(AMP, 'some words here  ').replace('some words here  ╭', '👨‍💻me words here  ╭'), []],
    [AMP.replace('│   }  ', `${'│ ╭─ Approval Required ─╮                                                    █ │\n'.repeat(4)}│   }  `), []],
    [beside(AMP, '                          ').replace('                          ╭', ' ╭─ Approval Required ───  ╭'), []],
    [`${AMP} ╭─ Approval Required ─╮\n`, []],
    [`${box(AMP)}\n${second}`, []],
    [`${second}\n${box(AMP)}`, []],
    [second.split('\n').map((line, i) => /^[╭│╰]/.test(line) ? `${AMP.split('\n')[i]}  ${line}` : line).join('\n'), []],
  ]

  it.each(PANES.map(([pane, free]) => ({ pane, free })))('its four rows, free $free', ({ pane, free }) => {
    const view = card('amp', pane)
    expect([view.rows.map((row) => row.label), view.rows.filter((row) => !row.onComputer).map((row) => row.label)]).toEqual([rows, free])
  })
})

describe("Hermes's list is answered from afar only with its highlight, the one in its box, on a row of it", () => {
  const boxed = (text: string) => `│ ${text.padEnd(64)} │`
  const approval = fixture('permission-hermes.txt'), question = fixture('question-hermes.txt')
  /** [pane] with its line that holds [at] drawn as [lines]. */
  const redraw = (pane: string, at: string, lines: string[]) => {
    const rows = pane.split('\n')
    const index = rows.findIndex((row) => row.includes(at))
    if (index < 0) throw new Error(`no line with ${at}`)
    rows.splice(index, 1, ...lines)
    return rows.join('\n')
  }
  const PANES: Array<[string, string[]]> = [
    [approval, ['Deny']],
    [approval.replace('❯ 1. Allow once', '  1. Allow once').replace('  3. Deny', '❯ 3. Deny'), ['Deny']],
    [question, ['S', 'M']],
    [redraw(approval, 'Security scan', [boxed('1. Sure')]), []],
    [redraw(approval, 'Security scan', [boxed('1. Continue reading'), boxed('2. Stop and check')]), []],
    [redraw(approval, 'Security scan', [boxed('1. Allow once'), boxed('2. Deny')]), []],
    [redraw(approval, 'Security scan', [boxed(link('1. Allow once')), boxed('2. Deny')]), []],
    [redraw(approval, 'Security scan', [boxed('❯ 1. Go on'), boxed('  2. No')]), []],
    [redraw(approval, 'Security scan', [boxed('1. Sure'), boxed('2. Type something.')]), []],
    [redraw(approval, '💻 curl', ['  💻 echo', '╭ Which colour should it be?', '❯ 1. Blue', '2. Red', 'ok']), []],
    [redraw(approval, '💻 curl', ['  💻 echo', `╭${'─'.repeat(66)}╮`, boxed('Which colour?'), boxed('❯ 1. Blue'),
      boxed('  2. Red'), `╰${'─'.repeat(66)}╯`, 'ok']), []],
    [approval.replace('❯ 1. Allow once', '  1. Allow once'), []],
    [approval.split('\n').slice(approval.split('\n').findIndex((row) => row.includes('Dangerous Command'))).join('\n'), []],
  ]

  it.each(PANES.map(([pane, rows]) => ({ pane, rows })))('free $rows', ({ pane, rows }) => {
    const view = card('hermes', pane)
    expect(view.rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(rows)
    if (!rows.length) expect(view.typeRow).toBeNull()
  })
})

describe('the one door', () => {
  // Every engine's own dialog reader is reached by the product only through lib/questionPane.ts, whose
  // `parseEngineQuestionPane` gives each card the rule: a card made beside it would skip the rule.
  it("every engine's dialog reader is imported by the door alone", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..')
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? entry.name === '__fixtures__' || entry.name === 'node_modules' ? [] : files(join(dir, entry.name))
        : /\.ts$/.test(entry.name) && !/\.(spec|test)\.ts$|\.d\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [])
    const readers = /from '[^']*engines\/(?!claude\/|codex\/)[a-z]+\/askQuestion\.js'|from '\.\/askQuestion\.js'/
    const importers = files(src).filter((file) => {
      const at = relative(src, file).split('\\').join('/')
      if (/^engines\/(claude|codex)\//.test(at)) return false
      return readers.test(readFileSync(file, 'utf8'))
    }).map((file) => relative(src, file).split('\\').join('/'))
    expect(importers).toEqual(['lib/questionPane.ts'])
  })
})

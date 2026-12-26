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
    ['kilo', fixture('question-kilo.txt'), ['Allow once · computer', 'Allow always · computer', 'Reject · free']],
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

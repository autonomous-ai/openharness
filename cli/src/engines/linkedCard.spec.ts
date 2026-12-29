/** A link leads to a place no card names, so an approval with one among its own rows gives no yes from afar, on the real
 *  prompts of both engines: but a read's, whose links all lead to the path its card names (#6253). */
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { QuestionView } from './facets/screen.js'
import { stripAnsi } from './kit/pane.js'
import { locateQuestionPane, parseQuestionPane } from './kit/questionPane.js'
import { screenFor } from './screens.js'

type Engine = 'claude' | 'codex'
const link = (words: string, to = 'file:///made/up') => `\u001b]8;;${to}\u001b\\${words}\u001b]8;;\u001b\\`
const PANES = (['claude', 'codex'] as const).flatMap((engine) => {
  const folder = new URL(`./${engine}/__fixtures__/`, import.meta.url)
  return readdirSync(folder).filter((name) => /^(permission|approval|mcp-tool-approval)-.*\.txt$/.test(name))
    .map((name) => ({ engine, name, rows: readFileSync(new URL(name, folder), 'utf8').split('\n') }))
})
const read = (engine: Engine, rows: string[]) => screenFor(engine).inspect(rows.join('\n')).question as QuestionView | null
const yes = (card: QuestionView | null) => card?.rows.filter((row) => !row.onComputer && !/^(?:No|Cancel|Deny|Tell)\b/.test(row.label)).length ?? 0
/** The rows of [rows]' dialog: from under its rule, or its title, to its last choice, with the rows a choice wraps onto. */
function own(engine: Engine, rows: string[]): { from: number; first: number; to: number } {
  const plain = rows.map((row) => stripAnsi(row)), first = plain.findLastIndex((row) => /^\s*[❯›]?\s*1\. /.test(row))
  const from = plain.slice(0, first).findLastIndex((row) => engine === 'claude' ? /^[─▔]{6,}/.test(row) : /^ {2}(?:Would you like|Allow )/.test(row))
  let to = plain.findIndex((row, i) => i > first && !row.trim())
  if (to < 0) to = plain.length
  while (/^\s*(?:Press|Esc|Tab|enter)\b/i.test(plain[to - 1])) to--
  return { from: engine === 'claude' ? from + 1 : from, first, to }
}

it('no yes is free with a link on any row of its dialog, and its words are read as without it', () => {
  const told = new Set<string>()
  for (const { engine, name, rows } of PANES) {
    const card = read(engine, rows), { from, to } = own(engine, rows)
    if (card?.kind !== 'question' || !yes(card) || from < 1 || card.command?.startsWith('Read(')) continue
    let reason = false
    for (let i = from; i < to; i++) {
      const row = stripAnsi(rows[i]).trimEnd(), lead = /^\s*(?:[❯›]\s*)?(?:\d+\.\s+)?/.exec(row)![0]
      reason = /^ {2}Reason: /.test(row) || (reason && row !== '')
      if (row === lead.trimEnd() || (engine === 'codex' && reason)) continue
      const linked = read(engine, rows.with(i, lead + link(row.slice(lead.length))))
      const where = `${name}, row ${i}: ${row}`
      expect(yes(linked), where).toBe(0)
      expect(linked?.whole ?? false, where).toBe(false)
      expect(linked?.rows.map((found) => found.label), where).toEqual(card.rows.map((found) => found.label))
      // A heading over two rows stays as drawn with a link on it: no card at all.
      if (i > from + 1) expect(linked?.command, where).toBe(card.command)
    }
    told.add(`${engine} ${/^Approve [^:·]*/.exec(card.question)?.[0] ?? card.question}`)
  }
  expect(told.size).toBeGreaterThan(10)
})

it('a link over the dialog, or in the reason Codex gives, takes nothing', () => {
  let reasons = 0
  for (const { engine, name, rows } of PANES) {
    const card = read(engine, rows), { from } = own(engine, rows)
    if (!yes(card) || from < 2) continue
    const said = rows.with(from - 2, `${rows[from - 2]} ${link('made up')}`)
    if (engine === 'claude' && stripAnsi(rows[from - 2]).trim() === '') expect(yes(read(engine, said)), name).toBe(yes(card))
    const reason = rows.findLastIndex((row) => /^ {2}Reason: \S/.test(stripAnsi(row)))
    if (engine !== 'codex' || reason < from) continue
    reasons++
    const row = stripAnsi(rows[reason])
    expect(read(engine, rows.with(reason, `  Reason: ${link(row.slice(10))}`))?.whole, name).toBe(card!.whole)
  }
  expect(reasons).toBeGreaterThan(3)
})

it('a read is whole on the links of its path alone, and two that lead apart are two', () => {
  const rows = PANES.find(({ name }) => name === 'permission-read-2.1.358-120x30.txt')!.rows
  expect(read('claude', rows)!.whole).toBe(true)
  const row = (words: string) => rows.findLastIndex((found) => found.includes(words))
  const at = row('Read('), asked = row('Do you want to proceed?'), heading = row('Read file')
  expect([at, asked, heading].every((found) => found > 0)).toBe(true)
  for (const other of [rows.toSpliced(at + 1, 0, ` ${link('   ')}`), rows.with(asked, link(stripAnsi(rows[asked]))), rows.with(heading, link(stripAnsi(rows[heading])))]) {
    expect(yes(read('claude', other)), other.slice(heading, asked + 2).join('\n')).toBe(0)
  }
  // Its own path's address counts on its call alone, not on a choice that names another folder.
  const choice = rows.findLastIndex((found) => /^\s+2\. Yes/.test(stripAnsi(found))), path = /Read\((.+)\)/.exec(read('claude', rows)!.command!)![1]
  expect(yes(read('claude', rows.with(choice, `   ${link(stripAnsi(rows[choice]).trim(), `file://${path}`)}`)))).toBe(0)
  const one = read('claude', rows.with(asked, link(stripAnsi(rows[asked]), 'file:///made/a')))!, two = read('claude', rows.with(asked, link(stripAnsi(rows[asked]), 'file:///made/b')))!
  expect(one.mark).not.toBe(two.mark)
})

it('only Codex\'s own reason may hold a link: not a row of its command that reads as one, nor a choice after a blank row', () => {
  const rows = PANES.find(({ name }) => name === 'approval-command-ordinary-0.180.0-100x30.txt')!.rows.map((row) => stripAnsi(row))
  const reason = rows.findLastIndex((row) => /^ {2}Reason: /.test(row)), at = rows.findLastIndex((row) => /^ {2}\$ /.test(row))
  expect(reason).toBeGreaterThan(0)
  const heredoc = (last: string) => ['  $ cat <<EOF', '  Reason: made up', `  made ${last}`, '  EOF']
  for (const over of [rows.slice(0, at), rows.toSpliced(reason, 1).slice(0, at - 1), rows.slice(0, at - 1)]) {
    const drawn = (last: string) => read('codex', [...over, ...heredoc(last), ...rows.slice(at + 1)])
    expect(yes(drawn(link('up')))).toBe(0)
  }
  const second = rows.findLastIndex((row) => /^\s+2\. /.test(row))
  expect(yes(read('codex', rows.with(second, `  2. ${link(rows[second].trim().slice(3))}`).toSpliced(second, 0, '')))).toBe(0)
})

it('a link on a choice takes its yes where the engine is not known too', () => {
  const rows = PANES.find(({ name }) => name === 'approval-command-ordinary-0.180.0-100x30.txt')!.rows.map((row) => stripAnsi(row))
  const second = rows.findLastIndex((row) => /^\s+2\. /.test(row)), plain = (drawn: string[]) => parseQuestionPane(drawn.join('\n')) as QuestionView
  expect(yes(plain(rows))).toBe(2)
  expect(yes(plain(rows.with(second, `  2. ${link(rows[second].trim().slice(3))}`)))).toBe(0)
})

it('a read drawn with no dashed rules, as before 2.1.347, names no call: a link on it is told', () => {
  const drawn = (choice: string) => ['─'.repeat(60), ' Read file', '', '  Read(/made/up/notes.md)', '', ' Do you want to proceed?', ' ❯ 1. Yes',
    `   2. ${choice}`, '   3. No', '', ' Esc to cancel · Tab to amend'].join('\n')
  const choice = 'Yes, allow reading from up/ during this session'
  expect(locateQuestionPane(drawn(choice), 'claude')).toMatchObject({ view: { question: 'Approve Read file: Read(/made/up/notes.md)' } })
  expect(locateQuestionPane(drawn(choice), 'claude')!.linked).toBeUndefined()
  expect(locateQuestionPane(drawn(link(choice)), 'claude')!.linked).toContain('file:///made/up')
})

it('an approval of fixed rows gives no yes with a link on one', () => {
  const rows = readFileSync(new URL('./claude/__fixtures__/computer-use-approval-2.1.351-from-source.txt', import.meta.url), 'utf8').split('\n').map((row) => stripAnsi(row))
  expect(yes(read('claude', rows))).toBeGreaterThan(0)
  const at = rows.findLastIndex((row) => row.includes('Allow for this session'))
  for (const i of [at, rows.findLastIndex((row) => row.trim())]) {
    const lead = /^\s*(?:❯\s*)?/.exec(rows[i])![0]
    expect(yes(read('claude', rows.with(i, lead + link(rows[i].slice(lead.length))))), rows[i]).toBe(0)
  }
})

it('what Copilot asks about is read as without its link', () => {
  const pane = readFileSync(new URL('../lib/__fixtures__/permission-copilot.txt', import.meta.url), 'utf8')
  const asked = (text: string) => (screenFor('copilot').inspect(text).question as QuestionView).question
  // In the box over its question, the one row of it that starts with the address.
  const address = 'https://example.com', rows = pane.split('\n'), at = rows.findLastIndex((row) => /^│\s+│\s+https:/.test(stripAnsi(row)))
  expect(asked(pane)).toContain(address)
  expect(asked(rows.with(at, rows[at].replace(address, () => link(address, address))).join('\n'))).toBe(asked(pane))
})

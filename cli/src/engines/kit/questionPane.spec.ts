import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { parseEngineQuestionPane } from '../screens.js'
import { ENGINES } from '../types.js'
import { askBar, isApprovalDialog, parseQuestionPane, permissionCard } from './questionPane.js'

const rows = (...labels: string[]) => labels.map((label, i) => ({ number: String(i + 1), label, checked: false }))
const view = (dialog: string, labels: string[]): QuestionView => ({
  kind: 'question', question: dialog.split('\n').at(-1)!, rows: rows(...labels), multi: false, typeRow: null, dialog,
})

// Codex 0.178.0 titles an approval above the reason the model gave, and a long reason at 60 columns pushes the title
// past the 12 lines read above the rows (engines/codex/__fixtures__/approval-terminal-input-0.178.0-60x20.txt). Its
// decline row is on screen whatever the reason's length (#5623).
describe('isApprovalDialog on a Codex approval read by its decline row', () => {
  it('is one whose title is out of the dialog, declined by telling Codex what to do differently', () => {
    const cut = 'Reason: Send input to an existing terminal. This\n  terminal was launched outside the sandbox.\n\n'
      + '  Input: "hi\\n"'
    const labels = ['Yes, proceed (y)', 'No, and tell Codex what to do differently (esc)']
    expect(isApprovalDialog(view(cut, labels))).toBe(true)
  })

  it('is a request for permissions, declined by going on without them', () => {
    expect(isApprovalDialog(view('Reason: Fetch the release notes\n\n  Permission rule: network', [
      'Yes, grant these permissions for this turn (y)', 'Yes, grant these permissions for this session (a)',
      'No, continue without permissions (d)']))).toBe(true)
  })

  it('is not a question whose rows say yes and no', () => {
    expect(isApprovalDialog(view('Should I add the notes?', ['Yes', 'No, and tell me more']))).toBe(false)
  })
})

// #6063: the one place a command's permission card is made, for every engine's reader (#6060's agy too).
describe('permissionCard: the command itself, whole, or said not to be', () => {
  const rows = [
    { number: '1', label: 'Yes', checked: false },
    { number: '2', label: 'Yes, and always allow access to /work from this project', checked: false },
    { number: '3', label: 'No', checked: false },
  ]

  it('is Approve, the heading and the command whole, its line breaks kept, its rows as they are', () => {
    const command = 'set -e\nmkdir -p out\nfor name in alpha beta gamma; do\n  printf %s "$name" > "out/$name.txt"\ndone\nls out'
    expect(permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '3' }))
      .toEqual({ question: `Approve Bash command: ${command}`, rows, command, whole: true })
  })

  it('is never cut at 160 letters', () => {
    const command = `printf '%s\\n' ${Array.from({ length: 14 }, (_, i) => `segment-${i + 1}-of-the-long-command`).join(' ')} > long.txt`
    expect(command.length).toBeGreaterThan(400)
    expect(permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '3' }).question).toBe(`Approve Bash command: ${command}`)
  })

  it('not whole: says so first, and every row that approves, "always allow" too, is answered on the computer', () => {
    const card = permissionCard({ header: 'Bash command', command: 'touch a.txt', whole: false, rows, declineRow: '3' })
    expect(card.question).toBe('Not the whole command: Approve Bash command: touch a.txt')
    expect(card.rows).toEqual([
      { number: '1', label: 'Yes', checked: false, onComputer: true },
      { number: '2', label: 'Yes, and always allow access to /work from this project', checked: false, onComputer: true },
      { number: '3', label: 'No', checked: false },
    ])
  })

  it('not whole with no row known to decline: every row is answered on the computer', () => {
    const card = permissionCard({ header: 'Bash command', command: 'touch a.txt', whole: false, rows: rows.slice(0, 2), declineRow: null })
    expect(card.rows.every((row) => row.onComputer)).toBe(true)
  })

  it.each([
    ['a right-to-left override', 'echo safe\u202E; rm -rf ~', 'echo safe<U+202E>; rm -rf ~'],
    ['a zero-width space', 'rm\u200B -rf /tmp/x', 'rm<U+200B> -rf /tmp/x'],
    ['a zero-width joiner and a byte order mark', 'a\u200Db\uFEFFc', 'a<U+200D>b<U+FEFF>c'],
    ['a control letter and a tab', 'echo\u0007 hi\tthere', 'echo<U+0007> hi<U+0009>there'],
    ['a carriage return, which redraws a line over itself', 'echo ok\rrm -rf ~', 'echo ok<U+000D>rm -rf ~'],
    ['an isolate and a mark', 'x\u2066y\u200Fz', 'x<U+2066>y<U+200F>z'],
    ['a no-break space, no word break to a shell', 'rm\u00a0-rf ~', 'rm<U+00A0>-rf ~'],
    ['letters drawn as nothing', 'ls\u3164x\u2800y\u034Fz\uFE0F', 'ls<U+3164>x<U+2800>y<U+034F>z<U+FE0F>'],
  ])('shows %s as an escape, never drops it, and the card is not whole (it could read as another)', (_, command, shown) => {
    const card = permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '3' })
    expect(card).toMatchObject({ question: `Not the whole command: Approve Bash command: ${shown}`, command: shown, whole: false })
    expect(card.rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(['No'])
  })

  // Room on a card pushes the rest of a command out of sight: a long run of spaces, an indent too, or empty rows.
  it.each([
    ['24 spaces inside a line', false, `echo safe${' '.repeat(24)}; rm -rf ~`],
    ['23 spaces inside a line', true, `echo safe${' '.repeat(23)}# aligned`],
    ['24 spaces of indent', false, `cat <<EOF\n${' '.repeat(24)}; rm -rf ~\nEOF`],
    ['three empty rows', false, 'ls\n\n \n\nrm -rf ~'],
    ['two empty rows', true, 'ls\n\n\nrm x'],
  ])('room of %s: whole is %s', (_, whole, command) => {
    expect(permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '3' }).whole).toBe(whole)
  })

  it('escapes the heading too, and keeps every other letter as drawn', () => {
    expect(permissionCard({ header: 'Bash\u200B command', command: 'echo "héllo 世界 🙂"', whole: true, rows, declineRow: '3' }).question)
      .toBe('Approve Bash<U+200B> command: echo "héllo 世界 🙂"')
  })
})

// A command's card is whole only where every row from its frame to its rows is in the place its engine draws it (#6063):
// what can't be told row by row isn't whole, and its yes is the computer's.
describe('a command card read from its pane', () => {
  const frame = '\u2500'.repeat(80), rule = '\u254c'.repeat(80)
  const claudeRows = [' Do you want to proceed?', ' \u276f 1. Yes', '   2. No', '', ' tab to amend \u00b7 esc to cancel']
  const claudePane = (words: string[], box: string[], below: string[] = [rule]) =>
    ['\u25cf Working', '', frame, ' Bash command', ...words.map((row) => ` ${row}`), rule, ...box, ...below, ...claudeRows].join('\n')
  const gutter = (rows: string[]) => rows.map((row) => ` \u2502 ${row}`)
  const codexPane = (above: string[], command: string[]) => ['    \u25b8 Running \u2026', '', '  Would you like to run the following command?', '', ...above.map((row) => row && `  ${row}`), '',
    ...command.map((row, i) => (i ? '  ' : '  $ ') + row), '', '', '\u203a 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel'].join('\n')
  const codexAbove = ['Environment: local', '', 'Reason: List']
  const card = (pane: string) => {
    const view = parseQuestionPane(pane) as QuestionView | null
    return view && { command: view.command, whole: view.whole, free: view.rows.filter((row) => !row.onComputer).map((row) => row.label) }
  }

  it.each([
    ['Claude Code, one row', claudePane(['List'], [' touch REAL']), 'touch REAL', ['Yes', 'No']],
    ['Claude Code, rows behind their gutter', claudePane(['List'], gutter(['touch REAL', 'ls'])), 'touch REAL\nls', ['Yes', 'No']],
    ['Claude Code, a one-row command that starts as a gutter', claudePane(['List'], [' \u2502 touch REAL']), '\u2502 touch REAL', ['Yes', 'No']],
    ['Codex, one row', codexPane(codexAbove, ['touch REAL']), 'touch REAL', ['Yes, proceed (y)', 'No, and tell Codex what to do differently (esc)']],
    ['Claude Code, a frame row and a line in the words, a one-row command', claudePane(['List', frame, 'x'], [' ls; touch REAL']), 'ls; touch REAL', ['Yes', 'No']],
    ['Claude Code, a frame row and a line in the words, the command of many rows', claudePane(['List', frame, 'x'], gutter(['ls', 'touch REAL'])), 'ls\ntouch REAL', ['Yes', 'No']],
    ['Codex, a reason on two rows', codexPane(['Environment: local', '', 'Reason: List', 'the files'], ['touch REAL', 'ls']), 'touch REAL\nls',
      ['Yes, proceed (y)', 'No, and tell Codex what to do differently (esc)']],
  ])('%s: whole', (_, pane, command, free) => {
    expect(card(pane)).toEqual({ command, whole: true, free })
  })

  // Its heading is the one under its own frame, never one in the words.
  it('Claude Code: a frame row and a heading in the words leave the heading its own', () => {
    expect(parseQuestionPane(claudePane(['List', frame, 'Bash command (read only)'], [' touch REAL']))).toMatchObject({
      question: 'Approve Bash command: touch REAL', whole: true })
  })

  it.each([
    ['Claude Code, words holding two dashed rules and a command', claudePane(['List', rule, 'ls', rule], [' touch REAL'])],
    ['Claude Code, a dashed rule alone among the command\'s rows', claudePane(['List'], [' ls', ` ${rule.slice(0, 70)}`, ' touch REAL'])],
    ['Claude Code, a row of many without its gutter', claudePane(['List'], [' \u2502 ls', ' touch REAL'])],
    ['Claude Code, a command heading with one dashed rule', claudePane(['List'], [' touch REAL'], [])],
    ['Codex, a title and a `$ ` in the command', codexPane(codexAbove, ['touch REAL', 'Would you like to run the following command?', '$ ls'])],
    ['Codex, a `$ ` in the reason', codexPane(['Environment: local', '', 'Reason: List', '$ ls'], ['touch REAL'])],
    ['Codex, a dialog\'s end, a title and a `$ ` in the command',
      codexPane(codexAbove, ['touch REAL', 'Press enter to confirm or esc to cancel', 'Would you like to run the following command?', '$ ls'])],
    ['Codex, a row it doesn\'t draw above the command', codexPane(['Environment: local', '', 'Reason: List', '', 'ls'], ['touch REAL'])],
    ['Codex, rows and its footer in the command with no blank row between', codexPane(codexAbove,
      ['touch REAL', '\u203a 1. Yes, proceed (y)', '  Press enter to confirm or esc to cancel', 'ls'])],
    ['Claude Code, a dashed box and `Do you want to proceed?` under a heading that is no command\'s', claudePane(['List'], [' ls']).replace(' Bash command', ' Some tool')],
    ['Codex, its title out of the pane', codexPane(codexAbove, ['ls', 'touch REAL']).split('\n').slice(4).join('\n')],
    ['Codex, its title out of the pane and one in the command', codexPane(codexAbove,
      ['cat <<EOF', 'Would you like to run the following command?', '', 'Environment: local', '', '$ ls'])
      .replace('Yes, proceed (y)', 'Yes, proceed (y)\n  2. Yes, and don\'t ask again for commands that start with `cat <<EOF` (p)')
      .replace('  2. No, and tell', '  3. No, and tell').split('\n').slice(4).join('\n')],
  ])('%s: not whole, its yes the computer\'s', (_, pane) => {
    expect(card(pane)).toMatchObject({ whole: false })
    expect(card(pane)!.free).toHaveLength(1)
    expect(card(pane)!.free[0]).toMatch(/^No\b/)
  })
})

// `◦` ends a dialog's region as `•` does (#6124), for every engine. Drawn with a mark no rule knows (`▫`), a `◦` row reads
// as it did before that rule, so a capture whose question then reads differently is one the rule changes. A capture with
// no `◦` cannot be. An engine that draws `◦` inside a dialog's body would show up here, its dialog cut short.
it('changes no recorded question of any engine but the approval under Codex\'s hollow bullet', () => {
  const src = new URL('../../', import.meta.url)
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /(^|\/)__fixtures__\/.*\.txt$/.test(file))
    .map((file) => ({ id: file, text: readFileSync(new URL(file, src), 'utf8') }))
  // The panes the dialog specs write out whole, as otherScreens.golden.spec.ts recorded them.
  const { inputs } = JSON.parse(readFileSync(new URL('engines/__fixtures__/other-screens.golden.json', src), 'utf8')) as {
    inputs: Array<{ id: string; text?: string }> }
  const captures = [...files, ...inputs.flatMap(({ id, text }) => text === undefined ? [] : [{ id, text }])]
  expect(captures.length).toBeGreaterThan(500)
  const changed = captures.filter(({ text }) => text.includes('◦')).filter(({ text }) => ENGINES.some((engine) => {
    const before = JSON.stringify(parseEngineQuestionPane(engine, text.replaceAll('◦', '▫'))).replaceAll('▫', '◦')
    return JSON.stringify(parseEngineQuestionPane(engine, text)) !== before
  }))
  // Each an approval under Codex's `◦ Running` line, as the rule is for.
  expect(changed.map(({ id }) => id).sort()).toEqual(['engines/codex/__fixtures__/aborted-message-back-open-0.180.0-80x24.txt',
    'engines/codex/__fixtures__/approval-asked-twice-first-0.180.0-48x40.txt',
    'engines/codex/__fixtures__/approval-live-bullet-hollow-0.175.0-178x39.txt'])
})

/** Claude Code's question dialogs since 2.1.339, real captures (engines/claude/__fixtures__/README.md). */
const ask = (name: string) => readFileSync(new URL(`../claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const barOf = (capture: string) => {
  const rows = capture.split('\n')
  return askBar(rows, rows.findLastIndex((row) => /esc to cancel/i.test(row)))
}
const read = (capture: string) => parseEngineQuestionPane('claude', capture)

// Its tabs have no `☐`, no `☒` and no arrows: a reversed one is open, a `✔` ends an answered one (#6158).
describe('the `Ask` line over a Claude Code question (#6158)', () => {
  it.each([
    ['ask-one-2.1.357-80x24', [], 0],
    ['ask-one-2.1.357-43x24', [], 0],
    // Several answers to one question: no tabs either, wherever its cursor is.
    ['ask-many-2.1.357-80x24', [], 0],
    ['ask-many-on-submit-2.1.357-80x24', [], 0],
    ['ask-many-2.1.357-43x24', [], 0],
    ['ask-many-on-submit-2.1.357-43x24', [], 0],
    ['ask-first-2.1.357-80x24', [false, false], 1],
    ['ask-first-2.1.339-80x24', [false, false], 1],
    ['ask-first-2.1.339-43x24', [false, false], 1],
    ['ask-second-2.1.357-80x24', [true, false], 2],
    ['ask-second-light-2.1.357-80x24', [true, false], 2],
    ['ask-second-2.1.357-60x24', [true, false], 2],
    ['ask-first-again-2.1.357-80x24', [true, false], 1],
    ['ask-three-second-2.1.357-80x24', [true, false, false], 2],
    // Wrapped, never cut: the open tab in the first line, first in the second, and Submit alone in a third.
    ['ask-four-first-2.1.357-43x24', [false, false, false, false], 1],
    ['ask-four-second-2.1.357-43x24', [true, false, false, false], 2],
    ['ask-four-third-2.1.357-43x24', [true, true, false, false], 3],
    ['ask-four-fourth-2.1.357-43x24', [true, true, true, false], 4],
    ['ask-submit-2.1.357-80x24', [true, true], 'submit'],
    ['ask-submit-light-2.1.357-80x24', [true, true], 'submit'],
    ['ask-submit-2.1.357-60x24', [true, true], 'submit'],
    ['ask-submit-2.1.357-43x24', [true, true], 'submit'],
    ['ask-four-submit-2.1.357-43x24', [true, true, true, true], 'submit'],
    ['ask-submit-2.1.339-80x24', [true, true], 'submit'],
    ['ask-submit-2.1.339-43x24', [true, true], 'submit'],
  ] as const)('reads %s', (name, answered, open) => {
    expect(barOf(ask(name))).toEqual({ answered, open })
  })

  const second = ask('ask-second-2.1.357-80x24')
  const OPEN = '\u001b[1;7m With \u001b[0m'

  it('takes the reversed tab as open however the reverse is written, and no other colour', () => {
    expect(second).toContain(OPEN)
    for (const drawn of ['\u001b[7m\u001b[1m With \u001b[27m\u001b[22m', '\u001b[38;2;1;2;3;48;2;7;7;7;7m With \u001b[0m']) {
      expect(barOf(second.replace(OPEN, drawn))).toEqual({ answered: [true, false], open: 2 })
    }
    // Every tab on a background of the theme's: that one tells nothing.
    expect(barOf(second.replace('Ask\u001b[0m', 'Ask\u001b[0;48;5;236m').replace(OPEN, '\u001b[1;7m With \u001b[22;27m')))
      .toEqual({ answered: [true, false], open: 2 })
  })

  // A pane read without its trailing spaces ends an open last tab at its word.
  it('reads a bar whose rows end at their last word', () => {
    const trimmed = (name: string) => ask(name).split('\n').map((row) => row.replace(/ +((?:\u001b\[[0-9;]*m)*)$/, '$1')).join('\n')
    expect(barOf(trimmed('ask-submit-2.1.357-80x24'))).toEqual({ answered: [true, true], open: 'submit' })
    expect(barOf(trimmed('ask-four-third-2.1.357-43x24'))).toEqual({ answered: [true, true, false, false], open: 3 })
  })

  // A header is the model's word.
  it.each(['Submit', '✔ done', 'Side  dish', 'Hot · cold', '← Hot →', '茶 🍵'])('reads the tabs beside a header %s', (header) => {
    expect(barOf(second.replace('Drink', header))).toEqual({ answered: [true, false], open: 2 })
    expect(barOf(ask('ask-first-2.1.357-80x24').replace('Drink', header))).toEqual({ answered: [false, false], open: 1 })
    expect(barOf(ask('ask-one-2.1.357-80x24').replace('Drink', header))).toEqual({ answered: [], open: 0 })
  })

  it('reads one question whose header looks like tabs as one', () => {
    expect(barOf(ask('ask-one-2.1.357-80x24').replace('Drink', 'Drink ✔  \u001b[1;7m With \u001b[0m  Submit'))).toEqual({ answered: [], open: 0 })
  })

  it.each([
    ['a header its spaces hide', second.replace('Drink', 'Side    dish')],
    ['no tab open', second.replace(OPEN, ' With ')],
    ['two tabs open', second.replace(' Drink ✔ ', '\u001b[7m Drink ✔ \u001b[0m')],
    // A wrapped bar can hold one open tab only, whichever of its rows that is on.
    ['two tabs open, on two rows of a wrapped bar', ask('ask-four-third-2.1.357-43x24').replace(' Morning cups ✔ ', '\u001b[7m Morning cups ✔ \u001b[0m')],
    ['a reverse that is no tab\'s', second.replace(OPEN, ' W\u001b[7mith \u001b[0m')],
    ['no Submit', second.replace('\u001b[0m  Submit', '\u001b[0m')],
    ['an `Ask` that is not bold', second.replace('\u001b[1mAsk', 'Ask')],
    ['a line between the rule and the bar', second.replace('\n', '\n\n')],
  ])('says nothing for %s', (_, capture) => {
    expect(capture).not.toBe(second)
    expect(barOf(capture)).toBeNull()
  })

  it('says nothing for a wrapped bar with a tab open on two of its rows', () => {
    const first = ask('ask-four-first-2.1.357-43x24')
    const twice = first.replace('   Garden seats ', '  \u001b[7m Garden seats \u001b[0m')
    expect(twice).not.toBe(first)
    expect(barOf(twice)).toBeNull()
  })

  it('says nothing where the dialog\'s rule is the last row there is', () => {
    const rows = second.split('\n')
    const rule = rows.findIndex((row) => /^\u2500+$/.test(row.replace(/\u001b\[[0-9;]*m/g, '').trim()))
    expect(rule).toBeGreaterThanOrEqual(0)
    expect(askBar(rows.slice(0, rule + 1), rule)).toBeNull()
  })

  it('takes no bar from the words of a message or of the question', () => {
    const quoted = ask('ask-submit-2.1.357-80x24')
    expect(barOf(`${quoted}\n${ask('ask-one-2.1.357-80x24')}`)).toEqual({ answered: [], open: 0 })
    expect(barOf(`${quoted}\n${ask('question-tabs-2.1.339-60x24')}`)).toBeNull()
    expect(barOf(second.replace('Milk or lemon?', quoted.split('\n')[1].trim()))).toEqual({ answered: [true, false], open: 2 })
    // An answered dialog left over one whose own top is gone.
    expect(barOf(`${quoted}\n${second.split('\n').slice(2).join('\n')}`)).toBeNull()
  })
})

describe('Claude Code\'s Submit tab under its `Ask` line (#6158)', () => {
  it.each(['ask-submit-2.1.357-80x24', 'ask-submit-light-2.1.357-80x24', 'ask-submit-2.1.357-60x24', 'ask-submit-2.1.357-43x24',
    'ask-four-submit-2.1.357-43x24', 'ask-submit-2.1.339-80x24', 'ask-submit-2.1.339-43x24'])('reads %s as the review', (name) => {
    expect(read(ask(name))).toEqual({ kind: 'review', submitRow: '1' })
  })

  const named = (name: string) => ask(name).replaceAll('Tea', 'Submit answers').replaceAll('Coffee', 'Cancel')
  const submit = ask('ask-submit-2.1.357-80x24')
  // The second of four, its header Submit: the last tab of the bar's first row, over a row whose header its spaces hide.
  const wrapped = ask('ask-four-second-2.1.357-43x24').replace('Side dishes', 'Submit').replace('Garden seats', 'Garden    seats')

  it('says nothing for a wrapped bar with a row it can\'t split', () => {
    expect(barOf(ask('ask-four-second-2.1.357-43x24').replace('Side dishes', 'Submit'))).toEqual({ answered: [true, false, false, false], open: 2 })
    expect(barOf(wrapped)).toBeNull()
  })

  // By the open Submit tab and its row together: a model may give an option either name.
  it.each([
    ['one question with an option `Submit answers`', named('ask-one-2.1.357-80x24')],
    ['one of several with an option `Submit answers`', named('ask-first-2.1.357-80x24')],
    ['a question whose tab is named Submit', named('ask-first-2.1.357-80x24').replace('Drink', 'Submit')],
    ['the same in a wrapped bar with a row that can\'t be split', wrapped.replaceAll('Bread', 'Submit answers')],
    ['a question under a message quoting the Submit tab', `${submit}\n${named('ask-one-2.1.357-80x24')}`],
    ['the Submit tab\'s words with another tab open', submit.replace('\u001b[1;7m Submit ', ' Submit ').replace(' With ✔ ', '\u001b[7m With ✔ \u001b[0m')],
    ['the Submit tab without its row', submit.replace('Submit answers', 'Send them')],
    ['several answers to one question, its cursor on Submit', ask('ask-many-on-submit-2.1.357-80x24')],
    ['the same at 43 columns', ask('ask-many-on-submit-2.1.357-43x24')],
  ])('reads %s as a question', (_, capture) => {
    expect(read(capture)?.kind).toBe('question')
  })
})

// Before the `Ask` line, 2.1.327 dropped `Ready to submit your answers?` from the last step: a form answered from a device was
// told as sent and stood there. The step is told by how it is drawn, its last text its two rows (#6158).
describe('Claude Code\'s Submit tab under its older bar (#6158)', () => {
  const review = { kind: 'review', submitRow: '1' }
  const submit = ask('ask-submit-2.1.327-80x24')
  const OPEN = '\u001b[38;5;16m\u001b[48;5;153m ✔ Submit \u001b[38;5;246m\u001b[49m'
  const TITLE = '\u001b[1m\u001b[38;5;231mReview your answers'
  const rule = '─'.repeat(80)
  const box = `\u001b[0m\n${rule}\n❯ \n${rule}\n  ? for shortcuts`
  const plain = submit.replace(/\u001b\[[0-9;]*m/g, '')
  const swap = (from: string, to: string) => {
    expect(submit).toContain(from)
    return submit.replace(from, to)
  }

  it.each(['ask-submit-2.1.326-80x24', 'ask-submit-2.1.327-80x24', 'ask-submit-2.1.337-80x24', 'ask-submit-2.1.337-60x24',
    'ask-submit-2.1.337-43x24', 'ask-many-submit-2.1.337-80x24', 'ask-many-submit-2.1.337-60x24', 'ask-many-submit-2.1.337-43x24',
  ])('reads %s as the review', (name) => {
    expect(read(ask(name))).toEqual(review)
    // Under the conversation, and over the blank rows of its pane.
    expect(read(`⏺ Two questions.\n\n${rule}\n❯ \n${rule}\n\n${ask(name)}\n\n\n`)).toEqual(review)
  })

  // Written by hand from the real screen: no capture has a bar or an answer that wraps.
  it.each([
    ['a bar that wraps before Submit', swap(` ☒ With ${OPEN}`, ` ☒ With\n${OPEN}`)],
    ['a bar that wraps inside Submit', swap('✔ Submit ', '✔\nSubmit ')],
    ['answers that wrap', swap('→ Milk', `→ Milk, warm,\n     and as much of it as there is`)],
    ['more answers than ten rows', swap(' ● Milk or lemon?', ' ● Sugar?\n   → No\n ● Honey?\n   → Yes, but only\n     a little\n ● Milk or lemon?')],
    ['its cursor on Cancel', swap('❯\u001b[39m \u001b[38;5;246m1.', ' \u001b[39m \u001b[38;5;246m1.').replace('  \u001b[38;5;246m2.', '❯ \u001b[38;5;246m2.')],
    ['an open tab told by its reverse', swap(OPEN, '\u001b[7m ✔ Submit \u001b[27m')],
  ])('reads %s as the review', (_, capture) => {
    expect(read(capture)).toEqual(review)
  })

  // Pressed, it would send the form with a gap (#6158, lib/askQuestion.gap.spec.ts).
  it('reads a question left without an answer as the review, said unanswered', () => {
    expect(read(swap('☒ With', '☐ With'))).toEqual({ ...review, unanswered: true })
  })

  it.each([
    ['a message quoting it', `⏺ It stops here:\n\n${plain.replace(/^/gm, '  ')}\n${box}`],
    ['a message quoting it at the screen\'s edge, with its colours', `${submit}\n\n⏺ It stops there.\n${box}`],
    ['its words alone, with nothing under them', plain],
    ['an answered one left over a live prompt box', `${submit}\n${box}`],
    ['its first row over a line that is no row', swap('2. \u001b[39mCancel', 'Cancel')],
    ['its rows with its top out of the pane', submit.split('\n').slice(3).join('\n')],
    ['another tab open', swap(`☒ With ${OPEN}`, '\u001b[38;5;16m\u001b[48;5;153m☒ With \u001b[38;5;246m\u001b[49m ✔ Submit ')],
    ['no tab open', swap(OPEN, ' ✔ Submit ')],
    ['a heading that is not bold', swap(TITLE, 'Review your answers')],
    ['a line between the rule and the bar', swap('\n', '\nTea or coffee?\n')],
  ])('reads no review in %s', (_, capture) => {
    expect(read(capture)).toBeNull()
  })

  const first = ask('ask-first-2.1.337-80x24')
  const options = first.replace(' Coffee\n', ' Cancel\n').replace('Tea\n', 'Submit answers\n')
  it.each([
    ['a question with the options `Submit answers` and `Cancel`', options],
    ['the same with its tab named Submit', options.replace('☐ Drink', '☐ Submit')],
    ['a question under an answered one', `${submit}\n${first}`],
    ['a question with those options under an answered one', `${submit}\n${options}`],
    ['a later version\'s question under an answered one', `${submit}\n${ask('ask-one-2.1.357-80x24')}`],
    ['a permission prompt under an answered one', `${submit}\n${ask('permission-ordinary-2.1.357-80x24')}`],
  ])('reads %s as a question', (_, capture) => {
    expect(read(capture)?.kind).toBe('question')
  })

  it('reads those options as the question\'s own', () => {
    expect((read(options) as QuestionView).rows.map((row) => row.label)).toEqual(['Submit answers', 'Cancel'])
  })

  // Drawn by Claude Code alone.
  it('is read on no other engine\'s pane', () => {
    expect(parseQuestionPane(submit)).toBeNull()
    expect(parseEngineQuestionPane('codex', submit)).toBeNull()
  })
})

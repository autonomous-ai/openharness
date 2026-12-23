import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { isApprovalDialog, permissionCard } from './questionPane.js'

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
  ])('shows %s as an escape, never drops it, and the card is not whole (it could read as another)', (_, command, shown) => {
    const card = permissionCard({ header: 'Bash command', command, whole: true, rows, declineRow: '3' })
    expect(card).toMatchObject({ question: `Not the whole command: Approve Bash command: ${shown}`, command: shown, whole: false })
    expect(card.rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(['No'])
  })

  it('escapes the heading too, and keeps every other letter as drawn', () => {
    expect(permissionCard({ header: 'Bash\u200B command', command: 'echo "héllo 世界 🙂"', whole: true, rows, declineRow: '3' }).question)
      .toBe('Approve Bash<U+200B> command: echo "héllo 世界 🙂"')
  })
})

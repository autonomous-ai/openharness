import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { isApprovalDialog } from './questionPane.js'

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

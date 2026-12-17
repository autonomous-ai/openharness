import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * Claude Code's question dialog in its fullscreen renderer, which keeps no history: in a pane shorter than the dialog,
 * its top is gone (#4872). Real captures of 2.1.327, 2.1.337 and 2.1.339 against a stub of the Messages API
 * (__fixtures__/README.md), each at the tallest height among 12–20 rows that cuts its question line and at the shortest
 * that shows it. Cut or whole, a dialog holds every message, delivery and team turn: read as a prompt box, a person's
 * words were typed into it and their Enter picked an answer.
 */
const CACHE = 'Which cache should the session store use?'
const CACHES = 'Which caches should the session store try?'

/** Each fixture and its question as the reader takes it: '' where the question line is cut. */
const DIALOG_CAPTURES: Array<[string, string]> = [
  ['question-2opt-2.1.327-60x16.txt', ''], ['question-2opt-2.1.327-60x17.txt', CACHE],
  ['question-3opt-2.1.327-60x20.txt', ''], ['question-3opt-2.1.327-60x22.txt', CACHE],
  ['question-4opt-2.1.327-60x20.txt', ''], ['question-4opt-2.1.327-60x27.txt', CACHE],
  ['question-multi-2.1.327-60x20.txt', ''], ['question-multi-2.1.327-60x28.txt', CACHES],
  ['question-tabs-2.1.327-60x20.txt', ''], ['question-tabs-2.1.327-60x27.txt', CACHE],
  ['question-2opt-2.1.337-60x16.txt', ''], ['question-2opt-2.1.337-60x17.txt', CACHE],
  ['question-3opt-2.1.337-60x20.txt', ''], ['question-3opt-2.1.337-60x22.txt', CACHE],
  ['question-4opt-2.1.337-60x20.txt', ''], ['question-4opt-2.1.337-60x27.txt', CACHE],
  // The spec's named misread: at 80 × 20, 2.1.337 read as a ready prompt box under the dialog's last rows.
  ['question-4opt-2.1.337-80x20.txt', ''],
  ['question-multi-2.1.337-60x20.txt', ''], ['question-multi-2.1.337-60x28.txt', CACHES],
  ['question-tabs-2.1.337-60x20.txt', ''], ['question-tabs-2.1.337-60x27.txt', CACHE],
  // The bug's own result: words pasted into the cut dialog's free-text row (`❯ 5. please look at the logs first`).
  ['question-typed-2.1.337-60x12.txt', ''],
  ['question-2opt-2.1.339-60x12.txt', ''], ['question-2opt-2.1.339-60x13.txt', CACHE],
  ['question-3opt-2.1.339-60x16.txt', ''], ['question-3opt-2.1.339-60x19.txt', CACHE],
  ['question-4opt-2.1.339-60x20.txt', ''], ['question-4opt-2.1.339-60x24.txt', CACHE],
  ['question-multi-2.1.339-60x20.txt', ''], ['question-multi-2.1.339-60x26.txt', CACHES],
  ['question-tabs-2.1.339-60x20.txt', ''], ['question-tabs-2.1.339-60x24.txt', CACHE],
  ['question-huge-2.1.339-60x12.txt', ''],
]

const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

describe('a Claude Code question dialog, cut or whole', () => {
  it('reads every question capture here', () => {
    expect(DIALOG_CAPTURES.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('question-')).sort())
  })

  // Rows are not pinned here: 2.1.339 names its free-text row `Type something else`, which is not an option.
  it.each(DIALOG_CAPTURES)('reads %s as a question', (name, question) => {
    const capture = own(name)
    const read = screen.inspect(capture)
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ composer: composerState(capture), modal: paneModal(capture), messageHold: read.messageHold, teamHold: read.teamHold,
      partial: !!view?.partial, question: view?.question ?? null })
      .toEqual({ composer: 'absent', modal: null, messageHold: 'question_open', teamHold: 'team_waiting_user',
        partial: question === '', question })
  })

  // Each option is drawn over its description, indented under the label at every size here: the description is never
  // read into the label (#5529). The typed capture's row holds the words pasted into its free-text row.
  it.each(DIALOG_CAPTURES)('reads no description into an option of %s', (name) => {
    const view = screen.inspect(own(name)).question
    for (const label of view?.kind === 'question' ? view.rows.map(row => row.label) : []) {
      expect(['Redis', 'Postgres', 'In-process', 'Measure first', 'please look at the logs first']).toContain(label)
    }
  })
})

/**
 * Claude Code's own menu after a turn that ended on a usage limit (#5324): at a weekly limit 2.1.346 draws it under the
 * error as the turn ends, where Enter picks. Real captures against a stub of the Messages API that refuses every request
 * as a subscription's weekly limit (__fixtures__/README.md). An open question, as an AskUserQuestion is: it holds every
 * message, and the person answers it in the terminal. Its rows are pinned: the dial's sentence names a question.
 */
describe('the menu after a turn that ended on a usage limit', () => {
  const LIMIT_MENU = ['usage-limit-menu-2.1.346-100x30.txt', 'usage-limit-menu-2.1.346-80x24.txt', 'usage-limit-menu-2.1.346-60x20.txt']

  it('reads every usage-limit capture here', () => {
    expect([...LIMIT_MENU].sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('usage-limit-')).sort())
  })

  it.each(LIMIT_MENU)('reads %s as an open question that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question, rows: view?.rows.map(row => row.label) })
      .toEqual({ messageHold: 'question_open', teamHold: 'team_waiting_user', question: 'What do you want to do?',
        rows: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 17 at 3:50pm', 'Upgrade your plan'] })
  })

  // The 60-column capture with row 2's words cut to `Wait here, then continue at Dec 17 at`: its line had room for `3:50pm`,
  // so the line under it is drawn under the row, as a description is, and is not part of its label.
  it('keeps a line under a row off its label when the row had room for its first word', () => {
    const roomy = own('usage-limit-menu-2.1.346-60x20.txt').replace('continue automatically at', 'continue at')
    const view = screen.inspect(roomy).question
    expect(view?.kind === 'question' && view.rows.map(row => row.label))
      .toEqual(['Stop and wait for limit to reset', 'Wait here, then continue at Dec 17 at', 'Upgrade your plan'])
  })
})

/**
 * Claude Code's own dialogs at its launch, that wait on the person (#5479): the folder's trust in a folder it has not
 * seen, and its login method in a home with no sign-in. Real captures of 2.1.347 in a throwaway home (__fixtures__/README.md).
 * Each holds every message and names its kind, and is no question: its rows are the person's, never offered as a Reply.
 */
describe('the dialogs at Claude Code\'s launch that wait on the person', () => {
  const LAUNCH_DIALOGS: ReadonlyArray<readonly [string, 'trust' | 'sign_in', 'trust_open' | 'sign_in_open']> = [
    ...['100x30', '80x24', '60x20'].map(size => [`trust-2.1.347-${size}.txt`, 'trust', 'trust_open'] as const),
    ...['100x30', '80x24', '60x20'].map(size => [`sign-in-2.1.347-${size}.txt`, 'sign_in', 'sign_in_open'] as const),
  ]

  it('reads every launch dialog capture here', () => {
    expect(LAUNCH_DIALOGS.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => /^(?:trust|sign-in)-/.test(name)).sort())
  })

  it.each(LAUNCH_DIALOGS)('reads %s as the %s dialog, held, and no question', (name, dialog, messageHold) => {
    const read = screen.inspect(own(name))
    expect({ dialog: read.dialog, messageHold: read.messageHold, teamHold: read.teamHold, question: read.question })
      .toEqual({ dialog, messageHold, teamHold: 'team_waiting_user', question: null })
  })
})

/**
 * A teammate's permission prompt, drawn in its lead's pane (#5622): Claude Code 2.1.351 with agent teams on, the worker
 * agent asking to run a command. Real captures (__fixtures__/README.md). Its row 2 names a folder and wraps onto a line
 * of its own, and was read as no prompt at all. The redaction wrote that folder shorter than it was, so where row 2's
 * wrap falls is the original's: its label is pinned only as far as the folder. In the 60-column capture the line under
 * row 2 is spaces alone, where the redaction took the folder's second half.
 */
describe('a teammate\'s permission prompt in its lead\'s pane', () => {
  const TEAMMATE = ['100x30', '120x34', '60x20'].map(size => `teammate-permission-2.1.351-${size}.txt`)

  it('reads every teammate capture here', () => {
    const names = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('teammate-'))
    expect([...TEAMMATE].sort()).toEqual(names.sort())
  })

  it.each(TEAMMATE)('reads %s as a permission prompt that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    const rows = view?.rows ?? []
    expect({ messageHold: read.messageHold, teamHold: read.teamHold, permission: view?.permission,
      question: view?.question, numbers: rows.map(row => row.number), labels: rows.map(row => row.label) })
      .toEqual({ messageHold: 'permission_open', teamHold: 'team_waiting_user', permission: true,
        question: expect.stringMatching(/^Approve Bash command · from the worker agent/), numbers: ['1', '2', '3', '4'],
        labels: ['Yes', expect.stringMatching(/^Yes, and always allow access to/), expect.any(String), 'No'] })
  })
})

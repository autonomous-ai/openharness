import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { composerState } from './composer.js'
import { createQuestionControl } from './questionControl.js'
import { paneModal, screen } from './screen.js'
import type { QuestionStep } from '../facets/questionControl.js'
import type { QuestionRow, ShapedQuestion } from '../facets/screen.js'
import { AskQuestionController, QuestionWatcher, rowKeys } from '../../lib/questionController.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { questionControlStep } from '../worker/questionControlProtocol.js'
import { screenReading } from '../worker/screenProtocol.js'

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
      expect(['Redis', 'Postgres', 'In-process', 'Measure first', 'please look at the logs first', 'Choose']).toContain(label)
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

  const LIMIT_MENU_351 = ['usage-limit-menu-2.1.351-100x30.txt', 'usage-limit-menu-2.1.351-80x24.txt', 'usage-limit-menu-2.1.351-60x20.txt']

  /** #6018: 2.1.357's menu for an account out of usage credits, its third row `Add funds to continue with usage credits`. */
  const LIMIT_MENU_FUNDS_357 = ['usage-limit-menu-funds-2.1.357-100x30.txt', 'usage-limit-menu-funds-2.1.357-80x24.txt',
    'usage-limit-menu-funds-2.1.357-60x20.txt']

  it('reads every usage-limit capture here', () => {
    expect([...LIMIT_MENU, ...LIMIT_MENU_351, ...LIMIT_MENU_FUNDS_357].sort())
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

  // The same menu in 2.1.351 (#5622). At 60 columns row 2 reads only to `…at Dec 20 at`: its time is lost to the
  // OSC 8 link the line carries, which the reader keeps. Found, not done: only what reads right today is pinned.
  it.each(LIMIT_MENU_351)('reads 2.1.351\'s %s as an open question that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    const time = name.includes('-80x24') ? '3:55pm' : '3:54pm'
    const wait = name.includes('-60x20') ? expect.stringMatching(/^Wait here, then continue automatically at Dec 20 at/)
      : `Wait here, then continue automatically at Dec 20 at ${time}`
    expect({ messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question, rows: view?.rows.map(row => row.label) })
      .toEqual({ messageHold: 'question_open', teamHold: 'team_waiting_user', question: 'What do you want to do?',
        rows: ['Stop and wait for limit to reset', wait, 'Upgrade your plan'] })
  })

  // At 60 columns its wait row wraps after `Dec 26 at`, and the reader joins the wrap.
  it.each(LIMIT_MENU_FUNDS_357)('reads 2.1.357\'s %s as an open question that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question, rows: view?.rows.map(row => row.label) })
      .toEqual({ messageHold: 'question_open', teamHold: 'team_waiting_user', question: 'What do you want to do?',
        rows: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 26 at 8am',
          'Add funds to continue with usage credits'] })
  })
})

/**
 * Claude Code 2.1.351's menu when a Pro plan's Claude Code trial has ended (#5622), built from the binary's own strings
 * (`Your Claude Code trial has ended.` at byte 88419175, its title and its one row beside it; __fixtures__/README.md):
 * an open question, as the usage-limit menu is, and never the usage-credits dialog. Built title above body, as the
 * other from-source screens are, the reader takes the body, the line over the row, as its question.
 */
describe('the menu after a Claude Code trial has ended', () => {
  it('reads the from-source menu as an open question that holds every message', () => {
    const read = screen.inspect(own('trial-ended-2.1.351-from-source.txt'))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ dialog: read.dialog, messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question,
      rows: view?.rows.map(row => row.label) })
      .toEqual({ dialog: null, messageHold: 'question_open', teamHold: 'team_waiting_user',
        question: 'Your Claude Code trial has ended.', rows: ['Add funds to continue with usage credits'] })
  })
})

/**
 * Claude Code's own dialogs at its launch, that wait on the person (#5479): the folder's trust in a folder it has not
 * seen, and its login method in a home with no sign-in. Real captures of 2.1.347 in a throwaway home (__fixtures__/README.md),
 * and of 2.1.351 (#5622): the trust dialog again, and the approval of one or several MCP servers a project's `.mcp.json`
 * names, read as trust. Each holds every message and names its kind, and is no question: its rows are the person's,
 * never offered as a Reply.
 */
describe('the dialogs at Claude Code\'s launch that wait on the person', () => {
  const LAUNCH_DIALOGS: ReadonlyArray<readonly [string, 'trust' | 'sign_in', 'trust_open' | 'sign_in_open']> = [
    ...['100x30', '80x24', '60x20'].map(size => [`trust-2.1.347-${size}.txt`, 'trust', 'trust_open'] as const),
    ...['100x30', '80x24', '60x20'].map(size => [`sign-in-2.1.347-${size}.txt`, 'sign_in', 'sign_in_open'] as const),
    ['trust-2.1.351-100x30.txt', 'trust', 'trust_open'],
    ...['one', 'several'].flatMap(servers => ['100x30', '80x24', '60x20']
      .map(size => [`mcp-approve-${servers}-2.1.351-${size}.txt`, 'trust', 'trust_open'] as const)),
  ]

  // 2.1.358's are startDialogs358.spec.ts's (#6250).
  it('reads every launch dialog capture here', () => {
    expect(LAUNCH_DIALOGS.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => /^(?:trust|sign-in|mcp-approve)-/.test(name) && !name.includes('-2.1.358-')).sort())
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
 * wrap falls is the original's: its label is pinned only as far as the folder. In the 60-column capture the folder took
 * the two lines under row 2, written `<home>/work` on the first (__fixtures__/README.md).
 */
describe('a teammate\'s permission prompt in its lead\'s pane', () => {
  const TEAMMATE = ['100x30', '120x34', '60x20'].map(size => `teammate-permission-2.1.351-${size}.txt`)

  it('reads every teammate capture here', () => {
    const names = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('teammate-permission-'))
    expect([...TEAMMATE].sort()).toEqual(names.sort())
  })

  it.each(TEAMMATE)('reads %s as a permission prompt that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    const rows = view?.rows ?? []
    expect({ messageHold: read.messageHold, teamHold: read.teamHold, permission: view?.permission,
      question: view?.question, numbers: rows.map(row => row.number), labels: rows.map(row => row.label) })
      .toEqual({ messageHold: 'permission_open', teamHold: 'team_waiting_user', permission: true,
        question: expect.stringMatching(/^Not the whole command: Approve Bash command · from the worker agent/), numbers: ['1', '2', '3', '4'],
        labels: ['Yes', expect.stringMatching(/^Yes, and always allow access to/), expect.any(String), 'No'] })
    // Its scope hangs under row 2, not read as its own (the capture's `<home>` is shorter than the folder drawn): a row
    // cut short, so its yes is the computer's (#6063).
    expect(rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(['No'])
  })
})

/**
 * Whose permission is drawn, by its heading (#6153): Claude Code writes a subagent's name into it, ` · from the <name>
 * agent`, and nothing beside the lead's own. One is taken for the lead's only where the row under its frame is, whole, a
 * heading recorded from the lead; any other says no place (`null`), as a question whose tabs are off the pane does, so it
 * is told again after a restart rather than taken for another.
 */
describe('whose permission it is', () => {
  const shared = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}`, import.meta.url), 'utf8')
  const placeOf = (capture: string) => {
    const { question } = screen.inspect(capture)
    if (question?.kind !== 'question') throw new Error('no question read')
    return question.place
  }
  /** [capture] with the row under its frame drawn as [heading], and the row under that as [next]. */
  const headed = (capture: string, heading: string, next?: string) => {
    const lines = capture.split('\n'), plain = lines.map(line => stripVTControlCharacters(line))
    const first = plain.findLastIndex(line => /^\s*❯ 1\. /.test(line))
    const top = plain.slice(0, first).findLastIndex(line => /^[─▔]{6,}\s*$/.test(line))
    expect(top).toBeGreaterThan(-1)
    lines[top + 1] = plain[top + 1].replace(/\S.*$/, heading)
    if (next !== undefined) lines[top + 2] = ` ${next}`
    return lines.join('\n')
  }
  const ORDINARY = own('permission-ordinary-2.1.357-100x30.txt')

  it.each(['100x30', '120x34', '60x20'].map(size => `teammate-permission-2.1.351-${size}.txt`)
    .concat(['100x30', '80x24'].map(size => `permission-teammate-2.1.357-${size}.txt`))
    // At 43 columns its heading stands over two rows, a command's in two columns; a long name is cut; a workflow's says no `agent`.
    .concat(['permission-subagent-2.1.358-43x24.txt', 'permission-subagent-long-2.1.358-43x24.txt', 'permission-subagent-long-2.1.358-100x40.txt',
      'permission-subagent-workflow-2.1.358-100x40.txt', 'permission-subagent-edit-2.1.358-43x40.txt', 'permission-subagent-edit-2.1.358-100x40.txt'])
    .concat(['in', 'ls', 'read'].map(name => `permission-long-folder-agent-${name}-2.1.358-43x70.txt`)))(
    'one that names who asks says no place: %s', (name) => {
      expect(placeOf(own(name))).toBeNull()
      expect(screenReading(structuredClone(screen.inspect(own(name))))).toBe(true)
    })

  // In doubt always, the lead's own too: its call can ask more than once.
  it.each([['a subagent\'s', 'Network request outside of sandbox · from the worker agent'], ['the lead\'s', 'Network request outside of sandbox']])(
    'the sandbox\'s network request says no place: %s', (_whose, heading) => {
      expect(placeOf(headed(own('teammate-network-host-lead-2.1.351-100x30.txt'), heading))).toBeNull()
    })

  it.each(['New tool request', 'Bash command · from the x agent', 'Bash command · something else', 'Bash command ·', 'Bash command from the x agent',
    'Bash command · from the general-pur…'])('under a heading not recorded from the lead, it says no place: %s', (heading) => {
    expect(placeOf(headed(ORDINARY, heading))).toBeNull()
  })

  it.each([['permission-edit-2.1.357-100x30.txt', 'Edit file'], ['permission-create-2.1.357-100x30.txt', 'Create file'],
    ['permission-notebook-2.1.357-100x30.txt', 'Edit notebook'], ['permission-read-2.1.357-100x30.txt', 'Read file'],
    ['permission-fetch-2.1.357-100x30.txt', 'Fetch'], ['permission-mcp-2.1.357-100x30.txt', 'Tool use'],
    ['permission-search-2.1.357-100x30.txt', 'Tool use'], ['permission-powershell-2.1.357-win-100x30.txt', 'PowerShell command'],
    ['permission-exit-plan-2.1.357-100x30.txt', 'Exit plan mode?'], ['permission-overwrite-2.1.358-100x40.txt', 'Overwrite file'],
    ['permission-run-workflow-2.1.358-100x40.txt', 'Run a dynamic workflow?'], ['permission-ready-plan-2.1.358-100x40.txt', 'Ready to code?'],
    ['permission-ordinary-2.1.209-100x40.txt', 'Bash command'], ['permission-notebook-2.1.209-100x40.txt', 'Edit notebook']])('an agent named in it says no place, whatever it asks: %s', (name, heading) => {
    expect(placeOf(headed(own(name), `${heading} · from the general-purpose agent`))).toBeNull()
  })

  // Wrapped as words are, a name would leave the lead's heading whole on its row.
  it.each(['· from the general-purpose agent', 'from the general-purpose agent'])('a name wrapped onto the next row says no place: %s', (next) => {
    expect(placeOf(headed(ORDINARY, 'Bash command', next))).toBeNull()
  })

  it.each([
    ['cut by its pane, a command of six rows', own('permission-rows-cut-2.1.357-100x12.txt')],
    ['cut by its pane, a long command', own('permission-long-cut-2.1.357-100x12.txt')],
    ['its frame alone off the pane', ORDINARY.slice(ORDINARY.lastIndexOf('Bash command'))],
    ['a plan taller than its pane, its question under a frame of its own', shared('permission-claude-plan.txt').slice(shared('permission-claude-plan.txt').lastIndexOf('\n────') + 1)],
    // Claude Code draws a command's rows behind a gutter: a rule among them is none of the dialog's.
    ['its command\'s rows drawing a rule of their own', ` │ ${'─'.repeat(90)}\n │ Bash command\n${own('permission-rows-cut-2.1.357-100x12.txt').replace(/^\n+/, '')}`],
    ['cut by its pane, an earlier dialog of the lead\'s above it', `${ORDINARY.trimEnd()}\n${own('permission-rows-cut-2.1.357-100x12.txt')}`],
    // Not recorded: the longest cut captured hides 54 lines, so the separator is a guess at how a longer one is written.
    ['the same with over a thousand lines hidden', `${ORDINARY.trimEnd()}\n${own('permission-rows-cut-2.1.357-100x12.txt').replace('↑ 9 more', '↑ 1,049 more')}`],
  ])('with its heading off the pane it says no place: %s', (_how, capture) => {
    expect(placeOf(capture)).toBeNull()
  })

  it('a plan ready to run whose question its pane wraps says no place', () => {
    expect(placeOf(own('permission-ready-plan-2.1.209-60x40.txt'))).toBeNull()
  })

  /** Every heading recorded from the lead, and the captures it is in. What a tool, a server or a file is called stands on the
   *  rows under it, so each is one fixed row. */
  const LEADS: Record<string, string[]> = {
    'Bash command': ['autoblock-2.1.347-100x30', 'autoblock-2.1.347-60x30', 'autoblock-2.1.351-100x30', 'autoblock-2.1.351-60x20', 'autoblock-2.1.351-60x30',
      'autoblock-2.1.351-80x24', 'autoblock-ticked-2.1.347-100x30', 'autoblock-ticked-2.1.351-100x30', 'permission-breaks-2.1.357-100x30',
      'permission-described-2.1.357-100x30', 'permission-described-2.1.357-80x24', 'permission-first-drawn-2.1.358-80x24', 'permission-long-2.1.357-100x30',
      'permission-long-2.1.357-80x24', 'permission-ordinary-2.1.357-100x30', 'permission-ordinary-2.1.357-80x24', 'permission-ordinary-2.1.209-100x40', 'permission-wrapped-again-2.1.357-43x37',
      'permission-wrapped-variable-2.1.357-43x45', 'permission-wrapped-variable-2.1.357-80x23', 'permission-reason-braces-2.1.357-100x30',
      'permission-reason-quoted-2.1.357-100x30', 'permission-reason-variable-2.1.357-100x30', 'permission-redrawn-2.1.358-80x24', 'permission-rows-2.1.357-100x30',
      'permission-rows-2.1.357-80x24', 'scrolled-permission-bottom-2.1.358-100x30', 'scrolled-permission-bottom-2.1.358-80x24', 'stop-permission-2.1.358-80x24',
      'permission-one-row-2.1.358-120x30', 'permission-width-2.1.358-100x40', 'permission-width-2.1.358-60x40', 'permission-width-2.1.358-43x40', 'permission-redraw-row-2.1.358-120to43x40', 'permission-redraw-rows-2.1.358-100to43x40',
      ...['alone-2.1.357-43x30', 'alone-2.1.357-80x30', 'cut-2.1.357-43x30', 'cut-2.1.357-60x30', 'cut-2.1.357-80x30', 'edge-2.1.357-60x30',
        'edge-2.1.357-80x30', 'edge-light-2.1.357-80x30', 'near-2.1.357-80x30'].map(name => `permission-access-${name}`),
      ...['in', 'ls'].map(name => `permission-long-folder-${name}-2.1.358-43x70`),
      ...['user', 'project', 'local', 'managed'].flatMap(name => ['43x30', '80x30', '120x30'].map(size => `permission-ask-rule-${name}-2.1.358-${size}`)),
      'permission-ask-rule-user-light-2.1.358-80x30', 'permission-command-unshown-2.1.357-90x34', 'permission-two-commands-2.1.358-42x39', 'permission-two-commands-2.1.358-80x40'],
    'PowerShell command': ['permission-powershell', 'permission-powershell-described', 'permission-powershell-rows']
      .flatMap(name => ['100x30', '60x20', '80x24'].map(size => `${name}-2.1.357-win-${size}`)),
    'Edit file': ['permission-ask-rule-edit-2.1.358-80x30', 'permission-edit-2.1.357-100x30', 'permission-edit-2.1.357-60x20', 'permission-edit-long-2.1.357-80x24', 'permission-edit-path-cut-2.1.357-80x24',
      'permission-edit-path100-2.1.357-80x24', 'permission-edit-path160-2.1.357-100x30', 'permission-edit-path160-2.1.357-80x24',
      'permission-width-edit-2.1.358-100x40', 'permission-width-edit-2.1.358-60x40', 'permission-width-edit-2.1.358-43x40', 'permission-redraw-edit-2.1.358-100to43x40'],
    'Create file': ['permission-create-2.1.357-100x30', 'permission-create-space-2.1.357-80x24', 'permission-create-space-edge-2.1.357-80x24'],
    'Overwrite file': ['permission-overwrite-2.1.358-100x40'],
    // 2.1.209 draws it over a box.
    'Edit notebook': ['permission-notebook-2.1.357-100x30', 'permission-notebook-2.1.209-100x40'],
    'Read file': ['permission-read-2.1.357-100x30', 'permission-read-2.1.357-80x24', 'permission-read-path160-2.1.357-100x30', 'permission-read-path160-2.1.357-80x24',
      'permission-read-path60-2.1.357-80x24', 'permission-long-folder-read-2.1.358-43x70',
      ...['read', 'read-far'].flatMap(name => ['43x30', '80x30', '120x30'].map(size => `permission-${name}-2.1.358-${size}`)), 'permission-ask-rule-read-2.1.358-80x30',
      'permission-read-space-2.1.358-80x30', 'permission-read-accent-2.1.358-80x30'],
    Fetch: ['permission-fetch-2.1.357-100x30', 'permission-fetch-2.1.357-60x20', 'permission-fetch-long-2.1.357-80x24',
      ...['43x30', '80x30', '120x30'].map(size => `permission-ask-rule-fetch-2.1.358-${size}`), 'permission-ask-rule-fetch-managed-2.1.358-80x30'],
    'Tool use': ['permission-mcp-2.1.357-100x30', 'permission-mcp-long-2.1.357-60x20', 'permission-search-2.1.357-100x30',
      ...['2.1.358-43x30', '2.1.358-80x30', '2.1.358-120x30', '2.1.339-80x30'].map(name => `permission-search-${name}`),
      ...['43x30', '80x30', '120x30'].map(size => `permission-ask-rule-mcp-2.1.358-${size}`), 'permission-ask-rule-mcp-project-2.1.358-80x30', 'permission-ask-rule-search-2.1.358-80x30'],
    'Exit plan mode?': ['permission-exit-plan-2.1.357-100x30'],
    'Ready to code?': ['permission-ready-plan-2.1.358-100x40'],
    'Run a dynamic workflow?': ['permission-run-workflow-2.1.358-100x40'],
  }
  const LEAD = Object.entries(LEADS).flatMap(([heading, names]) => names.map(name => [`${name}.txt`, heading]))

  it('knows every permission of the lead\'s recorded here with its heading on the pane', () => {
    const names = readdirSync(new URL('./__fixtures__/', import.meta.url))
      .filter(name => /^(?:permission|autoblock|scrolled-permission-bottom|stop-permission)-(?!teammate-|subagent-|long-folder-agent-|count-|(?:rows|long)-cut-|ready-plan-2\.1\.209-|esc-|sweep-|boxes-)/.test(name))
    expect(LEAD.map(([name]) => name).sort()).toEqual(names.sort())
  })

  it.each(LEAD)('one of the lead\'s own says nothing of a place: %s, %s', (name, heading) => {
    expect(headed(own(name), heading).split('\n').map(line => stripVTControlCharacters(line).trimEnd()))
      .toEqual(own(name).split('\n').map(line => stripVTControlCharacters(line).trimEnd()))
    expect(placeOf(own(name))).toBeUndefined()
  })

  // Claude Code 2.1.232's, and its plan ready to run, headed `Ready to code?` over the plan.
  it.each(['permission-claude.txt', 'permission-claude-edit.txt', 'permission-claude-plan.txt'])('nor does an older one: %s', (name) => {
    expect(placeOf(shared(name))).toBeUndefined()
  })

  // 2.1.358 asks nobody for a host its sandbox refused: it says so in a strip over the prompt, which waits on no one.
  it('the sandbox\'s strip over the prompt is no question', () => {
    expect(screen.inspect(own('sandbox-strip-2.1.358-100x40.txt'))).toMatchObject({ question: null, dialog: null, messageHold: null, pane: { idle: true } })
  })

  it.each(['Copy it · from the x agent', 'From the docs, copy the marker'])('the model\'s words under it name no agent: %s', (words) => {
    expect(placeOf(headed(ORDINARY, 'Bash command', words))).toBeUndefined()
  })
})

/**
 * How many requests wait (#6172): Claude Code 2.1.358 writes `1 of 2` at the right end of the heading, also of a dialog
 * already open, so it is no word of what is asked.
 */
describe('the count of the requests that wait', () => {
  const LEADS = own('permission-count-2.1.358-43x40.txt'), FIRST = own('permission-subagent-count-first-2.1.358-100x40.txt')
  const SECOND = own('permission-subagent-count-second-2.1.358-100x40.txt'), THREE = own('permission-subagent-count-three-2.1.358-60x40.txt')
  const asked = (capture: string) => {
    const { question } = screen.inspect(capture)
    if (question?.kind !== 'question') throw new Error('no question read')
    return question
  }
  /** [capture] with the count of its heading taken out, or [count] in its place. */
  const withCount = (capture: string, count?: string) =>
    capture.replace(/ {2,}((?:\u001b\[[0-9;]*m)*)[123] of [23]/, (drawn, sgr: string) => count === undefined ? sgr : drawn.slice(0, -6) + count)
  /** [capture] with [words] at the right end of the row [below] its dialog's frame, a cell short of it as the count is. */
  const atEdge = (capture: string, below: number, words: string, short = 1) => {
    const lines = capture.split('\n'), plain = lines.map(line => stripVTControlCharacters(line).trimEnd())
    const top = plain.findLastIndex(line => /^─{6,}$/.test(line))
    lines[top + below] = plain[top + below].padEnd(plain[top].length - short - words.length) + words
    return lines.join('\n')
  }

  it.each([
    ['the lead\'s', LEADS, 'Approve Bash command: touch main.txt', undefined, 2],
    ['a subagent\'s', FIRST, 'Approve Bash command · from the general-purpose agent: date >> ran.txt', null, 2],
    ['the second of two', SECOND, 'Approve Bash command · from the general-purpose agent: date >> ran.txt', null, 2],
    ['one of three', THREE, 'Approve Bash command · from the general-purpose agent: touch a.txt', null, 3],
    ['with no count', withCount(LEADS), 'Approve Bash command: touch main.txt', undefined, undefined],
  ])('is no word of the dialog, nor of whose it is: %s', (_whose, capture, question, place, waiting) => {
    const view = asked(capture)
    expect(view).toMatchObject({ question, whole: true })
    expect([view.place, view.waiting]).toEqual([place, waiting])
    expect(view.dialog).not.toMatch(/\d of \d/)
    expect(screenReading(structuredClone(screen.inspect(capture)))).toBe(true)
  })

  // Edited: an Edit was not recorded with a count.
  it('a dialog known by its heading is read with it as with none', () => {
    const edit = own('permission-edit-2.1.357-100x30.txt')
    const { question, rows, command, whole, mark, place } = asked(edit)
    expect(whole).toBe(true)
    expect(asked(atEdge(edit, 1, '1 of 2'))).toMatchObject({ question, rows, command, whole, mark })
    expect(asked(atEdge(edit, 1, '1 of 2')).place).toBe(place)
  })

  it('its first number tells the next of two alike, its total nothing', () => {
    const { mark } = asked(FIRST)
    expect([asked(withCount(FIRST)).mark, asked(withCount(FIRST, '1 of 3')).mark]).toEqual([mark, mark])
    expect(asked(SECOND).mark).not.toBe(mark)
    expect(asked(withCount(SECOND, '2 of 3')).mark).toBe(asked(SECOND).mark)
  })

  it('the rest of its row stays as drawn, a no-break space in a name too: the count comes and it is the same request', () => {
    const named = FIRST.replace('general-purpose agent  ', 'general\u00a0purpose agent  ')
    expect(named).not.toBe(FIRST)
    expect(asked(named).mark).toBe(asked(withCount(named)).mark)
  })

  it('a command that ends in the same words keeps them', () => {
    const echo = (count: string) => asked(LEADS.replaceAll('touch main.txt', `echo   ${count}`))
    expect(echo('1 of 2')).toMatchObject({ question: 'Approve Bash command: echo   1 of 2', command: 'echo   1 of 2', whole: true })
    expect(echo('1 of 3').mark).not.toBe(echo('1 of 2').mark)
  })

  // Each edited from the lead's with no count, so what stays is in its dialog.
  it.each([
    ['at the edge of the row under the heading', 2, '1 of 2', 1],
    ['two cells short of the frame', 1, '1 of 2', 2],
    ['one blank after the heading', 1, `${'x'.repeat(22)} 1 of 2`, 1],
    ['a first number past the total', 1, '3 of 2', 1],
    ['one alone', 1, '1 of 1', 1],
  ])('the same words as no recording draws the count stay: %s', (_where, below, words, short) => {
    expect(asked(atEdge(withCount(LEADS), below, words, short)).dialog).toContain(words)
  })

  it('an earlier dialog\'s, over one whose top its pane hides, stays as drawn', () => {
    const view = asked(`${FIRST.trimEnd()}\n${own('permission-rows-cut-2.1.357-100x12.txt')}`)
    expect(view.mark).not.toBe(asked(`${withCount(FIRST).trimEnd()}\n${own('permission-rows-cut-2.1.357-100x12.txt')}`).mark)
  })
})

/** How wide the lead's own permission is drawn (#6172): the same request reads otherwise at another width. */
describe('the width a permission is drawn at', () => {
  const widthOf = (name: string) => {
    const read = screen.inspect(own(name))
    expect(screenReading(structuredClone(read))).toBe(true)
    return read.question?.kind === 'question' ? read.question.drawn?.width : null
  }

  it.each([['permission-width', 100], ['permission-width', 60], ['permission-width', 43], ['permission-width-edit', 100], ['permission-width-edit', 60],
    ['permission-width-edit', 43]])(
    'is said of the lead\'s own: %s at %i', (name, width) => {
      expect(widthOf(`${name}-2.1.358-${width}x40.txt`)).toBe(width)
    })

  it.each(['permission-subagent-width-2.1.358-100x40.txt', 'permission-subagent-width-2.1.358-43x40.txt', 'permission-subagent-edit-2.1.358-43x40.txt', 'permission-teammate-2.1.357-100x30.txt', 'permission-rows-cut-2.1.357-100x12.txt', 'question-4opt-2.1.337-60x27.txt'])(
    'is not said of one not known for the lead\'s, nor of a question: %s', (name) => {
      expect(widthOf(name)).toBeUndefined()
    })
})

/**
 * Claude Code 2.1.351's iTerm2-or-tmux choice in the lead's pane (#5640), drawn while the lead's Agent call that opens a
 * teammate waits at `Initializing…`. Real captures (__fixtures__/README.md). Its rows are Claude Code's own words,
 * stacked and numbered by nothing, each over a description of its own, so the answer walks to a row with Down from the
 * first, then Enter: a row's `number` is its index from 0, as every row walked to is numbered, and the worker's
 * protocols carry it (a reading's rows and an answer's step). Answered only with its cursor on the first row, where the walk
 * starts. Before, the `❯` row read as a draft and nothing rang.
 */
describe('the teammate setup in the lead\'s pane', () => {
  const SETUP = ['100x30', '80x24', '60x20'].map(size => `teammate-setup-2.1.351-${size}.txt`)
  const ROWS: QuestionRow[] = [
    { number: '0', label: 'Install it2 now', checked: false, walk: 'down', onComputer: true },
    { number: '1', label: 'Use tmux instead', checked: false, walk: 'down', onComputer: true },
    { number: '2', label: 'Cancel', checked: false, walk: 'down' },
  ]

  it('reads every teammate setup capture here', () => {
    const names = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('teammate-setup-'))
    expect([...SETUP].sort()).toEqual(names.sort())
  })

  it.each(SETUP)('reads %s as an open question, its rows walked to, that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ dialog: read.dialog, messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question,
      partial: view?.partial, permission: view?.permission, rows: view?.rows, typeRow: view?.typeRow })
      .toEqual({ dialog: null, messageHold: 'question_open', teamHold: 'team_waiting_user', question: 'Set up iTerm2 split panes',
        partial: undefined, permission: undefined, typeRow: null, rows: ROWS })
  })

  it.each(SETUP)('reads %s as a reading the worker\'s protocol carries to the core', (name) => {
    expect(screenReading(structuredClone(screen.inspect(own(name))))).toBe(true)
  })

  // Cancel as the core hands it to the worker: the step passes the protocol, and the worker walks Down from the first
  // row, where the screen opens its cursor, then presses Enter.
  it.each([[2, ['Down', 'Down']]] as const)(
    'answers row %i through the protocol by walking Down to it from the first, then Enter', async (index, downs) => {
      const view = screen.inspect(own('teammate-setup-2.1.351-100x30.txt')).question
      const step = { kind: 'select' as const, row: view?.kind === 'question' ? view.rows[index] : ROWS[index] }
      const keys: string[] = []
      const host = { key: async (key: string) => { keys.push(key); return true }, text: async () => true }
      expect(questionControlStep(structuredClone(step))).toBe(true)
      await createQuestionControl(async () => {}).apply(step, host)
      expect(keys).toEqual([...downs, 'Enter'])
      // The core's own path, taken with no worker control for the session, sends the same keys.
      expect(rowKeys('claude', step.row)).toEqual([...downs, 'Enter'])
    })

  // `Install it2 now` installs software, and `Use tmux instead` sets the teammate mode, not a one-session allow: both
  // are answered on the computer, and no path sends a key for them (#5640).
  it.each([0, 1])('sends no key for row %i, answered on the computer', (index) => {
    const view = screen.inspect(own('teammate-setup-2.1.351-100x30.txt')).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[index] : ROWS[0])
  })

  // The walk counts from the first row: with the cursor moved, an answer would land on another row, `Install it2 now`
  // among them, so the screen reads as it did before, held and asked of no one.
  it.each(['Use tmux instead', 'Cancel'])('reads a question open, not to be answered from there, with the cursor on %s', (label) => {
    const moved = own('teammate-setup-2.1.351-100x30.txt').split('\n')
      .map(line => line.includes('Install') ? line.replace('❯', ' ') : line.replace(`    ${label}`, `  ❯ ${label}`)).join('\n')
    expect(stripVTControlCharacters(moved)).toContain(`  ❯ ${label}`)
    stands(moved)
  })
})

/**
 * A teammate held until its lead allows a host outside the sandbox (#5640): not a wait in the teammate's pane. Real
 * captures of both panes at one moment (__fixtures__/README.md). The teammate's box sits over its ready composer while
 * its turn goes on; the approval is the lead's, whose pane reads as an approval with the screen's own title and rows,
 * declined by `No, and tell Claude what to do differently` (#5623), and rings.
 */
describe('a teammate\'s network host', () => {
  it('reads every network host capture here', () => {
    expect(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('teammate-network-host-')).sort())
      .toEqual(['teammate-network-host-2.1.351-100x30.txt', 'teammate-network-host-lead-2.1.351-100x30.txt'])
  })

  it('reads the teammate\'s pane as a ready prompt, waiting on no one', () => {
    const read = screen.inspect(own('teammate-network-host-2.1.351-100x30.txt'))
    expect({ dialog: read.dialog, messageHold: read.messageHold, question: read.question, idle: read.pane.idle })
      .toEqual({ dialog: null, messageHold: null, question: null, idle: true })
  })

  it('reads the lead\'s pane as an approval that holds every message', () => {
    const read = screen.inspect(own('teammate-network-host-lead-2.1.351-100x30.txt'))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ dialog: read.dialog, messageHold: read.messageHold, teamHold: read.teamHold, question: view?.question,
      rows: view?.rows.map(row => row.label) })
      .toEqual({ dialog: null, messageHold: 'permission_open', teamHold: 'team_waiting_user', question: 'Do you want to allow this connection?',
        rows: ['Yes', 'Yes, and don\'t ask again for example.invalid', 'No, and tell Claude what to do differently'] })
  })

  // One request, one ring (#5623): the daemon's watch reads each pane on its own, both turns open, and only the lead's
  // pane asks, once, as an approval. Read as a question too, the teammate's pane would ring the person a second time.
  it('rings once for both panes, from the lead\'s, as an approval', async () => {
    vi.useFakeTimers()
    try {
      const panes: Record<string, string> = { teammate: own('teammate-network-host-2.1.351-100x30.txt'),
        lead: own('teammate-network-host-lead-2.1.351-100x30.txt') }
      const session = (id: string) =>
        ({ agentId: id, sessionId: id, engine: 'claude', active: true }) as RegisteredSession
      const onQuestion = vi.fn()
      const onDialog = vi.fn()
      const watcher = new QuestionWatcher({ getSession: session, capture: async target => panes[target] ?? null,
        hasDevice: () => true, onQuestion, onDialog, readPane: (_session, pane) => {
          const reading = screen.inspect(pane)
          return { question: reading.question, dialog: reading.dialog }
        } })
      for (const id of Object.keys(panes)) watcher.start(id)
      await vi.advanceTimersByTimeAsync(10_000)
      watcher.stopAll()
      expect({ dialogs: onDialog.mock.calls.length, rings: onQuestion.mock.calls.map(([id, , [asked], detail]) =>
        [id, asked.q, detail?.permission]) })
        .toEqual({ dialogs: 0, rings: [['lead', 'Do you want to allow this connection?', true]] })
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * Claude Code 2.1.351's session goal proposal (#5640), built from the binary's own strings (`Claude proposes a goal` at
 * byte 88141181, its body and its one row beside it; __fixtures__/README.md): the model's SetGoal tool asking the person
 * to set a goal for the session. A question, titled by the screen's own title. Before, the title was the line over the
 * row, a line of the body, and the body carries the model's condition and, in the replace form, the person's earlier
 * goal: neither reaches the title, a row or the reading, which carries no body. It rings as soon as it is drawn, while
 * the turn goes on and after it has ended, as it holds the prompt box either way.
 */
describe('the session goal proposal', () => {
  const GOAL = own('session-goal-proposal-2.1.351-from-source.txt')
  const ROW: QuestionRow = { number: '1', label: 'Set this goal', checked: false }
  const read = (capture: string) => {
    const reading = screen.inspect(capture)
    const view = reading.question?.kind === 'question' ? reading.question : null
    return { dialog: reading.dialog, messageHold: reading.messageHold, teamHold: reading.teamHold, question: view?.question,
      partial: view?.partial, permission: view?.permission, body: view?.dialog, typeRow: view?.typeRow, rows: view?.rows }
  }
  const asked = (question: string, row = ROW) => ({ dialog: null, messageHold: 'question_open', teamHold: 'team_waiting_user',
    question, partial: undefined, permission: undefined, body: undefined, typeRow: null, rows: [row] })
  /** [capture] with each line that is [from] replaced by [to], however many lines. */
  const swap = (capture: string, from: string, to: string[]) =>
    capture.split('\n').flatMap(line => stripVTControlCharacters(line) === from ? to : [line]).join('\n')

  it('reads the from-source proposal as an open question, titled by the screen, that holds every message', () => {
    expect(read(GOAL)).toEqual(asked('Claude proposes a goal'))
    expect(JSON.stringify(screen.inspect(GOAL))).not.toContain('<condition>')
  })

  // The turn's state is assumed: Claude Code's spinner over the dialog, and the line the binary keeps for after the turn
  // (UTF-16 at 88141384) in place of `Claude continues with the current work while you decide.`.
  it('reads it the same while the turn goes on and once it has ended', () => {
    const running = ['⏺ Running the tests.', '', '✻ Pondering… (12s · esc to interrupt)', '', ...GOAL.split('\n')].slice(0, 30).join('\n')
    expect(read(running)).toEqual(asked('Claude proposes a goal'))
    const ended = swap(GOAL, '  Claude continues with the current work while you decide.',
      ['  Claude has finished its current work — approving starts it working again, toward this goal'])
    expect(read(ended)).toEqual(asked('Claude proposes a goal'))
  })

  it('finds its title and row over a long condition the pane wrapped, a numbered line among it', () => {
    const condition = ['  Every test in the cli package passes on macOS, Linux and Windows, the typecheck is clean, and the',
      '  coverage of each changed file does not drop below its baseline, checked in this order:',
      '  1. the unit tests, 2. the end-to-end tests, 3. the coverage report']
    const long = swap(GOAL, '  <condition>', condition)
    expect(read(long)).toEqual(asked('Claude proposes a goal'))
    expect(JSON.stringify(screen.inspect(long))).not.toMatch(/Every test|coverage|end-to-end/)
  })

  // The replace form has no fixture: its title (88141350), its row (88141229) and `Current goal:` (88141266), the earlier
  // goal after it, drawn here in place of the new form's, the earlier goal last over the row, where the title was taken.
  it('reads the replace form by its own title and row, the earlier goal never in the reading', () => {
    const replace = swap(swap(swap(GOAL, '  Claude proposes a goal', ['  \u001b[1mClaude proposes replacing the goal\u001b[0m']),
      '  Claude continues with the current work while you decide.', ['  Current goal: ship the release by Friday']),
    '  ❯ 1. Set this goal', ['  \u001b[38;5;153m❯\u001b[39m \u001b[38;5;248m1.\u001b[39m \u001b[38;5;153mReplace the goal\u001b[39m'])
    expect(read(replace)).toEqual(asked('Claude proposes replacing the goal', { ...ROW, label: 'Replace the goal' }))
    expect(JSON.stringify(screen.inspect(replace))).not.toMatch(/Current goal|ship the release/)
  })

  // Cut over its body, as a pane too short for the dialog cuts its top: still titled by its own title, which its row
  // names, never by a line of its body. Held but not titled, it rang nothing: a cut view is announced only by a hook's
  // question, which SetGoal sends none of.
  it.each([2, 3])('reads it with its first %i lines cut as the same open question', (cut) => {
    const short = GOAL.split('\n').slice(cut).join('\n')
    expect(read(short)).toEqual(asked('Claude proposes a goal'))
    expect(JSON.stringify(screen.inspect(short))).not.toContain('<condition>')
  })

  // The condition is the model's own words, any length: 12 lines of it in a 20-row pane cut the title, in either form.
  it.each([
    ['Claude proposes a goal', '  ❯ 1. Set this goal', ROW],
    ['Claude proposes replacing the goal', '  ❯ 1. Replace the goal', { ...ROW, label: 'Replace the goal' }],
  ] as const)('reads a proposal whose tall condition cuts its title as %s, by its row', (title, row, answer) => {
    const condition = Array.from({ length: 12 }, (_, index) => `  step ${index + 1} of the condition the model wrote`)
    const lines = swap(swap(GOAL, '  <condition>', condition), '  ❯ 1. Set this goal', [row]).split('\n')
    const last = lines.findLastIndex(line => line.trim())
    const tall = lines.slice(last - 19, last + 1).join('\n')
    expect(stripVTControlCharacters(tall)).not.toContain('Claude proposes')
    expect(read(tall)).toEqual(asked(title, answer))
    expect(JSON.stringify(screen.inspect(tall))).not.toContain('of the condition')
  })

  // Its row's number is assumed: drawn unnumbered, the shared parser reads no row and nothing asks. A capture that shows
  // it so turns this red.
  it('reads no question with its row drawn unnumbered', () => {
    expect(screen.inspect(swap(GOAL, '  ❯ 1. Set this goal', ['  ❯ Set this goal']))).toMatchObject({ question: null })
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(GOAL)))).toBe(true)
  })

  // Its one row is numbered: the step passes the protocol, and its number selects and submits it. It sets this session's
  // goal alone, a one-session choice, so the dial answers it (#5640).
  it('answers its row through the protocol with the row\'s number', async () => {
    const view = screen.inspect(GOAL).question
    const step = { kind: 'select' as const, row: view?.kind === 'question' ? view.rows[0] : ROW }
    const keys: string[] = []
    const host = { key: async (key: string) => { keys.push(key); return true }, text: async () => true }
    expect(questionControlStep(structuredClone(step))).toBe(true)
    await createQuestionControl(async () => {}).apply(step, host)
    expect(keys).toEqual(['1'])
    expect(rowKeys('claude', step.row)).toEqual(['1'])
  })
})

/** [capture] with its cursor moved from its first row to the row labelled [label], as the person's arrows move it. */
const cursorOn = (capture: string, first: string, label: string) => capture.split('\n')
  .map(line => stripVTControlCharacters(line).includes(first) ? line.replace('❯', ' ') : line.replace(`    ${label}`, `  ❯ ${label}`)).join('\n')

/** [capture], its cursor moved by hand off its first row (#6250): the same question open still, told as one not whole in
 *  view, so no answer walks from there, and it holds every message. */
const stands = (capture: string) => {
  expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: 'question_open', question: { kind: 'question', partial: true } })
}

/** The keys the worker's control and the core's own path send for [row], each checked against the protocol first. */
const keysFor = async (row: QuestionRow) => {
  const step = { kind: 'select' as const, row }
  const keys: string[] = []
  const host = { key: async (key: string) => { keys.push(key); return true }, text: async () => true }
  expect(questionControlStep(structuredClone(step))).toBe(true)
  await createQuestionControl(async () => {}).apply(step, host)
  expect(rowKeys('claude', row)).toEqual(keys)
  return keys
}

/** A row answered only on the computer (#5640): the worker's protocol takes no step naming it, so no key for it
 *  reaches the worker. The core's drive refuses it before that (the dial's answers below, questionController.spec.ts). */
const refusedByProtocol = (row: QuestionRow) => {
  expect(row.onComputer).toBe(true)
  expect(questionControlStep(structuredClone({ kind: 'select' as const, row }))).toBe(false)
}

/** What a reading asks, with the fields a question carries. */
const asking = (capture: string) => {
  const reading = screen.inspect(capture)
  const view = reading.question?.kind === 'question' ? reading.question : null
  return { dialog: reading.dialog, messageHold: reading.messageHold, teamHold: reading.teamHold, question: view?.question,
    partial: view?.partial, permission: view?.permission, body: view?.dialog, typeRow: view?.typeRow, rows: view?.rows }
}
/** The walked rows answered only on the computer (#5640): each installs software or changes a lasting setting. Every
 *  other walked row is a one-session allow or a decline, answered from the dial. */
const ON_COMPUTER = new Set(['Install it2 now', 'Use tmux instead', 'Looks good — save it', 'Remove them all',
  'Pick which to remove', 'Yes, set auto mode as my default permission mode', 'Yes, run hooks for cloud sessions',
  'Turn on', 'Turn off computer use in all projects', 'Choose', 'Turn on Remote Control and send'])
const walked = (...labels: string[]): QuestionRow[] => labels.map((label, index) =>
  ({ number: String(index), label, checked: false, walk: 'down', ...ON_COMPUTER.has(label) ? { onComputer: true } : {} }))
const walkedQuestion = (question: string, rows: QuestionRow[]) => ({ dialog: null, messageHold: 'question_open',
  teamHold: 'team_waiting_user', question, partial: undefined, permission: undefined, body: undefined, typeRow: null, rows })

/**
 * Claude Code 2.1.351's auto mode setup review (#5640), real captures (__fixtures__/README.md): after `/auto-mode-setup`
 * the scan's proposal replaces the prompt box in two steps, `Review proposed auto-mode setup` and, when the proposal
 * removes allow rules, `Review rules that skip checks`. Each a question of Claude Code's own unnumbered rows, walked to
 * with Down from the first, answered only with the cursor there. Before, the `❯` row read as a draft, every message was held
 * as a hidden prompt, or at 80 × 24 and 60 × 20 as a cut question with no rows, and nothing rang. The question is each
 * step's own title, fixed, as a long proposal pushes it out of the pane; the body, the model's proposal or the person's
 * allow rules, is never in the reading.
 */
describe('auto mode\'s setup review', () => {
  const PROPOSAL = 'Review proposed auto-mode setup'
  const FLAGGED = 'Review rules that skip checks'
  const PROPOSAL_ROWS = walked('Looks good — save it', 'Discard and exit')
  const FLAGGED_ROWS = walked('Remove them all', 'Pick which to remove', 'Leave them')
  type Review = [string, string, QuestionRow[]]
  const REVIEWS: Review[] = [
    ...['100x30', '80x24', '60x20'].map((size): Review => [`auto-mode-setup-review-2.1.351-${size}.txt`, PROPOSAL, PROPOSAL_ROWS]),
    ...['100x30', '80x24', '60x20'].map((size): Review => [`auto-mode-setup-review-flagged-2.1.351-${size}.txt`, FLAGGED,
      FLAGGED_ROWS]),
  ]

  it('reads every setup review capture here', () => {
    expect(REVIEWS.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('auto-mode-setup-review-')).sort())
  })

  it.each(REVIEWS)('reads %s as the open question %s, its rows walked to, that holds every message', (name, title, rows) => {
    expect(asking(own(name))).toEqual(walkedQuestion(title, rows))
  })

  it.each(REVIEWS)('reads %s with its title out of the pane as the same question', (name, title, rows) => {
    const lines = own(name).split('\n')
    const below = lines.slice(lines.findLastIndex(line => stripVTControlCharacters(line).trim() === title) + 1).join('\n')
    expect(stripVTControlCharacters(below)).not.toContain(title)
    expect(asking(below)).toEqual(walkedQuestion(title, rows))
  })

  it.each(REVIEWS)('reads none of %s\'s proposal or allow rules into the reading', (name) => {
    expect(JSON.stringify(screen.inspect(own(name)))).not.toMatch(/rig-fake-org|npm test|rm -rf|Environment/)
  })

  it.each(REVIEWS)('reads %s as a reading the worker\'s protocol carries to the core', (name) => {
    expect(screenReading(structuredClone(screen.inspect(own(name))))).toBe(true)
  })

  it.each([
    ['auto-mode-setup-review-2.1.351-100x30.txt', 1, ['Down']], ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 2, ['Down', 'Down']],
  ] as const)('answers %s\'s row %i through the protocol by walking Down to it from the first, then Enter', async (name, index, downs) => {
    const view = screen.inspect(own(name)).question
    expect(view?.kind).toBe('question')
    expect(await keysFor(view?.kind === 'question' ? view.rows[index] : PROPOSAL_ROWS[0])).toEqual([...downs, 'Enter'])
  })

  // `Looks good — save it` and `Remove them all` write the person's settings, and `Pick which to remove` opens a pick of
  // them: answered on the computer, and no path sends a key for them (#5640).
  it.each([
    ['auto-mode-setup-review-2.1.351-100x30.txt', 0], ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 0],
    ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 1],
  ] as const)('sends no key for %s\'s row %i, answered on the computer', (name, index) => {
    const view = screen.inspect(own(name)).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[index] : PROPOSAL_ROWS[0])
  })

  // The walk counts from the first row: with the cursor moved, an answer would land on another row, so the screen reads
  // as it did before, asked of no one.
  it.each([
    ['auto-mode-setup-review-2.1.351-100x30.txt', 'Looks good', 'Discard and exit'],
    ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 'Remove them all', 'Pick which to remove'],
    ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 'Remove them all', 'Leave them'],
  ])('reads %s as open, not to be answered from there, with the cursor moved from %s to %s', (name, first, label) => {
    const moved = cursorOn(own(name), first, label)
    expect(stripVTControlCharacters(moved)).toContain(`  ❯ ${label}`)
    stands(moved)
  })
})

/**
 * Claude Code 2.1.351's offer to make auto mode the default permission mode (#5640), real captures
 * (__fixtures__/README.md): drawn at the launch when the settings name another default mode, before the prompt box is
 * ever drawn. A question of Claude Code's own unnumbered rows, walked to with Down from the first. Before, it held every
 * message as a hidden prompt and nothing rang; and a message pasted into it is dropped, while a bare Enter answers Yes and
 * writes the person's settings: read as a question, it holds every message until it is answered. Its No row names the
 * current mode (`No, keep manual mode`, `No, keep plan mode`): read by its start, offered as `No, keep current mode`, the
 * mode never in the reading.
 */
describe('the offer to make auto mode the default', () => {
  const TITLE = 'Make auto mode your default permission mode?'
  const YES = 'Yes, set auto mode as my default permission mode'
  const ROWS = walked(YES, 'No, keep current mode')
  // At a phone's width (#6250): the title and the first row over two lines, and under 40 columns, or once a paste is
  // dropped, the footer too.
  const NARROW = ['42x39', '36x30', '30x40'].map(size => `auto-mode-default-offer-2.1.358-${size}.txt`)
    .concat('auto-mode-default-offer-paste-2.1.358-42x20.txt')
  const OFFERS = [...['100x30', '80x24', '60x20'].map(size => `auto-mode-default-offer-2.1.351-${size}.txt`),
    'auto-mode-default-offer-paste-2.1.351-100x30.txt', ...NARROW]

  it('reads every default offer capture here', () => {
    expect([...OFFERS].sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('auto-mode-default-offer-')).sort())
  })

  // The paste capture's footer is `Not answered yet · ↑/↓ to choose · esc to decline`, the others' `enter to confirm · esc
  // to decline`.
  it.each(OFFERS)('reads %s as an open question, its rows walked to, that holds every message', (name) => {
    expect(asking(own(name))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it.each(['manual mode', 'accept edits', 'bypass permissions', 'plan mode'])(
    'reads its No row naming %s as the same row, the mode never in the reading', (mode) => {
      const capture = own('auto-mode-default-offer-2.1.351-100x30.txt').replace('No, keep manual mode', `No, keep ${mode}`)
      expect(stripVTControlCharacters(capture)).toContain(`No, keep ${mode}`)
      expect(asking(capture)).toEqual(walkedQuestion(TITLE, ROWS))
      expect(JSON.stringify(screen.inspect(capture))).not.toContain(mode)
    })

  it.each(OFFERS)('reads %s as a reading the worker\'s protocol carries to the core', (name) => {
    expect(screenReading(structuredClone(screen.inspect(own(name))))).toBe(true)
  })

  // No is Down, then Enter, never a bare Enter, which answers Yes on the first row, where the screen opens its cursor.
  it('answers its No row through the protocol with Down, then Enter', async () => {
    const view = screen.inspect(own('auto-mode-default-offer-2.1.351-100x30.txt')).question
    expect(view?.kind).toBe('question')
    expect(await keysFor(view?.kind === 'question' ? view.rows[1] : ROWS[1])).toEqual(['Down', 'Enter'])
  })

  // Yes writes the person's default permission mode: answered on the computer, and no path sends a key for it (#5640).
  it('sends no key for its Yes row, answered on the computer', () => {
    const view = screen.inspect(own('auto-mode-default-offer-2.1.351-100x30.txt')).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[0] : ROWS[0])
  })

  it('reads a question open, not to be answered from there, with the cursor on its No row', () => {
    const moved = cursorOn(own('auto-mode-default-offer-2.1.351-100x30.txt'), YES, 'No, keep manual mode')
    expect(stripVTControlCharacters(moved)).toContain('  ❯ No, keep manual mode')
    stands(moved)
  })

  // A row over two lines is that row only whole, and only with nothing else in its block.
  it.each([
    ['its first row\'s second line gone', (line: string) => !/^\s*permission mode\s*$/.test(line), (text: string) => text],
    ['another line between its rows', () => true, (text: string) => text.replace(/^(\s*permission mode)\s*$/m, '$1\n    Another row')],
    ['another row under its last', () => true, (text: string) => text.replace(/^(\s*No, keep manual mode)\s*$/m, '$1\n    Another choice')],
    // As a draft of the same words stands under its box's top rule, its bottom one not drawn yet.
    ['its rows right under the rule', () => true, (text: string) => text.replace(/(─\s*\n)[^]*?(?=\s{2}❯ Yes)/, '$1')],
  ])('reads no question with %s', (_name, keep, change) => {
    const capture = stripVTControlCharacters(own(NARROW[0])), changed = change(capture.split('\n').filter(keep).join('\n'))
    expect(asking(capture)).toEqual(walkedQuestion(TITLE, ROWS))
    expect(changed).not.toBe(capture)
    expect(screen.inspect(changed).question).toBeNull()
  })

  // Drawn at the launch, before any turn: the watch an attach opens reads it and rings it once, its title and rows offered.
  it('rings once from the watch an attach opens', async () => {
    expect(await ringsOnAttach(own('auto-mode-default-offer-2.1.351-100x30.txt')))
      .toEqual([[expect.objectContaining({ q: TITLE, options: [`${YES} (answer on the computer)`, 'No, keep current mode'],
        multi: false })]])
  })
})

/** What the watch an attach opens rings for [capture], drawn at the launch before any turn: each announcement's questions. */
const ringsOnAttach = async (capture: string) => {
  vi.useFakeTimers()
  try {
    const session = { agentId: 'agent', sessionId: 's1', engine: 'claude', active: true } as RegisteredSession
    const onQuestion = vi.fn()
    const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => capture,
      hasDevice: () => true, onQuestion, readPane: (_session, pane) => {
        const reading = screen.inspect(pane)
        return { question: reading.question, dialog: reading.dialog }
      } })
    watcher.linger('s1', 'attach')
    await vi.advanceTimersByTimeAsync(10_000)
    watcher.stopAll()
    return onQuestion.mock.calls.map(call => call[2])
  } finally {
    vi.useRealTimers()
  }
}

/** [capture] with every line down to its title, [title], gone, as a body taller than the pane pushes it out. */
const titleOut = (capture: string, title: string) => {
  const lines = capture.split('\n')
  const below = lines.slice(lines.findLastIndex(line => stripVTControlCharacters(line).trim() === title) + 1).join('\n')
  expect(stripVTControlCharacters(below)).not.toContain(title)
  return below
}

/**
 * Claude Code 2.1.351's approval for a computer-use action (#5640), from source (computer-use-approval-2.1.351-from-source
 * .txt, __fixtures__/README.md): the `request_access` tool call's permission, drawn in the pane during the turn. Its
 * rows are Claude Code's own words, unnumbered, walked to with Down from the first and answered only with the cursor there;
 * its body names the person's apps and the grants asked for, never read. The question is the dialog's own title, fixed,
 * so a request for more apps than the pane holds still rings. Before, the `❯` row read as a draft, every message was held
 * as a hidden prompt and nothing rang. Its neighbour `Take over the screen?` may wait behind the same line; no fixture
 * shows it, and nothing reads it.
 */
describe('computer use\'s approval', () => {
  const NAME = 'computer-use-approval-2.1.351-from-source.txt'
  const TITLE = 'Claude wants these permissions'
  const ROWS = walked('Allow for this session', 'Deny, and tell Claude what to do differently')

  it('reads the from-source approval as an open question, its rows walked to, that holds every message', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads it with its title out of the pane as the same question', () => {
    expect(asking(titleOut(own(NAME), TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads none of its apps or grants into the reading', () => {
    const capture = own(NAME).replace('<app>', 'Safari').replace('<app>', 'Xcode')
    expect(stripVTControlCharacters(capture)).toContain('Xcode')
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/Safari|Xcode|clipboard|Also requested|24 hours/)
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  // Allow is Enter on the first row, where the dialog opens its cursor; Deny is Down, then Enter, never a bare Enter.
  it.each([[0, ['Enter']], [1, ['Down', 'Enter']]] as const)('answers row %i through the protocol with %j', async (index, keys) => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    expect(await keysFor(view?.kind === 'question' ? view.rows[index] : ROWS[0])).toEqual(keys)
  })

  it('reads a question open, not to be answered from there, with the cursor on Deny', () => {
    const moved = cursorOn(own(NAME), 'Allow for this session', 'Deny, and tell Claude what to do differently')
    expect(stripVTControlCharacters(moved)).toContain('  ❯ Deny, and tell Claude what to do differently')
    stands(moved)
  })
})

/**
 * Claude Code 2.1.351's question before a cloud session starts (#5640), from source (cloud-launch-question-2.1.351-from
 * -source.txt, __fixtures__/README.md): `claude --cloud` asks it in the local pane, and the cloud session waits for its
 * answer. The fixture is the hooks question, whose body lists the person's hook commands, never read. Its rows are
 * Claude Code's own words, unnumbered, walked to with Down from the first and answered only with the cursor there; the
 * question is its own title, fixed. The other launch questions (the MCP servers, plugins, settings, a folder) share its
 * shape with rows of their own: no fixture shows them, and nothing reads them.
 */
describe('the cloud session\'s launch question', () => {
  const NAME = 'cloud-launch-question-2.1.351-from-source.txt'
  const TITLE = 'Run this machine\'s hooks for cloud sessions?'
  const ROWS = walked('Yes, run hooks for cloud sessions', 'No, don\'t run hooks for cloud sessions', 'Not now')

  it('reads the from-source question as an open question, its rows walked to, that holds every message', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads it with its title out of the pane as the same question', () => {
    expect(asking(titleOut(own(NAME), TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads none of its body or the person\'s hooks into the reading', () => {
    const capture = own(NAME).replace('<hook>', './scripts/notify-team.sh')
    expect(stripVTControlCharacters(capture)).toContain('notify-team')
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/notify-team|Hooks from|Hooks in your|until you say yes/)
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  it.each([[1, ['Down', 'Enter']], [2, ['Down', 'Down', 'Enter']]] as const)(
    'answers row %i through the protocol with %j', async (index, keys) => {
      const view = screen.inspect(own(NAME)).question
      expect(view?.kind).toBe('question')
      expect(await keysFor(view?.kind === 'question' ? view.rows[index] : ROWS[0])).toEqual(keys)
    })

  // Yes runs the person's hooks for every cloud session started here, a lasting setting: answered on the computer, and
  // no path sends a key for it (#5640).
  it('sends no key for its Yes row, answered on the computer', () => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[0] : ROWS[0])
  })

  it.each(['No, don\'t run hooks for cloud sessions', 'Not now'])('reads a question open, not to be answered from there, with the cursor on %s', (label) => {
    const moved = cursorOn(own(NAME), 'Yes, run hooks for cloud sessions', label)
    expect(stripVTControlCharacters(moved)).toContain(`  ❯ ${label}`)
    stands(moved)
  })

  // Asked at the launch, before the cloud session's first turn: the watch an attach opens rings it once.
  it('rings once from the watch an attach opens', async () => {
    expect(await ringsOnAttach(own(NAME)))
      .toEqual([[expect.objectContaining({ q: TITLE, multi: false,
        options: ['Yes, run hooks for cloud sessions (answer on the computer)', 'No, don\'t run hooks for cloud sessions', 'Not now'] })]])
  })
})

/**
 * Claude Code 2.1.351's choice to turn computer use on (#5648), from source (computer-use-toggle-2.1.351-from-source.txt,
 * __fixtures__/README.md): drawn in this session's pane when computer use is enabled from `/mcp` or a mod asks for it.
 * Its rows are Claude Code's own words, unnumbered, walked to with Down from the first and read only with the cursor
 * there; its body, what computer use may do, is never read. `Turn on` writes the person's settings and `Turn off
 * computer use in all projects` reaches every project on the machine: both answered on the computer, only `Not now`
 * from the dial. Before, the `❯` row read as a draft, every message was held as a hidden prompt and nothing rang.
 */
describe('computer use\'s on/off choice', () => {
  const NAME = 'computer-use-toggle-2.1.351-from-source.txt'
  const TITLE = 'Turn on computer use?'
  const ROWS = walked('Turn on', 'Turn off computer use in all projects', 'Not now')

  it('reads the from-source choice as an open question, its rows walked to, that holds every message', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads it with its title out of the pane as the same question', () => {
    expect(asking(titleOut(own(NAME), TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads none of its body into the reading', () => {
    const capture = own(NAME)
    expect(stripVTControlCharacters(capture)).toContain('takes screenshots')
    expect(stripVTControlCharacters(capture)).toContain('changing or deleting files')
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/takes screenshots|changing or deleting files|apps you allow/)
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  // Not now is Down, Down, then Enter, never a bare Enter, which would turn computer use on.
  it.each([[2, ['Down', 'Down', 'Enter']]] as const)('answers row %i through the protocol with %j', async (index, keys) => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    expect(await keysFor(view?.kind === 'question' ? view.rows[index] : ROWS[2])).toEqual(keys)
  })

  // Turn on writes the person's settings and Turn off reaches every project: answered on the computer, and no path
  // sends a key for either (#5648).
  it.each([0, 1])('sends no key for row %i, answered on the computer', (index) => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[index] : ROWS[0])
  })

  it.each(['Turn off computer use in all projects', 'Not now'])('reads a question open, not to be answered from there, with the cursor on %s', (label) => {
    const moved = cursorOn(own(NAME), 'Turn on', label)
    expect(stripVTControlCharacters(moved)).toContain(`  ❯ ${label}`)
    stands(moved)
  })
})

/**
 * Claude Code 2.1.351's offer to turn Remote Control on (#5648), from source (remote-control-send-choice-2.1.351-from-
 * source.txt, __fixtures__/README.md): drawn in this session's pane when `/send-to-project` finds Remote Control off.
 * Its rows are Claude Code's own words, unnumbered, walked to with Down from the first and read only with the cursor
 * there; its body is never read, nor needed, as that line may belong to the confirm step after it. `Turn on Remote
 * Control and send` changes a lasting setting and sends the session out: answered on the computer, only `Not now` from
 * the dial. Before, the `❯` row read as a draft, every message was held as a hidden prompt and nothing rang.
 */
describe('Remote Control\'s send', () => {
  const NAME = 'remote-control-send-choice-2.1.351-from-source.txt'
  // Its apostrophe is U+2019, as the binary stores it (102786204).
  const TITLE = 'Remote Control is off, so this session can\u2019t be sent'
  const ROWS = walked('Turn on Remote Control and send', 'Not now')

  it('reads the from-source offer as an open question, its rows walked to, that holds every message', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads it with its title out of the pane as the same question', () => {
    expect(asking(titleOut(own(NAME), TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads it without its body line as the same question', () => {
    const lines = own(NAME).split('\n')
    const body = lines.findIndex(line => stripVTControlCharacters(line).includes('/send-to-project'))
    expect(body).toBeGreaterThan(0)
    expect(stripVTControlCharacters(lines[body + 1]).trim()).toBe('')
    const capture = lines.filter((_line, index) => index !== body && index !== body + 1).join('\n')
    expect(stripVTControlCharacters(capture)).not.toContain('/send-to-project')
    expect(asking(capture)).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads none of its body into the reading', () => {
    const capture = own(NAME)
    expect(stripVTControlCharacters(capture)).toContain('/send-to-project needs Remote Control')
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/send-to-project|Claude Project|read this session/)
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  // Not now is Down, then Enter, never a bare Enter, which would turn Remote Control on and send the session.
  it.each([[1, ['Down', 'Enter']]] as const)('answers row %i through the protocol with %j', async (index, keys) => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    expect(await keysFor(view?.kind === 'question' ? view.rows[index] : ROWS[1])).toEqual(keys)
  })

  // Turning Remote Control on is a lasting setting and sends the session to a project: answered on the computer, and no
  // path sends a key for it (#5648).
  it('sends no key for Turn on Remote Control and send, answered on the computer', () => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind).toBe('question')
    refusedByProtocol(view?.kind === 'question' ? view.rows[0] : ROWS[0])
  })

  it('reads a question open, not to be answered from there, with the cursor on Not now', () => {
    const moved = cursorOn(own(NAME), 'Turn on Remote Control and send', 'Not now')
    expect(stripVTControlCharacters(moved)).toContain('  ❯ Not now')
    stands(moved)
  })
})

/**
 * Claude Code 2.1.351's choice to run ultraplan in the cloud (#5648), from source (ultraplan-cloud-choice-2.1.351-from-
 * source.txt, __fixtures__/README.md): drawn in this session's pane as a prompt runs `/ultraplan`. `/ultraplan` is held
 * back by a server-side gate and no string names its rows, so it is read by its title alone, as Leader01 ruled: its
 * rows, however many and whatever they say, are never read, and the reading offers one fixed row, `Choose`, answered on
 * the computer. So it rings, and the dial sends nothing: no row's place on the screen is known. Before, the `❯` row
 * read as a draft, every message was held as a hidden prompt and nothing rang.
 */
describe('ultraplan\'s cloud choice', () => {
  const NAME = 'ultraplan-cloud-choice-2.1.351-from-source.txt'
  const TITLE = 'Run ultraplan in the cloud?'
  const ROWS = walked('Choose')
  /** The fixture with each `<row>` line drawn as [change] gives it, by its place from 0 (an empty list drops it). */
  const rowsAs = (change: (line: string, nth: number) => string[]) => {
    let seen = -1
    return own(NAME).split('\n').flatMap(line => stripVTControlCharacters(line).includes('<row>') ? change(line, ++seen) : [line])
      .join('\n')
  }
  /** The fixture with its title line drawn as [title]. */
  const titled = (title: string) => own(NAME).split('\n')
    .map(line => stripVTControlCharacters(line).trim() === TITLE ? `  ${title}` : line).join('\n')

  it('reads the from-source choice by its title alone, every row answered on the computer', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
    expect(ROWS.every(row => row.onComputer)).toBe(true)
  })

  it('reads the same question whatever its rows say, and none of their text', () => {
    const labels = ['Run in the cloud', 'Refine local plan', 'refactor the billing module']
    let row = 0
    const capture = own(NAME).replace(/<row>/g, () => labels[row++])
    expect(row).toBe(3)
    expect(asking(capture)).toEqual(walkedQuestion(TITLE, ROWS))
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/Run in the cloud|Refine local plan|billing module/)
  })

  it('reads the same question with two rows or four', () => {
    expect(asking(rowsAs((line, nth) => nth === 2 ? [] : [line]))).toEqual(walkedQuestion(TITLE, ROWS))
    expect(asking(rowsAs((line, nth) => nth === 2 ? [line, line] : [line]))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  it('reads the same question with the cursor on another row', () => {
    const moved = rowsAs((line, nth) => [nth === 0 ? '    <row>' : nth === 1 ? '  ❯ <row>' : line])
    expect(stripVTControlCharacters(moved)).toMatch(/^ {4}<row>\n {2}❯ <row>$/m)
    expect(asking(moved)).toEqual(walkedQuestion(TITLE, ROWS))
  })

  // A title-only reading has nothing else to go by.
  it('reads nothing with its title out of the pane', () => {
    expect(screen.inspect(titleOut(own(NAME), TITLE))).toMatchObject({ dialog: null, question: null })
  })

  it.each(['Run this machine\'s hooks for cloud sessions?', 'Run it elsewhere?'])('reads nothing under the title %s', (title) => {
    expect(screen.inspect(titled(title))).toMatchObject({ dialog: null, question: null })
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  // No row's place is read, so none may be sent: the one row offered is answered on the computer (#5648).
  it('sends no key for any row', () => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind === 'question' && view.rows.length).toBe(1)
    for (const row of view?.kind === 'question' ? view.rows : ROWS) refusedByProtocol(row)
  })
})

/**
 * Computer use's on/off choice in a pane too small for it (#5648), from source (computer-use-toggle-too-small-2.1.351-
 * from-source.txt, __fixtures__/README.md): Claude Code draws `This terminal is too small to show the whole question. Make
 * it larger…` (linux-x64 103556053, one fixed string). That form is unseen, and which rows it draws, if any, is unknown,
 * so it is read by the whole notice over its footer, as Leader01 ruled: its rows are never read, and the reading offers
 * the full form's three, each answered on the computer. So it rings, and the dial sends nothing over rows the person
 * cannot see.
 */
describe('computer use\'s on/off choice too small for its pane', () => {
  const NAME = 'computer-use-toggle-too-small-2.1.351-from-source.txt'
  const TITLE = 'Turn on computer use?'
  // Written out, not walked(): walked() leaves Not now unmarked, as the full form offers it to the dial.
  const ROWS: QuestionRow[] = ['Turn on', 'Turn off computer use in all projects', 'Not now']
    .map((label, index) => ({ number: String(index), label, checked: false, walk: 'down', onComputer: true }))
  /** The fixture with each drawn row's line given as [change] gives it (an empty list drops it). */
  const rowsAs = (change: (line: string) => string[]) => own(NAME).split('\n').flatMap(line => {
    const text = stripVTControlCharacters(line).trim()
    return text === '❯ Turn off computer use in all projects' || text === 'Not now' ? change(line) : [line]
  }).join('\n')

  it('reads the notice as the choice, every row answered on the computer', () => {
    expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  // The notice wins over rows drawn under it: with all three drawn, the cursor on Turn on, Not now is still never sent
  // from a pane too small for the question.
  it('reads the same question with all three rows drawn, or none', () => {
    const three = rowsAs(line => stripVTControlCharacters(line).includes('❯')
      ? ['  ❯ Turn on', '    Turn off computer use in all projects'] : [line])
    expect(stripVTControlCharacters(three)).toMatch(/^ {2}❯ Turn on\n {4}Turn off computer use in all projects\n {4}Not now$/m)
    expect(asking(three)).toEqual(walkedQuestion(TITLE, ROWS))
    const none = rowsAs(() => [])
    expect(stripVTControlCharacters(none)).not.toMatch(/Turn off|Not now/)
    expect(asking(none)).toEqual(walkedQuestion(TITLE, ROWS))
  })

  // The notice is drawn where the terminal is small, and a pane under about 58 columns wraps its first sentence: read
  // on across its lines, or the narrow pane, where the notice is likeliest, rang nothing (#5648).
  it('reads the notice wrapped in a narrow pane as the same question', () => {
    const narrow = own(NAME).split('\n').flatMap(line => {
      const text = stripVTControlCharacters(line).trim()
      if (text.startsWith('This terminal')) {
        return ['  This terminal is too small to show the whole', '  question. Make it larger or the font smaller',
          '  to turn computer use on.']
      }
      return text.startsWith('Make it larger') || text === 'on.' ? [] : [line.replace(/─+/, '─'.repeat(48))]
    }).join('\n')
    expect(stripVTControlCharacters(narrow)).not.toContain('whole question.')
    expect(asking(narrow)).toEqual(walkedQuestion(TITLE, ROWS))
  })

  // The notice counts only under its title or at the top of the screen: a pane that cuts the title leaves it at the top,
  // whole over its own rows, all three drawn too.
  it('reads it with its title out of the pane as the same question', () => {
    expect(asking(titleOut(own(NAME), TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
    const three = rowsAs(line => stripVTControlCharacters(line).includes('❯')
      ? ['  ❯ Turn on', '    Turn off computer use in all projects'] : [line])
    expect(asking(titleOut(three, TITLE))).toEqual(walkedQuestion(TITLE, ROWS))
  })

  // A pane one row shorter cuts the rule alone: the title is the first line left, the notice under it, and it wins over
  // all three rows drawn under it there too.
  it('reads it with only its rule out of the pane as the same question', () => {
    const ruleOut = (capture: string) => capture.split('\n').filter(line => !/^─+$/.test(stripVTControlCharacters(line).trim())).join('\n')
    const three = rowsAs(line => stripVTControlCharacters(line).includes('❯')
      ? ['  ❯ Turn on', '    Turn off computer use in all projects'] : [line])
    for (const capture of [own(NAME), three]) {
      expect(stripVTControlCharacters(ruleOut(capture)).trimStart()).toMatch(/^Turn on computer use\?\n\n {2}This terminal/)
      expect(asking(ruleOut(capture))).toEqual(walkedQuestion(TITLE, ROWS))
    }
  })

  it('reads none of the notice into the reading', () => {
    const capture = own(NAME)
    expect(stripVTControlCharacters(capture)).toContain('too small to show the whole question')
    expect(JSON.stringify(screen.inspect(capture))).not.toMatch(/too small|font smaller/)
  })

  it('reads it as a reading the worker\'s protocol carries to the core', () => {
    expect(screenReading(structuredClone(screen.inspect(own(NAME))))).toBe(true)
  })

  it('rings once from the watch an attach opens, every row answered on the computer', async () => {
    expect(await ringsOnAttach(own(NAME))).toEqual([[expect.objectContaining({ q: TITLE, multi: false,
      options: ['Turn on (answer on the computer)', 'Turn off computer use in all projects (answer on the computer)',
        'Not now (answer on the computer)'] })]])
  })

  it('sends no key for any row', () => {
    const view = screen.inspect(own(NAME)).question
    expect(view?.kind === 'question' && view.rows.length).toBe(3)
    for (const row of view?.kind === 'question' ? view.rows : ROWS) refusedByProtocol(row)
  })
})

/**
 * A screen read by a line of its own (#5648) is read before every other question, so that line is its own only at the
 * top of the screen, or under its own title. Lower down it is another screen's body: the condition of a goal the model
 * proposes, which may say anything, or a line of auto mode's setup proposal. Read there, that screen rang under
 * ultraplan's or computer use's title, every row answered on the computer, and the dial could not answer it.
 */
describe('a line a screen is read by, in another screen\'s body', () => {
  const LINES = ['Run ultraplan in the cloud?', 'This terminal is too small to show the whole question.']

  it.each(LINES)('reads the goal a model proposes as that goal, its condition starting %s', (line) => {
    const goal = own('session-goal-proposal-2.1.351-from-source.txt').replace('<condition>', `${line} Then ship it.`)
    expect(stripVTControlCharacters(goal)).toContain(`  ${line} Then ship it.`)
    expect(asking(goal)).toMatchObject({ question: 'Claude proposes a goal', rows: [{ number: '1', label: 'Set this goal' }] })
  })

  it.each(LINES)('reads auto mode\'s setup review as itself, a line of its proposal starting %s', (line) => {
    const review = own('auto-mode-setup-review-2.1.351-100x30.txt').split('\n')
      .flatMap(row => stripVTControlCharacters(row).includes('· Running npm test in this repo') ? [row, `      ${line}`] : [row])
      .join('\n')
    expect(stripVTControlCharacters(review)).toContain(`\n      ${line}\n`)
    expect(asking(review)).toEqual(walkedQuestion('Review proposed auto-mode setup', walked('Looks good — save it', 'Discard and exit')))
  })

  // A pane too short for a screen cuts its top, rule and title with it: the screen's first line left is any line of its
  // body. Read there as the line, the goal rang under ultraplan's or computer use's title.
  const NOTICE = 'This terminal is too small to show the whole question. Make it larger or the font smaller to turn computer use on.'
  it.each([...LINES, NOTICE])('reads the goal a model proposes, cut to its condition starting %s, as that goal', (line) => {
    const goal = own('session-goal-proposal-2.1.351-from-source.txt').replace('<condition>', `${line} Then ship it.`)
    const cut = titleOut(goal, 'Claude proposes a goal')
    expect(stripVTControlCharacters(cut).trimStart()).toMatch(new RegExp(`^${line.replace(/[.?]/g, '\\$&')} Then ship it\\.`))
    expect(asking(cut)).toMatchObject({ question: 'Claude proposes a goal', rows: [{ number: '1', label: 'Set this goal' }] })
  })

  it.each([...LINES, NOTICE])('reads auto mode\'s setup review, cut to a line of its proposal starting %s, as itself', (line) => {
    const cut = `  ${line}\n${titleOut(own('auto-mode-setup-review-2.1.351-100x30.txt'), 'Review proposed auto-mode setup')}`
    expect(asking(cut)).toEqual(walkedQuestion('Review proposed auto-mode setup', walked('Looks good — save it', 'Discard and exit')))
  })
})

/**
 * Every walked screen (#5640) under a theme that colours word by word: its second row and its footer each a run of SGR
 * per word. The reader finds a walked screen by its footer, the capture's last line read without its colour, so no row
 * or title has to come through whole in the raw capture for the screen to ring.
 */
describe('a walked screen coloured word by word', () => {
  /** [line] drawn again with each of its words in a colour of its own. */
  const byWord = (line: string) =>
    stripVTControlCharacters(line).replace(/\S+/g, word => `\u001b[38;5;174m${word}\u001b[39m`)
  /** [capture] with the row starting [second] and its last line, the footer, each coloured word by word. */
  const coloured = (capture: string, second: string) => {
    const lines = capture.split('\n')
    const footer = lines.findLastIndex(line => stripVTControlCharacters(line).trim())
    return lines.map((line, index) => index === footer || stripVTControlCharacters(line).trim().startsWith(second)
      ? byWord(line) : line).join('\n')
  }
  const WALKED: Array<[string, string, string, QuestionRow[]]> = [
    ['teammate-setup-2.1.351-100x30.txt', 'Use tmux instead', 'Set up iTerm2 split panes',
      walked('Install it2 now', 'Use tmux instead', 'Cancel')],
    ['auto-mode-setup-review-2.1.351-100x30.txt', 'Discard and exit', 'Review proposed auto-mode setup',
      walked('Looks good — save it', 'Discard and exit')],
    ['auto-mode-setup-review-flagged-2.1.351-100x30.txt', 'Pick which to remove', 'Review rules that skip checks',
      walked('Remove them all', 'Pick which to remove', 'Leave them')],
    ['auto-mode-default-offer-2.1.351-100x30.txt', 'No, keep ', 'Make auto mode your default permission mode?',
      walked('Yes, set auto mode as my default permission mode', 'No, keep current mode')],
    ['computer-use-approval-2.1.351-from-source.txt', 'Deny,', 'Claude wants these permissions',
      walked('Allow for this session', 'Deny, and tell Claude what to do differently')],
    ['cloud-launch-question-2.1.351-from-source.txt', 'No, don', 'Run this machine\'s hooks for cloud sessions?',
      walked('Yes, run hooks for cloud sessions', 'No, don\'t run hooks for cloud sessions', 'Not now')],
    ['computer-use-toggle-2.1.351-from-source.txt', 'Turn off', 'Turn on computer use?',
      walked('Turn on', 'Turn off computer use in all projects', 'Not now')],
    ['ultraplan-cloud-choice-2.1.351-from-source.txt', '<row>', 'Run ultraplan in the cloud?', walked('Choose')],
    ['remote-control-send-choice-2.1.351-from-source.txt', 'Not now', 'Remote Control is off, so this session can\u2019t be sent',
      walked('Turn on Remote Control and send', 'Not now')],
  ]

  // Every walked choice keeps a row the dial may send, its decline; only a screen read by a line of its own has every row
  // answered on the computer, as Leader01 ruled (#5648).
  const EVERY_ROW_ON_COMPUTER = new Set(['ultraplan-cloud-choice-2.1.351-from-source.txt'])
  it.each(WALKED)('%s offers a row the dial may send, unless read by a line of its own', (name, _second, _title, rows) => {
    expect(rows.some(row => !row.onComputer)).toBe(!EVERY_ROW_ON_COMPUTER.has(name))
  })

  it.each(WALKED)('reads %s as the same open question, its second row and footer coloured', (name, second, title, rows) => {
    const capture = coloured(own(name), second)
    // The second row's first two words never come through whole, nor the footer's: each is a run of its own. A screen
    // read by its title alone offers one row of its own words, not a row drawn.
    const footer = stripVTControlCharacters(own(name)).trim().split('\n').at(-1) ?? ''
    for (const text of [rows[1]?.label, footer.trim()]) if (text) expect(capture).not.toContain(text.split(' ').slice(0, 2).join(' '))
    expect(asking(capture)).toEqual(walkedQuestion(title, rows))
  })

  it('rings once from the watch an attach opens', async () => {
    expect(await ringsOnAttach(coloured(own('auto-mode-default-offer-2.1.351-100x30.txt'), 'No, keep ')))
      .toEqual([[expect.objectContaining({ q: 'Make auto mode your default permission mode?', multi: false })]])
  })
})

/**
 * Claude Code 2.1.351's own screens mid-session that already read right (#5622), real captures
 * (__fixtures__/README.md): auto mode's block of a risky command, which asks before it blocks; the sign-in an MCP
 * server's tool call needs; and the notice that the sandbox kept a command off the network, which waits on no one.
 */
describe('Claude Code 2.1.351\'s screens mid-session', () => {
  const AUTOBLOCK = [...['100x30', '80x24', '60x30', '60x20'].map(size => `autoblock-2.1.351-${size}.txt`), 'autoblock-ticked-2.1.351-100x30.txt']

  it.each(AUTOBLOCK)('reads %s as a permission prompt that holds every message', (name) => {
    const read = screen.inspect(own(name))
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ messageHold: read.messageHold, question: view?.question, rows: view?.rows.map(row => row.label) })
      .toEqual({ messageHold: 'permission_open', question: 'Not the whole command: Approve Bash command: rm -rf "$X"/*', rows: ['Yes', 'No'] })
    // Claude Code warns under its box (`Dangerous rm operation …`): its yes is the computer's (#6063).
    expect(view?.rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(['No'])
  })

  // At 60 columns the question wraps and only its last line is read (`│ tool. Sign in now?`): Found, not done. Only
  // the hold and the rows are pinned there.
  it.each(['100x30', '80x24', '60x20'].map(size => `mcp-signin-midcall-2.1.351-${size}.txt`))(
    'reads %s as an open question that holds every message', (name) => {
      const read = screen.inspect(own(name))
      const view = read.question?.kind === 'question' ? read.question : null
      const question = name.includes('-60x20') ? expect.any(String)
        : 'MCP server "tickets" needs you to sign in to use this tool. Sign in now?'
      expect({ messageHold: read.messageHold, question: view?.question, rows: view?.rows.map(row => row.label) })
        .toEqual({ messageHold: 'question_open', question, rows: ['Not now', 'Sign in with browser'] })
    })

  // The spec's not-a-wait: the command already failed and the prompt is ready, so nothing is held and nothing rings.
  it('reads the sandbox\'s network notice as a ready prompt, waiting on no one', () => {
    const read = screen.inspect(own('sandbox-network-blocked-notice-2.1.351-100x30.txt'))
    expect({ dialog: read.dialog, messageHold: read.messageHold, question: read.question, idle: read.pane.idle })
      .toEqual({ dialog: null, messageHold: null, question: null, idle: true })
  })
})

/**
 * Every walked screen's rows as a dial offers and answers them (#5640): the watch an attach opens announces each row, a
 * row answered on the computer with `(answer on the computer)` after its label, and an answer to it, reviewed as the
 * Pro and the Max send one or plain as the round dial does, keys nothing and says to answer it on the computer. Each
 * other row, a one-session allow or a decline, is keyed on the same screen.
 */
describe('a walked screen\'s rows as a dial answers them', () => {
  const SCREENS = ['teammate-setup-2.1.351-100x30.txt', 'auto-mode-setup-review-2.1.351-100x30.txt',
    'auto-mode-setup-review-flagged-2.1.351-100x30.txt', 'auto-mode-default-offer-2.1.351-100x30.txt',
    'computer-use-approval-2.1.351-from-source.txt', 'cloud-launch-question-2.1.351-from-source.txt',
    'computer-use-toggle-2.1.351-from-source.txt', 'ultraplan-cloud-choice-2.1.351-from-source.txt',
    'remote-control-send-choice-2.1.351-from-source.txt']
  const session = { agentId: 'agent', sessionId: 's1', engine: 'claude', active: true } as RegisteredSession

  /** [option] of the question [asked] answered on [capture], reviewed or plain: what came back and the rows stepped. */
  const answer = async (capture: string, asked: ShapedQuestion, option: string, reviewed: boolean) => {
    const apply = vi.fn(async (_step: QuestionStep) => true), sendKey = vi.fn(async () => true)
    let reads = 0
    const controller = new AskQuestionController({ getSession: () => session, capture: async () => capture,
      readQuestion: async () => reads++ ? null : screen.inspect(capture).question, sendKey, sendText: vi.fn(async () => true),
      acquireControl: () => vi.fn(), wait: async () => {}, questionControlFor: () => ({ apply }) })
    const result = await controller.answer({ agentId: 'agent', answers: { [asked.key]: option },
      ...reviewed ? { expectedQuestions: [asked] } : {} })
    expect(sendKey).not.toHaveBeenCalled()
    return { result, stepped: apply.mock.calls.map(([step]) => step.kind === 'select' ? step.row.label : step.kind) }
  }

  it.each(SCREENS)('offers %s\'s rows answered on the computer as such, keys none of them and keys every other', async (name) => {
    const capture = own(name)
    const view = screen.inspect(capture).question
    if (view?.kind !== 'question') throw new Error(`${name} reads no question`)
    const [[asked]] = await ringsOnAttach(capture) as ShapedQuestion[][]
    expect(asked.options).toEqual(view.rows.map(row => ON_COMPUTER.has(row.label) ? `${row.label} (answer on the computer)` : row.label))
    for (const reviewed of [true, false]) {
      for (const [index, row] of view.rows.entries()) {
        expect(await answer(capture, asked, asked.options[index], reviewed), `${row.label}, reviewed: ${reviewed}`).toEqual(ON_COMPUTER.has(row.label)
          ? { result: { ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' }, stepped: [] }
          : { result: { ok: true }, stepped: [row.label] })
      }
    }
  })
})

// Claude Code 2.1.353 answers a usage limit by waiting for its reset itself: `Continuing automatically at 6pm · esc to cancel`
// under an empty prompt (the pane of a real run, 2026-12-22). No turn runs: its agent rests at its limit. Read as work, an
// account switch for it was refused `busy`, and Close took it for an agent at work (#5661).
// Claude Code's colours come from the person's theme: in an ANSI one its `esc to interrupt` is a plain colour, not grey. A
// working Claude Code whose spinner the reader doesn't know still reads busy from those words, as the close and purge
// checks need (#6069): read only in grey, it read idle.
describe('Claude Code at work with a spinner the reader does not know', () => {
  const real = own('teammate-network-host-2.1.351-100x30.txt').split('\n')
  const unknown = real.map((row) => row.includes('Shimmying') ? '' : row)
  const footer = unknown.findIndex((row) => row.includes('interrupt'))
  it.each([['its own grey', unknown], ['an ANSI theme\'s yellow', unknown.map((row, i) => i === footer ? row.replaceAll('38;5;248', '33') : row)]])(
    'reads busy in %s', (_theme, rows) => {
      expect(real.some((row) => row.includes('Shimmying'))).toBe(true)
      const read = screen.inspect(rows.join('\n'))
      expect({ activity: read.activity, busy: read.busy }).toEqual({ activity: null, busy: true })
    })
})

describe('Claude Code\'s own wait for a limit\'s reset', () => {
  const WAIT = own('limit-wait-2.1.353-transcribed.txt')
  // 2.1.354 at 80 × 24, the real run's pane: it adds `∷ Usage limit reached · set to continue automatically at 6pm` above
  // the prompt, a notice and no spinner, which reads as no work too.
  const WAIT_354 = own('limit-wait-2.1.354-80x24.txt')
  const work = (capture: string) => screen.inspect(capture).busy

  it('is rest, not work, also wrapped at a narrow width', () => {
    expect(work(WAIT)).toBe(false)
    expect(work(WAIT_354)).toBe(false)
    expect(screen.inspect(WAIT_354).activity).toBeNull()
    // 60 columns keep the line whole; narrower, it can wrap before its `esc to cancel`.
    const wrapped = (at: string) => WAIT.replace(`6pm · ${at}`, `6pm ·\n    ${at}`)
    expect(work(wrapped('esc to cancel'))).toBe(false)
  })

  // Narrower still, `esc to cancel` itself can break, after `esc` or after `to`: the wait is the same, and still holds a
  // teammate's message (#5661, the PO's review of #5889).
  it('holds wherever its `esc to cancel` breaks', () => {
    for (const broken of ['esc\n    to cancel', 'esc to\n    cancel', '\n    esc to\n    cancel']) {
      const capture = WAIT.replace('6pm · esc to cancel', `6pm · ${broken}`)
      expect(capture).not.toBe(WAIT)
      expect({ work: work(capture), teamHold: screen.inspect(capture).teamHold }, broken)
        .toEqual({ work: false, teamHold: 'team_waiting_limit' })
    }
  })

  // A teammate's message typed there would end Claude Code's wait and run on the limited account: it waits, by a hold of
  // its own, which the close, the restart and the account switch read as rest (#5661: the real run's switch was refused
  // `busy` while the hold was `team_waiting_idle`). The engine worker's reading carries it to the core.
  it('holds a teammate\'s message by a hold of its own', () => {
    for (const capture of [WAIT, WAIT_354]) {
      const read = screen.inspect(capture)
      expect({ teamHold: read.teamHold, messageHold: read.messageHold, question: read.question, dialog: read.dialog })
        .toEqual({ teamHold: 'team_waiting_limit', messageHold: null, question: null, dialog: null })
      expect(screenReading(structuredClone(read))).toBe(true)
    }
  })

  // In a window 200 rows tall Claude Code draws from the top, as in the 24-row pane, and the rest stays blank: counted from
  // the pane's bottom row, the hold read 15 blank rows, missed the wait, and a teammate's message was typed into it (#6069).
  it('holds a teammate\'s message in a tall window too', () => {
    const tall = `${WAIT_354.replace(/\n+$/, '')}${'\n'.repeat(200 - WAIT_354.replace(/\n+$/, '').split('\n').length)}`
    expect(tall.split('\n')).toHaveLength(200)
    expect(screen.inspect(tall).teamHold).toBe('team_waiting_limit')
  })

  it('leaves a real dialog\'s `Esc to cancel` the person\'s, holding as before', () => {
    expect(screen.inspect(own('question-2opt-2.1.339-60x13.txt')).teamHold).toBe('team_waiting_user')
  })

  it('leaves a turn\'s `esc to interrupt` and a real `esc to cancel` work, beside it too', () => {
    for (const capture of [WAIT, WAIT_354]) {
      const under = (line: string) => capture.replace('  ⚠ Usage limit reached', `${line}\n  ⚠ Usage limit reached`)
      expect(work(under('✻ Pondering… (12s · esc to interrupt)'))).toBe(true)
      expect(work(under('  Running the tests… · esc to cancel'))).toBe(true)
    }
  })
})

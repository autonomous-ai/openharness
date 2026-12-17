import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { CLAUDE_REWIND_LIST } from '../../lib/__fixtures__/rewindPickers.js'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * Issue #4820: a message to an idle Claude Code was held as `permission_open` with no dialog open, because a dialog's
 * words were read in every row under the latest `❯` row, the draft's own rows in the prompt box among them.
 * multiline-draft-dialog-words is a real pane of Claude Code 2.1.339 at 100x30, a three-line draft pasted and no Enter,
 * read with `tmux capture-pane -e -p`; the capped ones are #4815's (cappedDraft.spec.ts).
 */
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
const permission = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}`, import.meta.url), 'utf8')
const multiline = fixture('multiline-draft-dialog-words-2.1.339-100x30.txt')
const capped = [fixture('capped-draft-2.1.339-100x27.txt'), fixture('capped-draft-2.1.339-60x40.txt')]

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (name: NodeJS.Platform) => Object.defineProperty(process, 'platform', { ...platform, value: name })
afterEach(() => { Object.defineProperty(process, 'platform', platform) })

const RULE = '─'.repeat(40)

/** [capture] with its last draft row, the one above the box's bottom rule, replaced by [row]. */
const lastDraftRow = (capture: string, row: string) => {
  const lines = capture.split('\n')
  const bottom = lines.findLastIndex(line => /^─{3,}$/.test(stripVTControlCharacters(line)))
  lines[bottom - 1] = row
  return lines.join('\n')
}

const promptRow = (lines: string[]) => lines.findIndex(line => /^❯\s/.test(stripVTControlCharacters(line)))

/** [capture] with the draft's rows under its `❯` row replaced by [rows]. */
const draftRows = (capture: string, rows: string[]) => {
  const lines = capture.split('\n')
  lines.splice(promptRow(lines) + 1, rows.length, ...rows)
  return lines.join('\n')
}

/** [capture] with its `❯` drawn `>`, as Claude Code draws it in the Harness terminal on Windows (kit/pane.ts
 *  `claudeWindowsComposer`), and [rows] of a conversation in the blank rows under Claude Code's header, over the box. */
const windowsBox = (capture: string, rows: string[]) => {
  const lines = capture.split('\n')
  const prompt = promptRow(lines)
  lines[prompt] = lines[prompt].replace('❯', '>')
  lines.splice(5, rows.length, ...rows)
  return lines.join('\n')
}

const TRUST = ['  Quick safety check: Is this a project you created or one you trust?', '  Yes, I trust this folder']
const MCP = ['  New MCP server found in this project: argent', '  Continue without using this MCP server']
const FOOTER = '  ⏵⏵ auto mode on (shift+tab to cycle)'

/** A draft taller than the pane before 2.1.339, [rows] among its rows: the box's top rule and `❯` row have scrolled off, and
 *  the screen shows only the draft's further rows, indented, down to the bottom rule (composer.ts, composerScreen.spec.ts). */
const tall = (rows: string[]) => [
  ...Array.from({ length: 18 }, (_, index) => `  line ${index + 2} of a long draft`), ...rows, '  the last line', RULE, '', FOOTER,
].join('\n')

describe("a dialog's words in a draft in Claude Code's prompt box", () => {
  it('the capture holds them from the draft\'s second row, inside the box', () => {
    const lines = stripVTControlCharacters(multiline).split('\n')
    // Claude Code draws a no-break space after its `❯`.
    const prompt = lines.findIndex(line => /^❯\s+please look/.test(line))
    expect(lines[prompt - 1]).toMatch(/^─{3,}$/)
    expect(lines[prompt + 1]).toContain('Do you want to proceed?')
    expect(lines[prompt + 3]).toMatch(/^─{3,}$/)
  })

  it('reads no dialog in a multi-line draft', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      expect(paneModal(multiline)).toBeNull()
    }
  })

  it('reads no dialog in the rows of a capped draft', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const capture of capped) {
        expect(paneModal(lastDraftRow(capture, '  then it asks Do you want to proceed? before each step'))).toBeNull()
      }
    }
  })

  // The trust and MCP dialogs are read apart (screen.ts `takeover`), from the `❯` row down: a draft quoting either held
  // every message to that agent as `trust_open`.
  it('reads no trust or MCP dialog in a draft quoting one', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const rows of [TRUST, MCP]) expect(paneModal(draftRows(multiline, rows))).toBeNull()
    }
  })

  // With no box found, the whole screen was read, the draft's rows among it.
  it('reads no dialog in the rows of a draft taller than the pane', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const rows of [['  then it asks Do you want to proceed? before each step'], TRUST]) {
        expect(composerState(tall(rows))).toBe('ready')
        expect(paneModal(tall(rows))).toBeNull()
      }
    }
  })

  // A question dialog cut at its top has a tall draft's layout over its inner rule, so only the box's own footer under the
  // rule says it is the box (#4872). A custom statusLine is not told apart from a dialog's rows: the box is not found, the
  // pane is held, and a draft saying a dialog's words reads as that dialog.
  it('holds a draft taller than the pane over a statusLine', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      const statusLine = (rows: string[]) => tall(rows).replace(FOOTER, '  ~/repo main 42%')
      expect(composerState(statusLine([]))).toBe('absent')
      expect(paneModal(statusLine(['  then it asks Do you want to proceed? before each step']))).not.toBeNull()
    }
  })

  // A question dialog's footer and its first row quoted in a draft are the draft's words: read as a dialog under the `❯`
  // row, the draft was announced as a question and every message held as `question_open` (#4872 gave the footer the words
  // of 2.1.339's multi-select).
  it('reads no question in a draft quoting a dialog\'s rows and footer', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const footer of ['  Enter to select · ↑/↓ to navigate · Esc to cancel', '  ↑/↓ to navigate · Space to toggle · Esc to cancel']) {
        const quoted = draftRows(multiline, ['  1. Redis', footer])
        for (const capture of name === 'win32' ? [quoted, windowsBox(quoted, [])] : [quoted]) {
          expect(composerState(capture)).toBe('ready')
          expect(screen.inspect(capture)).toMatchObject({ question: null, messageHold: null })
        }
      }
    }
  })

  // With no `❯` row, the trust dialog was looked for on the whole screen.
  it('on Windows, reads no trust dialog quoted in the conversation over the `>` box', () => {
    on('win32')
    const quoted = windowsBox(multiline, ['⏺ The first screen asked:', TRUST[0], '  ❯ No, exit', TRUST[1]])
    expect(composerState(quoted)).toBe('ready')
    expect(paneModal(quoted)).toBeNull()
  })
})

/** Two of each waiting screen's own lines (#5622, waitingDialogs.spec.ts): any two shown below the box read as it. */
const WAIT_LINES: Record<string, string[]> = {
  bypass: ['  WARNING: Claude Code running in Bypass Permissions mode', '    Yes, I accept'],
  api_key: ['  Detected a custom API key in your environment', '  Do you want to use this API key?'],
  renderer: ['  Try the new fullscreen renderer?', '  ❯ 1. Yes, try it'],
  external_imports: ['  Allow external CLAUDE.md file imports?', '    Yes, allow external imports'],
  held_message: ['  Held message from another session', '    Deliver this message to Claude'],
  mcp_input_form: ['  MCP server “deploy-helper” requests your input', '    Accept    Decline'],
  mcp_input_url: ['  MCP server “deploy-helper” wants to open a URL', '  ←/→ to switch · esc to cancel'],
  auto_mode: ["  Auto mode can't check actions in this session", '  enter to stay in auto mode · shift+tab to leave for accept edits mode and stop'],
  org_settings: ['  Managed settings require approval', '    Yes, I trust these settings'],
  resume: ['  This conversation has been inactive for 3 hours, so to continue, Claude has to re-read all 9 tokens.', '  ❯ Compact, then continue'],
  credits: ['  Opus now runs on usage credits. Switch models?', '    Continue with usage credits'],
  account: ["    Continue, and don't ask again for <account>", '    Change login'],
  // Auto mode's classifier billing notice (#5640), read as `credits`: its title and its body's first line, never its
  // footer, which is assumed.
  auto_mode_billing: ['  Auto mode switched to its built-in safety check for this session',
    '  You can keep working. The built-in check reviews actions before they run. It sends extra'],
}

describe("a waiting screen's words outside its live dialog (#5622)", () => {
  const readsNothing = (capture: string) => {
    expect(paneModal(capture)).toBeNull()
    expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: null })
  }

  it.each(Object.entries(WAIT_LINES))('reads no %s dialog quoted in a draft', (_kind, lines) => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      readsNothing(draftRows(multiline, lines))
    }
  })

  it.each(Object.entries(WAIT_LINES))('reads no %s dialog in a draft taller than the pane', (_kind, lines) => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      expect(composerState(tall(lines))).toBe('ready')
      readsNothing(tall(lines))
    }
  })

  // Only Windows draws the `>` box; on a Mac those rows are no box at all.
  it.each(Object.entries(WAIT_LINES))('on Windows, reads no %s dialog quoted in the conversation over the `>` box', (_kind, lines) => {
    on('win32')
    const quoted = windowsBox(multiline, ['⏺ The screen said:', ...lines])
    expect(composerState(quoted)).toBe('ready')
    readsNothing(quoted)
  })

  // With no box on screen, what is drawn in its place is under a rule of its own, and the conversation above it is not
  // that screen. A reply quoting a waiting screen's lines read as that screen open over the transcript view (ctrl+o), the
  // Rewind menu and a live permission prompt: the dial rang its line, and the permission prompt's own rows were dropped.
  const quotedAbove = (capture: string, lines: string[]) => {
    const rows = capture.split('\n')
    rows.splice(rows.findIndex(row => stripVTControlCharacters(row).startsWith('⏺')) + 1, 0, '  The screen said:', ...lines)
    return rows.join('\n')
  }
  /** The transcript view as 2.1.289 draws it (lib/messageHold.spec.ts `CLAUDE_TRANSCRIPT`): its footer under a dim rule. */
  const TRANSCRIPT = ['❯ fix the login bug', '', '⏺ Fixed: the session cookie was never refreshed.', '', `\u001b[2m${RULE}\u001b[0m`,
    '  \u001b[2mShowing detailed transcript · ctrl+o to toggle · ctrl+e to show all\u001b[0m'].join('\n')

  it.each(Object.entries(WAIT_LINES))('reads the transcript view, not the %s dialog its conversation quotes', (_kind, lines) => {
    expect(screen.inspect(quotedAbove(TRANSCRIPT, lines))).toMatchObject({ dialog: null, messageHold: 'transcript_open' })
  })

  it.each(Object.entries(WAIT_LINES))('reads the Rewind menu, not the %s dialog quoted above it', (_kind, lines) => {
    expect(screen.inspect(quotedAbove(CLAUDE_REWIND_LIST, lines))).toMatchObject({ dialog: null, messageHold: 'rewind_picker_open' })
  })

  it.each(Object.entries({ ...WAIT_LINES, trust: TRUST, mcp_servers: MCP }))(
    'reads the permission prompt, with its rows, not the %s dialog quoted above it', (_kind, lines) => {
      const read = screen.inspect(quotedAbove(permission('permission-claude.txt'), lines))
      expect(read).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question', permission: true } })
    })

  // The questions #5640 reads (2.1.351) below the screen's last rule: the teammate setup, auto mode's setup review and its
  // default offer, computer use's approval and the cloud launch question, each by its rows over its footer, the screen's
  // last line; and the session goal proposal, titled by its own title over its row. Each is quoted here whole, with the
  // rule over it, in each place that is not the live screen.
  const SETUP = [RULE, '  Set up iTerm2 split panes', '', '  To use native iTerm2 split panes for teammates, you need the it2 CLI tool.',
    '', '  ❯ Install it2 now   Uses pip to install the it2 CLI tool', '    Use tmux instead  Opens teammate panes in tmux',
    "    Cancel            Don't open teammates for now", '', '  ↑/↓ to navigate · enter to select · esc to cancel']
  const GOAL = [RULE, '  Claude proposes a goal', '', '  <condition>', '',
    '  Approving sets this as the session goal, like running /goal: after each turn a separate check', '',
    '  Claude continues with the current work while you decide.', '', '  ❯ 1. Set this goal', '', '  enter to confirm · esc to cancel']
  // Auto mode's setup review, both steps, and the offer to make auto mode the default (#5640): unnumbered rows, each
  // screen's own footer.
  const REVIEW = [RULE, '  Review proposed auto-mode setup', '', '  Environment', '    · - GitHub org: rig-fake-org', '',
    '  ❯ Looks good — save it', '    Discard and exit', '', '  enter to confirm · esc to cancel']
  const FLAGGED = [RULE, '  Review rules that skip checks', '', '   · Bash(rm -rf:*)', '', '  ❯ Remove them all',
    '    Pick which to remove', '    Leave them', '', '  enter to confirm · esc to skip']
  const OFFER = [RULE, '  Make auto mode your default permission mode?', '',
    '  Auto mode lets Claude handle permission prompts automatically.', '', '  ❯ Yes, set auto mode as my default permission mode',
    '    No, keep manual mode', '', '  enter to confirm · esc to decline']
  // Computer use's approval and the cloud session's launch question (#5640, from source): unnumbered rows over
  // `enter to confirm · esc to cancel`.
  const COMPUTER = [RULE, '  Claude wants these permissions', '', '  Safari', '', '  Also requested:', '    Read your clipboard', '',
    '  This approval lasts up to 24 hours.', '', '  ❯ Allow for this session', '    Deny, and tell Claude what to do differently', '',
    '  enter to confirm · esc to cancel']
  const CLOUD = [RULE, "  Run this machine's hooks for cloud sessions?", '', '  Hooks from this machine:', '    ./notify.sh', '',
    '  Not now: no hooks run until you say yes.', '', '  ❯ Yes, run hooks for cloud sessions',
    "    No, don't run hooks for cloud sessions", '    Not now', '', '  enter to confirm · esc to cancel']
  // Computer use's on/off choice (#5648, from source): unnumbered rows over the same footer.
  const TOGGLE = [RULE, '  Turn on computer use?', '', '  Claude takes screenshots as it works, even if your device is locked.', '',
    '  ❯ Turn on', '    Turn off computer use in all projects', '    Not now', '', '  enter to confirm · esc to cancel']
  // Its notice at a short pane (#5648, from source): read by the notice's first sentence over the same footer.
  const TOO_SMALL = [RULE, '  Turn on computer use?', '', '  This terminal is too small to show the whole question.',
    '  Make it larger or the font smaller to turn computer use', '  on.', '', '  ❯ Turn off computer use in all projects',
    '    Not now', '', '  enter to confirm · esc to cancel']
  // Ultraplan's cloud choice (#5648, from source): read by its title alone over the same footer, its rows unknown.
  const ULTRAPLAN = [RULE, '  Run ultraplan in the cloud?', '', '  ❯ <row>', '    <row>', '    <row>', '', '  enter to confirm · esc to cancel']
  // Remote Control's send (#5648, from source): unnumbered rows over the same footer.
  const REMOTE = [RULE, '  Remote Control is off, so this session can\u2019t be sent', '',
    '  /send-to-project needs Remote Control so a Claude Project can read this session.', '', '  ❯ Turn on Remote Control and send',
    '    Not now', '', '  enter to confirm · esc to cancel']
  const QUESTIONS = Object.entries({ 'teammate setup': SETUP, 'session goal proposal': GOAL, 'auto mode setup review': REVIEW,
    'auto mode setup review of flagged rules': FLAGGED, 'auto mode default offer': OFFER, 'computer use approval': COMPUTER,
    'cloud launch question': CLOUD, 'computer use on/off choice': TOGGLE, 'computer use too small notice': TOO_SMALL,
    'ultraplan cloud choice': ULTRAPLAN, 'remote control send choice': REMOTE })
  const nothingAsked = (capture: string) => {
    readsNothing(capture)
    expect(screen.inspect(capture).question).toBeNull()
  }
  /** [capture] with the draft's two rows under its `❯` row replaced by [rows], however many. */
  const inDraft = (capture: string, rows: string[]) => {
    const lines = capture.split('\n')
    lines.splice(promptRow(lines) + 1, 2, ...rows)
    return lines.join('\n')
  }

  it.each(QUESTIONS)('reads no %s quoted in a draft, or in a draft taller than the pane', (_name, lines) => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      nothingAsked(inDraft(multiline, lines.slice(1)))
      // With its rule typed too, that rule is taken for the box's bottom and the draft is held as a hidden prompt
      // (cappedDraft.spec.ts): still no question.
      expect(screen.inspect(inDraft(multiline, lines))).toMatchObject({ dialog: null, question: null })
      expect(composerState(tall(lines.slice(1)))).toBe('ready')
      nothingAsked(tall(lines.slice(1)))
    }
  })

  it.each(QUESTIONS)('reads no %s quoted in the conversation over the prompt box, or on Windows over the `>` box', (_name, lines) => {
    nothingAsked(quotedAbove(multiline, lines))
    on('win32')
    const quoted = windowsBox(multiline, ['⏺ The screen said:', ...lines])
    expect(composerState(quoted)).toBe('ready')
    nothingAsked(quoted)
  })

  it.each(QUESTIONS)('reads the transcript view, the Rewind menu and a permission prompt, not a %s quoted above them', (_name, lines) => {
    expect(screen.inspect(quotedAbove(TRANSCRIPT, lines)))
      .toMatchObject({ dialog: null, question: null, messageHold: 'transcript_open' })
    expect(screen.inspect(quotedAbove(CLAUDE_REWIND_LIST, lines)))
      .toMatchObject({ dialog: null, question: null, messageHold: 'rewind_picker_open' })
    const read = screen.inspect(quotedAbove(permission('permission-claude.txt'), lines))
    expect(read).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question', permission: true } })
  })

  // A permission prompt shows the agent's command under its own rule: a heredoc writing a waiting screen's lines read as
  // that screen, and the prompt's rows were dropped. 2.1.232 draws the command indented, 2.1.351 between dashed rules.
  const commandQuoting = (capture: string, command: RegExp, lines: string[]) => {
    const rows = capture.split('\n')
    rows.splice(rows.findLastIndex(row => command.test(stripVTControlCharacters(row))) + 1, 0, ...lines.map(line => ` ${line.trim()}`))
    return rows.join('\n')
  }
  it.each(Object.entries({ ...WAIT_LINES, trust: TRUST, mcp_servers: MCP }))(
    'reads the permission prompt, with its rows, not the %s dialog its command quotes', (_kind, lines) => {
      for (const capture of [commandQuoting(permission('permission-claude.txt'), /^ {3}curl -s /, lines),
        commandQuoting(fixture('teammate-permission-2.1.351-100x30.txt'), /^ touch teammate-file\.txt/, lines)]) {
        expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question', permission: true } })
      }
    })

  it.each(QUESTIONS)('reads the permission prompt, with its rows, not a %s its command quotes', (_name, lines) => {
    for (const capture of [commandQuoting(permission('permission-claude.txt'), /^ {3}curl -s /, lines),
      commandQuoting(fixture('teammate-permission-2.1.351-100x30.txt'), /^ touch teammate-file\.txt/, lines)]) {
      expect(screen.inspect(capture))
        .toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question', permission: true } })
    }
  })
})

describe('a dialog Claude Code draws in place of its prompt box', () => {
  it('still reads the real permission prompts', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const file of ['permission-claude.txt', 'permission-claude-edit.txt', 'permission-claude-plan.txt']) {
        expect(paneModal(permission(file))).toBe('permission')
      }
    }
  })

  it('still reads a ruled dialog under a capped box', () => {
    for (const capture of capped) {
      const lines = capture.split('\n')
      const footer = lines.findIndex(line => /^ {2}⏵⏵ auto mode on/.test(stripVTControlCharacters(line)))
      lines[footer] = `${RULE}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`
      expect(paneModal(lines.join('\n'))).toBe('permission')
    }
  })

  it('still reads a ruled dialog under a draft taller than the pane', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      expect(paneModal(tall([]).replace(FOOTER, `${RULE}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`))).toBe('permission')
    }
  })

  // A box left in the scrollback over the dialog, its draft saying the dialog's words too, is not the prompt box now:
  // the dialog under it still holds.
  it('still reads the dialog under a box left in the scrollback', () => {
    const lines = permission('permission-claude.txt').split('\n')
    const echo = lines.findIndex(line => stripVTControlCharacters(line).startsWith('❯ Run this exact command'))
    lines.splice(echo - 1, 3, RULE, '❯ check it, Do you want to proceed?', RULE)
    expect(paneModal(lines.join('\n'))).toBe('permission')
  })
})

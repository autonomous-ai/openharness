import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { CLAUDE_REWIND_LIST } from '../../lib/__fixtures__/rewindPickers.js'
import { shortPane } from '../../testing/shortPane.js'
import { composerState } from '../claude/composer.js'
import { inspectPane, paneModal } from './pane.js'
import { teamHold } from './screen.js'

const rule = '─'.repeat(60)
const footer = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
/** Claude Code's composer between its two rules, as read from DESKTOP-0TFH0OJ on 2026-10-23: in the Harness terminal on
 *  Windows it draws `>` and a no-break space where it draws `❯` elsewhere. */
const claudeScreen = (marker: string, draft = '') => ['✻ Crunched for 4m 6s · done 12:33 AM', '', rule,
  `${marker}\u00a0${draft}`.padEnd(60), rule, footer, ''].join('\n')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (name: NodeJS.Platform) => Object.defineProperty(process, 'platform', { ...platform, value: name })
afterEach(() => { Object.defineProperty(process, 'platform', platform) })

const read = (capture: string) => ({ pane: inspectPane('claude', capture), hold: teamHold('claude', capture, inspectPane('claude', capture), null) })

describe("Claude Code's composer on Windows", () => {
  // With the `>` unread, the pane never read idle, and the Flutter assignment for DESKTOP setup was held from 07:42 UTC.
  it('reads `>` inside the composer frame as its prompt: idle when empty, a draft when typed into', () => {
    on('win32')
    expect(read(claudeScreen('>'))).toEqual({ pane: { idle: true, plan: false, dialog: false, draft: false }, hold: null })
    expect(read(claudeScreen('>', 'install flutter'))).toMatchObject({ pane: { idle: false, draft: true }, hold: 'team_waiting_draft' })
  })

  // The resent assignment (08:27 UTC) then reached the pane and was refused as `prompt_hidden`: the composer reader looked
  // for `❯` alone too.
  it('finds the composer there, so input is typed into it', () => {
    on('win32')
    expect(composerState(claudeScreen('>'))).toBe('ready')
    expect(composerState(claudeScreen('>', '/mo'))).toBe('ready')
    on('darwin')
    expect(composerState(claudeScreen('>'))).toBe('absent')
  })

  it('never reads a shell prompt or a `>` in the transcript as an idle Claude Code', () => {
    on('win32')
    const shell = ['Windows PowerShell', '', 'PS C:\\Users\\DELL> ', ''].join('\n')
    expect(read(shell)).toMatchObject({ pane: { idle: false }, hold: 'team_waiting_idle' })
    const quoted = ['⏺ The log says:', rule, '> rename observers.json.next -> observers.json', 'EPERM', '', '✻ Working… (esc to interrupt)', ''].join('\n')
    expect(read(quoted)).toMatchObject({ pane: { idle: false }, hold: 'team_waiting_idle' })
  })

  // Review of #1649: a framed `>` in output (a quoted screen) above more output is not the input box. Only the last box,
  // with nothing under it but Claude Code's indented footer, is.
  it('reads only the bottom box with its footer as the composer, never a framed `>` in output', () => {
    on('win32')
    const quoted = ['⏺ The pane showed:', rule, '>\u00a0', rule, '⏺ and then it stopped.', ''].join('\n')
    expect(read(quoted)).toMatchObject({ pane: { idle: false }, hold: 'team_waiting_idle' })
    expect(composerState(quoted)).not.toBe('ready')
    const shellAfter = ['⏺ Done.', rule, '>\u00a0', rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)', 'PS C:\\Users\\DELL> ', ''].join('\n')
    expect(read(shellAfter)).toMatchObject({ pane: { idle: false } })
    expect(composerState(shellAfter)).not.toBe('ready')
    // Re-review: indented output under a framed quote is not a footer; only Claude Code's own footer rows are.
    const indentedAfter = ['⏺ The pane showed:', rule, '>\u00a0', rule, '  continued output', '  - and a list item', ''].join('\n')
    expect(read(indentedAfter)).toMatchObject({ pane: { idle: false }, hold: 'team_waiting_idle' })
    expect(composerState(indentedAfter)).not.toBe('ready')
    const defaultMode = [rule, '>\u00a0', rule, '  ? for shortcuts', ''].join('\n')
    expect(read(defaultMode)).toEqual({ pane: { idle: true, plan: false, dialog: false, draft: false }, hold: null })
    expect(composerState(defaultMode)).toBe('ready')
  })

  // DESKTOP-0TFH0OJ, 2026-10-26: in a 42-column pane Claude Code cut its footer at the edge, the composer read as absent, and
  // each delivered message was typed but its Enter held as `prompt_hidden`. Read through the pty host, as the daemon reads it.
  it('finds the composer of a narrow pane, whose footer Claude Code cut at the edge', () => {
    on('win32')
    const narrow = (draft: string, footerRow: string) => ['✻ Brewed for 2s · done Thursday 9:07 PM', '', '─'.repeat(42),
      `> ${draft}`, '─'.repeat(42), footerRow, '  × Auto-update failed: claude.exe in u…', ''].join('\n')
    for (const cut of ['  ⏵⏵ bypass permissions on (shift+tab to', '  ⏵⏵ bypass permi…', '  ⏸ plan mode on (shift…', '  ? for shortc…']) {
      expect(composerState(narrow('', cut))).toBe('ready')
      expect(composerState(narrow('[Pasted text #3 +10 lines]', cut))).toBe('ready')
      expect(read(narrow('', cut)).hold).toBeNull()
    }
    // Indented output under a framed quote is still no footer.
    expect(composerState(narrow('', '  continued output'))).not.toBe('ready')
  })

  // A real agent on DESKTOP-0TFH0OJ, 2026-11-04: after a long message is pasted Claude Code's footer reads only this, the box
  // read as absent, and the message sat typed and unsent, its Enter held as `prompt_hidden`.
  it('finds the composer under the footer a pasted message leaves', () => {
    on('win32')
    const screen = ['✻ Sautéed for 1m 9s · done 3:48 AM', '', '─'.repeat(133), '\u001b[39m> [Pasted text #1 +8 lines]', '─'.repeat(133),
      '  paste again to expand', ''].join('\n')
    expect(composerState(screen)).toBe('ready')
    // What it holds a new message for: the box has a message in it. The Enter for that message looks at the composer alone.
    expect(read(screen).pane).toMatchObject({ idle: false, draft: true })
    expect(composerState(screen.replace('paste again to expand', 'paste again t…'))).toBe('ready')
  })

  // #4820: with no `❯` row found, the dialog readers read the whole screen, and a reply above the box that asked "Do you
  // want to proceed?" held every message to that agent as a permission prompt.
  it('reads no dialog in the conversation above the `>` box', () => {
    on('win32')
    const asked = ['⏺ The migration is ready. Do you want to proceed?', '', claudeScreen('>')].join('\n')
    expect(paneModal('claude', asked)).toBeNull()
    expect(paneModal('claude', ['⏺ The migration is ready.', '', claudeScreen('>', 'Do you want to proceed?')].join('\n'))).toBeNull()
  })

  it('reads Mac and Linux screens as before', () => {
    on('darwin')
    expect(read(claudeScreen('>'))).toMatchObject({ pane: { idle: false }, hold: 'team_waiting_idle' })
    expect(read(claudeScreen('❯'))).toEqual({ pane: { idle: true, plan: false, dialog: false, draft: false }, hold: null })
    on('win32')
    expect(read(claudeScreen('❯'))).toEqual({ pane: { idle: true, plan: false, dialog: false, draft: false }, hold: null })
  })
})

describe("Claude Code's box with an IDE's label before a dim suggestion (#6246)", () => {
  const label = '❯\u00a0\u001b[38;5;74m[⧉ In notes.md]\u001b[39m \u001b[7mP\u001b[0;2mress up to edit\u001b[0m'
  const screen = (...box: string[]) => ['● Hi', '', rule, ...box, rule, footer, ''].join('\n')

  it('holds no message beside it, and one with words on the row under it, which the first row does not tell', () => {
    expect(read(screen(label))).toMatchObject({ pane: { draft: false }, hold: null })
    expect(read(screen(label, '  half a thought'))).toMatchObject({ pane: { draft: false }, hold: 'team_waiting_draft' })
  })
})

describe("Devin's composer, 3000.11", () => {
  // Measured on devin 3000.11.228 (Linux, 2026-10-29): a fresh pane read as a dialog, from the footer's "available
  // models", and as a draft, from a placeholder greyed in truecolor alone, so `show` said needs-input and the mailbox
  // held every message to it.
  const devinRule = '─'.repeat(50)
  const devinScreen = (composer: string) => ['  Devin CLI', '  v3000.11.228', ' ⏺ ~/work', devinRule, composer, devinRule,
    'SWE-2 High                        Press alt+m to switch between available models', ''].join('\n')
  const placeholder = '\u001b[39m❭ \u001b[38;2;124;124;124mAsk Devin to build features, fix bugs, or work on your code\u001b[39m'
  const devin = (capture: string) => ({ pane: inspectPane('devin', capture), hold: teamHold('devin', capture, inspectPane('devin', capture), null) })

  it('reads a fresh pane, its placeholder greyed in truecolor and its footer naming the models, as idle', () => {
    expect(devin(devinScreen(placeholder))).toEqual({ pane: { idle: true, plan: false, dialog: false, draft: false }, hold: null })
  })

  it('still reads text the person typed as a draft, and a list headed "Available models" as a dialog', () => {
    expect(devin(devinScreen('\u001b[39m❭ fix the parser'))).toMatchObject({ pane: { idle: false, draft: true }, hold: 'team_waiting_draft' })
    const typedBesideHint = '\u001b[39m❭ fix \u001b[38;2;124;124;124m(hint)\u001b[39m'
    expect(devin(devinScreen(typedBesideHint)).pane.draft).toBe(true)
    // Only "switch between available models", the footer's hint, is let go: the heading still reads as a dialog.
    const listed = devinScreen(placeholder).replace(/SWE-2 High .*$/m, '  Available models')
    expect(devin(listed)).toMatchObject({ pane: { dialog: true }, hold: 'team_waiting_user' })
  })
})

describe('Claude Code in a pane 8 rows tall', () => {
  // A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872).
  const plan = readFileSync(new URL('../../lib/__fixtures__/permission-claude-plan.txt', import.meta.url), 'utf8')

  it("reads the plan prompt whose rule is cut from its question, the dialog's own first row", () => {
    expect(paneModal('claude', plan)).toBe('permission')
    expect(paneModal('claude', shortPane(plan))).toBe('permission')
  })

  it("never reads the Rewind list's indented `❯ (current)` as an empty prompt", () => {
    expect(inspectPane('claude', shortPane(CLAUDE_REWIND_LIST)).idle).toBe(false)
  })

  it('still reads an empty box with its dim placeholder as idle', () => {
    const empty = ['✻ Crunched for 4m 6s', '', rule, '❯ \u001b[2mTry "fix lint errors"\u001b[22m', rule, footer, ''].join('\n')
    expect(inspectPane('claude', empty).idle).toBe(true)
    expect(inspectPane('claude', shortPane(empty)).idle).toBe(true)
  })
})

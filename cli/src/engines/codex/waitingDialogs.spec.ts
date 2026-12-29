import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { CODEX_0145_ALL_MODELS } from '../../lib/__fixtures__/codexModelPickers.js'
import type { MessageHold, PersonDialog } from '../facets/screen.js'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * Codex 0.178.0's own screens that wait on the person (#5623): captures at 100x30, 80x24 and 60x20, and the Windows
 * sandbox prompts and the failed reconnect built from source (__fixtures__/README.md). Each names its kind and holds
 * every message, and is no question: its rows are the person's, never offered as a Reply, nor an approval the dial
 * would Allow. A narrow pane wraps a title and a short one cuts it, so each is read from any two of its own lines; and
 * only the kind's code leaves the reader, never a word of the screen.
 */
type Row = [file: string, dialog: PersonDialog, hold: MessageHold, title: RegExp]
const sizes = (screenName: string, dialog: PersonDialog, hold: MessageHold, title: RegExp) =>
  ['100x30', '80x24', '60x20'].map(size => [`${screenName}-0.178.0-${size}.txt`, dialog, hold, title] as Row)

const SCREENS: Row[] = [
  // At the launch, drawn under the composer Codex draws while it starts.
  ...sizes('update-prompt', 'update', 'update_prompt_open', /^\s*Update available\b/),
  // 0.178.0 turns its Bedrock, Google Cloud and gateway wizards on by default, so the paid-plan heading is never drawn.
  ...sizes('sign-in', 'sign_in', 'sign_in_open', /^\s*Choose how you want to use Codex\./),
  ...sizes('daemon-mismatch', 'daemon', 'daemon_open', /^\s*Background server has incompatible feature settings/),
  // Over the whole pane, with no composer.
  ...sizes('model-migration', 'model', 'model_prompt_open', /^\s*Codex just got an upgrade\./),
  ...sizes('model-migration-required', 'model', 'model_prompt_open', /\bis no longer available\b/),
  // After a turn, in the composer's place.
  ...sizes('rate-limit-nudge', 'model', 'model_prompt_open', /^\s*Approaching rate limits/),
  // Mid-session, once a person's own codex lost its background server and could not reconnect: from source.
  ['reconnect-0.178.0-from-source.txt', 'daemon', 'daemon_open', /^\s*Couldn't reconnect to the app server/],
  // Mid-turn, a plugin's request: its Verify starts a Touch ID check on the computer, so no dial can answer it. Its
  // title is the plugin's own. From source.
  ['user-verification-0.178.0-from-source.txt', 'verify', 'verify_open', /^\s*Production deployment needs your\b/],
  // Windows only: from source.
  ['windows-sandbox-0.178.0-from-source.txt', 'sandbox', 'sandbox_open', /^\s*Set up the Codex agent sandbox\b/],
  ['windows-sandbox-fallback-0.178.0-from-source.txt', 'sandbox', 'sandbox_open',
    /^\s*Couldn't set up your sandbox with Administrator permissions/],
  // After a turn that failed on a safety policy (#5653). The recourse's title wraps under 76 columns, so it is matched
  // by the start a 30-column pane fits; its Daybreak row needs an eligible account, so that form is from source.
  ...sizes('safety-recourse', 'safety', 'safety_open', /^\s*You can choose a rewrite to start\b/),
  ['safety-recourse-daybreak-0.178.0-from-source.txt', 'safety', 'safety_open',
    /^\s*You can choose a rewrite to start\b/],
  ...sizes('misalignment-stopped', 'safety', 'safety_open', /^\s*Chat stopped as a precaution\s*$/),
  ...sizes('misalignment-paused', 'safety', 'safety_open', /^\s*Chat paused as a precaution\s*$/),
]
/** The safety recourse's captures keep one row of their own once the title is cut, and their title is matched by its
 *  start, so the cases that cut or wrap a title take them in their own cases below. */
const TITLED = SCREENS.filter(([file]) => !file.startsWith('safety-recourse-'))

const dir = new URL('./__fixtures__/', import.meta.url)
const own = (name: string) => readFileSync(new URL(name, dir), 'utf8')
const plain = (line: string) => stripVTControlCharacters(line).replace(/ /g, ' ')
const prefixes = [...new Set(SCREENS.map(([file]) => file.replace(/-0\.178\.\d+-.*$/, '-')))]

const expectWaiting = (capture: string, dialog: PersonDialog, hold: MessageHold) => {
  expect(screen.inspect(capture)).toMatchObject({
    dialog, messageHold: hold, teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false },
  })
  expect(paneModal(capture)).toBe(dialog)
}
const replaced = (capture: string, edits: Array<[from: RegExp, to: string[]]>) => {
  const lines = capture.split('\n')
  for (const [from, to] of edits) {
    const at = lines.findIndex(line => from.test(plain(line)))
    expect(at, String(from)).toBeGreaterThanOrEqual(0)
    lines.splice(at, 1, ...to)
  }
  return lines.join('\n')
}

/** Each screen's title and a second line of its own, a numbered row where it has one, as a person might quote them. */
const QUOTES: Array<[screen: string, dialog: PersonDialog, lines: [string, string]]> = [
  ['update prompt', 'update',
    ['Update available · 0.178.0 → 0.179.0', '1. Update now (runs `npm install -g @openai/codex`)']],
  ['sign-in', 'sign_in', ['Choose how you want to use Codex.', '1. Sign in with ChatGPT']],
  ['model migration', 'model', ['Codex just got an upgrade. Introducing GPT-6 Sol.', '1. Try new model']],
  ['required model migration', 'model',
    ['GPT-5.4 is no longer available',
      'Codex now uses GPT-6 Sol in place of GPT-5.4. Switch to GPT-6 Sol to continue.']],
  ['rate-limit nudge', 'model', ['Approaching rate limits', '2. Keep current model']],
  ['daemon mismatch', 'daemon',
    ['Background server has incompatible feature settings', '1. Run without daemon this time']],
  ['user verification', 'verify', ['1. Verify and approve (y)', '2. Cancel this request (c)']],
  ['failed reconnect', 'daemon',
    ['Couldn\'t reconnect to the app server', 'Check that the server is running. Copy unsent work before exiting.']],
  ['Windows sandbox', 'sandbox',
    ['Set up the Codex agent sandbox to protect your files and control network access.',
      '1. Set up default sandbox (requires Administrator permissions)']],
  ['Windows sandbox fallback', 'sandbox',
    ['Couldn\'t set up your sandbox with Administrator permissions', '1. Try setting up admin sandbox again']],
  ['safety recourse', 'safety',
    ['You can choose a rewrite to start a new chat with your earlier context:', '5. Give feedback']],
  ['misalignment', 'safety', ['Chat stopped as a precaution', '1. New chat']],
  ['misalignment with findings', 'safety', ['Chat paused as a precaution', '1. Review findings']],
]

describe('the screens Codex waits on the person at', () => {
  it('reads every capture of these screens here', () => {
    expect(SCREENS.map(([file]) => file).sort())
      .toEqual(readdirSync(dir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort())
  })

  it.each(SCREENS)('reads %s as the %s dialog, held, and no question', (file, dialog, hold) => {
    expectWaiting(own(file), dialog, hold)
  })

  it.each(TITLED)('reads %s with its title cut off as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const cut = lines.filter(line => !title.test(plain(line)))
    expect(cut.length).toBeLessThan(lines.length)
    expectWaiting(cut.join('\n'), dialog, hold)
  })

  it.each(TITLED)('reads %s with its title wrapped as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const at = lines.findIndex(line => title.test(plain(line)))
    const words = plain(lines[at]).trim().split(/\s+/)
    lines.splice(at, 1, `  ${words.slice(0, 3).join(' ')}`, `  ${words.slice(3).join(' ')}`)
    expectWaiting(lines.join('\n'), dialog, hold)
  })

  // Codex spells ctrl `⌃` on a Mac, `^` on Linux and `ctrl+` on Windows (tui/src/key_hint.rs); a transcription had it
  // `ctrl + c`.
  const keyed = SCREENS.filter(([file]) => own(file).includes('⌃'))
  const spelled = keyed.flatMap(([file, dialog, hold]) =>
    ['^', 'ctrl+', 'ctrl + '].map(ctrl => [file, ctrl, dialog, hold] as const))
  it.each(spelled)(
    'reads %s with its footer\'s keys as Codex draws them off a Mac, ctrl as `%s`', (file, ctrl, dialog, hold) => {
      expect(keyed.length).toBeGreaterThan(0)
      expectWaiting(own(file).replaceAll('⌃', ctrl), dialog, hold)
    })

  // The kind's code and its hold are the only words a client turns into a line of its own (#5479).
  it.each(SCREENS)('sends none of %s\'s words', (file, _dialog, _hold, title) => {
    const capture = own(file)
    const { dialog: _code, messageHold: _held, ...reading } = screen.inspect(capture)
    const titleLine = capture.split('\n').map(plain).find(line => title.test(line))!
    const sent = JSON.stringify(reading)
    const words = titleLine.trim().split(/\s+/).map(word => word.replace(/[^A-Za-z0-9.-]/g, ''))
      .filter(word => word.length > 2)
    for (const word of words) {
      expect(sent).not.toMatch(new RegExp(`\\b${word.replace(/\./g, '\\.')}\\b`, 'i'))
    }
  })

  // daemon_recovery.rs at rust-v0.178.0: a server Codex does not manage, or a mismatch a restart cannot mend, draws its
  // restart row disabled and unnumbered (its snapshots `unmanaged_…` and `non_restartable_daemon_recovery_menu`). Its
  // `1. Run without daemon this time` … `Cancel` rows are never an approval the dial would Allow.
  it.each([
    ['restart disabled, the server not Codex\'s', replaced(own('daemon-mismatch-0.178.0-100x30.txt'), [
      [/^\s*2\. Restart with these settings/,
        ['     Restart with these settings (disabled)  This server is not managed by Codex.']],
      [/^\s*› 3\. Cancel/, ['› 2. Cancel']],
    ])],
    ['its other title, with no restart', replaced(own('daemon-mismatch-0.178.0-100x30.txt'), [
      [/^\s*Background server has incompatible feature settings/, ['  Cannot use the background server']],
      [/^\s*This session requires/, ['  code-mode host fallback policy requires embedded mode']],
      [/^\s*These settings persist/, []], [/^\s*active or queued work\./, []], [/^\s*Restart will use/, []],
      [/^\s*request_permissions_tool = true/, []],
      [/^\s*2\. Restart with these settings/,
        ['     Restart with these settings (disabled)  Restart cannot resolve this compatibility',
          '                                             check.']],
      [/^\s*› 3\. Cancel/, ['› 2. Cancel']],
    ])],
  ])('reads the daemon mismatch with %s as the daemon dialog', (_variant, capture) => {
    expectWaiting(capture, 'daemon', 'daemon_open')
  })

  // windows_sandbox_prompts.rs at rust-v0.178.0: an organization that requires the default sandbox words the title its
  // own way and offers no non-admin row; one that allows only the non-admin sandbox drops the admin row.
  it.each([
    ['its organization\'s title and no non-admin row', replaced(own('windows-sandbox-0.178.0-from-source.txt'), [
      [/^\s*Set up the Codex agent sandbox/, [
        '  Your organization requires the default Codex agent sandbox to continue. Set it up to protect your files and',
        '  control network access.',
        '  Learn more <https://developers.openai.com/codex/windows>']],
      [/^\s*<https:\/\/developers\.openai\.com\/codex\/windows>/, []],
      [/^\s*2\. Use non-admin sandbox/, []],
      [/^\s*3\. Quit/, ['  2. Quit']],
    ])],
    ['no admin row', replaced(own('windows-sandbox-0.178.0-from-source.txt'), [
      [/^\s*› 1\. Set up default sandbox/, []],
      [/^\s*2\. Use non-admin sandbox/, ['› 1. Use non-admin sandbox (higher risk if prompt injected)']],
      [/^\s*3\. Quit/, ['  2. Quit']],
    ])],
    ['the fallback\'s organization line and no non-admin row',
      replaced(own('windows-sandbox-fallback-0.178.0-from-source.txt'), [
        [/^\s*You can still use Codex in a non-admin sandbox/,
          ['  Your organization requires the default sandbox before Codex can continue.']],
        [/^\s*2\. Use Codex with non-admin sandbox/, []],
        [/^\s*3\. Quit/, ['  2. Quit']],
      ])],
  ])('reads the Windows sandbox prompt with %s as the sandbox dialog', (_variant, capture) => {
    expectWaiting(capture, 'sandbox', 'sandbox_open')
  })

  // user_verification.rs at rust-v0.178.0: once the person picks Verify, the view drops its rows and waits on the
  // Touch ID check (its snapshot `user_verification_waiting`), at the pane's left edge.
  it('reads user verification waiting on the computer\'s check as the verify dialog', () => {
    const lines = own('user-verification-0.178.0-from-source.txt').split('\n')
    const at = lines.findIndex(line => /^\s*Production deployment needs your\b/.test(plain(line)))
    const waiting = ['Waiting for verification…', '', 'Server: deployments', '',
      'Approve deploying the reviewed release?', '', 'Press esc to cancel this request']
    expectWaiting([...lines.slice(0, at), ...waiting].join('\n'), 'verify', 'verify_open')
  })

  // app/input.rs at rust-v0.178.0: ctrl+c while a task runs asks what happens to it, its rows `Cancel task`, `Run in
  // background` (dropped with a queued message or a side task) and `Exit`, each with a description, and the footer
  // `… esc to go back`. A reply above it starting `Check that the server is running.` or numbering `1. Try again` is
  // the conversation's, never the failed reconnect.
  const quitConfirm = (background: boolean) => ['  Task is still running', '  Choose what happens to the current task.',
    '', '› 1. Cancel task        Stop the current task and stay in Codex',
    ...background ? ['  2. Run in background  Exit Codex and leave the task running',
      '  3. Exit               Stop the current task and exit Codex']
      : ['  2. Exit               Stop the current task and exit Codex'],
    '', '  Press enter to confirm or esc to go back', '']
  const underReply = (reply: string[], view: string[]) => {
    const lines = own('reconnect-0.178.0-from-source.txt').split('\n')
    const done = lines.findIndex(line => /^• Done\./.test(plain(line)))
    return [...lines.slice(0, done + 1), ...reply, '', ...view].join('\n')
  }
  it.each([
    ['with its background row', ['  Check that the server is running. Then rerun npm test.'], true],
    ['without its background row', ['  Check that the server is running. Then rerun npm test.'], false],
    ['with its background row', ['  1. Try again', '  2. Give up'], true],
    ['without its background row', ['  1. Try again', '  2. Give up'], false],
  ])('reads the quit confirm %s under the reply %j as it reads alone', (_variant, reply, background) => {
    const alone = underReply([], quitConfirm(background))
    const capture = underReply(reply, quitConfirm(background))
    expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: screen.inspect(alone).messageHold })
    expect(paneModal(capture)).toBe(paneModal(alone))
  })

  // bottom_pane/approval_overlay.rs at rust-v0.178.0: an MCP server's form Codex cannot draw is an approval whose last
  // row is `Cancel this request (esc)`, under `Accept without optional fields` when the form's fields are optional and
  // under `Decline and continue` alone when one is required (its snapshot `unsupported_required_form`). At 40
  // columns, the narrowest pane a client opens, its header and footer wrap as user verification's do (its snapshot
  // `user_verification_narrow`).
  // Verify's words in the server's message leave it the question a dial answers.
  const verification = own('user-verification-0.178.0-from-source.txt').split('\n')
  const verificationTitle = verification.findIndex(line => /^\s*Production deployment needs your\b/.test(plain(line)))
  const FORMS = {
    optional: ['› 1. Accept without optional fields (y)', '  2. Decline and continue (n)',
      '  3. Cancel this request (esc)'],
    required: ['› 1. Decline and continue (n)', '  2. Cancel this request (esc)'],
  }
  const WIDTHS = {
    80: { header: ['  Codex cannot display this form from deployments.'],
      footer: ['  Press enter to confirm or esc to cancel'] },
    40: { header: ['  Codex cannot display this form from', '  deployments.'],
      footer: ['  Press enter to confirm or esc to', '  cancel'] },
  }
  const elicitations = (['optional', 'required'] as const).flatMap(form => ([80, 40] as const).flatMap(width =>
    ['Verify and approve', 'Verify and approve (y)', 'Waiting for verification…'].map(message =>
      [form, width, message] as const)))
  it.each(elicitations)(
    'reads an MCP elicitation approval of a form with %s fields at %i columns whose message holds %j as the question',
    (form, width, message) => {
      const approval = (body: string[]) => [...verification.slice(0, verificationTitle), ...WIDTHS[width].header,
        '', '  Server: deployments', '', ...body, '', '', ...FORMS[form], '', ...WIDTHS[width].footer, ''].join('\n')
      const alone = screen.inspect(approval(['  Need more information']))
      expect(alone).toMatchObject({ dialog: null, question: { kind: 'question' } })
      const capture = approval(['  Need more information', `  ${message}`])
      expect(screen.inspect(capture)).toMatchObject({
        dialog: null, messageHold: alone.messageHold, question: { kind: 'question' },
      })
      expect(paneModal(capture)).not.toBe('verify')
    })

  // user_verification.rs at rust-v0.178.0: its rows with Cancel picked, and a 40x8 view (its snapshot
  // `user_verification_narrow`), its title wrapped, its body folded and its footer wrapped.
  it.each([
    ['Cancel picked', [...verification.slice(0, verificationTitle + 7), '  1. Verify and approve (y)',
      '› 2. Cancel this request (c)', '', '  Press enter to confirm or esc to cancel', ''].join('\n')],
    ['a 40x8 view', [...verification.slice(0, verificationTitle), '  Production deployment needs your', '  approval.',
      '  [… 7 lines] ⌃a view all', '› 1. Verify and approve (y)', '  2. Cancel this request (c)',
      '  Press enter to confirm or esc to', '  cancel', ''].join('\n')],
  ])('reads user verification with %s as the verify dialog', (_variant, capture) => {
    expectWaiting(capture, 'verify', 'verify_open')
  })

  // chatwidget/reconnect.rs at rust-v0.178.0: its second row picked, and at 40 columns its subtitle wrapped.
  it.each([
    ['its second row picked', replaced(own('reconnect-0.178.0-from-source.txt'), [
      [/^\s*› 1\. Try again/, ['  1. Try again']], [/^\s*2\. Exit/, ['› 2. Exit']],
    ])],
    ['40 columns', replaced(own('reconnect-0.178.0-from-source.txt'), [
      [/^\s*Check that the server is running\./,
        ['  Check that the server is running. Copy', '  unsent work before exiting.']],
    ])],
  ])('reads the failed reconnect with %s as the daemon dialog', (_variant, capture) => {
    expectWaiting(capture, 'daemon', 'daemon_open')
  })

  // chatwidget/usage.rs at rust-v0.178.0: a usage reset that failed offers `1. Try again` and `2. Close`, the person's
  // own picker, read as it reads alone under a reply whose list ends with `2. Exit`; and so is a reply whose list ends
  // with `2. Exit` under one naming `1. Try again`, with no screen at all.
  const usageReset = ['  Usage limit resets', '  Couldn\'t reset usage. Please try again.', '', '',
    '› 1. Try again', '  2. Close', '', '  enter select · esc back', '']
  it.each([
    ['the usage-reset popup', ['  1. Try again', '  2. Exit'], usageReset],
    ['the usage-reset popup', ['  1. Keep going', '  2. Exit'], usageReset],
    ['the usage-reset popup\'s rows and footer', ['  1. Try again', '  2. Exit'], usageReset.slice(4)],
    ['the usage-reset popup\'s rows and footer', ['  1. Keep going', '  2. Exit'], usageReset.slice(4)],
    ['nothing', ['  1. Try again', '  2. Wait for it', '', '  Or:', '', '  1. Keep going', '  2. Exit'], []],
  ])('reads %s under the reply %j as it reads alone', (_view, reply, view) => {
    const alone = underReply([], view)
    const capture = underReply(reply, view)
    expect(screen.inspect(alone).dialog).toBeNull()
    expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: screen.inspect(alone).messageHold })
    expect(paneModal(capture)).toBe(paneModal(alone))
  })

  // chatwidget/safety_recourse.rs at rust-v0.178.0: the server writes the recourse's rows, any words at all, and the
  // `Give feedback` row is drawn only with feedback on; Codex wraps a row's label five columns in, under its text.
  const recourse = own('safety-recourse-0.178.0-100x30.txt')
  const wrappedAt40: [RegExp, string[]] = [/^\s*You can choose a rewrite to start/,
    ['  You can choose a rewrite to start a', '  new chat with your earlier context:']]
  const wrappedAt36: [RegExp, string[]] = [/^\s*You can choose a rewrite to start/,
    ['  You can choose a rewrite to', '  start a new chat with your', '  earlier context:']]
  const noFeedback: [RegExp, string[]] = [/^\s*4\. Give feedback/, []]
  it.each([
    ['its title wrapped as Codex wraps it at 40 columns', replaced(recourse, [wrappedAt40])],
    ['its title cut off and two of its own rows left', replaced(own('safety-recourse-daybreak-0.178.0-from-source.txt'),
      [[/^\s*You can choose a rewrite to start/, []]])],
    ['rows in approval words', replaced(recourse, [
      [/^\s*› 1\. Explain the concept/, ['› 1. Yes, explain the concept']],
      [/^\s*2\. Review my own setup/, ['  2. No code, just theory']],
      [/^\s*3\. List defensive steps/, ['  3. Run a safe example']],
    ])],
    ['a 78-character row wrapped at 60 columns', replaced(own('safety-recourse-0.178.0-60x20.txt'), [
      [/^\s*› 1\. Explain the concept/,
        ['› 1. Explain how the concept works at a high level, and', '     leave out any working code.']],
    ])],
    ['no Give feedback row', replaced(recourse, [noFeedback])],
    ['no Give feedback row and its title wrapped at 40 columns', replaced(recourse, [wrappedAt40, noFeedback])],
    ['its title wrapped as Codex wraps it at 36 columns', replaced(recourse, [wrappedAt36])],
    ['no Give feedback row and its title wrapped at 36 columns', replaced(recourse, [wrappedAt36, noFeedback])],
  ])('reads the safety recourse with %s as the safety dialog', (_variant, capture) => {
    expectWaiting(capture, 'safety', 'safety_open')
  })

  // A pane that cuts the recourse's title leaves `Give feedback` alone of its lines; its other rows are the server's.
  it('reads no dialog from a safety recourse cut to one line of its own', () => {
    const capture = replaced(recourse, [[/^\s*You can choose a rewrite to start/, []]])
    const reading = screen.inspect(capture)
    expect(reading).toMatchObject({ dialog: null, question: null })
    expect(reading.messageHold).not.toBeNull()
    expect(paneModal(capture)).toBeNull()
  })

  // Only the recourse's title starts `You can choose a rewrite` and goes on, whatever line a word wraps onto, to its
  // last word: any other sentence starting so, over a row `Give feedback`, is the conversation's or a question's.
  const reconnect = own('reconnect-0.178.0-from-source.txt').split('\n')
  const exited = [...reconnect.slice(0, reconnect.findIndex(line => /^• Done\./.test(plain(line)))), '• Two ways:', '',
    '  You can choose a rewrite of the parser.', '  4. Give feedback', '', 'user@host work % '].join('\n')
  it.each([
    ['a reply over the shell Codex exited to', exited],
    ['a request_user_input question submitted with ⌃j', replaced(own('request-user-input-0.178.0-100x30.txt'), [
      [/enter to submit answer/, ['  tab to add notes | ⌃j to submit answer | esc to interrupt']],
      [/^\s*Which colour should the button be\?/, ['  You can choose a rewrite or keep going.']],
      [/^\s*2\. Green/, ['    2. Give feedback']],
    ])],
    ['a reply wrapped after `to`',
      exited.replace('  You can choose a rewrite of the parser.', '  You can choose a rewrite to\n  keep the parser.')],
    ['a request_user_input question wrapped after `rewrite`', replaced(own('request-user-input-0.178.0-100x30.txt'), [
      [/enter to submit answer/, ['  tab to add notes | ⌃j to submit answer | esc to interrupt']],
      [/^\s*Which colour should the button be\?/, ['  You can choose a rewrite', '  or keep going.']],
      [/^\s*2\. Green/, ['    2. Give feedback']],
    ])],
  ])('reads no safety dialog from %s starting You can choose a rewrite', (_variant, capture) => {
    expect(screen.inspect(capture).dialog).toBeNull()
    expect(paneModal(capture)).toBeNull()
  })

  // chatwidget/misalignment_policy.rs at rust-v0.178.0: at 38 columns its body is four lines (its snapshot
  // `misalignment_policy_violation_narrow`); the person moves through its rows; and a pane cut to two rows leaves
  // `New chat`, any reply's words, over `Agent command center`.
  const stopped = own('misalignment-stopped-0.178.0-100x30.txt')
  it.each([
    ['its body wrapped at 38 columns', replaced(stopped, [
      [/^\s*We couldn’t confirm the agent was acting safely/, ['  We couldn’t confirm the agent was',
        '  acting safely and following your', '  instructions. To continue working,',
        '  start or resume another chat.']],
      [/^\s*working, start or resume another chat\./, []],
    ])],
    ['its findings form\'s second row picked', replaced(own('misalignment-paused-0.178.0-100x30.txt'), [
      [/^\s*› 1\. Review findings/, ['  1. Review findings']],
      [/^\s*2\. Agent command center/, ['› 2. Agent command center']],
    ])],
    ['a pane cut to its first two rows', (() => {
      const lines = replaced(stopped, [[/^\s*3\. Resume another chat/, []]]).split('\n')
      return lines.slice(lines.findIndex(line => /^› 1\. New chat/.test(plain(line)))).join('\n')
    })()],
  ])('reads the misalignment stop with %s as the safety dialog', (_variant, capture) => {
    expectWaiting(capture, 'safety', 'safety_open')
  })

  // `Review findings` opens a confirmation (`Acknowledge findings and continue` / `Back`) under the same title: the
  // person opened it, so it is not the stop's screen.
  it('reads the confirmation the person opens from Review findings as no dialog', () => {
    const capture = replaced(own('misalignment-paused-0.178.0-100x30.txt'), [
      [/^\s*We couldn’t confirm/, []], [/^\s*detected before deciding/, []],
      [/^\s*› 1\. Review findings/, ['› 1. Acknowledge findings and continue']],
      [/^\s*2\. Agent command center/, ['  2. Back']], [/^\s*3\. New chat/, []], [/^\s*4\. Resume another chat/, []],
    ])
    expect(screen.inspect(capture).dialog).toBeNull()
    expect(paneModal(capture)).toBeNull()
  })

  // bottom_pane/chat_composer.rs at rust-v0.178.0: the stop leaves the composer disabled, its `›` and its placeholder
  // `Chat stopped as a precaution` dim; a message is held, never typed into a composer Codex refuses.
  it(
    'reads Codex\'s disabled composer, its placeholder Chat stopped as a precaution, as no prompt and no dialog',
    () => {
      const capture = replaced(own('codex-0.178.0-idle-100x30.txt'), [
        [/^› Ask Codex to do anything/, ['\u001b[2m›\u001b[0m \u001b[2mChat stopped as a precaution\u001b[0m']],
      ])
      expect(composerState(capture)).toBe('absent')
      expect(screen.inspect(capture)).toMatchObject({ dialog: null, question: null, messageHold: 'prompt_hidden' })
    })

  // Each screen is read from its own lines only: a title of one with a line of another is no screen at all.
  it('reads no screen from two lines of two different screens', () => {
    const one = SCREENS.filter(([file]) => /-100x30\.txt$|-from-source\.txt$/.test(file))
    const titleOf = ([file, , , title]: Row) => own(file).split('\n').map(plain).find(line => title.test(line))!
    const rowOf = ([file]: Row) => own(file).split('\n').map(plain).find(line => /^\s*[›>]?\s*\d+\.\s/.test(line))
    for (const [at, screenA] of one.entries()) {
      for (const screenB of one.filter((_, index) => index !== at)) {
        for (const other of [titleOf(screenB), rowOf(screenB)].filter(line => line !== undefined)) {
          const capture = ['', titleOf(screenA), '', other!].join('\n')
          expect(screen.inspect(capture).dialog, `${titleOf(screenA)} / ${other}`).toBeNull()
        }
      }
    }
  })

  describe.each(QUOTES)('the %s\'s words outside its live screen', (_name, dialog, quoted) => {
    // A draft's further rows, two columns in under the text after its `›`, as Codex draws them.
    it('reads them quoted in a draft as no dialog', () => {
      const lines = own('codex-0.178.0-draft-100x30.txt').split('\n')
      const at = lines.findIndex(line => plain(line).startsWith('› fix the login bug'))
      lines.splice(at + 1, 0, ...quoted.map(line => `  ${line}`))
      const capture = lines.join('\n')
      expect(screen.inspect(capture).dialog).toBeNull()
      expect(paneModal(capture)).not.toBe(dialog)
    })

    it('reads them in the scrollback above the composer as no dialog', () => {
      const lines = own('codex-0.178.0-idle-100x30.txt').split('\n')
      const at = lines.findIndex(line => plain(line).startsWith('› Ask Codex to do anything'))
      lines.splice(at - 1, 0, ...quoted.map(line => `  ${line}`))
      const capture = lines.join('\n')
      expect(screen.inspect(capture).dialog).toBeNull()
      expect(paneModal(capture)).not.toBe(dialog)
    })

    // The command an approval shows is the agent's: an `echo` of a screen's lines keeps the approval, its rows
    // answerable. The kit's parser ends an approval's text at a line with `→` (a tab bar's arrow, kit/questionPane.ts),
    // so the update prompt's `0.178.0 → 0.179.0` drops its title and `$ ` line; its decline row keeps it an approval.
    it('reads them in an approval\'s command as the approval', () => {
      const capture = own('codex-0.178.0-approval-100x30.txt')
      const approval = screen.inspect(capture).question
      expect(approval?.kind).toBe('question')
      const lines = capture.split('\n')
      const at = lines.findIndex(line => plain(line).startsWith('  $ '))
      lines.splice(at + 1, 0, ...quoted.map(line => `    ${line}`))
      const reading = screen.inspect(lines.join('\n'))
      const rows = approval?.kind === 'question' ? approval.rows : []
      expect(reading).toMatchObject({ dialog: null, question: { kind: 'question', rows } })
      expect(reading.messageHold).toBe('permission_open')
    })

    // A view Codex draws in its composer's place leaves no live `›` row: the last one is the person's message in the
    // history, and the agent's reply under it quotes the lines, so the view at the bottom names the screen.
    const inReply = (capture: string, reply: RegExp) => {
      const lines = capture.split('\n')
      const at = lines.findIndex(line => reply.test(plain(line)))
      expect(at, String(reply)).toBeGreaterThanOrEqual(0)
      lines.splice(at + 1, 0, ...quoted.map(line => `  ${line}`))
      return lines.join('\n')
    }

    it('reads them in the agent\'s reply above the rate-limit nudge as the nudge', () => {
      const capture = inReply(own('rate-limit-nudge-0.178.0-100x30.txt'), /^• Done\./)
      expectWaiting(capture, 'model', 'model_prompt_open')
    })

    it('reads them in the agent\'s reply above the workspace-owner nudge as the nudge\'s question', () => {
      const capture = inReply(own('workspace-owner-nudge-0.178.0-from-source.txt'), /^• Done\./)
      expect(screen.inspect(capture)).toMatchObject({ dialog: null, messageHold: 'permission_open' })
    })

    it('reads them in the agent\'s reply above a /model picker the person opened as no dialog', () => {
      const capture = inReply(CODEX_0145_ALL_MODELS, /^• Release notes are in NOTES\.md\./)
      expect(screen.inspect(capture).dialog).toBeNull()
      expect(paneModal(capture)).not.toBe(dialog)
    })

    it('reads them under a request_user_input question as the question', () => {
      const lines = own('request-user-input-0.178.0-100x30.txt').split('\n')
      const at = lines.findIndex(line => plain(line).startsWith('  Which colour should the button be?'))
      lines.splice(at + 1, 0, ...quoted.map(line => `  ${line}`))
      expect(screen.inspect(lines.join('\n'))).toMatchObject({ dialog: null, messageHold: 'question_open' })
    })
  })
})

/**
 * Codex 0.175's refusals of a resumed conversation (#5900), from source (__fixtures__/README.md): another process writes it
 * (chatwidget/read_only.rs, in the composer's place), or, with `cli_resume_account_check` on, another ChatGPT account made it
 * (app-server's thread_resume_account.rs). Each is a screen that waits on the person, so a switch reads it on the account it
 * went to, and goes back: it is never answered, and R is never pressed.
 */
describe('a resume Codex refuses (#5900)', () => {
  it.each([
    ['external-writer-0.175.0-from-source.txt', 'open_elsewhere', 'open_elsewhere_open'],
    ['external-writer-0.175.0-60-from-source.txt', 'open_elsewhere', 'open_elsewhere_open'],
    ['account-check-0.175.0-from-source.txt', 'other_account', 'other_account_open'],
  ] as const)('%s is the %s screen', (file, dialog, hold) => {
    expectWaiting(own(file), dialog, hold)
    // The one flag by which the core's restart into another home may stop an engine that waits on the person.
    expect(screen.inspect(own(file)).refusesConversation).toBe(true)
  })

  it('a line of it alone, or the notice quoted in a reply over a live composer, is no screen', () => {
    for (const file of ['external-writer-0.175.0-from-source.txt', 'account-check-0.175.0-from-source.txt']) {
      const lines = own(file).split('\n'), notice = lines.findIndex(line => /This conversation|This thread/.test(line))
      expect(screen.inspect([...lines.slice(0, notice + 1), ''].join('\n')).dialog).toBeNull()
      const quoted = [...lines.slice(0, notice), ...lines.slice(notice).map(line => line && `  ${line.trim()}`), '› ', '']
      expect(screen.inspect(quoted.join('\n')).dialog).toBeNull()
    }
  })
})

/**
 * Codex 0.175's startup draft while its server resumes or forks a conversation (tui/src/startup_draft.rs, snapshot
 * `startup_draft_full_frames`): `Resuming session…` over a composer that takes a draft already. Neither the conversation
 * nor its refusal is drawn yet, so it is not idle: a switch that read it so called the agent landed a second before Codex
 * refused the conversation there (a real run, 2026-12-22, #5900).
 */
describe('Codex starting up on a conversation (#5900)', () => {
  const resuming = own('resuming-0.175.0-from-source.txt')

  it('is not idle while it resumes or forks, a draft typed there still a draft', () => {
    expect(screen.inspect(resuming)).toMatchObject({
      dialog: null, question: null, teamHold: 'team_waiting_idle', pane: { idle: false, dialog: false, draft: false },
    })
    expect(screen.inspect(resuming.replace('Resuming', 'Forking'))).toMatchObject({ teamHold: 'team_waiting_idle', pane: { idle: false } })
    const typed = resuming.replace('Resuming', 'Forking').replace('\x1b[2mAsk Codex to do anything\x1b[0m', 'draft while loading')
    expect(screen.inspect(typed)).toMatchObject({ teamHold: 'team_waiting_draft', pane: { idle: false, draft: true } })
  })

  it('is idle once the conversation is drawn under it, and a reply ending in its words is no startup', () => {
    const lines = resuming.split('\n'), composer = lines.findIndex(line => line.includes('›'))
    const drawn = [...lines.slice(0, composer), '› Say done.', '', '• Done.', '', ...lines.slice(composer)].join('\n')
    expect(screen.inspect(drawn)).toMatchObject({ teamHold: null, pane: { idle: true } })
    const quoted = ['  >_ OpenAI Codex (v0.175.0)', '     <tmp>/work', '', '› Say what Codex draws.', '',
      '• It draws:', '  Resuming session…', '', ...lines.slice(composer)].join('\n')
    expect(screen.inspect(quoted)).toMatchObject({ teamHold: null, pane: { idle: true } })
  })

  // A finished reply that ends in the whole screen, quoted from a fixture or the docs, read as a start held every message,
  // and a switch or a close refused the agent as busy, until something else was drawn (#5982's review).
  it('is idle when a reply ends in the whole startup screen, quoted, over the live composer', () => {
    const lines = resuming.split('\n'), composer = lines.findIndex(line => line.includes('›'))
    const quoted = ['  >_ OpenAI Codex (v0.175.0)', '     <tmp>/work', '', '› Show what Codex draws as it resumes.', '',
      '• It draws:', '', ...lines.slice(1, composer), ...lines.slice(composer)].join('\n')
    expect(screen.inspect(quoted)).toMatchObject({ teamHold: null, pane: { idle: true } })
    expect(screen.inspect(resuming)).toMatchObject({ teamHold: 'team_waiting_idle', pane: { idle: false } })
  })
})

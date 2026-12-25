import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isMessageHold, messageHold, messageHoldText, messageBehindText, messageChangedText, messageStillWaitsText, messageWaitsText, messageWithheldText, passingHold, pictureFailedText, type MessageHold } from './messageHold.js'
import {
  CLAUDE_PROMPT, CLAUDE_REWIND_CONFIRM, CLAUDE_REWIND_LIST, CODEX_BROWSING_FULLSCREEN, CODEX_BROWSING_SCROLLBACK, CODEX_PROMPT,
} from './__fixtures__/rewindPickers.js'
import * as TAKEOVER from './__fixtures__/takeoverScreens.js'
import { screen as claudeScreen } from '../engines/claude/screen.js'
import { screen as codexScreen } from '../engines/codex/screen.js'
import { inspectCloseActivity } from './closeAgentService.js'
import { CODEX_PARAGRAPH_DRAFT } from './__fixtures__/codexParagraphDraft.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
/** Claude Code 2.1.351 asking about the one server a project's `.mcp.json` names, as captured (#5622). */
const CLAUDE_MCP_APPROVE = readFileSync(new URL('../engines/claude/__fixtures__/mcp-approve-one-2.1.351-100x30.txt', import.meta.url), 'utf8')
const RULE = '─'.repeat(100)
/** Codex 0.178.0's update, model and sign-in screens, as captured (#5623). */
const codexCapture = (name: string) =>
  readFileSync(new URL(`../engines/codex/__fixtures__/${name}-0.178.0-100x30.txt`, import.meta.url), 'utf8')
const UPDATE_0178 = codexCapture('update-prompt')
const MODEL_MIGRATION_0178 = codexCapture('model-migration')
const SIGN_IN_0178 = codexCapture('sign-in')

/**
 * Claude Code's transcript view (ctrl+o), as 2.1.289 draws it: the conversation, its prompt hidden, and
 * a footer row under a dim rule: `Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all`,
 * `verbose` on the right.
 */
const CLAUDE_TRANSCRIPT = [
  '\u001b[38;5;239m\u001b[48;5;237m❯ \u001b[38;5;231mfix the login bug\u001b[39m\u001b[49m',
  '',
  '\u001b[38;5;246m⏺\u001b[39m Fixed: the session cookie was never refreshed.',
  '',
  `\u001b[2m${RULE}\u001b[0m`,
  '  \u001b[2mShowing detailed transcript · ctrl+o to toggle · ctrl+e to show all\u001b[0m                     \u001b[2mverbose \u001b[0m',
].join('\n')

/**
 * Codex's model picker, as the runtime profile spec has it (runtimeProfileController.spec.ts): a menu
 * where Enter picks the highlighted model. One that the question reader also reads, as Claude Code's
 * menus with a numbered footer are, is held as a question, the way the app shows it.
 */
const CODEX_MODEL_MENU = 'Select Model and Effort\n› 1. gpt-5.6-sol (current)\n  2. gpt-5.6-terra'

describe('what a message is not typed into', () => {
  it('is a permission prompt, in Claude Code, Codex and every engine whose prompt the daemon reads', () => {
    for (const [engine, name] of [['claude', 'permission-claude.txt'], ['claude', 'permission-claude-edit.txt'], ['claude', 'permission-claude-plan.txt'],
      ['codex', 'permission-codex.txt'], ['commandcode', 'permission-commandcode.txt'], ['cursor', 'permission-cursor.txt'],
      ['hermes', 'permission-hermes.txt'], ['copilot', 'permission-copilot.txt']] as const) {
      expect(messageHold(engine, fixture(name)), name).toBe('permission_open')
    }
  })

  it('is a permission prompt whose rows wrapped in a narrow pane, read by its question alone', () => {
    // Ink wraps a long row onto a line of its own, which ends the run of numbered rows the prompt is
    // otherwise read by. Claude Code's edit, write and fetch prompts then went unseen, and the Enter
    // after the paste approved the edit.
    const edit = fixture('permission-claude-edit.txt').replace('Yes, allow all edits during this session ', 'Yes, allow all edits during this\n      session ')
    expect(edit).not.toBe(fixture('permission-claude-edit.txt'))
    expect(messageHold('claude', edit)).toBe('permission_open')
    const fetch = [
      '\u001b[38;5;239m❯ \u001b[38;5;231msummarise https://example.com\u001b[39m',
      '',
      '⏺ Fetch(https://example.com)',
      RULE,
      ' Fetch',
      '   https://example.com',
      ' Do you want to allow Claude to fetch this content?',
      ' ❯ 1. Yes',
      '   2. Yes, and don\u2019t ask again for',
      '      example.com',
      '   3. No, and tell Claude what to do differently',
      '      (esc)',
    ].join('\n')
    expect(messageHold('claude', fetch)).toBe('permission_open')
    const plan = fixture('permission-claude-plan.txt')
    expect(messageHold('claude', plan)).toBe('permission_open')
  })

  it('is not a numbered list in the output of a turn at work, over its spinner', () => {
    const working = [
      '❯ tidy up the release script',
      '',
      '⏺ Here is the plan:',
      '  1. Run the existing tests first',
      '  2. Rename the helper',
      '  3. Stop publishing the debug build',
      '',
      '✻ Pondering… (12s · ↓ 1.2k tokens · esc to interrupt)',
      '',
      RULE, '❯ ', RULE, '  ? for shortcuts',
    ].join('\n')
    expect(messageHold('claude', working)).toBeNull()
    const codex = ['› tidy up the release script', '', '• Plan:', '  1. Run the existing tests first', '  2. Stop publishing the debug build', '', '◦ Working (5s • esc to interrupt)', '', '\u001b[1m›\u001b[0m ', '', '  ? for shortcuts'].join('\n')
    expect(messageHold('codex', codex)).toBeNull()
  })

  it('is not a draft or an echo that asks a question of its own', () => {
    expect(messageHold('claude', CLAUDE_PROMPT.replace('Try "fix lint errors"', 'Do you want to add tests? Would you like to proceed?'))).toBeNull()
    const answered = [
      '❯ Do you want to rename the module?',
      '',
      '⏺ Renamed it. Do you want to run the tests too?',
      RULE,
      '❯ ',
      RULE,
      '  ? for shortcuts',
    ].join('\n')
    expect(messageHold('claude', answered)).toBeNull()
  })

  it('is a question, which is answered through its own path', () => {
    for (const [engine, name] of [['claude', 'question-single.txt'], ['claude', 'question-multi.txt'], ['codex', 'question-codex.txt']] as const) {
      expect(messageHold(engine, fixture(name)), name).toBe('question_open')
    }
  })

  it('is, in Claude Code and Codex, a menu, a picker for a point to rewind to, or Claude Code\'s transcript view', () => {
    expect(messageHold('codex', CODEX_MODEL_MENU)).toBe('menu_open')
    expect(messageHold('claude', CLAUDE_REWIND_LIST)).toBe('rewind_picker_open')
    // In a pane narrower than its body line, which wraps.
    const narrow = CLAUDE_REWIND_LIST.replace(' Restore the code and/or conversation to the point before', ' Restore the code and/or conversation to\n the point before')
    expect(narrow).not.toBe(CLAUDE_REWIND_LIST)
    expect(messageHold('claude', narrow)).toBe('rewind_picker_open')
    expect(messageHold('claude', CLAUDE_REWIND_CONFIRM)).toBe('rewind_picker_open')
    expect(messageHold('codex', CODEX_BROWSING_FULLSCREEN)).toBe('rewind_picker_open')
    expect(messageHold('codex', CODEX_BROWSING_SCROLLBACK)).toBe('rewind_picker_open')
    expect(messageHold('claude', CLAUDE_TRANSCRIPT)).toBe('transcript_open')
    // With a dialog waiting behind it, and the footer cut short by a narrow pane.
    expect(messageHold('claude', CLAUDE_TRANSCRIPT.replace('Showing detailed', 'dialog waiting · Showing detailed'))).toBe('transcript_open')
    expect(messageHold('claude', CLAUDE_TRANSCRIPT.replace(/Showing detailed transcript ·.*/, 'Showing detailed transcript · ctrl+o to tog…'))).toBe('transcript_open')
  })

  it('is not a ready composer, a turn at work, an unreadable pane, or the MCP boot notice, which takes typing', () => {
    expect(messageHold('claude', CLAUDE_PROMPT)).toBeNull()
    expect(messageHold('codex', CODEX_PROMPT)).toBeNull()
    expect(messageHold('claude', `✶ Thinking… (esc to interrupt)\n${CLAUDE_PROMPT}`)).toBeNull()
    expect(messageHold('claude', `${CLAUDE_PROMPT}\n  Starting MCP servers (1/3)…`)).toBeNull()
    // The conversation's own words are not the view's footer, nor a menu.
    expect(messageHold('claude', `⏺ Showing detailed transcript is what ctrl+o does.\n${CLAUDE_PROMPT}`)).toBeNull()
    // Another engine's screen is read only for its prompts: a menu or a view it may draw is its own.
    expect(messageHold('cursor', CODEX_MODEL_MENU)).toBeNull()
    expect(messageHold('cursor', CLAUDE_TRANSCRIPT)).toBeNull()
  })
})

describe('the engines\' own screens that take the composer\'s place', () => {
  it('holds a message back from each one, where its Enter would do something else or it would be lost', () => {
    const expected: Record<keyof typeof TAKEOVER, MessageHold> = {
      CODEX_TRUST_PROMPT: 'trust_open',
      CODEX_TRUST_PROMPT_0147: 'trust_open',
      CODEX_HISTORY_SEARCH: 'search_open',
      CODEX_TRANSCRIPT_FIND: 'search_open',
      CODEX_TRANSCRIPT_OVERLAY: 'transcript_open',
      CLAUDE_HISTORY_SEARCH: 'search_open',
      CLAUDE_HISTORY_SEARCH_NO_MATCH: 'search_open',
      CLAUDE_TRUST_PROMPT: 'trust_open',
      CLAUDE_SIGN_IN: 'sign_in_open',
      CLAUDE_ACCOUNT_PROMPT: 'account_open',
    }
    for (const [name, hold] of Object.entries(expected)) {
      const engine = name.startsWith('CLAUDE') ? 'claude' : 'codex'
      expect(messageHold(engine, TAKEOVER[name as keyof typeof TAKEOVER]), name).toBe(hold)
    }
    expect(messageHold('codex', UPDATE_0178)).toBe('update_prompt_open')
    expect(messageHold('codex', MODEL_MIGRATION_0178)).toBe('model_prompt_open')
    expect(messageHold('codex', SIGN_IN_0178)).toBe('sign_in_open')
  })

  it('reads Claude Code\'s question about an inherited MCP server as the person\'s to answer, never as a draft', () => {
    // What `harness wait` and `close` read: a harness at it needs the person, and has no conversation yet.
    const reading = claudeScreen.inspect(CLAUDE_MCP_APPROVE)
    // A dialog before anything a composer holds, as at the folder's trust: its `❯` row is no draft to wait on.
    expect(reading.pane).toMatchObject({ dialog: true, idle: false })
    expect(reading.teamHold).toBe('team_waiting_user')
    expect(inspectCloseActivity({ engine: 'claude', sessionId: '', transcriptPath: null, boundAt: null, launch: null, resumeOnly: false } as never, reading, undefined, false)).toBe('needs_input')
  })

  it('names the dialog that waits on the person by its kind, and no other screen (#5479)', () => {
    const kind = (name: keyof typeof TAKEOVER) => (name.startsWith('CLAUDE') ? claudeScreen : codexScreen).inspect(TAKEOVER[name]).dialog
    expect(kind('CLAUDE_ACCOUNT_PROMPT')).toBe('account')
    expect(kind('CLAUDE_TRUST_PROMPT')).toBe('trust')
    // A question about trusting what the folder brings: held as trust, and the person answers it.
    expect(claudeScreen.inspect(CLAUDE_MCP_APPROVE).dialog).toBe('trust')
    expect(kind('CLAUDE_SIGN_IN')).toBe('sign_in')
    expect(codexScreen.inspect(SIGN_IN_0178).dialog).toBe('sign_in')
    expect(kind('CODEX_TRUST_PROMPT')).toBe('trust')
    expect(kind('CODEX_TRUST_PROMPT_0147')).toBe('trust')
    expect(codexScreen.inspect(UPDATE_0178).dialog).toBe('update')
    expect(codexScreen.inspect(MODEL_MIGRATION_0178).dialog).toBe('model')
    for (const name of ['CLAUDE_HISTORY_SEARCH', 'CLAUDE_HISTORY_SEARCH_NO_MATCH', 'CODEX_HISTORY_SEARCH', 'CODEX_TRANSCRIPT_FIND', 'CODEX_TRANSCRIPT_OVERLAY'] as const) {
      expect(kind(name), name).toBeNull()
    }
    // Rewind, a view, a menu and a ready prompt are the person's own doing, not a dialog that waits on them.
    expect(claudeScreen.inspect(CLAUDE_REWIND_LIST).dialog).toBeNull()
    expect(claudeScreen.inspect(CLAUDE_TRANSCRIPT).dialog).toBeNull()
    expect(codexScreen.inspect(CODEX_MODEL_MENU).dialog).toBeNull()
    expect(claudeScreen.inspect(CLAUDE_PROMPT).dialog).toBeNull()
  })

  it('reads Claude Code\'s account dialog as the person\'s, never as a question, with none of its words (#5479)', () => {
    const reading = claudeScreen.inspect(TAKEOVER.CLAUDE_ACCOUNT_PROMPT)
    // Read as a question, its options would be offered for a Reply, with the accounts on them.
    expect(reading.question).toBeNull()
    expect(reading).toMatchObject({ messageHold: 'account_open', dialog: 'account', teamHold: 'team_waiting_user', pane: { dialog: true, idle: false } })
    expect(JSON.stringify(reading)).not.toMatch(/<account>|Change login|another account/)
  })

  // The fixture is transcribed from a screenshot, its rows unnumbered. Drawn with numbered rows over a select footer, as
  // Claude Code draws its questions, the shared parser reads a question: its words and rows, the accounts, would go to
  // the dial, the windows and the phone.
  it('reads the account dialog as the person\'s however its rows are drawn, never as a question (#5479)', () => {
    const numbered = TAKEOVER.CLAUDE_ACCOUNT_PROMPT
      .replace('Exit Claude Code', '1. Exit Claude Code').replace('   Change login', '   2. Change login')
      .replace('   Copy to', '   3. Copy to').replace('   Continue, and', '   4. Continue, and')
      .replace('enter to confirm · esc to exit', 'Enter to confirm · Esc to exit')
    const reading = claudeScreen.inspect(numbered)
    expect(reading.question).toBeNull()
    expect(reading).toMatchObject({ messageHold: 'account_open', dialog: 'account', teamHold: 'team_waiting_user' })
    expect(JSON.stringify(reading)).not.toMatch(/<account>|Change login|another account/)
  })

  // Under 40 columns its title wraps, and a pane too short for it cuts its top, as Claude Code's fullscreen renderer cuts a
  // dialog taller than its pane: read as a question, `Logged in as <account>` was its words and the accounts its rows.
  it('reads the account dialog as the person\'s with its title wrapped or cut off, never as a question (#5479)', () => {
    const lines = (s: string) => s.split('\n')
    const numbered = TAKEOVER.CLAUDE_ACCOUNT_PROMPT
      .replace('Exit Claude Code', '1. Exit Claude Code').replace('   Change login', '   2. Change login')
      .replace('   Copy to', '   3. Copy to').replace('   Continue, and', '   4. Continue, and')
      .replace('enter to confirm · esc to exit', 'Enter to confirm · Esc to exit')
    for (const drawn of [TAKEOVER.CLAUDE_ACCOUNT_PROMPT, numbered]) {
      const screens = {
        wrapped: drawn.replace('This session belongs to another account', 'This session belongs to another\n account'),
        untitled: lines(drawn).filter((line) => !line.includes('This session belongs')).join('\n'),
        cut: lines(drawn).slice(lines(drawn).findIndex((line) => line.includes('Logged in as'))).join('\n'),
        rows: lines(drawn).slice(lines(drawn).findIndex((line) => line.includes('Exit Claude Code'))).join('\n'),
      }
      for (const [name, capture] of Object.entries(screens)) {
        const reading = claudeScreen.inspect(capture)
        expect(reading.question, name).toBeNull()
        expect(reading, name).toMatchObject({ messageHold: 'account_open', dialog: 'account', teamHold: 'team_waiting_user' })
        expect(JSON.stringify(reading), name).not.toMatch(/<account>|Change login|another account/)
      }
    }
  })

  it('reads a question with one of the account dialog\'s rows as the question it is (#5479)', () => {
    const asked = [
      ' Which login should the app keep?',
      '',
      ' ❯ 1. Change login',
      '   2. Keep the old one',
      '',
      ' Enter to select · ↑/↓ to navigate · Esc to cancel',
    ].join('\n')
    expect(claudeScreen.inspect(asked)).toMatchObject({
      dialog: null, messageHold: 'question_open', question: { kind: 'question', question: 'Which login should the app keep?' },
    })
  })

  it('is not fooled by the account dialog\'s words in the conversation (#5479)', () => {
    const said = `⏺ It said: This session belongs to another account\n⏺ Then: Change login\n${CLAUDE_PROMPT}`
    expect(claudeScreen.inspect(said)).toMatchObject({ dialog: null, messageHold: null })
    // Answered, the composer back under it, it is no longer open.
    expect(claudeScreen.inspect(`${TAKEOVER.CLAUDE_ACCOUNT_PROMPT}\n${CLAUDE_PROMPT}`)).toMatchObject({ dialog: null, messageHold: null })
  })

  it('is not fooled by their words in the conversation, above a ready composer', () => {
    // The conversation can say anything; the screens are matched on their own rows and footers.
    // (The pager's header counts only as the top row of the screen, which is the pager's own.)
    const said = [
      '• Its transcript pager has this header:',
      '/ T R A N S C R I P T',
      '  reverse-i-search: is what ctrl+r shows',
      'Find: the cookie bug',
      '  Update available · 0.160.0 → 0.161.0',
      '› 1. Update now (runs `npm install -g @openai/codex`)',
      '  Trust this folder? Codex can read, edit, and run files here, it said.',
      '› 1. Try new model',
      '› 1. Sign in with ChatGPT',
    ].join('\n')
    expect(messageHold('codex', `${said}\n\n${CODEX_PROMPT}`)).toBeNull()
    const claudeSaid = [
      '⏺ search prompts: is what ctrl+r shows',
      '  Quick safety check: Is this a project you created or one you trust?',
      '  Select login method:',
    ].join('\n')
    expect(messageHold('claude', `${claudeSaid}\n${CLAUDE_PROMPT}`)).toBeNull()
    // A startup question answered, the composer below it, is no longer open.
    expect(messageHold('codex', `${TAKEOVER.CODEX_TRUST_PROMPT}\n\n${CODEX_PROMPT}`)).toBeNull()
    expect(messageHold('codex', `${UPDATE_0178}\n\n${CODEX_PROMPT}`)).toBeNull()
    expect(messageHold('claude', `${TAKEOVER.CLAUDE_TRUST_PROMPT}\n${CLAUDE_PROMPT}`)).toBeNull()
    expect(messageHold('claude', `${CLAUDE_MCP_APPROVE}\n${CLAUDE_PROMPT}`)).toBeNull()
    expect(messageHold('claude', `⏺ It said: New MCP server found in this project: argent\n  ❯ Continue without using this MCP server, it said\n${CLAUDE_PROMPT}`)).toBeNull()
    expect(messageHold('claude', `${TAKEOVER.CLAUDE_SIGN_IN}\n${CLAUDE_PROMPT}`)).toBeNull()
    // Another engine's pane is not read for them.
    expect(messageHold('cursor', UPDATE_0178)).toBeNull()
    expect(messageHold('cursor', TAKEOVER.CLAUDE_HISTORY_SEARCH)).toBeNull()
  })
})

describe('anything but the engine\'s own composer, for Claude Code and Codex', () => {
  it('is refused: a screen never seen, a popup over the composer, a pane not drawn yet or not read', () => {
    // Claude Code's settings (/config), which the daemon has no name for.
    expect(messageHold('claude', `${'─'.repeat(80)}\n Settings:  Status  Config  Usage\n\n ⌕ Search settings…\n\n ❯ Auto-compact   true\n\n Enter/Space to change · Esc to close`)).toBe('prompt_hidden')
    // Codex's agent command center.
    expect(messageHold('codex', '  Agent command center\n  › ○ Task 12      Inactive\n    ○ Task 11      Inactive\n\n  ? help  esc back  ↑/↓ move  enter open')).toBe('prompt_hidden')
    expect(messageHold('codex', ['  /model     choose what model', '\u001b[1;7m› /memories  configure memory\u001b[0m', '', '\u001b[1m›\u001b[0m /m', '', '  ? for shortcuts'].join('\n'))).toBe('popup_open')
    expect(messageHold('claude', '')).toBe('prompt_hidden')
    expect(messageHold('claude', null)).toBe('screen_unreadable')
    expect(messageHold('codex', null)).toBe('screen_unreadable')
    // Another engine is read for its prompts only: an unknown screen or an unread pane is typed into as before.
    expect(messageHold('cursor', '')).toBeNull()
    expect(messageHold('cursor', null)).toBeNull()
  })

  it('is not a message in paragraphs, typed into a Codex that does not shade its composer: its Enter is pressed', () => {
    expect(messageHold('codex', CODEX_PARAGRAPH_DRAFT)).toBeNull()
    expect(messageHold('codex', CODEX_PARAGRAPH_DRAFT.replace('\n\n  \u001b[2mgpt-6', '\n\n  1. Yes\n  2. No\n\n  \u001b[2mgpt-6'))).toBe('prompt_hidden')
  })

  it('waits a little for the passing ones, an engine starting or a pane read once in vain, before refusing', () => {
    expect(['prompt_hidden', 'screen_unreadable'].every(passingHold)).toBe(true)
    expect(['permission_open', 'popup_open', 'menu_open', 'team_waiting_user'].some(passingHold)).toBe(false)
  })
})

describe('what the person is told', () => {
  const holds: MessageHold[] = ['permission_open', 'question_open', 'menu_open', 'rewind_picker_open', 'transcript_open',
    'search_open', 'trust_open', 'update_prompt_open', 'model_prompt_open', 'sign_in_open', 'popup_open', 'prompt_hidden', 'screen_unreadable']

  it('names the engine, what is open, and exactly what lets the message through', () => {
    expect(holds.map((hold) => messageHoldText('claude', hold))).toEqual([
      'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.',
      'Claude Code is asking you a question. Answer it first, in the app or in its terminal, then send the message again.',
      'Claude Code has a menu open, where Enter would pick from it. Close it with Esc in its terminal, then send the message again.',
      'Claude Code has its Rewind menu open, where Enter would pick a point to rewind to. Close it with Esc in its terminal, then send the message again.',
      'Claude Code is showing its transcript (ctrl+o), where a message is not typed. Close it with Esc in its terminal, then send the message again.',
      'Claude Code is searching its prompt history (ctrl+r), where Enter would send an earlier prompt. Close it with ctrl+c in its terminal, then send the message again.',
      'Claude Code is asking whether to trust this folder, an MCP server it brings or files it imports. Answer it in its terminal, then send the message again.',
      'Claude Code is asking whether to update. Answer it in its terminal, then send the message again.',
      'Claude Code is asking whether to switch to a new model. Answer it in its terminal, then send the message again.',
      'Claude Code is asking how to sign in. Sign in in its terminal, then send the message again.',
      'Claude Code message not sent. Close suggestions with Esc in its terminal, then retry.',
      'Claude Code isn\'t showing its prompt; finish what\'s on its screen in its terminal, then send the message again.',
      'Claude Code\'s screen could not be read, so the message was not typed. Send it again in a moment.',
    ])
    expect(messageHoldText('codex', 'prompt_hidden')).toBe('Codex isn\'t showing its prompt; finish what\'s on its screen in its terminal, then send the message again.')
    expect(messageHoldText('codex', 'transcript_open')).toBe('Codex is showing its transcript (ctrl+t), where a message is not typed. Close it with q in its terminal, then send the message again.')
    expect(messageHoldText('codex', 'search_open')).toBe('Codex has a search open, where a message would become what it searches for. Close it with Esc in its terminal, then send the message again.')
    expect(messageHoldText('codex', 'update_prompt_open')).toBe('Codex is asking whether to update. Answer it in its terminal, then send the message again.')
    expect(messageHoldText('codex', 'permission_open')).toBe('Codex is asking for permission. Answer it first, in the app or in its terminal, then send the message again.')
    expect(messageHoldText('codex', 'rewind_picker_open')).toBe('Codex is browsing its transcript, where Enter would rewind the conversation. Close it with Esc in its terminal, then send the message again.')
    expect(messageHoldText('commandcode', 'permission_open')).toBe('Command Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.')
  })

  it('tells the person Claude Code asks which account to use, and where to answer (#5479)', () => {
    expect(messageHoldText('claude', 'account_open')).toBe('Claude Code is asking which Claude account to use. Answer it in its terminal, then send the message again.')
    expect(isMessageHold('account_open')).toBe(true)
  })

  it('tells the person what each screen of #5622 asks, and where to answer', () => {
    const texts: Array<[MessageHold, string]> = [
      ['bypass_open', 'Claude Code is asking whether to allow bypass mode. Answer it in its terminal, then send the message again.'],
      ['api_key_open', 'Claude Code is asking whether to use an API key. Answer it in its terminal, then send the message again.'],
      ['org_settings_open', 'Claude Code is asking you to approve your organization\'s settings. Answer it in its terminal, then send the message again.'],
      ['held_message_open', 'Claude Code is asking whether to deliver a message from another session. Answer it in its terminal, then send the message again.'],
      ['mcp_input_open', 'Claude Code has an MCP server asking for your input. Answer it in its terminal, then send the message again.'],
      ['resume_open', 'Claude Code is asking whether to resume this conversation. Answer it in its terminal, then send the message again.'],
      ['credits_open', 'Claude Code is asking whether to use usage credits. Answer it in its terminal, then send the message again.'],
      ['auto_mode_open', 'Claude Code is asking whether to stay in auto mode. Answer it in its terminal, then send the message again.'],
      ['renderer_open', 'Claude Code is asking whether to try its fullscreen renderer. Answer it in its terminal, then send the message again.'],
      // Its view scrolled up over its permission or question (#6144).
      ['scrolled_open', 'Claude Code is waiting for your answer below its scrolled view. Scroll down in its terminal and answer it, then send the message again.'],
      // Its permission or question over a draft in its box (#6173).
      ['draft_open', 'Claude Code is waiting for your answer, with your message in its box. Send or clear it in its terminal and answer, then send the message again.'],
    ]
    for (const [hold, text] of texts) {
      expect(isMessageHold(hold), hold).toBe(true)
      expect(messageHoldText('claude', hold), hold).toBe(text)
    }
  })

  it('tells the person Codex waits on its server or asks to set up its sandbox, and where to answer (#5623)', () => {
    const then = 'Answer it in its terminal, then send the message again.'
    expect(messageHoldText('codex', 'daemon_open')).toBe(`Codex is waiting on its background server. ${then}`)
    expect(messageHoldText('codex', 'sandbox_open')).toBe(`Codex is asking whether to set up its sandbox. ${then}`)
    for (const hold of ['daemon_open', 'sandbox_open']) expect(isMessageHold(hold), hold).toBe(true)
  })

  // Its Verify starts a Touch ID check on the computer, which no dial or phone can give (#5623).
  it('tells the person Codex asks them to verify it is them, and to answer on the computer (#5623)', () => {
    expect(messageHoldText('codex', 'verify_open'))
      .toBe('Codex is asking you to verify it\'s you. Answer it on the computer, then send the message again.')
    expect(isMessageHold('verify_open')).toBe(true)
  })

  it('tells the person Codex stopped on a safety check, and where to answer (#5653)', () => {
    expect(messageHoldText('codex', 'safety_open'))
      .toBe('Codex stopped on a safety check. Answer it in its terminal, then send the message again.')
    expect(isMessageHold('safety_open')).toBe(true)
  })

  it('tells the person why Codex did not open the conversation, and what to do (#5900)', () => {
    expect(messageHoldText('codex', 'open_elsewhere_open'))
      .toBe('Codex has this conversation open in another app. Close it there, then send the message again.')
    expect(messageHoldText('codex', 'other_account_open'))
      .toBe("Codex won't open this conversation on this account. Go back to its own, then send the message again.")
    expect([isMessageHold('open_elsewhere_open'), isMessageHold('other_account_open')]).toEqual([true, true])
  })

  it('tells a hold from any other refusal', () => {
    for (const hold of holds) expect(isMessageHold(hold)).toBe(true)
    expect(isMessageHold('team_waiting_user')).toBe(false)
    expect(isMessageHold('terminal agent is unavailable')).toBe(false)
  })
})

describe('what the person is told when a picture of their message did not go in (#6162)', () => {
  it('says what may still stand in the prompt before anything else, whatever ended it', () => {
    for (const end of ['question_open', 'not_ours', 'stopped', 'words_failed', 'not_taken'] as const) {
      expect(pictureFailedText('codex', { end, left: true, hold: 'question_open' }), end)
        .toEqual({ words: 'The picture may still be in the agent\'s prompt. Check before adding it again.', picture: 'left' })
    }
  })

  it('with nothing left, says who copied, what is open, or that it was not taken', () => {
    expect(pictureFailedText('claude', { end: 'not_ours', left: false })).toEqual({ words: 'Something else was copied on the computer just then. Send it again.', picture: 'copied' })
    expect(pictureFailedText('claude', { end: 'not_taken', left: false })).toEqual({ words: 'Not sent: Claude Code didn\'t take the picture.' })
    expect(pictureFailedText('codex', { end: 'too_long', left: false })).toEqual({ words: 'Not sent: Codex didn\'t take the picture.' })
    // Gone by the last look: nothing there to answer first.
    expect(pictureFailedText('codex', { end: 'question_open', left: false })).toEqual({ words: 'Not sent: Codex didn\'t take the picture.' })
    // They were taken: it is the words that did not go in.
    expect(pictureFailedText('codex', { end: 'words_failed', left: false })).toEqual({ words: 'The message could not be delivered to the agent.' })
  })

  it('says what is open in the words of a message that meets it, never that the message is in the box, which it no longer is', () => {
    const told = (hold: MessageHold) => pictureFailedText('claude', { end: 'question_open', left: false, hold })
    for (const hold of ['permission_open', 'question_open'] as const) expect(told(hold)).toEqual({ words: messageHoldText('claude', hold), asked: true })
    expect(told('menu_open')).toEqual({ words: messageHoldText('claude', 'menu_open') })
    expect(told('draft_open')).toEqual(told('question_open'))
  })
})

describe('what the person is told when their message was typed and its Enter withheld', () => {
  it('says what opened first, that the message is not sent, and what sends or clears it', () => {
    expect(messageWithheldText('codex', 'question_open')).toBe('Not sent: Codex asked you a question first. Answer it, then press Enter in its terminal to send your message, or clear it there.')
    expect(messageWithheldText('claude', 'prompt_hidden')).toBe('Not sent: Claude Code\'s screen could not be read. Press Enter in its terminal to send your message, or clear it there.')
    expect(messageWithheldText('codex', 'menu_open')).toBe('Not sent: Codex opened another screen first. Finish it in its terminal, then press Enter there to send your message, or clear it.')
  })

  it('says what a message Harness will send itself waits for, and never that a screen opened when none was read (#5716)', () => {
    expect(messageWaitsText('codex', 'screen_unreadable')).toBe('Codex\'s screen could not be read, so your message waits in its prompt. It is sent once the screen can be read.')
    expect(messageWaitsText('claude', 'prompt_hidden')).toBe('Claude Code\'s screen could not be read, so your message waits in its prompt. Press Enter in its terminal to send it, or clear it there.')
    expect(messageWaitsText('claude', 'permission_open')).toBe('Claude Code asked for permission just as your message was typed. Answer it, and your message is sent.')
    expect(messageWaitsText('claude', 'question_open')).toBe('Claude Code asked you a question just as your message was typed. Answer it, and your message is sent.')
    expect(messageWaitsText('codex', 'transcript_open')).toBe('Codex opened another screen just as your message was typed. Finish it in its terminal, and your message is sent.')
    expect(messageStillWaitsText('codex')).toBe('Your message still waits in Codex\'s prompt. Press Enter in its terminal to send it, or clear it there.')
    expect(messageBehindText('codex')).toBe('Your message waits: Codex\'s prompt still holds an earlier one. Press Enter in its terminal to send that one, or clear it there.')
    // Over an open dialog, an Enter would answer it.
    expect(messageStillWaitsText('codex', true)).toBe('Your message still waits in Codex\'s prompt. Finish what\'s on its screen in its terminal, then press Enter there to send it, or clear it.')
    expect(messageBehindText('codex', true)).toBe('Your message waits: Codex\'s prompt still holds an earlier one. Finish what\'s on its screen in its terminal, then press Enter there to send that one, or clear it.')
    expect(messageChangedText('claude')).toBe('Your message was changed in Claude Code\'s prompt, so it was not sent. Press Enter in its terminal to send it.')
  })
})

import { engineLabel } from './agentNames.js'
import type { MessageHold } from '../engines/facets/screen.js'
import type { PictureFailure } from './terminalTypes.js'
export type { MessageHold } from '../engines/facets/screen.js'

const HOLDS: ReadonlySet<string> = new Set<MessageHold>(['permission_open', 'question_open', 'menu_open', 'rewind_picker_open',
  'transcript_open', 'search_open', 'trust_open', 'update_prompt_open', 'model_prompt_open', 'sign_in_open', 'popup_open',
  'prompt_hidden', 'screen_unreadable', 'account_open', 'bypass_open', 'api_key_open', 'org_settings_open', 'held_message_open',
  'mcp_input_open', 'resume_open', 'credits_open', 'auto_mode_open', 'renderer_open', 'scrolled_open', 'draft_open',
  // Codex's own screens that wait on the person (#5623).
  'daemon_open', 'sandbox_open', 'verify_open',
  // Codex's safety stops (#5653).
  'safety_open',
  // Codex's refusals of the conversation it was asked to open (#5900).
  'open_elsewhere_open', 'other_account_open'])

/**
 * The holds that can be passing: an engine still starting draws nothing yet, a redraw can be caught
 * between frames, a capture can fail once. A message waits a little for these to clear before it is
 * refused (sessionInput.ts), as it does for the pane's control lease.
 */
const PASSING: ReadonlySet<string> = new Set<MessageHold>(['prompt_hidden', 'screen_unreadable'])
export function passingHold(reason: string): boolean {
  return PASSING.has(reason)
}

export function isMessageHold(reason: string): reason is MessageHold {
  return HOLDS.has(reason)
}

function engineName(engine: string): string {
  return engine === 'claude' ? 'Claude Code' : engineLabel(engine)
}

/**
 * What the person is told when their message was typed and its Enter waits (#5716): what it waits for. Harness sends it then,
 * on an engine whose box it reads.
 */
export function messageWaitsText(engine: string, hold: string): string {
  const name = engineName(engine)
  const unread = `${name}'s screen could not be read, so your message waits in its prompt.`
  // Claude Code hides its prompt behind what only the person ends.
  if (engine === 'claude' && hold === 'prompt_hidden') return `${unread} Press Enter in its terminal to send it, or clear it there.`
  if (passingHold(hold)) return `${unread} It is sent once the screen can be read.`
  const [what, then] = hold === 'permission_open' ? ['asked for permission', 'Answer it']
    : hold === 'question_open' ? ['asked you a question', 'Answer it']
      : ['opened another screen', 'Finish it in its terminal']
  return `${name} ${what} just as your message was typed. ${then}, and your message is sent.`
}

/** What lets words left in the prompt go, once told: the person's hand there. Something [open] over it would take their Enter
 *  as its answer, so that comes first. Their Enter is asked for all the same: by then Harness looks at the box again only when
 *  something happens to the agent, which closing a menu is not. */
const byHand = (sent: string, open: boolean): string => open
  ? `Finish what's on its screen in its terminal, then press Enter there to send ${sent}, or clear it.`
  : `Press Enter in its terminal to send ${sent}, or clear it there.`

/** The same, once only the person can send it, or it has waited long behind something [open]. */
export function messageStillWaitsText(engine: string, open = false): string {
  return `Your message still waits in ${engineName(engine)}'s prompt. ${byHand('it', open)}`
}

/** Their message is not typed yet: an earlier one is still in the box, and only they can send or clear it, or something has
 *  been [open] over it for long. */
export function messageBehindText(engine: string, open = false): string {
  return `Your message waits: ${engineName(engine)}'s prompt still holds an earlier one. ${byHand('that one', open)}`
}

/** Their message was never typed: the prompt may still hold an earlier one, and has gone unread for too long to wait on.
 *  [enterHelps]: the person's Enter there lets the next through (core/leftInBox.ts `entered`). */
export function messageUnreadableText(engine: string, enterHelps: boolean): string {
  const name = engineName(engine)
  return `Not sent: ${name}'s prompt can't be read and may hold an earlier message. ${enterHelps ? 'Press Enter in its terminal or restart' : 'Restart'} ${name}, then send again.`
}

/** Their message was changed in the box before it was sent: it is theirs now. */
export function messageChangedText(engine: string): string {
  return `Your message was changed in ${engineName(engine)}'s prompt, so it was not sent. Press Enter in its terminal to send it.`
}

/**
 * What the person is told when their message was typed but its Enter not pressed, on an engine whose box Harness does not
 * read: it waits in the composer, and is theirs to send.
 */
export function messageWithheldText(engine: string, hold: string): string {
  const name = engineName(engine)
  if (passingHold(hold)) return `Not sent: ${name}'s screen could not be read. Press Enter in its terminal to send your message, or clear it there.`
  const what = hold === 'permission_open' ? 'asked for permission' : hold === 'question_open' ? 'asked you a question' : null
  if (!what) return `Not sent: ${name} opened another screen first. Finish it in its terminal, then press Enter there to send your message, or clear it.`
  return `Not sent: ${name} ${what} first. Answer it, then press Enter in its terminal to send your message, or clear it there.`
}

/** What the person is told: nothing of their message was typed, where no more can be said of why. */
export const NOT_DELIVERED = 'The message could not be delivered to the agent.'

/** The app does more with these two than say the words: `copied`, something else was copied meanwhile; `left`, a picture may still
 *  stand in the prompt. */
export type PictureWord = 'copied' | 'left'

/** What the person is told when their message's pictures did not go in (#6162). [asked]: for the permission or question open there. */
export function pictureFailedText(engine: string, { end, left, hold }: PictureFailure): { words: string; picture?: PictureWord; asked?: true } {
  if (left) return { words: 'The picture may still be in the agent\'s prompt. Check before adding it again.', picture: 'left' }
  if (end === 'not_ours') return { words: 'Something else was copied on the computer just then. Send it again.', picture: 'copied' }
  if (end === 'words_failed') return { words: NOT_DELIVERED }
  if (!hold) return { words: `Not sent: ${engineName(engine)} didn't take the picture.` }
  // Over a draft it was their message's own marks, and those are out of the box again.
  const open = hold === 'draft_open' ? 'question_open' : hold
  return { words: messageHoldText(engine, open), ...(open === 'permission_open' || open === 'question_open' ? { asked: true } : {}) }
}

/** What the person is told: why their message was not typed, and what lets it through. */
export function messageHoldText(engine: string, hold: MessageHold): string {
  const name = engineName(engine)
  switch (hold) {
    case 'permission_open':
      return `${name} is asking for permission. Answer it first, in the app or in its terminal, then send the message again.`
    case 'question_open':
      return `${name} is asking you a question. Answer it first, in the app or in its terminal, then send the message again.`
    case 'menu_open':
      return `${name} has a menu open, where Enter would pick from it. Close it with Esc in its terminal, then send the message again.`
    case 'rewind_picker_open':
      return engine === 'codex'
        ? 'Codex is browsing its transcript, where Enter would rewind the conversation. Close it with Esc in its terminal, then send the message again.'
        : `${name} has its Rewind menu open, where Enter would pick a point to rewind to. Close it with Esc in its terminal, then send the message again.`
    case 'transcript_open':
      return engine === 'codex'
        ? 'Codex is showing its transcript (ctrl+t), where a message is not typed. Close it with q in its terminal, then send the message again.'
        : `${name} is showing its transcript (ctrl+o), where a message is not typed. Close it with Esc in its terminal, then send the message again.`
    case 'search_open':
      return engine === 'codex'
        ? 'Codex has a search open, where a message would become what it searches for. Close it with Esc in its terminal, then send the message again.'
        : `${name} is searching its prompt history (ctrl+r), where Enter would send an earlier prompt. Close it with ctrl+c in its terminal, then send the message again.`
    case 'trust_open':
      // The folder's trust, Claude Code's question about an MCP server the folder brings, or about the files outside it
      // its CLAUDE.md imports (#5622) (engines/claude/screen.ts).
      return `${name} is asking whether to trust this folder, an MCP server it brings or files it imports. Answer it in its terminal, then send the message again.`
    case 'update_prompt_open':
      return `${name} is asking whether to update. Answer it in its terminal, then send the message again.`
    case 'model_prompt_open':
      return `${name} is asking whether to switch to a new model. Answer it in its terminal, then send the message again.`
    case 'sign_in_open':
      return `${name} is asking how to sign in. Sign in in its terminal, then send the message again.`
    case 'account_open':
      // Claude Code's own dialog (2.1.347): the session was started under another Claude account (#5479).
      return `${name} is asking which Claude account to use. Answer it in its terminal, then send the message again.`
    // Claude Code's other screens that wait on the person (#5622), each answered only in its terminal.
    case 'bypass_open':
      return `${name} is asking whether to allow bypass mode. Answer it in its terminal, then send the message again.`
    case 'api_key_open':
      return `${name} is asking whether to use an API key. Answer it in its terminal, then send the message again.`
    case 'org_settings_open':
      return `${name} is asking you to approve your organization's settings. Answer it in its terminal, then send the message again.`
    case 'held_message_open':
      return `${name} is asking whether to deliver a message from another session. Answer it in its terminal, then send the message again.`
    case 'mcp_input_open':
      return `${name} has an MCP server asking for your input. Answer it in its terminal, then send the message again.`
    case 'resume_open':
      return `${name} is asking whether to resume this conversation. Answer it in its terminal, then send the message again.`
    case 'credits_open':
      return `${name} is asking whether to use usage credits. Answer it in its terminal, then send the message again.`
    case 'auto_mode_open':
      return `${name} is asking whether to stay in auto mode. Answer it in its terminal, then send the message again.`
    case 'renderer_open':
      return `${name} is asking whether to try its fullscreen renderer. Answer it in its terminal, then send the message again.`
    // Its view scrolled up over its permission or question (#6144): Enter there only brings the view back, and the next
    // Enter takes the dialog's focused row.
    case 'scrolled_open':
      return `${name} is waiting for your answer below its scrolled view. Scroll down in its terminal and answer it, then send the message again.`
    // Its permission or question over a draft in its box (#6173): keys go into the box until it is sent or cleared.
    case 'draft_open':
      return `${name} is waiting for your answer, with your message in its box. Send or clear it in its terminal and answer, then send the message again.`
    // Codex's own screens that wait on the person (#5623): its background server's screens, its Windows sandbox setup,
    // and its user verification, whose Verify starts a Touch ID check on the computer.
    case 'daemon_open':
      return `${name} is waiting on its background server. Answer it in its terminal, then send the message again.`
    case 'sandbox_open':
      return `${name} is asking whether to set up its sandbox. Answer it in its terminal, then send the message again.`
    case 'verify_open':
      return `${name} is asking you to verify it's you. Answer it on the computer, then send the message again.`
    // Codex's safety stops (#5653): its safety recourse and its misalignment stop, drawn after a turn.
    case 'safety_open':
      return `${name} stopped on a safety check. Answer it in its terminal, then send the message again.`
    // Codex's refusals of the conversation it was asked to open (#5900): another app writes it, or another account made it.
    case 'open_elsewhere_open':
      return `${name} has this conversation open in another app. Close it there, then send the message again.`
    case 'other_account_open':
      return `${name} won't open this conversation on this account. Go back to its own, then send the message again.`
    case 'popup_open':
      return `${name} message not sent. Close suggestions with Esc in its terminal, then retry.`
    case 'prompt_hidden':
      return `${name} isn't showing its prompt; finish what's on its screen in its terminal, then send the message again.`
    case 'screen_unreadable':
      return `${name}'s screen could not be read, so the message was not typed. Send it again in a moment.`
  }
}

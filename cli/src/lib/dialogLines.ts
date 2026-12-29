import type { PersonDialog } from '../engines/facets/screen.js'
import type { KnownLines } from './knownLine.js'

/** The line each dialog that waits on the person shows (#5479, #5622): the one place these words are written. The reader
 *  sends a code, never the screen's words, which can name the person's accounts. The core's process loads this file to
 *  send each dialog's fixed line in its frame, so an app shows a kind it has never heard of (#5694): it holds data only
 *  and imports types only, and a line is never logged: a log names the kind. The Desktop's and the phone's tests read
 *  it as text, so each line stays on one line of its own. */
export const DIALOG_LINES: KnownLines<PersonDialog> = {
  account: 'Choose a Claude account',
  trust: 'Trust this folder?',
  sign_in: 'Sign in',
  update: 'Update Codex?',
  model: 'Switch model?',
  // Claude Code's own screens that wait on the person (#5622).
  bypass: 'Allow bypass mode?',
  api_key: 'Use this API key?',
  org_settings: 'Approve org settings?',
  held_message: 'Deliver a held message?',
  mcp_input: 'Answer an MCP server',
  resume: 'Resume this conversation?',
  credits: 'Use usage credits?',
  auto_mode: 'Stay in auto mode?',
  renderer: 'Try fullscreen?',
  // Its view scrolled up over its permission or question (#6144).
  scrolled: 'Scroll down to answer',
  // Its permission or question over a draft in its box (#6173).
  draft: 'Clear your message to answer',
  // A question cut at its top by a short pane (#6154).
  cut: 'Answer on the computer',
  // Codex's own screens that wait on the person (#5623).
  daemon: "Fix Codex's server?",
  sandbox: 'Set up the sandbox?',
  verify: "Verify it's you?",
  // Codex's safety stops (#5653).
  safety: 'Review the safety stop?',
  // Codex's refusals of the conversation it was asked to open (#5900).
  open_elsewhere: 'Open in another app',
  other_account: "Another account's conversation",
}

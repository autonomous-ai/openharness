import type { PersonDialog } from '../engines/facets/screen.js'
import { type KnownLines, lineOf } from '../lib/knownLine.js'

/** The line each dialog that waits on the person shows (#5479, #5622): the one place these words are written. The reader
 *  sends a code, never the screen's words, so a client says what the dialog is in words of its own. Only the devices
 *  and agentClient read it; the core never imports it, and a line is never logged: a log names the kind. */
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
  // Codex's own screens that wait on the person (#5623).
  daemon: "Fix Codex's server?",
  sandbox: 'Set up the sandbox?',
  verify: "Verify it's you?",
}

/** [kind]'s fixed line. */
export function dialogLine(kind: PersonDialog): string {
  return lineOf(DIALOG_LINES, kind)
}

/** A code another process sent is a dialog only when this table names it: own keys alone, so `toString` is none. */
export function isPersonDialog(value: unknown): value is PersonDialog {
  return typeof value === 'string' && Object.hasOwn(DIALOG_LINES, value)
}

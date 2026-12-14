import type { KnownLines } from '../lib/knownLine.js'

/**
 * The shared-tab routes' refusals, in Harness's own words, by the code the backend names. The backend's message is
 * another program's words: it reached the Desktop, the phone and the CLI as it came, whatever a backend or a proxy in
 * front of it put there (#5366). So the daemon keeps its own copy of each line, the same words the backend's routes
 * say today (backend/src/routes/agentMessages.ts), and any other code is told in one general line.
 */
export type SharedTabCode = 'FORBIDDEN' | 'STALE_ROSTER' | 'ROSTER_TOO_LARGE' | 'SELF_INVITE' | 'TAB_FULL' | 'ALREADY_MEMBER'
  | 'NOT_FOUND' | 'EXPIRED' | 'INVALID_TAB' | 'BACKEND_REFUSED' | 'BACKEND_UNAVAILABLE' | 'NOT_SIGNED_IN'

export const SHARED_TAB_LINES: KnownLines<SharedTabCode> = {
  FORBIDDEN: 'Only the tab\'s owner, from the computer that shares it, can do that.',
  STALE_ROSTER: 'A newer roster is already shared.',
  ROSTER_TOO_LARGE: 'The roster is too large.',
  SELF_INVITE: 'You are already in this tab.',
  TAB_FULL: 'This tab has 8 people already.',
  ALREADY_MEMBER: 'They are already in this tab.',
  NOT_FOUND: 'This invitation is no longer available.',
  EXPIRED: 'This invitation expired.',
  // The invite, member, move and delete routes' words; the roster PUT's are its own (ROSTER_LINES).
  INVALID_TAB: 'Choose a shared tab.',
  BACKEND_REFUSED: 'Harness refused it. Try again in a moment.',
  // No answer: the backend's own, an answer with no code, or the gateway's for a call that got none (NO_ANSWER_CODES).
  BACKEND_UNAVAILABLE: 'Harness could not reach the backend. Try again in a moment.',
  // The gateway's (gateway/accountHttp.ts), when the account signed out: no wait changes it.
  NOT_SIGNED_IN: 'Not signed in. Sign in again with harness login.',
}

/** The gateway's own codes for a call the backend never answered (gateway/accountHttp.ts): the sign-in not renewed, no
 *  connection, no answer in time. Each told as no answer, never as a refusal Harness gave (#5366). */
export const NO_ANSWER_CODES: ReadonlySet<string> = new Set(['BACKEND_UNREACHABLE', 'BACKEND_TIMEOUT', 'AUTH_UNAVAILABLE'])

/** A move's refusals mean something else than the same codes elsewhere: told in words of their own, as the backend's
 *  move route tells them. */
export const MOVE_LINES: KnownLines<SharedTabCode> = {
  ...SHARED_TAB_LINES,
  FORBIDDEN: 'Only the tab\'s owner can move it, to a computer of theirs that is signed in.',
  NOT_FOUND: 'This tab is no longer shared.',
}

/** The roster PUT shares a tab of the desk: its INVALID_TAB names that tab, as the backend's roster route says it. */
export const ROSTER_LINES: KnownLines<SharedTabCode> = {
  ...SHARED_TAB_LINES,
  INVALID_TAB: 'Choose a tab on your desk.',
}

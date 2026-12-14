import { BackendLine } from './backendLine.js'
import { KnownLine, type KnownLines } from './knownLine.js'

/** The account area's lines: the Harness backend's refusals that tell a person what to do, by the backend's code, and
 *  the daemon's own refusals (gateway/accountHttp.ts): no sign-in, an answer it could not read, a call whose account
 *  changed meanwhile. */
export type AccountLineKind = 'INVALID_NAME' | 'NAME_RESERVED' | 'NEEDS_AUTONOMOUS_SIGN_IN' | 'QR_INVALID' | 'QR_ANSWERED'
  | 'QR_EXPIRED' | 'SPOKEN_CODE_LIMITED' | 'RATE_LIMITED' | 'HANDOFF_NOT_ALLOWED' | 'NEW_MACHINE_RATE_LIMITED'
  | 'AUTONOMOUS_ENV_MISMATCH' | 'AUTONOMOUS_ENV_NOT_ALLOWED' | 'INVALID_TAB' | 'ACCOUNT_CHANGED' | 'NOT_SIGNED_IN'
  | 'BACKEND_BAD_RESPONSE'

/**
 * Each in our own words, which are the backend's of today (backend/src, named beside each), one line a code where the
 * backend has several. A refusal that tells someone what to do keeps saying it once the backend's own message no longer
 * passes (#5366): only the code is read, never the words.
 */
export const ACCOUNT_LINES: KnownLines<AccountLineKind> = {
  // lib/accountName.ts `parseAccountName`: its three INVALID_NAME lines in one.
  INVALID_NAME: 'Use a name: 1 to 60 characters, no hidden ones, not an email or web address.',
  NAME_RESERVED: 'That is a role\'s name. Choose another.',
  // routes/machines.ts `requestAccessToken`.
  NEEDS_AUTONOMOUS_SIGN_IN: 'Billing needs your Autonomous sign-in. Sign in with Google or Apple on this device (harness login --force).',
  // routes/qrSignIn.ts: QR_INVALID's three lines in one.
  QR_INVALID: 'No device is waiting with that code. Check it, or get a new one.',
  QR_ANSWERED: 'This code was already answered.',
  QR_EXPIRED: 'This code has expired.',
  SPOKEN_CODE_LIMITED: 'Too many wrong codes. Try again in an hour.',
  // routes/qrSignIn.ts `tooMany` and middlewares/routeRateLimit.ts, both a minute's window.
  RATE_LIMITED: 'Too many tries. Try again in a minute.',
  // routes/auth.ts, Add Phone's code.
  HANDOFF_NOT_ALLOWED: 'Add a phone from a computer signed in to Harness.',
  // services/MachineService.ts, a computer's first sign-in.
  NEW_MACHINE_RATE_LIMITED: 'Too many new computers on this account. Try again later.',
  // lib/ssoAuth.ts, the sign-in's exchange.
  AUTONOMOUS_ENV_MISMATCH: 'Sign in through the configured Autonomous environment.',
  AUTONOMOUS_ENV_NOT_ALLOWED: 'Staging access is not enabled for this account.',
  // routes/agentMessages.ts, the tab switch (gateway/accountRoutes.ts): it names a tab on the account's desk.
  INVALID_TAB: 'Choose a tab on your desk.',
  // The daemon's own (gateway/accountHttp.ts), so the words are ours: a sign-out or sign-in came while the call waited
  // for its token; no sign-in to call with; the backend's answer did not parse.
  ACCOUNT_CHANGED: 'The account changed. Refresh and try again.',
  NOT_SIGNED_IN: 'Not signed in. Sign in again with harness login.',
  BACKEND_BAD_RESPONSE: 'Couldn\'t read Harness\'s answer. Try again shortly.',
}

/** The daemon's own codes for a call the backend never answered (gateway/accountHttp.ts): the sign-in not renewed, no
 *  connection, no answer in time. Each said as no answer, not as a status Harness answered, by the account area and the
 *  shared-tab routes alike (#5366). */
export const NO_ANSWER_CODES: ReadonlySet<string> = new Set(['BACKEND_UNREACHABLE', 'BACKEND_TIMEOUT', 'AUTH_UNAVAILABLE'])

/** A refusal whose code the account area has a line for (#5366). */
export class AccountLine extends KnownLine<AccountLineKind> {
  constructor(kind: AccountLineKind) {
    super(ACCOUNT_LINES, kind)
    this.name = 'AccountLine'
  }
}

/** What a Harness backend's refusal of [status] with [code] says: the account area's line for that code, the line for
 *  no answer for the daemon's own codes of one, else the status line. Never the message, which this does not take
 *  (#5366). */
export function refusalLine(status: number, code: unknown): AccountLine | BackendLine {
  if (typeof code !== 'string') return new BackendLine('answered', status)
  if (Object.hasOwn(ACCOUNT_LINES, code)) return new AccountLine(code as AccountLineKind)
  return NO_ANSWER_CODES.has(code) ? new BackendLine('unreachable') : new BackendLine('answered', status)
}

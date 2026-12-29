import { createHash, randomBytes } from 'node:crypto'

/**
 * The shape of the tokens Harness issues itself (lib/harnessSession.ts), apart from the store behind
 * them — so the auth path everything imports (lib/ssoAuth.ts) can tell one from an Autonomous token
 * without importing Redis, which connects on import.
 *
 * A prefix, then 32 random bytes: an Autonomous access token is a JWT (`eyJ…`), so the two can never
 * be mistaken for each other, and a token that turns up in a log says where it came from.
 */
export const HARNESS_ACCESS_PREFIX = 'hna_'
export const HARNESS_REFRESH_PREFIX = 'hnr_'
/**
 * A Harness Team account's, issued until Team accounts went (2026-11-10). Still known, so an old Team daemon's token is
 * refused here (lib/harnessSession.ts) and never sent to the account service. Until 2026-12-10.
 */
export const HARNESS_TEAM_ACCESS_PREFIX = 'hta_'
export const HARNESS_TEAM_REFRESH_PREFIX = 'htr_'
export const HARNESS_HANDOFF_PREFIX = 'hnh_'
/** In a computer's sign-in QR: what the phone that scans it approves. */
export const HARNESS_QR_PREFIX = 'hnq_'
/** Held by the computer showing that QR, to learn the answer and claim the session. Never shown. */
export const HARNESS_QR_POLL_PREFIX = 'hnp_'
/** Held by the Claude Code sessions of a computer's Chief, in place of its sign-in: good for Chief's model alone. */
export const HARNESS_CHIEF_PREFIX = 'hnc_'

const BODY = /^[A-Za-z0-9_-]{43}$/

const shaped = (token: unknown, prefix: string): token is string =>
  typeof token === 'string' && token.startsWith(prefix) && BODY.test(token.slice(prefix.length))

export const isTeamAccessToken = (token: unknown): token is string => shaped(token, HARNESS_TEAM_ACCESS_PREFIX)
export const isTeamRefreshToken = (token: unknown): token is string => shaped(token, HARNESS_TEAM_REFRESH_PREFIX)
/** Any access token Harness issued itself, a Team account's old one included. */
export const isHarnessAccessToken = (token: unknown): token is string => shaped(token, HARNESS_ACCESS_PREFIX) || isTeamAccessToken(token)
export const isHarnessRefreshToken = (token: unknown): token is string => shaped(token, HARNESS_REFRESH_PREFIX) || isTeamRefreshToken(token)
export const isHarnessHandoffCode = (token: unknown): token is string => shaped(token, HARNESS_HANDOFF_PREFIX)
export const isHarnessQrCode = (token: unknown): token is string => shaped(token, HARNESS_QR_PREFIX)
export const isHarnessQrPollToken = (token: unknown): token is string => shaped(token, HARNESS_QR_POLL_PREFIX)
export const isChiefToken = (token: unknown): token is string => shaped(token, HARNESS_CHIEF_PREFIX)

export function newHarnessToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url')
}

/** Only this is ever stored: a dump of Redis or Mongo must not be a key store. */
export function harnessTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

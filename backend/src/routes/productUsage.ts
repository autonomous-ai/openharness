import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { env } from '../config/env.js'
import { acceptAccountDays, accountUsageOf } from '../lib/accountUsage.js'
import { readAccount, readAccountList } from '../lib/accountUsageReads.js'
import { createRateLimiter } from '../lib/rateLimit.js'
import { ingestProductUsage, ingestSetupUsage, productUsageChoice, setProductUsageChoice } from '../lib/productUsage.js'
import { PRODUCT_FEEDBACK, PRODUCT_USAGE_MAX_COUNT, PRODUCT_USAGE_METRICS, PRODUCT_USAGE_SETUP_METRICS } from '../types/productUsage.js'
import { ACCOUNT_DIAL_BOARDS, ACCOUNT_DIAL_COUNTS, ACCOUNT_DIAL_FLAGS, ACCOUNT_TURN_RANGES, ACCOUNT_USAGE_DAYS, ACCOUNT_USAGE_DIALS_MAX,
  DIAL_RETIRED_METRICS, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MAX_COUNT, DIAL_USAGE_METRICS } from '../types/dialUsage.js'
import { HUB_METRICS, HUB_REPORT_MAX_COUNTERS, HUB_REPORT_MAX_VALUE } from '../lib/hubMetricsContract.js'
import { releaseBucket } from '../types/productHealthContract.js'
import { logger } from '../utils/logger.js'
import { sendError, sendSuccess } from '../utils/response.js'

const contextSchema = z.strictObject({
  surface: z.enum(['cli', 'desktop', 'phone']),
  release: z.string().max(11).refine(v => v === 'unknown' || releaseBucket(v) === v),
  platform: z.enum(['macos', 'linux', 'windows', 'ios', 'android', 'other']),
  channel: z.enum(['production', 'development', 'testing']),
})
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
// The dial's names live in a vocabulary of their own (types/dialUsage.ts), so the product one, whose bytes the CLI's
// core shares, does not grow with them; a signed-in report may carry either. A retired name is still an older CLI's.
const REPORT_NAMES = [...PRODUCT_USAGE_METRICS, ...DIAL_USAGE_METRICS, ...DIAL_RETIRED_METRICS] as const

export const productUsageReportSchema = z.strictObject({
  context: contextSchema.optional(),
  schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), id: z.uuid(), day: daySchema,
  counters: z.partialRecord(z.enum(REPORT_NAMES), z.number().int().min(0).max(PRODUCT_USAGE_MAX_COUNT)),
})
const feedbackSchema = z.strictObject({ id: z.uuid(), answer: z.enum(PRODUCT_FEEDBACK) })
const choiceSchema = z.strictObject({ enabled: z.boolean() })
const setupFields = {
  schemaVersion: z.literal(1), id: z.uuid(), day: daySchema,
  counters: z.partialRecord(z.enum(PRODUCT_USAGE_SETUP_METRICS), z.number().int().min(1).max(1000))
    .refine(c => Object.keys(c).length > 0 && Object.keys(c).length <= 32),
}
// The surfaces whose signed-out counts may be on by default, each report wholly one surface's.
const DEFAULT_SETUP_PREFIXES = ['setup_desktop_', 'setup_phone_']
export const setupUsageSchema = z.union([
  // Older native clients (earlier phone builds included) still require explicit opt-in.
  z.strictObject({ ...setupFields, consent: z.literal(true) }),
  // Desktop and the phone default on, with an opt-out each keeps (Desktop's Settings, the line under
  // the phone's signed-out screens). Do not call that consent.
  z.strictObject({ ...setupFields, sharing: z.literal('default') })
    .refine(report => DEFAULT_SETUP_PREFIXES.some(prefix =>
      Object.keys(report.counters).every(key => key.startsWith(prefix)))),
])
// Hub totals forwarded by the website's server, cookies and auth stripped. Their own vocabulary
// only: no signed-in or setup counter can arrive this way, and none of these through those routes.
export const hubUsageSchema = z.strictObject({
  schemaVersion: z.literal(1), id: z.uuid(), day: daySchema,
  counters: z.partialRecord(z.enum(HUB_METRICS), z.number().int().min(1).max(HUB_REPORT_MAX_VALUE))
    .refine(c => Object.keys(c).length > 0 && Object.keys(c).length <= HUB_REPORT_MAX_COUNTERS),
})

/** Numbers by fixed names. A name a newer CLI knows and this backend does not is dropped, never stored or echoed. */
const named = <Name extends string, Value extends z.ZodType>(names: readonly Name[], value: Value) => z.preprocess(
  given => given && typeof given === 'object' && !Array.isArray(given)
    ? Object.fromEntries(Object.entries(given).filter(([name]) => (names as readonly string[]).includes(name))) : given,
  z.partialRecord(z.enum(names), value))
const release = z.string().max(64).transform(releaseBucket)
const count = z.number().int().min(0).max(DIAL_USAGE_MAX_COUNT)
/** An account's own allowance, before the budget all share: its computers send a few times a day each. */
export const accountDaysLimiter = createRateLimiter('account-days', 60_000, 60)
export const ownDaysLimiter = createRateLimiter('own-account-days', 60_000, 20)
/** One computer's days of a dial's use, for its account (#6375). The account is the signed-in one, never a field. */
export const accountDaysSchema = z.strictObject({
  schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), machineId: z.string().min(1).max(64),
  days: z.array(z.strictObject({
    day: z.iso.date(), system: z.enum(['macos', 'linux', 'windows', 'other']).catch('other'), cli: release,
    turns: z.number().int().min(0).max(ACCOUNT_TURN_RANGES.length - 1),
    dials: z.record(z.string().regex(/^[0-9a-f]{16}$/), z.strictObject({
      board: z.enum(ACCOUNT_DIAL_BOARDS).catch('other'), firmware: release, earlier: z.literal(true).optional(),
      counts: named(ACCOUNT_DIAL_COUNTS, count).refine(counts => ACCOUNT_DIAL_FLAGS.every(flag => (counts[flag] ?? 0) <= 1)),
    })).refine(dials => Object.keys(dials).length <= ACCOUNT_USAGE_DIALS_MAX),
    agents: named(DIAL_USAGE_ENGINES, named(DIAL_USAGE_HOSTS, count)),
  })).max(ACCOUNT_USAGE_DAYS).refine(days => new Set(days.map(({ day }) => day)).size === days.length),
})

export const accountReadLimiter = createRateLimiter('account-reads', 60_000, 30)
const accountId = z.string().regex(/^[0-9a-f]{24}$/)
/** Why a reader reads: a sentence on one line, with no email in it, as the log keeps it for 13 months. */
const reason = z.string().trim().min(10).max(200).regex(/^[^@\p{Cc}]*$/u)
/** One account or the list, never both. */
export const accountReadSchema = z.union([
  z.strictObject({ reason, account: accountId }),
  z.strictObject({ reason, order: z.enum(['recent', 'stopped']),
    after: z.string().refine(at => z.iso.date().safeParse(at.slice(0, 10)).success && at[10] === ':' && accountId.safeParse(at.slice(11)).success).optional() }),
])

/** A process-wide budget for untrusted signed-out counts, without collecting IPs or cookies.
 * Each route gets its own, so Hub traffic can never starve setup and sign-in measurement. */
function writeBudget(perMinute: number, inFlight: number) {
  let minuteWindow = 0, requests = 0, running = 0
  return async <T>(write: () => Promise<T>): Promise<T | 'busy'> => {
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== minuteWindow) { minuteWindow = minute; requests = 0 }
    if (requests >= perMinute || running >= inFlight) return 'busy'
    requests++; running++
    try { return await write() } finally { running-- }
  }
}

/** Busy answers send their client back after 30 to 120 seconds, at random: a fleet refused together does not
 * return together. The CLI's report backoff honours it (cli/src/gateway/productUsage.ts). */
function sendBusy(reply: FastifyReply, message: string, code: string): void {
  reply.header('Retry-After', String(30 + Math.floor(Math.random() * 91)))
  sendError(reply, message, code, 429)
}
/** Storage under load that outlasted its retries, by fixed category: write conflicts on the shared daily totals
 * (on 2026-10-27, 194 of 223 rejected health reports), a transaction that could not start or finish in time, every
 * pooled connection in use, a Mongo lock wait. Null for anything else: an outage stays 503, so it still shows. */
function busyCategory(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'USAGE_BUSY' || code === 'P2024') return 'USAGE_BUSY'
  if (code === 'P2034' || code === 'P2002') return 'USAGE_WRITE_CONFLICT'
  if (code === 'P2028') return 'USAGE_TRANSACTION_FAILED'
  if (error instanceof Error && error.message.includes('TransientTransactionError')) return 'USAGE_BUSY'
  return null
}

const REPORT_METRICS = new Set<string>(REPORT_NAMES)
const SETUP_METRICS = new Set<string>(PRODUCT_USAGE_SETUP_METRICS)
/** A client a release ahead of this backend can name a counter the contract here does not have yet.
 * Rejecting the whole report for it lost every other counter in it — up to 64 per CLI report — and the
 * client retried the same rejected report for days. Keep the known counters, drop the unknown names
 * (never stored or echoed) and say how many reports that happened to. A report with no known counter
 * left is still refused. Values and every other field are validated as before. */
function withoutUnknownCounters(body: unknown, allowed: Set<string>): { body: unknown; dropped: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { body, dropped: false }
  const counters = (body as { counters?: unknown }).counters
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) return { body, dropped: false }
  const all = Object.entries(counters)
  const known = all.filter(([metric]) => allowed.has(metric))
  if (!known.length || known.length === all.length) return { body, dropped: false }
  return { body: { ...body, counters: Object.fromEntries(known) }, dropped: true }
}

export async function productUsageRoutes(app: FastifyInstance): Promise<void> {
  // Exhaustion loses measurement only; it never shares a gate with sign-in or product traffic.
  const setupBudget = writeBudget(120, 4), hubBudget = writeBudget(240, 4), daysBudget = writeBudget(600, 8), ownDaysBudget = writeBudget(240, 4)
  const accountReadBudget = writeBudget(60, 2)
  // What a computer asks before it counts or sends by account: `accountUsage` only while the backend's switch is on.
  const settings = <T extends object>(choice: T) => ({ ...choice, ...env.ACCOUNT_USAGE_ON ? { accountUsage: true } : {} })
  // Parser errors can contain a piece of malformed JSON. Keep this plugin's errors out of the
  // generic logger/response handler, including failures before the route's schema check runs.
  app.setErrorHandler((error, _req, reply) => {
    const code = (error as { statusCode?: number } | null)?.statusCode
    const status = code && code >= 400 && code < 500 ? code : 503
    return sendError(reply, 'Product usage request unavailable', 'USAGE_UNAVAILABLE', status)
  })
  app.post('/api/product-usage/setup', { bodyLimit: 4096 }, async (req, reply) => {
    if (req.headers.authorization || req.headers.cookie) return sendError(reply, 'Setup reports must omit credentials', 'INVALID_SETUP_REPORT', 400)
    const parsed = setupUsageSchema.safeParse(withoutUnknownCounters(req.body, SETUP_METRICS).body)
    if (!parsed.success) return sendError(reply, 'Invalid setup report', 'INVALID_SETUP_REPORT', 400)
    try {
      const result = await setupBudget(() => ingestSetupUsage(parsed.data))
      if (result === 'busy') return sendBusy(reply, 'Setup measurement busy', 'USAGE_UNAVAILABLE')
      return sendSuccess(reply, result)
    } catch (error) {
      if (busyCategory(error)) return sendBusy(reply, 'Setup measurement busy', 'USAGE_UNAVAILABLE')
      return sendError(reply, 'Setup measurement unavailable', 'USAGE_UNAVAILABLE', 503)
    }
  })
  // The same unlinked receipt, atomic totals and today-or-yesterday rule as setup; no account lookup.
  app.post('/api/product-usage/hub', { bodyLimit: 4096 }, async (req, reply) => {
    if (req.headers.authorization || req.headers.cookie) return sendError(reply, 'Hub reports must omit credentials', 'INVALID_HUB_REPORT', 400)
    const parsed = hubUsageSchema.safeParse(req.body)
    if (!parsed.success) return sendError(reply, 'Invalid Hub report', 'INVALID_HUB_REPORT', 400)
    try {
      const result = await hubBudget(() => ingestSetupUsage(parsed.data))
      if (result === 'busy') return sendBusy(reply, 'Hub measurement busy', 'USAGE_UNAVAILABLE')
      return sendSuccess(reply, result)
    } catch (error) {
      if (busyCategory(error)) return sendBusy(reply, 'Hub measurement busy', 'USAGE_UNAVAILABLE')
      return sendError(reply, 'Hub measurement unavailable', 'USAGE_UNAVAILABLE', 503)
    }
  })
  app.get('/api/product-usage/settings', async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    return sendSuccess(reply, settings(await productUsageChoice(req.user.sub)))
  })
  app.post('/api/product-usage/settings', { bodyLimit: 128 }, async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    const parsed = choiceSchema.safeParse(req.body)
    if (!parsed.success) return sendError(reply, 'Invalid usage preference', 'INVALID_USAGE_PREFERENCE', 400)
    return sendSuccess(reply, settings(await setProductUsageChoice(req.user.sub, parsed.data.enabled)))
  })
  // Five of the fullest days: a computer sends what fits, and the rest with its next.
  app.post('/api/product-usage/days', { bodyLimit: 32_768 }, async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    const userId = req.user.sub
    if (!(await accountDaysLimiter.allows(userId))) return sendBusy(reply, 'Usage measurement busy', 'USAGE_BUSY')
    const parsed = accountDaysSchema.safeParse(req.body)
    if (!parsed.success) return sendError(reply, 'Invalid usage days', 'INVALID_USAGE_DAYS', 400)
    const { revision, machineId, days } = parsed.data
    try {
      const result = await daysBudget(() => acceptAccountDays(userId, { revision, machineId, days }))
      if (result === 'busy') return sendBusy(reply, 'Usage measurement busy', 'USAGE_BUSY')
      return sendSuccess(reply, result)
    } catch (error) {
      const busy = busyCategory(error)
      if (busy) return sendBusy(reply, 'Usage measurement busy', busy)
      return sendError(reply, 'Usage days unavailable', 'USAGE_UNAVAILABLE', 503)
    }
  })
  // "See what's shared": the person's own rows, as they are kept.
  app.get('/api/product-usage/days', async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    if (!(await ownDaysLimiter.allows(req.user.sub))) return sendBusy(reply, 'Try again in a moment', 'USAGE_BUSY')
    const userId = req.user.sub, own = await ownDaysBudget(() => accountUsageOf(userId))
    return own === 'busy' ? sendBusy(reply, 'Try again in a moment', 'USAGE_BUSY') : sendSuccess(reply, own)
  })
  // Other people's counts, by account id: for the accounts of ACCOUNT_USAGE_READERS alone. A role reads nothing here.
  app.post('/api/product-usage/accounts', { bodyLimit: 1024 }, async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    const reader = req.user.sub
    if (!env.ACCOUNT_USAGE_READERS.has(reader)) return sendError(reply, 'This account may not read counts by account', 'NOT_A_READER', 403)
    // The CLI's kept sign-in is its programs' and agents' too: no reading by the way. No barrier to one that tries, as a computer can
    // sign a viewer in; the log names the account either way.
    if (req.user.harnessSessionKind !== 'viewer') return sendError(reply, 'Read with npm run usage:accounts, which signs you in', 'SIGN_IN_TO_READ', 403)
    if (!(await accountReadLimiter.allows(reader))) return sendBusy(reply, 'Try again in a moment', 'USAGE_BUSY')
    const parsed = accountReadSchema.safeParse(req.body)
    if (!parsed.success) return sendError(reply, 'Give a reason of 10 to 200 characters with no email, and one account id or the list', 'INVALID_ACCOUNT_READ', 400)
    const ask = parsed.data
    try {
      const read = await accountReadBudget<object>(() => 'account' in ask ? readAccount(reader, ask) : readAccountList(reader, ask))
      return read === 'busy' ? sendBusy(reply, 'Try again in a moment', 'USAGE_BUSY') : sendSuccess(reply, read)
    } catch {
      logger.error('[account-usage] a reading by account failed: the log could not be saved, or the read did not end in 15 s (lib/accountUsageReads.ts)', undefined, { reader })
      return sendError(reply, 'Counts by account unavailable', 'USAGE_UNAVAILABLE', 503)
    }
  })
  app.post('/api/product-usage/feedback', { bodyLimit: 256 }, async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    const parsed = feedbackSchema.safeParse(req.body)
    if (!parsed.success) return sendError(reply, 'Invalid feedback', 'INVALID_FEEDBACK', 400)
    const choice = await productUsageChoice(req.user.sub)
    if (!choice.enabled) return sendError(reply, 'Product usage sharing is off', 'SHARING_DISABLED', 409)
    const result = await ingestProductUsage(req.user.sub, { schemaVersion: 1, revision: choice.revision,
      id: parsed.data.id, day: new Date().toISOString().slice(0, 10), counters: { [`feedback_${parsed.data.answer}`]: 1 } })
    return sendSuccess(reply, result)
  })
  app.post('/api/product-usage/report', { bodyLimit: 8192 }, async (req, reply) => {
    if (!req.user?.sub) return sendError(reply, 'Unauthorized', 'UNAUTHORIZED', 401)
    const cleaned = withoutUnknownCounters(req.body, REPORT_METRICS)
    const parsed = productUsageReportSchema.safeParse(cleaned.body)
    // Never reflect rejected fields, values or raw validation errors into logs or responses.
    if (!parsed.success) return sendError(reply, 'Invalid usage report', 'INVALID_USAGE_REPORT', 400)
    if (cleaned.dropped && parsed.data.context) {
      parsed.data.counters[`health_${parsed.data.context.surface}_report_unknown_metric`] = 1
    }
    try { return sendSuccess(reply, await ingestProductUsage(req.user.sub, parsed.data)) }
    catch (error) {
      // A fixed category can diagnose delivery without exposing database errors or report contents.
      const busy = busyCategory(error)
      if (busy) return sendBusy(reply, 'Usage measurement busy', busy)
      return sendError(reply, 'Usage report unavailable', 'USAGE_UNAVAILABLE', 503)
    }
  })
}

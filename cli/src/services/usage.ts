import { join } from 'node:path'
import { createAgentUsage } from './agentUsage.js'
import type { CorePorts } from '../core/api.js'
/**
 * This machine's Claude and Codex allowances, as the CLIs report them (`usage_read`): how the desktop reads an account
 * on a machine it does not run on. Claude's comes from
 * the report its status line writes (lib/quotaReports.ts), Codex's from its app-server (lib/codexRateLimits.ts):
 * Harness never opens a Claude or ChatGPT sign-in to ask (#4137).
 *
 * The reply keeps the shape the vendors' answers had, which Desktop from the last 30 days parses with the same code as
 * its own reading (desktop/lib/usage/*_usage_report.dart, remote_usage.dart): `answered` with HTTP 200 and the vendor's
 * field names, so a window is named in one place. `source: 'cli'` is the only addition.
 */
import type { CoreApi, ServiceRequests } from '../core/api.js'
import { readCodexRateLimits, type CodexRateLimits, type CodexWindow } from '../lib/codexRateLimits.js'
import { readClaudeUsage, type ClaudeUsageOptions, type ClaudeUsageRead } from '../lib/claudeUsage.js'
import { isNoAnswer } from '../accounts/answered.js'
import { isAccount, readAccountFolder, readAccountKeys } from '../accounts/store.js'
import type { UsageWindow } from '../accounts/types.js'
import { accountKey, readClaudeReport, type ClaudeReport, type UsageProviderId } from '../lib/quotaReports.js'
import { profileId } from '../lib/claudeHomes.js'
import { profileHome } from '../lib/claudeProfiles.js'
import { launchCodexHome } from '../lib/engineHomes.js'
import { shellPathSoon } from '../lib/enginePath.js'
import { warmLoginShellEnvironment } from '../lib/loginShellEnv.js'
import { internalOnThrow } from './requestErrors.js'

/** The request usage answers for the apps, declared in core/api.ts for the core to route. */
export { USAGE_REQUESTS } from '../core/api.js'

/**
 * One provider's allowance. `answered` carries a body in the vendor's own field names; `unreachable` says why in
 * `message` when this side knows. `account` is `accountKey(provider, id)`, or null when it is not known: Codex names it,
 * and Claude's is the one kept for the folder (accounts/store.ts). `windows` is each window of the last report, however
 * old; left out when there is none, or it is from before this account signed in there.
 */
export interface UsageReading {
  provider: UsageProviderId
  account: string | null
  outcome: 'answered' | 'signedOut' | 'unreachable'
  httpStatus?: number
  body?: unknown
  message?: string
  source: 'cli'
  windows?: UsageWindow[]
}

export interface UsageDeps {
  /** Codex's own read for a CODEX_HOME. Injected so a spec starts no real codex. */
  codex: (options: { codexHome?: string }) => Promise<CodexRateLimits>
  /** Claude Code's own `/usage` for a folder (lib/claudeUsage.ts). Injected so a spec starts no real claude. */
  claude: (options: Pick<ClaudeUsageOptions, 'configDir' | 'env' | 'fresh'>) => Promise<ClaudeUsageRead>
  now: () => number
  /** The environment a session launches with: its CLAUDE_CONFIG_DIR and CODEX_HOME are the default accounts' folders. */
  env: () => Promise<NodeJS.ProcessEnv>
  /** Where a profile id is looked for: this machine's home and environment ({}), or a spec's empty ones. */
  profiles: { home?: string; environment?: NodeJS.ProcessEnv }
}

// The login shell's variables over the daemon's, as every pane launches (lib/engineHomes.ts launchEnvironment). Read
// here and not taken from that cache: this service may run in harnessd's edge process, where nothing else warms it.
const DEPS: UsageDeps = {
  codex: readCodexRateLimits, claude: readClaudeUsage, now: Date.now, env: async () => {
    const [shell] = await Promise.all([warmLoginShellEnvironment(), shellPathSoon()])
    return { ...process.env, ...shell }
  }, profiles: {},
}
/** How long one Codex read stands for its home. Desktop reads a machine after a turn ends there, when it connects or a
 *  usage menu opens, at most once a minute, again about 2 minutes after a late or busy reply, and every 45 minutes as a
 *  safety net. A read after a turn that came within this of the one before may get this cached answer, so the Desktop
 *  reads again once it is over 3 minutes old (desktop/lib/usage/models_menu_controller.dart `codexCached`). The account
 *  picker reads when it opens, and the phone's Usage page each minute. */
const CODEX_FRESH_MS = 3 * 60_000
/** How long a late answer stands from when it came: past Desktop's next ask, or it would never be shown there. */
const CODEX_LATE_MS = 6 * 60_000
const NO_CLAUDE_REPORT = 'Claude Code has not reported its allowance on this machine yet: it does after its first reply in a session Harness started.'
/** How long a Claude report stands: Claude Code writes one after each reply, and the account's own use elsewhere moves it
 *  unseen, so an older one is a guess, not a reading (task #4217). */
const CLAUDE_REPORT_FRESH_MS = 60 * 60_000
const STALE_CLAUDE_REPORT = 'Claude Code last reported its allowance on this machine more than an hour ago: it reports again after its next reply in a session Harness started.'
const RESET_SINCE_REPORT = 'Claude Code\'s allowance reset after its last report on this machine: it reports again after its next reply in a session Harness started.'
// desktop/lib/usage/remote_usage.dart matches `late`, `busy` and busyLong's words, word for word.
const CODEX_UNREACHABLE = {
  missing: 'Codex is not installed where this machine\'s daemon can start it.',
  failed: 'Codex did not answer when asked for its allowance on this machine.',
  late: 'Codex has not answered yet on this machine. Its allowance shows when it does.',
  busy: 'Codex is still running an earlier read on this machine. Try again in a minute.',
}
/** Busy for longer, Codex may never end by itself, so the message says the way out. */
const BUSY_LONG_MS = 10 * 60_000

type Wanted = { engine?: UsageProviderId; home?: string }

/** One profile the machine knows (by the shared id rule, lib/claudeProfiles.ts profileHome): its engine, and its folder
 *  unless it is the default account. Null for none. Awaited: a Codex id is looked for by discovery, which reads shell
 *  files and once blocked the daemon's thread for as long as one read stalled (#5388). An added account's folder is in the
 *  accounts' own file, and is looked at alone: a list looks at every linked folder on this thread, and one that led to a
 *  share whose computer was off held it for 18 s. */
async function readerOf(core: CoreApi, engine: unknown, id: unknown, { profiles, env }: UsageDeps): Promise<Wanted | null> {
  if (typeof id !== 'string' || (engine !== 'claude' && engine !== 'codex')) return null
  if (isAccount(core.dataDir, id)) {
    const account = await readAccountFolder(core.dataDir, id, { home: profiles.home, env })
    return account?.engine === engine ? account : null
  }
  const home = await profileHome(engine, id, profiles)
  if (home === null) return null
  return home === 'default' ? { engine } : { engine, home }
}

export function startUsage(core: CoreApi, deps: UsageDeps = DEPS): ServiceRequests {
  const codexReads = new Map<string, { value: Promise<CodexRateLimits>; until: number; account?: string }>()
  /** [key]: whose the home is. An answer kept of another account's is passed by. */
  const codex = (home: string, key: string | undefined): Promise<CodexRateLimits> => {
    const kept = codexReads.get(home), now = deps.now()
    // Further ahead than any is kept for, the clock was set back since.
    const anothers = key !== undefined && kept?.account !== undefined && kept.account !== key
    if (kept && !anothers && now < kept.until && kept.until - now <= CODEX_LATE_MS) return kept.value
    const asked: { value: Promise<CodexRateLimits>; until: number; account?: string } = { value: deps.codex({ codexHome: home }), until: now + CODEX_FRESH_MS }
    codexReads.set(home, asked)
    void asked.value.then((read) => {
      if (read.ok && read.account) asked.account = accountKey('codex', read.account)
      if (read.ok || (read.reason !== 'late' && read.reason !== 'busy')) return
      asked.until = 0
      if (read.reason === 'late') void read.settled.then((settled) => {
        const fresh = settled.ok || settled.reason === 'signedOut' ? CODEX_LATE_MS : CODEX_FRESH_MS
        codexReads.set(home, { value: read.settled, until: deps.now() + fresh })
      })
    }, () => {}) // Said by the ask itself.
    return asked.value
  }
  return {
    // Codex's read starts its app-server. The reply waits up to 10 s for it (lib/codexRateLimits.ts); a slower read is kept
    // when it comes. Never in the connection's line: it is asked on connect beside the requests the terminal needs.
    // With a profile it answers for that one account only, and only to the machine's owner. A guest never asks: its
    // policy refuses usage_read (core/guestPolicy.ts).
    usage_read: internalOnThrow('usage_read', async (payload, asker) => {
      const { profile: wanted, fresh, known } = payload as { profile?: { engine?: unknown; id?: unknown }; fresh?: unknown; known?: unknown }
      let only: Wanted = {}
      if (wanted) {
        if (!asker.owner) return { error: 'OWNER_REQUIRED' }
        const found = await readerOf(core, wanted.engine, wanted.id, deps).catch((error) => { if (isNoAnswer(error)) return 'silent' as const; throw error })
        // Still linked, so never "unknown".
        if (found === 'silent') return { error: 'NOT_ANSWERING' }
        if (!found) return { error: 'PROFILE_UNKNOWN' }
        only = found
      }
      const home = (engine: UsageProviderId) => only.engine === engine ? only.home : undefined
      const keys = readAccountKeys(core.dataDir)
      const signedIn = (engine: UsageProviderId) =>
        keys[home(engine) === undefined ? profileId(engine, 'default') : String(wanted!.id)]
      // Asked by account (the accounts' list, its Refresh, a switch's pick), with no recent report, Claude Code itself is
      // asked: never on the plain read, which the models menu and the phone ask often, nor by what is `known` (a stop at a
      // limit, whose offer must not wait for it).
      const claude = async (launch: NodeJS.ProcessEnv): Promise<UsageReading> => {
        const configDir = home('claude') ?? launch.CLAUDE_CONFIG_DIR
        const reading = claudeReading(readClaudeReport(core.dataDir, configDir), signedIn('claude'), deps.now())
        if (!wanted || known === true || reading.outcome === 'answered') return reading
        const read = await deps.claude({ configDir, env: launch, fresh: fresh === true })
        return read.ok ? claudeReading(read.report, signedIn('claude'), deps.now()) : reading
      }
      return deps.env().then((launch) => Promise.all([
        ...(only.engine !== 'codex' ? [claude(launch)] : []),
        ...(only.engine !== 'claude' ? [codex(launchCodexHome(home('codex'), launch), signedIn('codex')?.key).then((read) => codexReading(read, deps.now()))] : []),
      ])).then(
        (providers) => ({ providers }),
        () => ({ error: 'USAGE_READ_FAILED' }),
      )
    }),
  }
}

/** Claude's report as Anthropic's usage answer was shaped (`utilization`, ISO `resets_at`). Only what it still knows: a report
 *  over [CLAUDE_REPORT_FRESH_MS] old is unknown, and so is a window whose reset has passed since, which says nothing of its use
 *  after the reset; never read as unused (task #4217). */
function claudeReading(report: ClaudeReport | null, signedIn: { key: string; since?: number } | undefined, now: number): UsageReading {
  // A `since` ahead of the clock was written by one since set back, and says nothing.
  const anothers = report !== null && signedIn?.since !== undefined && signedIn.since <= now && report.at < signedIn.since
  const whose = { account: report && !anothers ? signedIn?.key ?? null : null, ...(report && !anothers ? { windows: claudeWindows(report) } : {}) }
  const unknown = (message: string): UsageReading => ({ provider: 'claude', ...whose, outcome: 'unreachable', source: 'cli', message })
  if (!report) return unknown(NO_CLAUDE_REPORT)
  if (now - report.at > CLAUDE_REPORT_FRESH_MS) return unknown(STALE_CLAUDE_REPORT)
  const body: Record<string, unknown> = {}
  for (const name of ['five_hour', 'seven_day'] as const) {
    const window = report[name]
    const resetsAt = window?.resets_at == null ? null : window.resets_at * 1000
    if (window && (resetsAt === null || resetsAt > now)) {
      body[name] = { utilization: window.used_percentage, resets_at: resetsAt === null ? null : new Date(resetsAt).toISOString() }
    }
  }
  if (!Object.keys(body).length) return unknown(RESET_SINCE_REPORT)
  return { provider: 'claude', ...whose, outcome: 'answered', httpStatus: 200, source: 'cli', body }
}

const claudeWindows = (report: ClaudeReport): UsageWindow[] => (['five_hour', 'seven_day'] as const).flatMap((window) => {
  const read = report[window]
  return read ? [{ window, usedPercent: read.used_percentage, resetsAt: read.resets_at === null ? null : read.resets_at * 1000, at: report.at }] : []
})

/** By its length, as Codex names no window. One of another length is no limit Harness knows. */
const CODEX_WINDOWS: Record<number, UsageWindow['window']> = { 300: 'five_hour', 10_080: 'seven_day' }
const codexWindows = (read: CodexRateLimits & { ok: true }): UsageWindow[] => [read.primary, read.secondary].flatMap((each) => {
  const window = each?.windowDurationMins == null ? undefined : CODEX_WINDOWS[each.windowDurationMins]
  return each && window ? [{ window, usedPercent: each.usedPercent, resetsAt: each.resetsAt === null ? null : each.resetsAt * 1000, at: read.at }] : []
})

/** Codex's read as its usage answer was shaped (`rate_limit.primary_window`, seconds-long windows, unix `reset_at`). */
function codexReading(read: CodexRateLimits, now: number): UsageReading {
  if (!read.ok) {
    if (read.reason === 'signedOut') return { provider: 'codex', account: null, outcome: 'signedOut', source: 'cli' }
    const message = read.reason === 'busy' && now - read.since > BUSY_LONG_MS ? busyLong(now - read.since) : CODEX_UNREACHABLE[read.reason]
    return { provider: 'codex', account: null, outcome: 'unreachable', source: 'cli', message }
  }
  const windows: Array<[string, CodexWindow | null]> = [['primary_window', read.primary], ['secondary_window', read.secondary]]
  const rate_limit = Object.fromEntries(windows.filter((entry): entry is [string, CodexWindow] => entry[1] !== null).map(([name, w]) => [name, {
    used_percent: w.usedPercent,
    limit_window_seconds: w.windowDurationMins === null ? null : w.windowDurationMins * 60,
    reset_at: w.resetsAt,
  }]))
  return { provider: 'codex', account: read.account ? accountKey('codex', read.account) : null, outcome: 'answered', httpStatus: 200, source: 'cli', body: { rate_limit }, windows: codexWindows(read) }
}

/** Whole minutes under an hour, of which there are at least 10, then whole hours. */
function busyLong(ms: number): string {
  const minutes = Math.floor(ms / 60_000), hours = Math.floor(minutes / 60)
  const duration = hours === 0 ? `${minutes} minutes` : hours === 1 ? '1 hour' : `${hours} hours`
  return `Codex has been busy for ${duration} on this machine. If it does not end, restart this computer.`
}

/** Explicit inline compatibility uses the same port and validators as the worker. */
export function startUsageInCore(core: CoreApi, ports: CorePorts): ServiceRequests {
  const reader = createAgentUsage(join(core.dataDir, 'agent-token-usage'))
  ports.usage = { read: target => reader.read({ target }), stop: reader.stop }
  return startUsage(core)
}

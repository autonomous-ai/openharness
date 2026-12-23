import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeCore } from '../testing/fakeCore.js'
import { createAccountStore, readAccountFolder } from '../accounts/store.js'
import { startUsage, startUsageInCore, USAGE_REQUESTS, type UsageDeps } from './usage.js'
import { emptyPorts } from '../core/api.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { profileId } from '../lib/claudeHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { resetDiscoveryForTests } from '../lib/codexProfileDiscovery.js'
import { usageTarget } from '../lib/agentUsageWire.js'
import { accountKey, claudeReportPath } from '../lib/quotaReports.js'
import type { CodexRateLimits } from '../lib/codexRateLimits.js'
import type { ClaudeUsageRead } from '../lib/claudeUsage.js'
import { env } from '../config/env.js'

// The person's login shell, as the daemon reads it (lib/loginShellEnv.ts): never a real shell here.
const shell = vi.hoisted(() => ({ env: {} as NodeJS.ProcessEnv }))
vi.mock('../lib/loginShellEnv.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/loginShellEnv.js')>(),
  loginShellEnvironment: () => shell.env,
  warmLoginShellEnvironment: async () => shell.env,
}))

// Pass-through, so a test can hold discovery's reads (lib/codexProfileDiscovery.ts reads through node:fs/promises): each
// call counts, waits while `hold` is set, then reads the disk.
const fsGate = vi.hoisted(() => ({ hold: null as Promise<void> | null, calls: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const gated = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    fsGate.calls++
    if (fsGate.hold) await fsGate.hold
    return call(...args)
  }
  const fs = { ...actual, readdir: gated(actual.readdir), stat: gated(actual.stat), realpath: gated(actual.realpath),
    access: gated(actual.access), open: gated(actual.open) }
  return { ...fs, default: fs }
})

/** The real one, which a test has fail. */
vi.mock('../accounts/store.js', async (original) => {
  const actual = await original<typeof import('../accounts/store.js')>()
  return { ...actual, readAccountFolder: vi.fn(actual.readAccountFolder) }
})
/** Each list made of the linked and the found folders: it looks at every one, and waits for a disk that does not answer. */
const lists = vi.hoisted(() => ({ made: [] as string[] }))
vi.mock('../lib/claudeHomes.js', async (original) => {
  const actual = await original<typeof import('../lib/claudeHomes.js')>()
  return { ...actual, listClaudeProfiles: (...given: Parameters<typeof actual.listClaudeProfiles>) => { lists.made.push('claude'); return actual.listClaudeProfiles(...given) } }
})
vi.mock('../lib/codexProfiles.js', async (original) => {
  const actual = await original<typeof import('../lib/codexProfiles.js')>()
  return { ...actual, listCodexProfiles: (...given: Parameters<typeof actual.listCodexProfiles>) => { lists.made.push('codex'); return actual.listCodexProfiles(...given) } }
})

const ASKER = { local: false, owner: true }
const NOW = Date.parse('2026-11-07T01:00:00Z')
const s = (iso: string) => Date.parse(iso) / 1000
const CODEX: CodexRateLimits = {
  ok: true, at: NOW - 1_000, account: 'acct-codex',
  primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: s('2026-11-07T03:00:00Z') },
  secondary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: s('2026-11-12T00:00:00Z') },
}
const NO_REPORT = 'Claude Code has not reported its allowance on this machine yet: it does after its first reply in a session Harness started.'
const STALE_REPORT = 'Claude Code last reported its allowance on this machine more than an hour ago: it reports again after its next reply in a session Harness started.'
const RESET_SINCE = 'Claude Code\'s allowance reset after its last report on this machine: it reports again after its next reply in a session Harness started.'

let dataDir: string
/** The home discovery looks through: an empty folder, with an empty PATH, so no case reads the runner's machine. */
let emptyHome: string
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'usage-service-'))
  emptyHome = join(dataDir, 'home')
  mkdirSync(emptyHome)
  shell.env = {}
})
afterEach(() => {
  vi.useRealTimers()
  fsGate.hold = null
  fsGate.calls = 0
  // The stalled-read case leaves its scan stuck: the next case must start its own.
  resetDiscoveryForTests()
  rmSync(dataDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

/** What the status line (hook/statusline.mjs) writes for [configDir]. */
function report(windows: Record<string, unknown>, configDir?: string, at = NOW - 60_000) {
  mkdirSync(join(dataDir, 'quota'), { recursive: true })
  writeFileSync(claudeReportPath(dataDir, configDir), JSON.stringify({ v: 1, at, ...windows }))
}

function usage(over: Partial<UsageDeps> = {}) {
  const deps: UsageDeps = { codex: vi.fn(async () => CODEX), claude: vi.fn(async (): Promise<ClaudeUsageRead> => ({ ok: false, reason: 'unreadable' })), now: () => NOW, env: async () => ({}),
    profiles: { home: emptyHome, environment: { PATH: '' } }, ...over }
  return { deps, requests: startUsage(fakeCore({ dataDir }), deps) }
}

const MINUTE = 60_000, HOUR = 60 * MINUTE
const FAILED = 'Codex did not answer when asked for its allowance on this machine.'
const LATE = 'Codex has not answered yet on this machine. Its allowance shows when it does.'
const TRY_AGAIN = 'Codex is still running an earlier read on this machine. Try again in a minute.'
const busyFor = (duration: string) => `Codex has been busy for ${duration} on this machine. If it does not end, restart this computer.`
const answered = expect.objectContaining({ provider: 'codex', outcome: 'answered' })
const saying = (message: string) => expect.objectContaining({ provider: 'codex', outcome: 'unreachable', message })

/** What `usage_read` says of the default account's Codex. */
async function codexSaid(requests: ReturnType<typeof startUsage>): Promise<unknown> {
  const { providers } = await requests.usage_read!({ profile: { engine: 'codex', id: 'default' } }, ASKER) as { providers: unknown[] }
  return providers[0]
}

/** A read that is late, and what it comes to once the test settles it. */
function lateRead() {
  let settle!: (read: CodexRateLimits) => void
  const settled = new Promise<CodexRateLimits>(resolve => { settle = resolve })
  const read: CodexRateLimits = { ok: false, reason: 'late', settled }
  return { read, settle: async (result: CodexRateLimits) => { settle(result); await settled } }
}

describe('the usage service', () => {
  it('composes an explicit inline reader on the same bounded wire', async () => {
    const ports = emptyPorts()
    expect(Object.keys(startUsageInCore(fakeCore(), ports))).toEqual(['usage_read'])
    expect(await ports.usage!.read(usageTarget({ agentId: 'a', sessionId: '', engine: 'claude', transcriptPath: null, registeredAt: 1 })))
      .toEqual({ error: 'INVALID_USAGE_TARGET' })
    ports.usage!.stop()
  })
  it('answers exactly the request it declares', () => {
    expect(Object.keys(startUsage(fakeCore())).sort()).toEqual([...USAGE_REQUESTS].sort())
  })

  it('usage_read: Claude from its status-line report and Codex from its app-server, in the shape Desktop reads', async () => {
    report({ five_hour: { used_percentage: 23.5, resets_at: s('2026-11-07T04:00:00Z') }, seven_day: { used_percentage: 41, resets_at: null } })
    const { requests, deps } = usage()
    const reply = await requests.usage_read!({}, ASKER) as Record<string, unknown>
    expect(reply).toEqual({ providers: [
      { provider: 'claude', account: null, outcome: 'answered', httpStatus: 200, source: 'cli',
        body: { five_hour: { utilization: 23.5, resets_at: '2026-11-07T04:00:00.000Z' }, seven_day: { utilization: 41, resets_at: null } },
        windows: [
          { window: 'five_hour', usedPercent: 23.5, resetsAt: Date.parse('2026-11-07T04:00:00Z'), at: NOW - 60_000 },
          { window: 'seven_day', usedPercent: 41, resetsAt: null, at: NOW - 60_000 },
        ] },
      { provider: 'codex', account: accountKey('codex', 'acct-codex'), outcome: 'answered', httpStatus: 200, source: 'cli',
        body: { rate_limit: {
          primary_window: { used_percent: 42, limit_window_seconds: 18_000, reset_at: s('2026-11-07T03:00:00Z') },
          secondary_window: { used_percent: 7, limit_window_seconds: 604_800, reset_at: s('2026-11-12T00:00:00Z') },
        } },
        windows: [
          { window: 'five_hour', usedPercent: 42, resetsAt: Date.parse('2026-11-07T03:00:00Z'), at: NOW - 1_000 },
          { window: 'seven_day', usedPercent: 7, resetsAt: Date.parse('2026-11-12T00:00:00Z'), at: NOW - 1_000 },
        ] },
    ] })
    // The default accounts: the CODEX_HOME a session launches with, none moved.
    expect(deps.codex).toHaveBeenCalledWith({ codexHome: env.CODEX_HOME })
  })

  it('usage_read: the default accounts are the folders a session launches with, and a window Codex leaves out is left out', async () => {
    report({ seven_day: { used_percentage: 12, resets_at: null } }, '/fixture/claude-own')
    const codex = vi.fn(async () => ({ ok: true as const, at: NOW, account: null, primary: null, secondary: { usedPercent: 3, windowDurationMins: null, resetsAt: null } }))
    const { requests } = usage({ env: async () => ({ CLAUDE_CONFIG_DIR: '/fixture/claude-own/', CODEX_HOME: '/fixture/codex-own' }), codex })
    expect(await requests.usage_read!({}, ASKER)).toEqual({ providers: [
      expect.objectContaining({ provider: 'claude', body: { seven_day: { utilization: 12, resets_at: null } } }),
      expect.objectContaining({ provider: 'codex', account: null,
        body: { rate_limit: { secondary_window: { used_percent: 3, limit_window_seconds: null, reset_at: null } } } }),
    ] })
    expect(codex.mock.calls).toEqual([[{ codexHome: '/fixture/codex-own' }]])
  })

  // People move CLAUDE_CONFIG_DIR in their shell profile; the daemon, started by the app or launchd, never read it, and
  // the report the status line wrote under that folder read as "not reported yet" for good (#4252).
  it('usage_read: the Claude folder the login shell sets outranks the daemon\'s own', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/fixture/claude-daemon')
    // The default deps read the real clock, so the reports are written now: older than an hour reads as stale (#4217).
    report({ five_hour: { used_percentage: 1, resets_at: null } }, '/fixture/claude-daemon', Date.now())
    report({ five_hour: { used_percentage: 77, resets_at: null } }, '/fixture/claude-shell', Date.now())
    shell.env = { CLAUDE_CONFIG_DIR: '/fixture/claude-shell' }
    // The default deps, with Codex left out by asking for the default Claude account alone.
    const requests = startUsage(fakeCore({ dataDir }))
    expect(await requests.usage_read!({ profile: { engine: 'claude', id: 'default' } }, ASKER)).toEqual({ providers: [
      expect.objectContaining({ provider: 'claude', outcome: 'answered', body: { five_hour: { utilization: 77, resets_at: null } } }),
    ] })
  })

  it('usage_read: a window whose reset has passed is unknown, never unused; one with none left is unknown, with why (task #4217)', async () => {
    report({ five_hour: { used_percentage: 98, resets_at: s('2026-11-07T00:30:00Z') }, seven_day: { used_percentage: 60, resets_at: s('2026-11-10T00:00:00Z') } })
    const reply = await usage().requests.usage_read!({}, ASKER) as { providers: Array<Record<string, unknown>> }
    expect(reply.providers[0]).toMatchObject({ outcome: 'answered', body: { seven_day: { utilization: 60, resets_at: '2026-11-10T00:00:00.000Z' } } })
    expect(reply.providers[0]!.body).not.toHaveProperty('five_hour')
    report({ five_hour: { used_percentage: 98, resets_at: s('2026-11-07T00:30:00Z') } })
    const passed = await usage().requests.usage_read!({}, ASKER) as Record<string, unknown>
    expect((passed.providers as unknown[])[0]).toMatchObject({ provider: 'claude', account: null, outcome: 'unreachable', source: 'cli', message: RESET_SINCE })
  })

  it('usage_read: a report more than an hour old is unknown, with why, however its windows read (task #4217)', async () => {
    const windows = { five_hour: { used_percentage: 20, resets_at: s('2026-11-07T03:00:00Z') }, seven_day: { used_percentage: 60, resets_at: s('2026-11-10T00:00:00Z') } }
    report(windows, undefined, NOW - 3_600_000)
    expect(((await usage().requests.usage_read!({}, ASKER)) as { providers: Array<Record<string, unknown>> }).providers[0]).toMatchObject({ outcome: 'answered' })
    report(windows, undefined, NOW - 3_600_001)
    const stale = await usage().requests.usage_read!({}, ASKER) as Record<string, unknown>
    expect((stale.providers as unknown[])[0]).toMatchObject({ provider: 'claude', account: null, outcome: 'unreachable', source: 'cli', message: STALE_REPORT })
  })

  describe('usage_read: each window of the last report, for the accounts', () => {
    const W = 'a'.repeat(16), X = 'b'.repeat(16)
    const defaultOf = (engine: 'claude' | 'codex') => profileId(engine, 'default')
    /** What the accounts keep (accounts/store.ts) of who each folder is signed in as. */
    const keys = (folders: Array<{ id: string; key: string; keySince?: number }>) =>
      writeFileSync(join(dataDir, 'accounts.json'), JSON.stringify({ folders }))
    const first = async (requests: ReturnType<typeof startUsage>, engine: 'claude' | 'codex') =>
      ((await requests.usage_read!({ profile: { engine, id: 'default' } }, ASKER)) as { providers: unknown[] }).providers[0]

    it('however old: a week spent two hours ago, its reset ahead', async () => {
      report({ seven_day: { used_percentage: 100, resets_at: s('2026-11-10T00:00:00Z') } }, undefined, NOW - 2 * HOUR)
      expect(await first(usage().requests, 'claude')).toEqual({ provider: 'claude', account: null, outcome: 'unreachable', source: 'cli', message: STALE_REPORT,
        windows: [{ window: 'seven_day', usedPercent: 100, resetsAt: Date.parse('2026-11-10T00:00:00Z'), at: NOW - 2 * HOUR }] })
    })

    describe('a Claude account with no recent report, asked by account (#5807)', () => {
      /** What `claude -p /usage` said: a week, and no 5-hour window open. */
      const WEEK = { at: NOW, seven_day: { used_percentage: 57, resets_at: s('2026-11-12T00:00:00Z') } }
      const said = (): UsageDeps['claude'] => vi.fn(async () => ({ ok: true, report: WEEK }) as ClaudeUsageRead)

      it('is read from its own Claude Code, and named by its key', async () => {
        keys([{ id: defaultOf('claude'), key: W }])
        const { requests, deps } = usage({ claude: said(), env: async () => ({ PATH: '/fixture/bin' }) })
        expect(await first(requests, 'claude')).toEqual({ provider: 'claude', account: W, outcome: 'answered', httpStatus: 200, source: 'cli',
          body: { seven_day: { utilization: 57, resets_at: '2026-11-12T00:00:00.000Z' } },
          windows: [{ window: 'seven_day', usedPercent: 57, resetsAt: Date.parse('2026-11-12T00:00:00Z'), at: NOW }] })
        expect(deps.claude).toHaveBeenCalledWith({ configDir: undefined, env: { PATH: '/fixture/bin' }, fresh: false })
      })

      it('an added account in its own folder', async () => {
        const work = join(realpathSync(dataDir), 'work')
        mkdirSync(work)
        linkClaudeProfile(work)
        const store = createAccountStore(dataDir, { now: () => NOW, home: emptyHome, env: async () => ({}) })
        const { id } = await store.add('claude', work)
        const { requests, deps } = usage({ claude: said() })
        expect(await requests.usage_read!({ profile: { engine: 'claude', id } }, ASKER)).toEqual({ providers: [expect.objectContaining({ outcome: 'answered' })] })
        expect(deps.claude).toHaveBeenCalledWith({ configDir: work, env: {}, fresh: false })
      })

      it('Refresh of that account asks it afresh', async () => {
        const { requests, deps } = usage({ claude: said() })
        await requests.usage_read!({ profile: { engine: 'claude', id: 'default' }, fresh: true }, ASKER)
        expect(deps.claude).toHaveBeenCalledWith(expect.objectContaining({ fresh: true }))
      })

      it('by what is known alone, as a stop at a limit asks, its Claude Code is not asked', async () => {
        report({ seven_day: { used_percentage: 30, resets_at: s('2026-11-10T00:00:00Z') } }, undefined, NOW - 2 * HOUR)
        const { requests, deps } = usage({ claude: said() })
        expect(await requests.usage_read!({ profile: { engine: 'claude', id: 'default' }, known: true }, ASKER))
          .toEqual({ providers: [expect.objectContaining({ outcome: 'unreachable', message: STALE_REPORT, windows: [expect.objectContaining({ usedPercent: 30 })] })] })
        expect(deps.claude).not.toHaveBeenCalled()
      })

      it('a report under the hour is read as before, and its Claude Code is not asked', async () => {
        report({ five_hour: { used_percentage: 5, resets_at: null } })
        const { requests, deps } = usage({ claude: said() })
        expect(await first(requests, 'claude')).toMatchObject({ outcome: 'answered', body: { five_hour: { utilization: 5, resets_at: null } } })
        expect(deps.claude).not.toHaveBeenCalled()
      })

      it('the plain read, which the models menu and the phone ask often, never asks it', async () => {
        const { requests, deps } = usage({ claude: said() })
        expect(await requests.usage_read!({}, ASKER)).toEqual({ providers: [expect.objectContaining({ provider: 'claude', outcome: 'unreachable', message: NO_REPORT }), answered] })
        expect(deps.claude).not.toHaveBeenCalled()
      })

      it('what it can\'t say leaves the reading as it was', async () => {
        report({ seven_day: { used_percentage: 30, resets_at: s('2026-11-10T00:00:00Z') } }, undefined, NOW - 2 * HOUR)
        for (const reason of ['missing', 'unreadable', 'late', 'busy'] as const) {
          const { requests } = usage({ claude: async () => ({ ok: false, reason }) })
          expect(await first(requests, 'claude')).toMatchObject({ outcome: 'unreachable', message: STALE_REPORT, windows: [{ usedPercent: 30, at: NOW - 2 * HOUR }] })
        }
      })
    })

    it('one of Codex\'s that names no reset', async () => {
      const codex = async (): Promise<CodexRateLimits> => ({ ...CODEX, primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null }, secondary: null })
      expect(await first(usage({ codex }).requests, 'codex')).toMatchObject({ windows: [{ window: 'five_hour', usedPercent: 1, resetsAt: null }] })
    })

    it('a Claude reading names the account its folder is signed in as, and no engine is asked', async () => {
      report({ five_hour: { used_percentage: 5, resets_at: null } })
      keys([{ id: defaultOf('claude'), key: W }])
      const { requests, deps } = usage()
      expect(await first(requests, 'claude')).toMatchObject({ account: W, outcome: 'answered', windows: [{ window: 'five_hour' }] })
      expect(deps.codex).not.toHaveBeenCalled()
    })

    it('a Claude report from before another account signed in is nobody\'s; the next one is the new account\'s', async () => {
      const spent = { seven_day: { used_percentage: 100, resets_at: s('2026-11-10T00:00:00Z') } }
      keys([{ id: defaultOf('claude'), key: X, keySince: NOW - MINUTE }])
      report(spent, undefined, NOW - MINUTE - 1)
      const before = await first(usage().requests, 'claude')
      expect(before).toMatchObject({ account: null, outcome: 'answered' })
      expect(before).not.toHaveProperty('windows')
      report(spent, undefined, NOW - MINUTE)
      expect(await first(usage().requests, 'claude')).toMatchObject({ account: X, windows: [{ usedPercent: 100 }] })
      // The clock set back since: a time ahead of it says nothing.
      keys([{ id: defaultOf('claude'), key: X, keySince: NOW + HOUR }])
      expect(await first(usage().requests, 'claude')).toMatchObject({ account: X, windows: [{ usedPercent: 100 }] })
    })

    it('a Codex window of any other length is in none', async () => {
      const codex = async () => ({ ...CODEX, primary: { usedPercent: 1, windowDurationMins: 60, resetsAt: null }, secondary: { usedPercent: 2, windowDurationMins: null, resetsAt: null } } as CodexRateLimits)
      expect(await first(usage({ codex }).requests, 'codex')).toMatchObject({ outcome: 'answered', windows: [] })
    })

    it('a kept Codex answer of the account before is passed by, and the new account\'s is kept', async () => {
      const other: CodexRateLimits = { ...CODEX, account: 'acct-other' } as CodexRateLimits
      const codex = vi.fn(async (): Promise<CodexRateLimits> => other).mockResolvedValueOnce(CODEX)
      const { requests } = usage({ codex })
      keys([{ id: defaultOf('codex'), key: accountKey('codex', 'acct-codex') }])
      await first(requests, 'codex')
      await first(requests, 'codex')
      expect(codex).toHaveBeenCalledTimes(1)
      keys([{ id: defaultOf('codex'), key: accountKey('codex', 'acct-other'), keySince: NOW }])
      for (let i = 0; i < 2; i++) expect(await first(requests, 'codex')).toMatchObject({ account: accountKey('codex', 'acct-other') })
      expect(codex).toHaveBeenCalledTimes(2)
    })
  })

  it('usage_read: no report yet is unreachable, with the reason the route shows', async () => {
    const reply = await usage().requests.usage_read!({}, ASKER) as Record<string, unknown>
    expect((reply.providers as unknown[])[0]).toEqual({ provider: 'claude', account: null, outcome: 'unreachable', source: 'cli', message: NO_REPORT })
  })

  it('usage_read: Codex signed out, not installed, or not answering, each said', async () => {
    const answer = async (codex: CodexRateLimits) => ((await usage({ codex: async () => codex }).requests.usage_read!({}, ASKER)) as { providers: unknown[] }).providers[1]
    expect(await answer({ ok: false, reason: 'signedOut' })).toEqual({ provider: 'codex', account: null, outcome: 'signedOut', source: 'cli' })
    expect(await answer({ ok: false, reason: 'missing' }))
      .toEqual({ provider: 'codex', account: null, outcome: 'unreachable', source: 'cli', message: 'Codex is not installed where this machine\'s daemon can start it.' })
    expect(await answer({ ok: false, reason: 'failed' }))
      .toEqual({ provider: 'codex', account: null, outcome: 'unreachable', source: 'cli', message: 'Codex did not answer when asked for its allowance on this machine.' })
  })

  it.each<[CodexRateLimits, string]>([
    [{ ok: false, reason: 'late', settled: new Promise(() => {}) }, 'Codex has not answered yet on this machine. Its allowance shows when it does.'],
    [{ ok: false, reason: 'busy', since: NOW - 60_000 }, 'Codex is still running an earlier read on this machine. Try again in a minute.'],
  ])('usage_read: Codex late or still busy, each said', async (read, message) => {
    const reply = await usage({ codex: async () => read }).requests.usage_read!({}, ASKER) as { providers: unknown[] }
    // No key more: what an older app reads.
    expect(reply.providers[1]).toEqual({ provider: 'codex', account: null, outcome: 'unreachable', source: 'cli', message })
  })

  it('usage_read: Codex is asked at most once per home every 3 minutes', async () => {
    let now = NOW
    const codex = vi.fn(async () => CODEX)
    const { requests } = usage({ codex, now: () => now })
    await requests.usage_read!({}, ASKER)
    now += 3 * 60_000 - 1
    await requests.usage_read!({}, ASKER)
    expect(codex).toHaveBeenCalledOnce()
    now += 1
    await requests.usage_read!({}, ASKER)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it.each(['failed', 'missing', 'signedOut'] as const)('usage_read: a Codex read that comes in time is kept 3 minutes, whatever it says (%s)', async (reason) => {
    let now = NOW
    const codex = vi.fn<UsageDeps['codex']>(async () => ({ ok: false, reason }))
    const { requests } = usage({ codex, now: () => now })
    const said = await codexSaid(requests)
    now += 3 * MINUTE - 1
    expect(await codexSaid(requests)).toEqual(said)
    expect(codex).toHaveBeenCalledOnce()
    now += 1
    await codexSaid(requests)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it('usage_read: the clock set back keeps no Codex answer longer', async () => {
    let now = NOW
    const codex = vi.fn(async () => CODEX)
    const { requests } = usage({ codex, now: () => now })
    await codexSaid(requests)
    now += 30 * MINUTE - HOUR
    await codexSaid(requests)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it.each<[string, CodexRateLimits]>([
    ['late', lateRead().read],
    ['busy', { ok: false, reason: 'busy', since: NOW - MINUTE }],
  ])('usage_read: a late or busy read is not kept (%s)', async (_, read) => {
    const codex = vi.fn<UsageDeps['codex']>().mockResolvedValueOnce(read).mockResolvedValue(CODEX)
    const { requests } = usage({ codex })
    await codexSaid(requests)
    await codexSaid(requests)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it.each<[string, CodexRateLimits, unknown]>([
    ['answered', CODEX, answered],
    ['signed out', { ok: false, reason: 'signedOut' }, { provider: 'codex', account: null, outcome: 'signedOut', source: 'cli' }],
  ])('usage_read: a late answer is kept 6 minutes from when it came (%s)', async (_, answer, said) => {
    let now = NOW
    const late = lateRead()
    const codex = vi.fn(async () => late.read)
    const { requests } = usage({ codex, now: () => now })
    expect(await codexSaid(requests)).toEqual(saying(LATE))
    now += MINUTE
    await late.settle(answer)
    expect(await codexSaid(requests)).toEqual(said)
    now += 6 * MINUTE - 1
    expect(await codexSaid(requests)).toEqual(said)
    expect(codex).toHaveBeenCalledOnce()
    now += 1
    await codexSaid(requests)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it('usage_read: a read that failed late is kept 3 minutes, as any failed one', async () => {
    let now = NOW
    const late = lateRead()
    const codex = vi.fn(async () => late.read)
    const { requests } = usage({ codex, now: () => now })
    await codexSaid(requests)
    now += MINUTE
    await late.settle({ ok: false, reason: 'failed' })
    expect(await codexSaid(requests)).toEqual(saying(FAILED))
    now += 3 * MINUTE - 1
    expect(await codexSaid(requests)).toEqual(saying(FAILED))
    expect(codex).toHaveBeenCalledOnce()
    now += 1
    await codexSaid(requests)
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it('usage_read: two asks while Codex is late', async () => {
    report({ five_hour: { used_percentage: 23.5, resets_at: null } })
    const claude = expect.objectContaining({ provider: 'claude', outcome: 'answered', body: { five_hour: { utilization: 23.5, resets_at: null } } })
    const late = lateRead()
    const codex = vi.fn(async () => late.read)
    const { requests } = usage({ codex })
    const ask = () => requests.usage_read!({}, ASKER)
    expect(await ask()).toEqual({ providers: [claude, saying(LATE)] })
    expect(await ask()).toEqual({ providers: [claude, saying(LATE)] })
    expect(codex).toHaveBeenCalledTimes(2)
    await late.settle(CODEX)
    expect(await Promise.all([ask(), ask()])).toEqual([{ providers: [claude, answered] }, { providers: [claude, answered] }])
    expect(codex).toHaveBeenCalledTimes(2)
  })

  it('usage_read: a late Codex in one home leaves another home\'s kept answer', async () => {
    let home = '/fixture/codex-kept'
    const late = lateRead()
    const codex = vi.fn<UsageDeps['codex']>(async ({ codexHome }) => codexHome === '/fixture/codex-kept' ? CODEX : late.read)
    const { requests } = usage({ codex, env: async () => ({ CODEX_HOME: home }) })
    await codexSaid(requests)
    home = '/fixture/codex-late'
    expect(await codexSaid(requests)).toEqual(saying(LATE))
    await late.settle({ ok: false, reason: 'failed' })
    expect(await codexSaid(requests)).toEqual(saying(FAILED))
    home = '/fixture/codex-kept'
    expect(await codexSaid(requests)).toEqual(answered)
    expect(codex.mock.calls).toEqual([[{ codexHome: '/fixture/codex-kept' }], [{ codexHome: '/fixture/codex-late' }]])
  })

  it.each<[number, string]>([
    // The clock was set back.
    [-MINUTE, TRY_AGAIN],
    [10 * MINUTE - 1_000, TRY_AGAIN],
    [10 * MINUTE, TRY_AGAIN],
    [10 * MINUTE + 1, busyFor('10 minutes')],
    [13 * MINUTE - 1_000, busyFor('12 minutes')],
    [HOUR - 1_000, busyFor('59 minutes')],
    [HOUR, busyFor('1 hour')],
    [2 * HOUR - 1_000, busyFor('1 hour')],
    [2 * HOUR, busyFor('2 hours')],
    [4 * HOUR - MINUTE, busyFor('3 hours')],
  ])('usage_read: a busy Codex says how long (%i ms)', async (ms, message) => {
    const { requests } = usage({ codex: async () => ({ ok: false, reason: 'busy', since: NOW - ms }) })
    expect(await codexSaid(requests)).toEqual({ provider: 'codex', account: null, outcome: 'unreachable', source: 'cli', message })
  })

  it('usage_read: nothing hides how long Codex has been busy', async () => {
    let now = NOW
    const codex = vi.fn<UsageDeps['codex']>(async () => ({ ok: false, reason: 'busy', since: NOW }))
    const { requests } = usage({ codex, now: () => now })
    const moments: Array<[number, string]> = [
      [10 * MINUTE - 1_000, TRY_AGAIN], [10 * MINUTE, TRY_AGAIN], [10 * MINUTE + 1, busyFor('10 minutes')],
      [HOUR, busyFor('1 hour')], [3 * HOUR, busyFor('3 hours')],
    ]
    for (const [index, [after, message]] of moments.entries()) {
      now = NOW + after
      expect(await codexSaid(requests)).toEqual(saying(message))
      expect(codex).toHaveBeenCalledTimes(index + 1)
    }
  })

  it('usage_read: a busy Codex is timed when it is said, not when it was asked', async () => {
    let now = NOW
    const codex = vi.fn<UsageDeps['codex']>(async () => { now += 2; return { ok: false, reason: 'busy', since: NOW - 10 * MINUTE + 1 } })
    expect(await codexSaid(usage({ codex, now: () => now }).requests)).toEqual(saying(busyFor('10 minutes')))
  })

  it('usage_read: nothing hides how long Codex has been busy, after a read that was late and failed at 3 minutes', async () => {
    let now = NOW
    const late = lateRead()
    const codex = vi.fn<UsageDeps['codex']>().mockResolvedValueOnce(late.read).mockResolvedValue({ ok: false, reason: 'busy', since: NOW })
    const { requests } = usage({ codex, now: () => now })
    expect(await codexSaid(requests)).toEqual(saying(LATE))
    now = NOW + 3 * MINUTE
    await late.settle({ ok: false, reason: 'failed' })
    expect(await codexSaid(requests)).toEqual(saying(FAILED))
    now = NOW + 6 * MINUTE - 1
    expect(await codexSaid(requests)).toEqual(saying(FAILED))
    now = NOW + 6 * MINUTE
    expect(await codexSaid(requests)).toEqual(saying(TRY_AGAIN))
    now = NOW + 10 * MINUTE + 1
    expect(await codexSaid(requests)).toEqual(saying(busyFor('10 minutes')))
  })

  it('usage_read: a reading that fails is said, never thrown', async () => {
    const { requests } = usage({ codex: async () => { throw new Error('spawn failed') } })
    expect(await requests.usage_read!({}, ASKER)).toEqual({ error: 'USAGE_READ_FAILED' })
  })

  it('usage_read with an unknown profile id answers PROFILE_UNKNOWN', async () => {
    const { requests, deps } = usage()
    for (const profile of [{ engine: 'claude', id: 'nope' }, { engine: 'codex', id: 'nope' }, { engine: 'gemini', id: 'default' }, { engine: 'claude', id: 7 }]) {
      expect(await requests.usage_read!({ profile }, ASKER)).toEqual({ error: 'PROFILE_UNKNOWN' })
    }
    expect(deps.codex).not.toHaveBeenCalled()
  })

  // The daemon's own deps look in this machine's home and environment: in a spec, HOME is a temp folder
  // (vitest.setup.ts), and a Claude id never runs Codex discovery, which would read the runner's PATH.
  it('usage_read with the production profile defaults answers PROFILE_UNKNOWN for an unknown Claude id (#5388)', async () => {
    const requests = startUsage(fakeCore({ dataDir }))
    expect(await requests.usage_read!({ profile: { engine: 'claude', id: 'f'.repeat(16) } }, ASKER)).toEqual({ error: 'PROFILE_UNKNOWN' })
  })

  // Discovery reads every PATH folder and shell file, and once ran on the daemon's thread: one read stalled 12 s held the
  // answer 12,133 ms, and a 100 ms timer beside it fired at 12,012 ms (#5388).
  it('usage_read for an unknown Codex id answers PROFILE_UNKNOWN at discovery\'s 3 s bound while a read never returns, and a timer due meanwhile fires on time (#5388)', async () => {
    const { requests } = usage()
    vi.useFakeTimers()
    fsGate.hold = new Promise(() => {})
    const tick = vi.fn()
    setTimeout(tick, 100)
    let said: unknown = 'pending'
    void Promise.resolve(requests.usage_read!({ profile: { engine: 'codex', id: 'f'.repeat(16) } }, ASKER)).then((reply) => { said = reply })

    await vi.advanceTimersByTimeAsync(100)
    expect(tick).toHaveBeenCalledTimes(1)
    expect(said).toBe('pending')
    expect(fsGate.calls).toBeGreaterThan(0)

    await vi.advanceTimersByTimeAsync(2_900)
    expect(said).toEqual({ error: 'PROFILE_UNKNOWN' })
  })

  it('usage_read for a profile is the owner\'s alone', async () => {
    const { requests, deps } = usage()
    expect(await requests.usage_read!({ profile: { engine: 'codex', id: 'default' } }, { local: false, owner: false }))
      .toEqual({ error: 'OWNER_REQUIRED' })
    expect(deps.codex).not.toHaveBeenCalled()
  })

  it('usage_read for a default profile reads that provider only, by either of its ids', async () => {
    const core = fakeCore({ dataDir })
    const codex = vi.fn(async () => CODEX)
    const requests = startUsage(core, { codex, claude: async () => ({ ok: false, reason: 'unreadable' }), now: () => NOW, env: async () => ({}), profiles: { home: emptyHome, environment: { PATH: '' } } })
    const providers = async (engine: 'claude' | 'codex', id: string) =>
      ((await requests.usage_read!({ profile: { engine, id } }, ASKER)) as { providers: Array<{ provider: string }> }).providers.map(p => p.provider)
    expect(await providers('claude', 'default')).toEqual(['claude'])
    expect(await providers('codex', 'default')).toEqual(['codex'])
    expect(await providers('claude', profileId('claude', 'default'))).toEqual(['claude'])
    expect(await providers('codex', profileId('codex', 'default'))).toEqual(['codex'])
    expect(codex.mock.calls).toEqual([[{ codexHome: env.CODEX_HOME }]])
  })

  // The services in the core's process have the core's machine id, and the apps never do: their ids must meet (#5962).
  it.each([['signed in, in the core\'s process', 'machine-1'], ['in a process of its own', '']])(
    'usage_read answers the app\'s System default id, whatever machine id the core has (%s)', async (_where, machineId) => {
      const work = join(realpathSync(dataDir), 'work')
      mkdirSync(work)
      expect(linkClaudeProfile(work)).toHaveProperty('profile')
      report({ five_hour: { used_percentage: 64, resets_at: null } }, work)
      const requests = startUsage(fakeCore({ dataDir, daemon: { machineId: () => machineId } }), { codex: vi.fn(async () => CODEX),
        claude: async () => ({ ok: false, reason: 'unreadable' }), now: () => NOW, env: async () => ({}), profiles: { home: emptyHome, environment: { PATH: '' } } })
      const read = async (engine: 'claude' | 'codex', id: string) =>
        await requests.usage_read!({ profile: { engine, id } }, ASKER) as { providers?: Array<{ provider: string; outcome: string }> }
      expect((await read('claude', '94f419e212902b56')).providers?.map((p) => p.provider)).toEqual(['claude'])
      expect((await read('codex', '23e25eed06d3e1ee')).providers?.map((p) => p.provider)).toEqual(['codex'])
      expect((await read('claude', profileId('claude', work))).providers).toEqual([expect.objectContaining({ provider: 'claude', outcome: 'answered' })])
    })

  it('usage_read finds a Claude and a Codex profile by id, and reads each under its own folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-profile-'))
    try {
      const claude = join(dir, 'claude')
      const codexHome = join(dir, 'codex')
      mkdirSync(claude)
      mkdirSync(codexHome)
      const real = realpathSync(dir)
      expect(linkClaudeProfile(claude)).toHaveProperty('profile')
      linkCodexProfile(codexHome)
      report({ five_hour: { used_percentage: 64, resets_at: null } }, claude)
      const codex = vi.fn(async () => CODEX)
      const { requests } = usage({ codex })
      expect(await requests.usage_read!({ profile: { engine: 'claude', id: profileId('claude', join(real, 'claude')) } }, ASKER))
        .toEqual({ providers: [expect.objectContaining({ provider: 'claude', outcome: 'answered', body: { five_hour: { utilization: 64, resets_at: null } } })] })
      expect(await requests.usage_read!({ profile: { engine: 'codex', id: profileId('codex', join(real, 'codex')) } }, ASKER))
        .toEqual({ providers: [expect.objectContaining({ provider: 'codex', outcome: 'answered' })] })
      expect(codex.mock.calls).toEqual([[{ codexHome: join(real, 'codex') }]])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // One linked folder led to a share whose computer was off: each of these held the daemon's thread 18 s on Windows, where
  // it is the terminals' too.
  it('usage_read for an account looks at its folder alone, and one whose folder is gone is unknown as fast', async () => {
    const real = realpathSync(dataDir), folders = { claude: join(real, 'work'), codex: join(real, 'codex-work') }
    for (const folder of Object.values(folders)) mkdirSync(folder)
    expect(linkClaudeProfile(folders.claude)).toHaveProperty('profile')
    linkCodexProfile(folders.codex)
    const store = createAccountStore(dataDir, { now: () => NOW, home: emptyHome, env: async () => ({}) })
    const ids = { claude: (await store.add('claude', folders.claude)).id, codex: (await store.add('codex', folders.codex)).id }
    report({ five_hour: { used_percentage: 64, resets_at: null } }, folders.claude)
    const codex = vi.fn(async () => CODEX)
    const { requests } = usage({ codex })
    const ask = (engine: 'claude' | 'codex') => requests.usage_read!({ profile: { engine, id: ids[engine] } }, ASKER)
    lists.made = []
    expect(await ask('claude')).toEqual({ providers: [expect.objectContaining({ body: { five_hour: { utilization: 64, resets_at: null } } })] })
    expect(await ask('codex')).toEqual({ providers: [expect.objectContaining({ provider: 'codex', outcome: 'answered' })] })
    expect(codex.mock.calls).toEqual([[{ codexHome: folders.codex }]])
    // Its disk doesn't answer, which says nothing of whether it is there.
    vi.mocked(readAccountFolder).mockRejectedValueOnce(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }))
    expect(await ask('claude')).toEqual({ error: 'NOT_ANSWERING' })
    vi.mocked(readAccountFolder).mockRejectedValueOnce(new Error('fixture'))
    expect(await ask('claude')).toEqual({ error: 'INTERNAL' })
    for (const engine of ['claude', 'codex'] as const) {
      rmSync(folders[engine], { recursive: true })
      expect(await ask(engine)).toEqual({ error: 'PROFILE_UNKNOWN' })
    }
    expect(lists.made).toEqual([])
  })

  it('usage_read for an account that was removed finds its folder as any other', async () => {
    const work = join(dataDir, 'work')
    mkdirSync(work)
    linkClaudeProfile(work)
    const store = createAccountStore(dataDir, { now: () => NOW, home: emptyHome, env: async () => ({}) })
    const { id } = await store.add('claude', work)
    await store.remove(id)
    report({ five_hour: { used_percentage: 64, resets_at: null } }, work)
    expect(await usage().requests.usage_read!({ profile: { engine: 'claude', id } }, ASKER)).toEqual({ providers: [expect.objectContaining({ outcome: 'answered' })] })
  })
})

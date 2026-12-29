import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }))

const db = vi.hoisted(() => ({
  productUsagePreference: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
  accountUsageDay: { deleteMany: vi.fn() }, accountUsageDial: { deleteMany: vi.fn() },
  analyticsMachineState: { findFirst: vi.fn(), findMany: vi.fn() },
  productUsageReceipt: { findMany: vi.fn(), createMany: vi.fn() },
  productUsageTotal: { upsert: vi.fn(), update: vi.fn(), groupBy: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  userDailyPresence: { deleteMany: vi.fn() }, userDailyClientPresence: { deleteMany: vi.fn() },
  userDailyRemoteUsage: { deleteMany: vi.fn() }, userDailyDevicePresence: { deleteMany: vi.fn() },
  machineDailyPresence: { deleteMany: vi.fn() }, agentDailyPresence: { deleteMany: vi.fn() },
  productUsageActivity: { deleteMany: vi.fn() },
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  $transaction: vi.fn(), $runCommandRaw: vi.fn(),
}))
vi.mock('./prisma.js', () => ({ prisma: db }))
// A configured key, so deletion through setProductUsageChoice and the legacy delete path is real.
vi.mock('../config/env.js', () => ({ env: { PRODUCT_USAGE_SUBJECT_KEY: 'k'.repeat(32) } }))
import { activitySubject, deleteActivity, deleteLegacyProductUsage, ensureProductUsageExpiry, markActivity, resetStaffAccountsForTests, ingestProductUsage, ingestSetupUsage, productUsageChoice, recordRelayUsage, recordVoiceUsage, setProductUsageChoice, flushRelayUsage, resetRelayUsageForTests, startRelayUsageFlush } from './productUsage.js'
import { forgetWritesForTests } from './writeOnce.js'
import { LAUNCH_ERROR_CODES, LAUNCH_ERROR_FAMILIES, PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, PRODUCT_USAGE_ACCOUNT_STATUS_METRICS, PRODUCT_USAGE_METRICS, type ProductUsageReport } from '../types/productUsage.js'

it('commits release and platform margins under the same unlinked receipt and discards development reports', async () => {
  const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' } as const
  expect(await ingestProductUsage('PRIVATE_ACCOUNT', { ...report, context }, now)).toEqual({ accepted: true })
  expect(db.$transaction).toHaveBeenCalledOnce()
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates).toHaveLength(6)
  const stored = JSON.stringify([db.productUsageReceipt.createMany.mock.calls, db.$runCommandRaw.mock.calls])
  expect(stored).not.toContain('PRIVATE_ACCOUNT')
  expect(stored).not.toContain('1.2.73:macos')
  expect(stored).toContain('breakdown:release:desktop:1.2.73:turns_started')
  db.$transaction.mockClear()
  expect(await ingestProductUsage('PRIVATE_ACCOUNT', { ...report, context: { ...context, channel: 'development' } }, now)).toMatchObject({ accepted: true, reason: 'DEVELOPMENT' })
  expect(db.$transaction).not.toHaveBeenCalled()
})

/** Every account a batch asks about has [email]. */
const accounts = (email: string) => db.user.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
  where.id.in.map(id => ({ id, email })))
const choices = (...saved: Array<{ userId: string; enabled: boolean; revision: number }>) => db.productUsagePreference.findMany.mockResolvedValueOnce(saved)
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
const receipts = () => db.productUsageReceipt.createMany.mock.calls.flatMap(([{ data }]) => data.map((r: { id: string }) => r.id))
const report: ProductUsageReport = { schemaVersion: 1, revision: 0, id: 'cf1c5a03-388c-4265-b5fb-a4c3d47e407f', day: '2026-10-13', counters: { turns_started: 4, turns_ended: 3 } }
const now = new Date('2026-10-13T12:00:00Z')
beforeEach(() => {
  vi.resetAllMocks()
  db.$runCommandRaw.mockImplementation(async command => ({ ok: 1, n: command.updates?.length ?? 0 }))
  db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) => fn(db))
  db.productUsagePreference.findUnique.mockResolvedValue(null)
  db.analyticsMachineState.findFirst.mockResolvedValue(null)
  db.productUsagePreference.findMany.mockResolvedValue([])
  db.analyticsMachineState.findMany.mockResolvedValue([])
  db.productUsageReceipt.findMany.mockResolvedValue([])
  for (const rows of [db.accountUsageDay, db.accountUsageDial]) rows.deleteMany.mockResolvedValue({ count: 0 })
  db.productUsageReceipt.createMany.mockImplementation(async ({ data }) => ({ count: data.length }))
  accounts('person@example.com')
  forgetWritesForTests()
  resetStaffAccountsForTests()
  resetRelayUsageForTests()
  db.user.findUnique.mockResolvedValue({ createdAt: new Date('2026-10-01T08:00:00Z'), email: 'person@example.com' })
})

describe('kept apart', () => {
  const stored = (): string[] => db.$runCommandRaw.mock.calls.flatMap(([command]) =>
    (command as { updates: Array<{ q: { metric: string } }> }).updates.map(update => update.q.metric))

  it('keeps the team\'s own accounts under staff:, with their margins and late marks', async () => {
    accounts('Dee@Autonomous.AI')
    const context = { surface: 'phone', release: '1.0.7', platform: 'ios', channel: 'production' } as const
    expect(await ingestProductUsage('team-account', { ...report, day: '2026-10-12', context }, now)).toEqual({ accepted: true })
    await flushRelayUsage()
    expect(stored()).toEqual(expect.arrayContaining(['staff:turns_started', 'staff:breakdown:release:phone:1.0.7:turns_started',
      'staff:health_phone_report_late']))
    expect(stored().every(metric => metric.startsWith('staff:'))).toBe(true)
  })

  it('keeps a staff account\'s dial counts under staff:', async () => {
    accounts('Dee@Autonomous.AI')
    const context = { surface: 'cli', release: '0.6.82', platform: 'macos', channel: 'production' } as const
    expect(await ingestProductUsage('team-account', { ...report, context,
      counters: { dial_used_installation_days: 1, dial_voice_delivered: 2 } }, now)).toEqual({ accepted: true })
    await flushRelayUsage()
    expect(stored()).toEqual(expect.arrayContaining(['staff:dial_used_installation_days', 'staff:dial_voice_delivered',
      'staff:breakdown:release:cli:0.6.82:dial_used_installation_days']))
    expect(stored().every(metric => metric.startsWith('staff:'))).toBe(true)
  })

  it('keeps a tester\'s build under testing:, without margins, whoever signed in', async () => {
    const context = { surface: 'phone', release: '1.0.7', platform: 'ios', channel: 'testing' } as const
    expect(await ingestProductUsage('someone', { ...report, context }, now)).toEqual({ accepted: true })
    await flushRelayUsage()
    expect(stored()).toEqual(['testing:turns_started', 'testing:turns_ended'])
    // A build's channel decides it: no account is read for it.
    expect(db.user.findMany).not.toHaveBeenCalled()
  })

  it('leaves everyone else\'s totals as they were, and asks for an account once', async () => {
    const context = { surface: 'phone', release: '1.0.7', platform: 'ios', channel: 'production' } as const
    await ingestProductUsage('person', { ...report, context }, now)
    await ingestProductUsage('person', { ...report, id: 'cf1c5a03-388c-4265-b5fb-a4c3d47e4080', context }, now)
    await flushRelayUsage()
    expect(stored().filter(metric => metric.includes(':') && !metric.startsWith('breakdown:'))).toEqual([])
    expect(stored()).toContain('turns_started')
    expect(db.user.findMany).toHaveBeenCalledOnce()
  })

  it('reads no account for signed-out setup counts', async () => {
    expect(await ingestSetupUsage({ id: 'cf1c5a03-388c-4265-b5fb-a4c3d47e4081', day: '2026-10-13',
      counters: { setup_phone_first_open: 1 } }, now)).toEqual({ accepted: true })
    await flushRelayUsage()
    expect(stored()).toEqual(['setup_phone_first_open'])
    expect(db.user.findMany).not.toHaveBeenCalled()
  })
})

it('keeps the client and server vocabulary identical', () => {
  expect(readFileSync(new URL('../../../cli/src/lib/productUsageContract.ts', import.meta.url), 'utf8'))
    .toBe(readFileSync(new URL('../types/productUsage.ts', import.meta.url), 'utf8'))
})

it('names launch refusals and agent-started launches', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  for (const m of ['launch_refused', 'launch_agent_started', 'launch_agent_created', 'launch_agent_failed', 'launch_agent_refused',
    'launch_refused_code_session_in_harness', 'launch_refused_code_invalid_request']) expect(metrics.has(m), m).toBe(true)
})

it('names the Layout palette\'s counters before any Desktop sends one', () => {
  // docs/plans/2026-12-11-desktop-list-layout-design.md: one count per choice applied, List or a grid shape. An older
  // backend keeps a report without a counter it does not know, so the backend names them first.
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  const layout = ['ui_desktop_layout_chosen_list', 'ui_desktop_layout_chosen_grid']
  for (const m of layout) expect(metrics.has(m), m).toBe(true)
  expect(PRODUCT_USAGE_METRICS.filter(m => m.startsWith('ui_desktop_layout_')).sort()).toEqual([...layout].sort())
})

it('names harness keys\' counters, a busy pane among its refusals, before any CLI sends one', () => {
  // docs/plans/2026-12-08-leader-sends-keys-design.md, section 6: one counter a command on the sending computer, sent or
  // refused by reason. The backend deploys first: an older one keeps a report without a counter it does not know.
  // `not_leader` and `leads_tab` went with the tab leader (#5165): an older CLI's are dropped as unknown names.
  const keys = PRODUCT_USAGE_METRICS.filter(m => m.startsWith('agent_keys_'))
  expect(keys).toEqual(['agent_keys_sent', ...['usage', 'bad_key', 'digits', 'too_many', 'rate', 'not_in_tab', 'not_yours',
    'too_old', 'changed', 'offline', 'unconfirmed', 'not_running', 'not_taken', 'busy', 'off', 'other'].map(reason => `agent_keys_refused_${reason}`),
    'agent_keys_sent_across_tabs'])
})

it('keeps a report naming Agent Messages across the account\'s counters, before any CLI sends one', async () => {
  // docs/plans/2026-12-10-account-agent-messages-design.md: counts only, never a name, an id or content. The backend
  // deploys first: an older one drops these from a report (health_cli_report_unknown_metric).
  const messages = ['agent_messages_sent_across_tabs', 'agent_messages_show_by_name',
    ...['unknown', 'ambiguous', 'other_account', 'not_yours', 'too_old'].map(reason => `agent_messages_refused_${reason}`)]
  expect(PRODUCT_USAGE_METRICS.filter(m => m.startsWith('agent_messages_'))).toEqual(messages)
  const counters = Object.fromEntries([...messages, 'agent_keys_sent_across_tabs', 'agent_keys_refused_busy'].map(name => [name, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric))
    .toEqual(Object.keys(counters))
})

// A clone in its own pane (#5664): counted by the workspaces' clone registry. The backend deploys first.
it('names the clone\'s measures', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  for (const m of ['clone_started', 'clone_ok', 'clone_failed', 'clone_cancelled',
    'clone_ok_under_1m', 'clone_ok_1m_to_5m', 'clone_ok_5m_to_15m', 'clone_ok_over_15m',
    ...['access', 'host_key', 'unreachable', 'stalled', 'git_missing', 'exists', 'disk_full', 'busy', 'other'].map(kind => `clone_failed_${kind}`),
    'clone_via_https', 'clone_via_ssh', 'clone_via_alias', 'clone_waited', 'clone_joined']) expect(metrics.has(m), m).toBe(true)
})

it('keeps a report naming the account switch\'s counters, before any CLI sends one', async () => {
  // #5661: how each switch ended, by engine and by who asked, and a stop at a limit with another account offered, or
  // with every account at its own. #5993: each refused switch once more by why. #6023: one refused as its agent asks, and a
  // limit menu no form knows. The backend deploys first: an older one drops these from a report.
  const whys = ['draft', 'commands', 'other_copy', 'two_panes', 'signed_out', 'busy', 'asks', 'waited', 'disk', 'went_back',
    'lab_refused', 'unsure', 'stopped', 'no_room', 'history_apart', 'not_ready', 'paused', 'home_unknown', 'login_expired']
  const names = [...['claude', 'codex'].flatMap(engine => ['tap', 'agent', 'auto'].flatMap(by =>
    ['done', 'went_back', 'refused', 'server_refused', 'no_account'].map(end => `account_switch_${engine}_${by}_${end}`))),
    ...whys.map(why => `account_switch_refused_${why}`),
    'account_offered_claude', 'account_offered_codex', 'account_all_limited_claude', 'account_all_limited_codex',
    'account_limit_menu_unknown']
  expect(names).toHaveLength(54)
  expect(PRODUCT_USAGE_METRICS.filter(m => /^account_(switch|offered|all_limited|limit_menu)_/.test(m))).toEqual(names)
  const counters = Object.fromEntries(names.map(name => [name, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric)).toEqual(names)
})

it('keeps a report naming account add, sign-in and remove counters (#5944)', async () => {
  // Counted by the daemon as each attempt ends, by engine and by how it ended. The backend deploys first: an older one
  // drops these from a report.
  const ends = {
    add: ['ok', 'too_many', 'failed'],
    sign_in: ['done', 'failed', 'refused', 'expired', 'cancelled', 'not_started', 'already_added'],
    remove: ['ok', 'in_use', 'failed'],
  }
  const names = Object.entries(ends).flatMap(([action, its]) => ['claude', 'codex'].flatMap(engine =>
    its.map(end => `account_${action}_${engine}_${end}`)))
  expect(names).toHaveLength(26)
  expect([...PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS]).toEqual(names)
  const counters = Object.fromEntries(names.map(name => [name, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric)).toEqual(names)
})

it('keeps a report naming a Codex status run Harness ended (#5995)', async () => {
  // Counted by the daemon as a hung `codex login status` ends, a minute past its answer. The backend deploys first: an
  // older one drops it from a report.
  const names = ['account_status_codex_ended_by_harness']
  expect([...PRODUCT_USAGE_ACCOUNT_STATUS_METRICS]).toEqual(names)
  expect(PRODUCT_USAGE_METRICS).toContain(names[0])
  const counters = Object.fromEntries(names.map(name => [name, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric)).toEqual(names)
})

it('keeps a report naming the counters of pictures a phone sends with a message (#6162)', async () => {
  // Counted by the gateway: each held message with pictures by engine and how it ended, one left in the box, and each
  // paste-drop the gateway refused, kept by kind, or kept for a message already gone. Names only. The backend deploys
  // first: an older one drops these from a report.
  const names = [...['claude', 'codex'].flatMap(engine => ['sent', 'refused', 'cancelled', 'unknown', 'in_prompt', 'left_in_box']
    .map(end => `message_pictures_${engine}_${end}`)),
  'paste_drops_refused_full', ...['png', 'jpeg', 'file'].map(kind => `paste_drops_kept_${kind}`), 'paste_drops_message_gone',
  'paste_drops_refused_unusable']
  expect(names).toHaveLength(18)
  expect(PRODUCT_USAGE_METRICS.filter(m => /^(message_pictures|paste_drops)_/.test(m))).toEqual(names)
  const counters = Object.fromEntries(names.map(name => [name, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric)).toEqual(names)
})

it('names the browser-from-chat counters', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  expect(metrics.size).toBe(PRODUCT_USAGE_METRICS.length)
  for (const m of ['agent_browser_started', 'agent_browser_stopped', 'agent_browser_command_ok', 'agent_browser_command_failed',
    'agent_browser_notice_failed']) expect(metrics.has(m), m).toBe(true)
})

it('names the agent\'s own browser start and stop (#5080)', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  for (const m of ['agent_browser_agent_started', 'agent_browser_agent_stopped']) expect(metrics.has(m), m).toBe(true)
})

it('names every launch code in each of its families, once, as a fixed word that can carry no message', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  expect(metrics.size).toBe(PRODUCT_USAGE_METRICS.length)
  for (const family of LAUNCH_ERROR_FAMILIES) for (const code of LAUNCH_ERROR_CODES) expect(metrics.has(`${family}_${code}`), `${family}_${code}`).toBe(true)
  for (const code of LAUNCH_ERROR_CODES) expect(code).toMatch(/^[a-z][a-z0-9_]{1,39}$/)
  expect(new Set(LAUNCH_ERROR_CODES).size).toBe(LAUNCH_ERROR_CODES.length)
  expect(LAUNCH_ERROR_CODES).toEqual(expect.arrayContaining(['unlisted', 'none']))
  for (const name of ['launch_late_failed', 'first_launch_engine_opencode', 'first_launch_engine_other', 'first_launch_codex_signed_out']) expect(metrics.has(name), name).toBe(true)
})

it('stores launch codes as day totals like any other counter', async () => {
  const counters = { launch_failed_other: 2, launch_failed_code_invalid_prompt: 1, launch_failed_code_unlisted: 1, first_launch_claude_signed_in: 1 }
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string }; u: unknown }) => [u.q.metric, u.u]))
    .toEqual(Object.entries(counters).map(([metric, value]) => [metric, { $inc: { value } }]))
})

it('accepts the Windows and Git helper refusals that older launch reports called unlisted', async () => {
  const codes = ['engine_launch_refused', 'pty_host_unavailable', 'git_project_unavailable', 'branch_exists',
    'invalid_branch', 'branch_switch_failed', 'branch_in_use', 'worktree_failed']
  const counters = Object.fromEntries(codes.map(code => [`launch_failed_code_${code}`, 1]))
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string } }) => u.q.metric))
    .toEqual(Object.keys(counters))
})

it('stores setup reasons in separate families without reinterpreting the other-failure totals', async () => {
  const counters = {
    launch_failed_setup: 2, launch_failed_setup_code_tmux_unavailable: 1, launch_failed_setup_code_native_launch_held: 1,
    create_error_setup: 2, create_error_setup_code_tmux_unavailable: 1, create_error_setup_code_pty_host_unavailable: 1,
    request_phone_create_error_setup: 1, phone_create_error_setup_code_tmux_unavailable: 1,
    launch_failed_other: 1, launch_failed_code_worktree_failed: 1,
  }
  expect(await ingestProductUsage('private-account', { ...report, counters }, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  const stored = db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string }; u: unknown }) => [u.q.metric, u.u])
  expect(stored).toEqual(Object.entries(counters).map(([metric, value]) => [metric, { $inc: { value } }]))
  expect(JSON.stringify(stored)).not.toContain('private-account')
})

describe('preference', () => {
  it('defaults on but preserves a prior off choice', async () => {
    expect(await productUsageChoice('private-account')).toEqual({ enabled: true, revision: 0 })
    db.analyticsMachineState.findFirst.mockResolvedValue({ id: 'old-setting' })
    expect(await productUsageChoice('private-account')).toEqual({ enabled: false, revision: 0 })
    db.productUsagePreference.findUnique.mockResolvedValue({ enabled: false, revision: 9 })
    expect(await productUsageChoice('private-account')).toEqual({ enabled: false, revision: 9 })
  })
  it('advances the queue generation on every saved choice', async () => {
    await setProductUsageChoice('account', false)
    expect(db.productUsagePreference.upsert.mock.calls[0][0]).toMatchObject({
      create: { userId: 'account', enabled: false, revision: 1 }, update: { enabled: false, revision: { increment: 1 } },
    })
  })
})

describe('aggregate ingestion', () => {
  it('rechecks permission inside the batch, so a choice turned off while a report waited refuses it', async () => {
    const gate = deferred()
    db.$transaction.mockImplementationOnce(async fn => { await gate.promise; return fn(db) })
    const first = ingestProductUsage('account-1', { ...report, id: 'receipt-1' }, now)
    await new Promise(resolve => setImmediate(resolve))
    const queued = ingestProductUsage('opted-out-while-queued', { ...report, id: 'another-receipt' }, now)
    choices()
    choices({ userId: 'opted-out-while-queued', enabled: false, revision: 1 })
    gate.resolve()
    expect(await first).toEqual({ accepted: true })
    expect(await queued).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED', enabled: false, revision: 1 })
    expect(receipts()).toEqual(['receipt-1'])
  })
  // Prisma sends an empty list as `$or: []`: 4.1 s through all 5.1 M receipts, inside this transaction (prod slow log, 2026-11-04).
  it('reads no receipts when every report of a batch is refused', async () => {
    choices({ userId: 'a', enabled: false, revision: 1 })
    expect(await ingestProductUsage('a', report, now)).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED' })
    expect(db.productUsageReceipt.findMany).not.toHaveBeenCalled()
  })
  it('reports that arrive while a batch commits share the next transaction, with their totals summed', async () => {
    const gate = deferred()
    db.$transaction.mockImplementationOnce(async fn => { await gate.promise; return fn(db) })
    const first = ingestProductUsage('account-0', { ...report, id: 'receipt-0' }, now)
    await new Promise(resolve => setImmediate(resolve))
    const next = [1, 2, 3].map(i => ingestProductUsage(`account-${i}`, { ...report, id: `receipt-${i}` }, now))
    gate.resolve()
    expect(await Promise.all([first, ...next])).toEqual(Array(4).fill({ accepted: true }))
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.productUsagePreference.findMany.mock.calls[1][0].where.userId.in).toEqual(['account-1', 'account-2', 'account-3'])
    expect(receipts()).toEqual(['receipt-0', 'receipt-1', 'receipt-2', 'receipt-3'])
    await flushRelayUsage()
    expect(db.$runCommandRaw.mock.calls[0][0].updates.map((u: { q: { metric: string }; u: unknown }) => [u.q.metric, u.u]))
      .toEqual([['turns_started', { $inc: { value: 16 } }], ['turns_ended', { $inc: { value: 12 } }]])
  })
  it('stores only totals and an unlinked receipt, in one transaction', async () => {
    expect(await ingestProductUsage('private-account', report, now)).toEqual({ accepted: true })
    expect(db.$transaction).toHaveBeenCalledOnce()
    expect(db.productUsageReceipt.createMany).toHaveBeenCalledExactlyOnceWith({ data: [
      { id: report.id, expiresAt: expect.any(Date), life: 4 }] })
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
    await flushRelayUsage()
    expect(db.$runCommandRaw).toHaveBeenCalledOnce()
    expect(db.$runCommandRaw.mock.calls[0][0]).toEqual({
      update: 'product_usage_totals', ordered: true, updates: [
        { q: { dayUtc: { $date: '2026-10-13T00:00:00.000Z' }, metric: 'turns_started' }, u: { $inc: { value: 4 } }, upsert: true },
        { q: { dayUtc: { $date: '2026-10-13T00:00:00.000Z' }, metric: 'turns_ended' }, u: { $inc: { value: 3 } }, upsert: true },
      ],
    })
    const stored = JSON.stringify([db.$runCommandRaw.mock.calls, db.productUsageReceipt.createMany.mock.calls])
    for (const forbidden of ['private-account', 'userId', 'machineId', 'agentId', 'revision', 'counters', 'receivedAt']) expect(stored).not.toContain(forbidden)
  })
  it('rejects opted-out and stale queued uploads without receipts or counters', async () => {
    choices({ userId: 'a', enabled: false, revision: 1 })
    expect(await ingestProductUsage('a', report, now)).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED' })
    choices({ userId: 'a', enabled: true, revision: 2 })
    expect(await ingestProductUsage('a', report, now)).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED' })
    // A machine switched off before any saved choice is off too.
    db.analyticsMachineState.findMany.mockResolvedValueOnce([{ userId: 'a' }])
    expect(await ingestProductUsage('a', report, now)).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED', enabled: false })
    expect(db.productUsageReceipt.createMany).not.toHaveBeenCalled()
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
  })
  it.each(['2026-10-10', '2026-09-08', '2026-10-14', '2026-02-30', 'bad'])('refuses expired/future/invalid day %s', async day => {
    expect(await ingestProductUsage('a', { ...report, day }, now)).toEqual({ accepted: false, reason: 'EXPIRED' })
    expect(db.$transaction).not.toHaveBeenCalled()
  })
  it.each([[0, '2026-10-15T00:00:00.000Z'], [1 - Number.EPSILON, '2026-10-15T23:59:59.999Z']])(
    'accepts the last day of the 3-day window, its receipt kept a day past the window and a part of the next (%d of it)', async (part, expiresAt) => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(part)
      try {
        expect(await ingestProductUsage('a', { ...report, day: '2026-10-11' }, now)).toEqual({ accepted: true })
      } finally { random.mockRestore() }
      expect(db.productUsageReceipt.createMany).toHaveBeenCalledExactlyOnceWith({ data: [
        { id: report.id, expiresAt: new Date(expiresAt), life: 4 }] })
    })
  it('accepts a previously committed receipt without incrementing again', async () => {
    db.productUsageReceipt.findMany.mockResolvedValue([{ id: report.id }])
    expect(await ingestProductUsage('a', report, now)).toEqual({ accepted: true })
    expect(db.productUsageReceipt.createMany).not.toHaveBeenCalled()
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
  })
  it('a report sent again while its first copy waits in the same batch counts once', async () => {
    const gate = deferred()
    db.$transaction.mockImplementationOnce(async fn => { await gate.promise; return fn(db) })
    const first = ingestProductUsage('a', { ...report, id: 'receipt-0' }, now)
    await new Promise(resolve => setImmediate(resolve))
    const twice = [ingestProductUsage('a', report, now), ingestProductUsage('a', report, now)]
    gate.resolve()
    expect(await Promise.all([first, ...twice])).toEqual(Array(3).fill({ accepted: true }))
    expect(receipts()).toEqual(['receipt-0', report.id])
    await flushRelayUsage()
    expect(db.$runCommandRaw.mock.calls[0][0].updates[0].u).toEqual({ $inc: { value: 8 } })
  })
  it('does not mistake a rolled-back receipt creation race for a received report', async () => {
    db.productUsageReceipt.createMany.mockRejectedValue({ code: 'P2002' })
    await expect(ingestProductUsage('a', report, now)).rejects.toMatchObject({ code: 'P2002' })
    expect(db.$transaction).toHaveBeenCalledTimes(4)
    expect(delay).toHaveBeenCalledTimes(3)
  })
  it.each(['P2034', 'P2002'])('retries a fast %s conflict with the same receipt and a fresh permission check', async code => {
    db.productUsageReceipt.createMany.mockRejectedValueOnce({ code })
    expect(await ingestProductUsage('private-account', report, now)).toEqual({ accepted: true })
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.productUsagePreference.findMany).toHaveBeenCalledTimes(2)
    expect(receipts()).toEqual([report.id, report.id])
    expect(delay).toHaveBeenCalledExactlyOnceWith(expect.any(Number))
    expect(vi.mocked(delay).mock.calls[0][0]).toBeGreaterThanOrEqual(25)
    expect(vi.mocked(delay).mock.calls[0][0]).toBeLessThan(75)
  })
  it('retries a Mongo lock wait like a conflict, with the same receipt', async () => {
    db.productUsageReceipt.createMany.mockRejectedValueOnce(new Error('Error code 24 (LockTimeout): Unable to acquire IX lock, labels: {"TransientTransactionError"}'))
    expect(await ingestProductUsage('a', report, now)).toEqual({ accepted: true })
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(receipts()).toEqual([report.id, report.id])
    expect(delay).toHaveBeenCalledOnce()
  })
  it('rechecks a sharing-off choice before retrying the transaction', async () => {
    db.productUsageReceipt.createMany.mockRejectedValueOnce({ code: 'P2034' })
    choices({ userId: 'a', enabled: true, revision: 0 })
    choices({ userId: 'a', enabled: false, revision: 1 })
    expect(await ingestProductUsage('a', report, now)).toMatchObject({ accepted: false, reason: 'CHOICE_CHANGED' })
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.productUsageReceipt.createMany).toHaveBeenCalledOnce()
  })
  it('bounds persistent conflicts and does not retry unrelated storage errors', async () => {
    db.$transaction.mockRejectedValue({ code: 'P2034' })
    await expect(ingestProductUsage('a', report, now)).rejects.toMatchObject({ code: 'P2034' })
    expect(db.$transaction).toHaveBeenCalledTimes(4)
    expect(delay).toHaveBeenCalledTimes(3)
    vi.mocked(delay).mockClear(); db.$transaction.mockClear().mockRejectedValue({ code: 'P2028' })
    await expect(ingestProductUsage('a', report, now)).rejects.toMatchObject({ code: 'P2028' })
    expect(db.$transaction).toHaveBeenCalledOnce(); expect(delay).not.toHaveBeenCalled()
  })
  it('does not extend an already slow conflict with another transaction', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(1000)
    try {
      db.$transaction.mockRejectedValue({ code: 'P2034' })
      await expect(ingestProductUsage('a', report, now)).rejects.toMatchObject({ code: 'P2034' })
      expect(db.$transaction).toHaveBeenCalledOnce(); expect(delay).not.toHaveBeenCalled()
    } finally { clock.mockRestore() }
  })
  it('checks the retry window again after a delayed timer wakes', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(1000)
    try {
      db.$transaction.mockRejectedValue({ code: 'P2034' })
      await expect(ingestProductUsage('a', report, now)).rejects.toMatchObject({ code: 'P2034' })
      expect(db.$transaction).toHaveBeenCalledOnce(); expect(delay).toHaveBeenCalledOnce()
    } finally { clock.mockRestore() }
  })
  it('fails closed when the preference cannot be checked', async () => {
    db.productUsagePreference.findMany.mockRejectedValue(new Error('unavailable'))
    await expect(ingestProductUsage('a', report, now)).rejects.toThrow()
    expect(db.productUsageReceipt.createMany).not.toHaveBeenCalled()
  })
})

describe('report totals wait in memory', () => {
  const updates = (): Array<[string, string, number]> => db.$runCommandRaw.mock.calls.flatMap(([command]) =>
    (command as { updates: Array<{ q: { dayUtc: { $date: string }; metric: string }; u: { $inc: { value: number } } }> }).updates
      .map(u => [u.q.dayUtc.$date.slice(0, 10), u.q.metric, u.u.$inc.value] as [string, string, number])).sort()

  it('keeps stall counts behind the current preference and receipt', async () => {
    const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' } as const
    const counters = { health_desktop_stall_watched: 1, health_desktop_stall_dart_over_5s: 3 }
    const payload = { ...report, context, counters }
    for (const choice of [{ enabled: false, revision: 0 }, { enabled: true, revision: 1 }]) {
      choices({ userId: 'account', ...choice })
      expect(await ingestProductUsage('account', payload, now)).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', ...choice })
    }
    expect(await ingestProductUsage('account', { ...payload, context: { ...context, channel: 'development' } }, now))
      .toEqual({ accepted: true, reason: 'DEVELOPMENT' })
    await flushRelayUsage()
    expect(receipts()).toEqual([])
    expect(updates()).toEqual([])

    choices({ userId: 'account', enabled: true, revision: 0 })
    expect(await ingestProductUsage('account', payload, now)).toEqual({ accepted: true })
    db.productUsageReceipt.findMany.mockResolvedValueOnce([{ id: report.id }])
    choices({ userId: 'account', enabled: true, revision: 0 })
    expect(await ingestProductUsage('account', payload, now)).toEqual({ accepted: true })
    await flushRelayUsage()
    expect(receipts()).toEqual([report.id, expect.stringMatching(/^relay:/)])
    expect(updates()).toEqual([
      ['2026-10-13', 'breakdown:platform:desktop:macos:health_desktop_stall_dart_over_5s', 3],
      ['2026-10-13', 'breakdown:platform:desktop:macos:health_desktop_stall_watched', 1],
      ['2026-10-13', 'breakdown:release:desktop:1.2.73:health_desktop_stall_dart_over_5s', 3],
      ['2026-10-13', 'breakdown:release:desktop:1.2.73:health_desktop_stall_watched', 1],
      ['2026-10-13', 'health_desktop_stall_dart_over_5s', 3],
      ['2026-10-13', 'health_desktop_stall_watched', 1],
    ])
  })

  it('N reports cost no totals write, then one write per counter a minute later, with no read before it', async () => {
    for (let i = 0; i < 40; i++) expect(await ingestProductUsage('a', { ...report, id: `receipt-${i}` }, now)).toEqual({ accepted: true })
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
    await flushRelayUsage()
    expect(db.$runCommandRaw).toHaveBeenCalledOnce()
    expect(updates()).toEqual([['2026-10-13', 'turns_ended', 120], ['2026-10-13', 'turns_started', 160]])
    for (const reads of ['findMany', 'groupBy', 'update', 'upsert'] as const) expect(db.productUsageTotal[reads]).not.toHaveBeenCalled()
    await flushRelayUsage()
    expect(db.$runCommandRaw).toHaveBeenCalledOnce()
  })

  it('on the minute timer, a busy minute is one write per counter, and a clean stop flushes what is left', async () => {
    vi.useFakeTimers()
    try {
      const stop = startRelayUsageFlush()
      for (let i = 0; i < 25; i++) await ingestProductUsage('a', { ...report, id: `a-${i}` }, now)
      expect(db.$runCommandRaw).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(db.$runCommandRaw).toHaveBeenCalledOnce()
      expect(updates()).toEqual([['2026-10-13', 'turns_ended', 75], ['2026-10-13', 'turns_started', 100]])
      db.$runCommandRaw.mockClear()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(db.$runCommandRaw).not.toHaveBeenCalled()
      await ingestProductUsage('a', { ...report, id: 'late' }, now)
      await stop()
      expect(updates()).toEqual([['2026-10-13', 'turns_ended', 3], ['2026-10-13', 'turns_started', 4]])
    } finally { vi.useRealTimers() }
  })

  it('a day boundary still splits the counts: each report lands on its own day', async () => {
    await ingestProductUsage('a', { ...report, id: 'r1', day: '2026-10-12' }, now)
    await ingestProductUsage('a', { ...report, id: 'r2', day: '2026-10-13' }, now)
    await ingestProductUsage('a', { ...report, id: 'r3', day: '2026-10-13' }, now)
    await flushRelayUsage()
    expect(updates()).toEqual([['2026-10-12', 'turns_ended', 3], ['2026-10-12', 'turns_started', 4],
      ['2026-10-13', 'turns_ended', 6], ['2026-10-13', 'turns_started', 8]])
  })

  it('a transaction that is retried counts its report once', async () => {
    // The first attempt gets as far as its totals, then the commit fails: whatever it counted must be thrown away.
    db.$transaction.mockImplementationOnce(async (fn: (tx: typeof db) => unknown) => { await fn(db); throw { code: 'P2034' } })
    expect(await ingestProductUsage('a', report, now)).toEqual({ accepted: true })
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    await flushRelayUsage()
    expect(updates()).toEqual([['2026-10-13', 'turns_ended', 3], ['2026-10-13', 'turns_started', 4]])
  })

  it('a refused or already received report adds nothing', async () => {
    choices({ userId: 'a', enabled: false, revision: 1 })
    await ingestProductUsage('a', report, now)
    db.productUsageReceipt.findMany.mockResolvedValue([{ id: report.id }])
    await ingestProductUsage('a', report, now)
    await flushRelayUsage()
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
  })

  it('keeps staff and testing totals apart in memory too', async () => {
    accounts('Dee@Autonomous.AI')
    await ingestProductUsage('team', { ...report, id: 'r1' }, now)
    await flushRelayUsage()
    expect(updates().map(([, metric]) => metric)).toEqual(['staff:turns_ended', 'staff:turns_started'])
  })
})

describe('relay connects', () => {
  const sent = (): Array<[string, string, number]> => db.$runCommandRaw.mock.calls.flatMap(([command]) =>
    (command as { updates: Array<{ q: { dayUtc: { $date: string }; metric: string }; u: { $inc: { value: number } } }> }).updates
      .map(u => [u.q.dayUtc.$date.slice(0, 10), u.q.metric, u.u.$inc.value] as [string, string, number])).sort()
  const choose = (enabled: boolean, revision = 1) => db.productUsagePreference.findUnique.mockResolvedValue({ enabled, revision })

  it('respects off, and counts only an aggregate when on', async () => {
    choose(false)
    await recordRelayUsage('private-account', now, 'relay_turns_started')
    await flushRelayUsage()
    expect(db.$transaction).not.toHaveBeenCalled()
    resetRelayUsageForTests()
    choose(true, 2)
    await recordRelayUsage('private-account', now, 'relay_turns_started')
    await flushRelayUsage()
    expect(sent()).toEqual([['2026-10-13', 'relay_turns_started', 1]])
    expect(JSON.stringify([db.$runCommandRaw.mock.calls, db.productUsageReceipt.createMany.mock.calls])).not.toContain('private-account')
  })

  it('many connects in a minute are one write per day and metric with the per-connect sum', async () => {
    choose(true)
    for (let i = 0; i < 50; i++) await recordRelayUsage('a', now, 'relay_tui_opens')
    for (let i = 0; i < 30; i++) await recordRelayUsage('b', now, 'relay_tui_opens', ['relay_mobile_debug_opens'])
    await recordRelayUsage('a', new Date('2026-10-14T00:00:01Z'), 'relay_tui_opens')
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
    await flushRelayUsage()
    expect(db.$transaction).toHaveBeenCalledOnce()
    expect(db.$runCommandRaw).toHaveBeenCalledOnce()
    expect(sent()).toEqual([['2026-10-13', 'relay_mobile_debug_opens', 30], ['2026-10-13', 'relay_tui_opens', 80], ['2026-10-14', 'relay_tui_opens', 1]])
    expect(db.productUsageTotal.upsert).not.toHaveBeenCalled()
  })

  it('writes the flush and its receipt in one transaction', async () => {
    choose(true)
    await recordRelayUsage('a', now, 'relay_tui_opens')
    await flushRelayUsage()
    expect(receipts()).toHaveLength(1)
    expect(receipts()[0]).toMatch(/^relay:/)
    // The receipt rule refuses a receipt without a life.
    expect(db.productUsageReceipt.createMany.mock.calls[0][0].data[0].life).toBe(2)
    expect(db.productUsageReceipt.createMany.mock.calls[0][0].data[0].expiresAt.getTime()).toBeGreaterThan(Date.now())
    expect(db.$transaction).toHaveBeenCalledOnce()
  })

  it('a flush that committed but whose answer was lost is sent again and counts once', async () => {
    choose(true)
    const stored = new Set<string>()
    db.productUsageReceipt.findMany.mockImplementation(async ({ where }) => where.id.in.filter((id: string) => stored.has(id)).map((id: string) => ({ id })))
    db.productUsageReceipt.createMany.mockImplementation(async ({ data }) => { data.forEach((r: { id: string }) => stored.add(r.id)); return { count: data.length } })
    db.$transaction.mockImplementationOnce(async (fn: (tx: typeof db) => unknown) => { await fn(db); throw new Error('connection reset') })
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await recordRelayUsage('a', now, 'relay_tui_opens')
    await flushRelayUsage()
    await flushRelayUsage()
    await flushRelayUsage()
    expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    log.mockRestore()
  })

  it('a write conflict with another process\'s flush is retried inside the flush', async () => {
    choose(true)
    await recordRelayUsage('a', now, 'relay_tui_opens')
    db.$transaction.mockRejectedValueOnce(Object.assign(new Error('conflict'), { code: 'P2034' }))
    await flushRelayUsage()
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(delay).toHaveBeenCalledOnce()
    expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
  })

  it('a failed flush is retried whole, and counts once when it lands', async () => {
    choose(true)
    await recordRelayUsage('a', now, 'relay_tui_opens')
    db.$transaction.mockRejectedValueOnce(new Error('PRIVATE_DATABASE_CANARY'))
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await flushRelayUsage()
    expect(db.$runCommandRaw).not.toHaveBeenCalled()
    await flushRelayUsage()
    expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_')
    log.mockRestore()
  })

  it('one relay event adds to each total it names under a single preference read', async () => {
    choose(true, 2)
    await recordRelayUsage('private-account', now, 'relay_mobile_opens', ['breakdown:release:phone:1.0.8:relay_mobile_opens'])
    expect(db.productUsagePreference.findUnique).toHaveBeenCalledOnce()
    await flushRelayUsage()
    expect(sent()).toEqual([['2026-10-13', 'breakdown:release:phone:1.0.8:relay_mobile_opens', 1], ['2026-10-13', 'relay_mobile_opens', 1]])
  })

  it('a relay metrics failure cannot interrupt work or log an identity or database error', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    db.productUsagePreference.findUnique.mockRejectedValue(new Error('PRIVATE_DATABASE_CANARY'))
    await expect(recordRelayUsage('PRIVATE_ACCOUNT_CANARY', now, 'relay_turns_started')).resolves.toBeUndefined()
    await flushRelayUsage()
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_')
    expect(db.$transaction).not.toHaveBeenCalled()
    log.mockRestore()
  })

  describe('the preference read', () => {
    it('keeps an off answer for a few seconds, and reads again after them', async () => {
      choose(false)
      const clock = vi.spyOn(Date, 'now')
      clock.mockReturnValue(1_000_000)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      clock.mockReturnValue(1_004_000)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledOnce()
      clock.mockReturnValue(1_006_000)
      choose(true)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledTimes(2)
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
      clock.mockRestore()
    })

    it('never keeps an on answer: sharing turned off elsewhere stops the next connect at once', async () => {
      choose(true)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      choose(false, 2)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledTimes(2)
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    })

    it('shares one read between connects that arrive while it is under way', async () => {
      let answer!: (value: { enabled: boolean; revision: number }) => void
      db.productUsagePreference.findUnique.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      const burst = Promise.all([1, 2, 3].map(() => recordRelayUsage('a', now, 'relay_tui_opens')))
      answer({ enabled: true, revision: 1 })
      await burst
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledOnce()
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 3]])
    })

    it('drops an off answer when the person turns sharing back on: the next connect is counted at once', async () => {
      choose(false)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      db.productUsagePreference.upsert.mockResolvedValue({ enabled: true, revision: 3 })
      await setProductUsageChoice('a', true)
      choose(true, 3)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    })

    it('does not keep an off answer that was being read while the person turned sharing on', async () => {
      let answer!: (value: { enabled: boolean; revision: number }) => void
      db.productUsagePreference.findUnique.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      const inFlight = recordRelayUsage('a', now, 'relay_tui_opens')
      db.productUsagePreference.upsert.mockResolvedValue({ enabled: true, revision: 2 })
      await setProductUsageChoice('a', true)
      answer({ enabled: false, revision: 1 })
      await inFlight
      choose(true, 2)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledTimes(2)
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    })

    it('is kept per person: one person\'s off does not stop another\'s count', async () => {
      db.productUsagePreference.findUnique.mockImplementation(async ({ where }) => ({ enabled: where.userId !== 'off', revision: 1 }))
      await recordRelayUsage('off', now, 'relay_tui_opens')
      await recordRelayUsage('on', now, 'relay_tui_opens')
      await recordRelayUsage('off', now, 'relay_tui_opens')
      expect(db.productUsagePreference.findUnique).toHaveBeenCalledTimes(2)
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
    })

    it('is never kept after a failed read', async () => {
      const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
      db.productUsagePreference.findUnique.mockRejectedValueOnce(new Error('unavailable'))
      await recordRelayUsage('a', now, 'relay_tui_opens')
      choose(true)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      await flushRelayUsage()
      expect(sent()).toEqual([['2026-10-13', 'relay_tui_opens', 1]])
      log.mockRestore()
    })

    it('is not used for activity marks, which are about a person: sharing turned off elsewhere stops them at once', async () => {
      choose(true)
      await recordRelayUsage('a', now, 'relay_tui_opens')
      choose(false, 2)
      await markActivity('a', now, { surface: 'desktop' })
      expect(db.$runCommandRaw).not.toHaveBeenCalled()
    })
  })
})

describe('voice seconds', () => {
  const sent = (): Array<[string, string, number]> => db.$runCommandRaw.mock.calls.flatMap(([command]) =>
    (command as { updates: Array<{ q: { dayUtc: { $date: string }; metric: string }; u: { $inc: { value: number } } }> }).updates
      .map(u => [u.q.dayUtc.$date.slice(0, 10), u.q.metric, u.u.$inc.value] as [string, string, number])).sort()
  const emails = (byId: Record<string, string>) => db.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    byId[where.id] ? { createdAt: new Date('2026-10-01T08:00:00Z'), email: byId[where.id] } : null)

  it('counts voice on its day, the team under staff:, nothing with sharing off', async () => {
    db.productUsagePreference.findUnique.mockImplementation(async ({ where }) => ({ enabled: where.userId !== 'off-account', revision: 1 }))
    emails({ 'person-account': 'person@example.com', 'team-account': 'Dee@Autonomous.AI', 'off-account': 'off@example.com' })
    await recordVoiceUsage('person-account', now, [['voice_dial_clips', 1], ['voice_dial_audio_s', 3],
      ['voice_dial_transcribe_ms', 0], ['voice_account_days', 1]])
    await recordVoiceUsage('person-account', new Date('2026-10-14T00:00:01Z'), [['voice_rest_clips', 1], ['voice_rest_audio_s', 2]])
    await recordVoiceUsage('team-account', now, [['voice_rest_clips', 1]])
    await recordVoiceUsage('off-account', now, [['voice_dial_clips', 1]])
    await flushRelayUsage()
    // A zero adds no row; the off account adds nothing at all.
    expect(sent()).toEqual([
      ['2026-10-13', 'staff:voice_rest_clips', 1],
      ['2026-10-13', 'voice_account_days', 1],
      ['2026-10-13', 'voice_dial_audio_s', 3],
      ['2026-10-13', 'voice_dial_clips', 1],
      ['2026-10-14', 'voice_rest_audio_s', 2],
      ['2026-10-14', 'voice_rest_clips', 1],
    ])
    // One lookup for each sharing account, then kept.
    expect(db.user.findUnique).toHaveBeenCalledTimes(2)
    expect(JSON.stringify([db.$runCommandRaw.mock.calls, db.productUsageReceipt.createMany.mock.calls])).not.toContain('-account')
  })

  it('knows the team from the lookup a report already made', async () => {
    accounts('Dee@Autonomous.AI')
    await ingestProductUsage('team-account', report, now)
    await recordVoiceUsage('team-account', now, [['voice_dial_clips', 1]])
    await flushRelayUsage()
    expect(db.user.findUnique).not.toHaveBeenCalled()
    expect(sent()).toContainEqual(['2026-10-13', 'staff:voice_dial_clips', 1])
  })

  it('a failed read never reaches the route', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      db.user.findUnique.mockRejectedValue(new Error('PRIVATE_DATABASE_CANARY'))
      await expect(recordVoiceUsage('PRIVATE_ACCOUNT_CANARY', now, [['voice_dial_clips', 1]])).resolves.toBeUndefined()
      db.productUsagePreference.findUnique.mockRejectedValue(new Error('PRIVATE_DATABASE_CANARY'))
      await expect(recordVoiceUsage('PRIVATE_ACCOUNT_CANARY', now, [['voice_dial_clips', 1]])).resolves.toBeUndefined()
      expect(log.mock.calls).toEqual([['[product-usage] Some voice counts are unavailable.']])
      clock.mockReturnValue(1_060_000)
      await recordVoiceUsage('PRIVATE_ACCOUNT_CANARY', now, [['voice_dial_clips', 1]])
      expect(log).toHaveBeenCalledTimes(2)
      await flushRelayUsage()
      expect(db.$transaction).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
      log.mockRestore()
    }
  })
})

it('the legacy delete path erases every linked activity collection', async () => {
  await deleteLegacyProductUsage('account')
  for (const name of ['userDailyPresence', 'userDailyClientPresence', 'userDailyRemoteUsage', 'userDailyDevicePresence', 'machineDailyPresence', 'agentDailyPresence',
    'accountUsageDay', 'accountUsageDial'] as const)
    expect(db[name].deleteMany).toHaveBeenCalledWith({ where: { userId: 'account' } })
  expect(db.productUsageActivity.deleteMany).toHaveBeenCalledWith({ where: { subject: activitySubject('account', 'k'.repeat(32)) } })
})

/** The index builds `ensureProductUsageExpiry` sends, in order: each lists its collection first, which finds no index here. */
const builds = (): Array<Record<string, unknown>> => db.$runCommandRaw.mock.calls.map(([command]) => command).filter(command => 'createIndexes' in command)
/** Each build in turn takes the next answer (a value, or `{ fails }` to throw); once they run out, every build takes `rest`. */
function answerBuilds(answers: unknown[], rest: unknown = {}): void {
  db.$runCommandRaw.mockImplementation(async command => {
    if (!('createIndexes' in command)) return { ok: 1 }
    const answer = answers.length ? answers.shift() : rest
    if (answer && typeof answer === 'object' && 'fails' in answer) throw (answer as { fails: unknown }).fails
    return answer
  })
}

it('installs required unique keys independently of schema push, then expiry for all histories', async () => {
  await ensureProductUsageExpiry()
  expect(builds()).toHaveLength(14)
  expect(builds()[12]).toMatchObject({ createIndexes: 'product_usage_activity', indexes: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }] })
  expect(builds()[13]).toMatchObject({ createIndexes: 'product_usage_activity', indexes: [{ key: { subject: 1, dayUtc: 1 }, unique: true }] })
  expect(builds()[0]).toMatchObject({ createIndexes: 'product_usage_preferences', indexes: [{ key: { userId: 1 }, unique: true }] })
  expect(builds()[1]).toMatchObject({ createIndexes: 'product_usage_totals', indexes: [{ key: { dayUtc: 1, metric: 1 }, unique: true }] })
  expect(builds()[2]).toMatchObject({ createIndexes: 'product_usage_receipts', indexes: [{ expireAfterSeconds: 0 }] })
  expect(builds()[4]).toMatchObject({ createIndexes: 'user_daily_presence', indexes: [{ expireAfterSeconds: 35 * 86400 }] })
  expect(db.productUsageTotal.groupBy).not.toHaveBeenCalled()
})

it('merges duplicate counters transactionally before installing their unique key', async () => {
  answerBuilds([{}, { fails: { meta: { message: 'E11000 duplicate key' } } }])
  db.productUsageTotal.groupBy.mockResolvedValue([{ dayUtc: now, metric: 'relay_turns_started' }])
  db.productUsageTotal.findMany.mockResolvedValue([{ id: 'keep', value: 2 }, { id: 'duplicate', value: 5 }])
  await ensureProductUsageExpiry()
  expect(db.$transaction).toHaveBeenCalledOnce()
  expect(db.productUsageTotal.update).toHaveBeenCalledWith({ where: { id: 'keep' }, data: { value: { increment: 5 } } })
  expect(db.productUsageTotal.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['duplicate'] } } })
})

it('retries a conflicting repair but fails startup for unrelated database failures', async () => {
  answerBuilds([{}, { fails: { meta: { code: 11000 } } }])
  db.$transaction.mockRejectedValueOnce({ code: 'P2034' })
  await expect(ensureProductUsageExpiry()).resolves.toBeUndefined()
  answerBuilds([{ fails: new Error('permission denied') }])
  await expect(ensureProductUsageExpiry()).rejects.toThrow('permission denied')
})

it('bounds duplicate repair work and refuses to claim readiness without a unique key', async () => {
  answerBuilds([{}], { fails: { meta: { code: 11000 } } })
  db.productUsageTotal.groupBy.mockResolvedValue([])
  await expect(ensureProductUsageExpiry()).rejects.toThrow('aggregate key is not ready')
  expect(db.$transaction).toHaveBeenCalledTimes(10)
})

it('setup ingestion never reads an account and expires after yesterday', async () => {
  const setup = { id: report.id, day: report.day, counters: { setup_desktop_sign_in_ok: 1 } }
  expect(await ingestSetupUsage(setup, now)).toEqual({ accepted: true })
  expect(db.productUsagePreference.findMany).not.toHaveBeenCalled()
  expect(db.analyticsMachineState.findMany).not.toHaveBeenCalled()
  expect(JSON.stringify(db.productUsageReceipt.createMany.mock.calls)).not.toContain('setup_desktop')
  expect(await ingestSetupUsage({ ...setup, day: '2026-10-11' }, now)).toMatchObject({ reason: 'EXPIRED' })
  expect(await ingestSetupUsage({ ...setup, day: '2026-10-12' }, now)).toMatchObject({ accepted: true })
})

it('Hub totals share the setup path: unlinked receipt, atomic totals, a retried receipt counts once', async () => {
  const hub = { id: report.id, day: report.day, counters: { hub_view_harness_visitor: 3, hub_fork: 1 } }
  expect(await ingestSetupUsage(hub, now)).toEqual({ accepted: true })
  await flushRelayUsage()
  expect(db.productUsagePreference.findMany).not.toHaveBeenCalled()
  expect(db.$runCommandRaw.mock.calls[0][0].updates).toEqual([
    { q: { dayUtc: { $date: '2026-10-13T00:00:00.000Z' }, metric: 'hub_view_harness_visitor' }, u: { $inc: { value: 3 } }, upsert: true },
    { q: { dayUtc: { $date: '2026-10-13T00:00:00.000Z' }, metric: 'hub_fork' }, u: { $inc: { value: 1 } }, upsert: true },
  ])
  db.$runCommandRaw.mockClear()
  db.productUsageReceipt.findMany.mockResolvedValue([{ id: report.id }])
  expect(await ingestSetupUsage(hub, now)).toEqual({ accepted: true })
  expect(db.$runCommandRaw).not.toHaveBeenCalled()
  expect(await ingestSetupUsage({ ...hub, day: '2026-10-11' }, now)).toMatchObject({ reason: 'EXPIRED' })
})

it('keeps anonymous transport and the phone opt-in unchanged while Desktop evolves independently', () => {
  expect(readFileSync(new URL('../../../desktop/lib/measurement/setup_transport.dart', import.meta.url), 'utf8'))
    .toBe(readFileSync(new URL('../../../mobile/lib/measurement/setup_transport.dart', import.meta.url), 'utf8'))
  // Desktop keeps its Settings-only default-on preference; the phone defaults on too, with its opt-out
  // kept on the phone and carried to the account at sign-in — and says so on its signed-out line.
  const choice = (app: string) => readFileSync(new URL(`../../../${app}/lib/measurement/setup_usage_choice.dart`, import.meta.url), 'utf8')
  for (const words of ['Share setup and sign-in counts',
    'On unless you turn it off; off also turns it off for your account when you sign in. Helps us find setup problems without sharing account details, prompts, or files.']) {
    expect(choice('mobile')).toContain(`'${words}'`)
  }
  const mobile = readFileSync(new URL('../../../mobile/lib/measurement/product_measurement.dart', import.meta.url), 'utf8')
  const desktop = readFileSync(new URL('../../../desktop/lib/measurement/product_measurement.dart', import.meta.url), 'utf8')
  const mobileFlows = [...mobile.split('enum ProductOutcome')[0].matchAll(/\w+\('([a-z_]+)'\)/g)].map(m => m[1])
  // The phone alone still links a computer, by its code: Desktop's computers of one account need no such step (#6350).
  for (const flow of mobileFlows.filter(flow => flow !== 'computer_link')) expect(desktop).toContain(`'${flow}'`)
  expect(mobile).not.toContain('product_health_contract.dart')
})

describe('activity marks', () => {
  const KEY = 'k'.repeat(32)
  const at = new Date('2026-10-13T12:00:00Z')
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at) })
  afterEach(() => { vi.useRealTimers() })
  const marks = () => db.$runCommandRaw.mock.calls.map(([command]) => command).filter(command => command.update === 'product_usage_activity')

  it('writes one pseudonymous mark per person per day, never the account id', async () => {
    await markActivity('PRIVATE_ACCOUNT', at, { surface: 'desktop' }, KEY)
    const subject = activitySubject('PRIVATE_ACCOUNT', KEY)
    expect(subject).toMatch(/^[0-9a-f]{32}$/)
    const [call, ...more] = marks()
    expect(more).toEqual([])
    expect(call).toEqual({ update: 'product_usage_activity', maxTimeMS: 5_000, updates: [{
      q: { subject, dayUtc: { $date: '2026-10-13T00:00:00.000Z' } }, upsert: true,
      u: [{ $set: {
        surfaces: { $setUnion: [{ $ifNull: ['$surfaces', []] }, ['desktop']] }, worked: { $ifNull: ['$worked', false] },
        signupDay: { $ifNull: ['$signupDay', { $date: '2026-10-01T00:00:00.000Z' }] }, staff: { $ifNull: ['$staff', false] },
        expiresAt: { $add: [{ $ifNull: ['$expiresAt', { $date: '2026-10-23T00:00:00.000Z' }] },
          { $divide: [0, { $cond: [{ $lt: ['$$NOW', { $date: '2026-10-13T12:00:10.000Z' }] }, 1, 0] }] }] },
      } }],
    }] })
    expect(JSON.stringify(call)).not.toContain('PRIVATE_ACCOUNT')
    expect(JSON.stringify(call)).not.toContain('person@example.com')
  })

  it('writes nothing without a key or while sharing is off', async () => {
    await markActivity('a', at, { surface: 'desktop' }, '')
    db.productUsagePreference.findUnique.mockResolvedValue({ enabled: false, revision: 3 })
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toEqual([])
  })

  it('costs one write per person, surface and kind a day, however often pings arrive', async () => {
    for (let i = 0; i < 5; i++) await markActivity('a', at, { surface: 'desktop' }, KEY)
    await markActivity('a', at, { surface: 'mobile' }, KEY)
    for (let i = 0; i < 3; i++) await markActivity('a', at, { worked: true }, KEY)
    expect(marks()).toHaveLength(3)
    expect(marks()[2].updates[0].u[0].$set.worked).toBe(true)
  })

  it('starts a new day at UTC midnight', async () => {
    await markActivity('a', new Date('2026-10-13T23:59:59.999Z'), { surface: 'web' }, KEY)
    await markActivity('a', new Date('2026-10-14T00:00:00.000Z'), { surface: 'web' }, KEY)
    expect(marks().map(command => command.updates[0].q.dayUtc.$date)).toEqual(['2026-10-13T00:00:00.000Z', '2026-10-14T00:00:00.000Z'])
  })

  it('marks staff so the rollup can leave them out', async () => {
    db.user.findUnique.mockResolvedValue({ createdAt: at, email: 'Someone@Autonomous.AI' })
    await markActivity('a', at, { worked: true }, KEY)
    expect(marks()[0].updates[0].u[0].$set).toMatchObject({ worked: true, staff: { $ifNull: ['$staff', true] }, surfaces: { $setUnion: [expect.anything(), []] } })
  })

  it('adds to the row when another process inserted the person\'s first mark of the day first', async () => {
    db.$runCommandRaw.mockResolvedValueOnce({ ok: 1, n: 0, writeErrors: [{ code: 11000 }] })
    await markActivity('a', at, { surface: 'tui' }, KEY)
    expect(marks()).toHaveLength(2)
    expect(marks()[1]).toEqual(marks()[0])
    await markActivity('a', at, { surface: 'tui' }, KEY)
    expect(marks()).toHaveLength(2) // written, so remembered
  })

  it('marks at once after sharing is turned on: a mark refused while it was off holds nothing back', async () => {
    db.productUsagePreference.findUnique.mockResolvedValueOnce({ enabled: false, revision: 1 })
    await markActivity('a', at, { worked: true }, KEY)
    expect(marks()).toEqual([])
    await markActivity('a', at, { worked: true }, KEY)
    expect(marks()).toHaveLength(1)
  })

  it('deletes the person\'s marks when sharing is turned off, and writes no more that day', async () => {
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    db.productUsagePreference.upsert.mockResolvedValue({ enabled: false, revision: 2 })
    await setProductUsageChoice('a', false)
    expect(db.productUsageActivity.deleteMany).toHaveBeenCalledWith({ where: { subject: activitySubject('a', KEY) } })
    db.productUsagePreference.findUnique.mockResolvedValue({ enabled: false, revision: 2 })
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toHaveLength(1)
  })

  it('turning sharing on deletes nothing', async () => {
    db.productUsagePreference.upsert.mockResolvedValue({ enabled: true, revision: 3 })
    await setProductUsageChoice('a', true)
    expect(db.productUsageActivity.deleteMany).not.toHaveBeenCalled()
    expect(db.accountUsageDay.deleteMany).not.toHaveBeenCalled()
  })

  it('deletes nothing without a key', async () => {
    await deleteActivity('a', '')
    expect(db.productUsageActivity.deleteMany).not.toHaveBeenCalled()
  })

  it('removes a mark written while sharing was being turned off elsewhere', async () => {
    // Sharing is on when this process checks, then another process saves off and deletes before the upsert lands.
    db.productUsagePreference.findUnique
      .mockResolvedValueOnce({ enabled: true, revision: 1 })
      .mockResolvedValueOnce({ enabled: false, revision: 2 })
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toHaveLength(1)
    expect(db.productUsageActivity.deleteMany).toHaveBeenCalledWith({ where: { subject: activitySubject('a', KEY) } })
    db.productUsagePreference.findUnique.mockResolvedValue({ enabled: true, revision: 3 })
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toHaveLength(2) // not remembered as marked
  })

  it.each([
    ['throws', () => { throw new Error('PRIVATE_DB_ERROR') }],
    ['reports a write error', () => ({ ok: 1, n: 0, writeErrors: [{ code: 50 }] })],
  ])('never throws: a missing user writes nothing, and a mark whose write %s is tried again after five minutes, not at the next ping', async (_, answer) => {
    db.user.findUnique.mockResolvedValueOnce(null)
    await expect(markActivity('gone', at, { surface: 'desktop' }, KEY)).resolves.toBeUndefined()
    expect(marks()).toEqual([])
    db.$runCommandRaw.mockImplementationOnce(async () => answer())
    await expect(markActivity('a', at, { surface: 'desktop' }, KEY)).resolves.toBeUndefined()
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toHaveLength(1)
    vi.setSystemTime(at.getTime() + 5 * 60_000)
    await markActivity('a', at, { surface: 'desktop' }, KEY)
    expect(marks()).toHaveLength(2)
  })
})

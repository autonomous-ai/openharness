import Fastify, { type FastifyRequest } from 'fastify'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const methods = vi.hoisted(() => ({ ingestProductUsage: vi.fn(), ingestSetupUsage: vi.fn(), productUsageChoice: vi.fn(), setProductUsageChoice: vi.fn() }))
vi.mock('../lib/productUsage.js', () => methods)
import { productUsageRoutes } from './productUsage.js'
import { LAUNCH_ERROR_FAMILIES, PRODUCT_USAGE_METRICS, PRODUCT_USAGE_MAX_COUNT } from '../types/productUsage.js'
import { HUB_METRICS, HUB_REPORT_MAX_COUNTERS, HUB_REPORT_MAX_VALUE } from '../lib/hubMetricsContract.js'
let app: ReturnType<typeof Fastify>
beforeEach(async () => {
  vi.resetAllMocks()
  app = Fastify({ logger: false })
  app.addHook('onRequest', async (req: FastifyRequest) => { if (req.headers.authorization === 'fixture') req.user = { sub: 'account' } as typeof req.user })
  await app.register(productUsageRoutes)
  methods.productUsageChoice.mockResolvedValue({ enabled: true, revision: 0 })
  methods.ingestProductUsage.mockResolvedValue({ accepted: true })
  methods.ingestSetupUsage.mockResolvedValue({ accepted: true })
})
afterEach(() => app.close())
const good = { schemaVersion: 1, revision: 0, id: 'cf1c5a03-388c-4265-b5fb-a4c3d47e407f', day: '2026-10-13', counters: { turns_started: 1 } }
const submit = (payload: unknown) => app.inject({ method: 'POST', url: '/api/product-usage/report', headers: { authorization: 'fixture' }, payload: payload as Record<string, unknown> })
it('requires a signed-in account and does not let the report choose its identity', async () => {
  expect((await app.inject({ method: 'POST', url: '/api/product-usage/report', payload: good })).statusCode).toBe(401)
  expect((await submit(good)).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledWith('account', good)
})
it.each([
  { ...good, prompt: 'PRIVATE_CANARY' }, { ...good, userId: 'PRIVATE_CANARY' },
  { ...good, counters: { 'PRIVATE_CANARY': 1 } }, { ...good, counters: { turns_started: 'PRIVATE_CANARY' } },
  { ...good, counters: { turns_started: -1 } }, { ...good, counters: { turns_started: 100001 } },
  { ...good, counters: { turns_started: 1.5 } }, { ...good, id: 'PRIVATE_CANARY' },
])('refuses unknown fields and malformed values without echoing them', async payload => {
  const response = await submit(payload)
  expect(response.statusCode).toBe(400)
  expect(response.body).not.toContain('PRIVATE_CANARY')
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
})
it('keeps a report with a name this backend does not know yet, without that name', async () => {
  const context = { surface: 'cli', release: '0.4.18', platform: 'macos', channel: 'production' }
  const response = await submit({ ...good, context, counters: { turns_started: 2, PRIVATE_CANARY_from_a_newer_client: 1 } })
  expect(response.statusCode).toBe(200)
  expect(response.body).not.toContain('PRIVATE_CANARY')
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { turns_started: 2, health_cli_report_unknown_metric: 1 } })
})
it('accepts exactly the 25 Desktop stall names', async () => {
  const places = ['clipboard', 'process_start', 'file_io', 'file_sync', 'socket_wait', 'webview',
    'text_layout', 'raster_wait', 'swift_handler', 'dart', 'other']
  const names = [...places.flatMap(place => [
    `health_desktop_stall_${place}_1s_to_5s`, `health_desktop_stall_${place}_over_5s`,
  ]), 'health_desktop_stall_watched', 'health_desktop_stall_day_over_1s', 'health_desktop_stall_day_over_5s']
  expect(PRODUCT_USAGE_METRICS.filter(name => /^health_\w+_stall_/.test(name)).sort()).toEqual([...names].sort())

  const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' }
  const counters = Object.fromEntries(names.map(name => [name, 1]))
  const payload = { ...good, context, counters }
  expect((await submit(payload)).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', payload)

  const unknown = { health_desktop_stall_PRIVATE_CANARY_over_5s: 1, health_cli_stall_watched: 1 }
  const mixed = await submit({ ...payload, counters: { ...counters, ...unknown } })
  expect(mixed.statusCode).toBe(200)
  expect(mixed.body).not.toContain('PRIVATE_CANARY')
  expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account',
    { ...payload, counters: { ...counters, health_desktop_report_unknown_metric: 1 } })

  const rejected = await submit({ ...payload, counters: unknown })
  expect(rejected.statusCode).toBe(400)
  expect(rejected.body).not.toContain('PRIVATE_CANARY')
  expect((await app.inject({ method: 'POST', url: '/api/product-usage/report', payload })).statusCode).toBe(401)
  expect((await submit({ ...payload, counters: { health_desktop_stall_watched: -1 } })).statusCode).toBe(400)
  expect(methods.ingestProductUsage).toHaveBeenCalledTimes(2)
})
it('an older CLI\'s report naming not_leader or leads_tab keeps its known counters and is marked', async () => {
  // Gone with the tab leader (#5165): a CLI from before still counts them, and its report is not refused for it.
  const context = { surface: 'cli', release: '0.7.38', platform: 'macos', channel: 'production' }
  const counters = { agent_keys_sent: 1, agent_keys_refused_not_leader: 1, agent_keys_refused_leads_tab: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { agent_keys_sent: 1, health_cli_report_unknown_metric: 1 } })
})
it('takes the account switch\'s counters, and drops an end it does not know', async () => {
  // #5661: a CLI sends these only after the backend that names them is out.
  const context = { surface: 'cli', release: '0.7.80', platform: 'macos', channel: 'production' }
  const counters = { account_switch_claude_tap_done: 1, account_switch_codex_auto_no_account: 2, account_offered_claude: 3,
    account_all_limited_codex: 1, account_codex_went_back_active_writer: 1, account_codex_went_back_launch: 2 }
  expect((await submit({ ...good, context, counters: { ...counters, account_switch_claude_tap_other: 1 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { ...counters, health_cli_report_unknown_metric: 1 } })
})
it('takes account add, sign-in and remove counters, and drops an end it does not know', async () => {
  // #5944: a CLI sends these only after the backend that names them is out.
  const context = { surface: 'cli', release: '0.7.80', platform: 'macos', channel: 'production' }
  const counters = { account_add_claude_ok: 1, account_sign_in_codex_expired: 2, account_remove_claude_in_use: 1 }
  expect((await submit({ ...good, context, counters: { ...counters, account_add_claude_other: 1 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { ...counters, health_cli_report_unknown_metric: 1 } })
})
it('takes the count of a Codex status run Harness ended, and drops one for Claude Code, which is never ended', async () => {
  // #5995: a CLI sends it only after the backend that names it is out.
  const context = { surface: 'cli', release: '0.7.90', platform: 'macos', channel: 'production' }
  const counters = { account_status_codex_ended_by_harness: 2 }
  expect((await submit({ ...good, context, counters: { ...counters, account_status_claude_ended_by_harness: 1 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { ...counters, health_cli_report_unknown_metric: 1 } })
})
it('keeps an older client\'s report minus its Hachi counters, and refuses one made of them alone', async () => {
  // Gone with Hachi (#5466): a Desktop or CLI from before still counts them, and its report is not refused for it.
  const desktop = { surface: 'desktop', release: '0.7.40', platform: 'macos', channel: 'production' }
  expect((await submit({ ...good, context: desktop, counters: { ui_desktop_hachi_switch_on: 1, ui_desktop_sign_in_ok: 1 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account',
    { ...good, context: desktop, counters: { ui_desktop_sign_in_ok: 1, health_desktop_report_unknown_metric: 1 } })
  const cli = { surface: 'cli', release: '0.7.40', platform: 'linux', channel: 'production' }
  expect((await submit({ ...good, context: cli, counters: { hachi_turns_person: 2, launch_hachi_started_claude: 1, turns_started: 3 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account',
    { ...good, context: cli, counters: { turns_started: 3, health_cli_report_unknown_metric: 1 } })
  // Hachi's names alone are refused as any report of unknown names alone is: it loses nothing but Hachi's counts.
  expect((await submit({ ...good, context: cli, counters: { hachi_goal_done: 1 } })).statusCode).toBe(400)
  expect(methods.ingestProductUsage).toHaveBeenCalledTimes(2)
})
it('keeps a setup report with a name this backend does not know yet, without that name', async () => {
  const setup = { schemaVersion: 1, id: good.id, day: good.day, sharing: 'default',
    counters: { setup_desktop_sign_in_started: 1, setup_desktop_PRIVATE_CANARY: 1 } }
  const response = await app.inject({ method: 'POST', url: '/api/product-usage/setup', payload: setup })
  expect(response.statusCode).toBe(200)
  expect(methods.ingestSetupUsage).toHaveBeenCalledExactlyOnceWith(
    { ...setup, counters: { setup_desktop_sign_in_started: 1 } })
})
it('does not reflect a database error or report contents', async () => {
  methods.ingestProductUsage.mockRejectedValue(new Error('PRIVATE_CANARY'))
  const response = await submit(good)
  expect(response.statusCode).toBe(503)
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
/** A busy answer says when to come back: whole seconds, spread over 30 to 120 so a refused fleet does not return at once. */
function expectRetryAfter(response: { headers: Record<string, unknown> }) {
  const seconds = Number(response.headers['retry-after'])
  expect(Number.isInteger(seconds)).toBe(true)
  expect(seconds).toBeGreaterThanOrEqual(30)
  expect(seconds).toBeLessThanOrEqual(120)
}
it('returns retryable backpressure without admitting another database write', async () => {
  methods.ingestProductUsage.mockRejectedValue({ code: 'USAGE_BUSY', message: 'PRIVATE_CANARY' })
  const response = await submit(good)
  expect(response.statusCode).toBe(429)
  expect(response.json().error.code).toBe('USAGE_BUSY')
  expectRetryAfter(response)
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
// Contention that outlasted its retries is load, not an outage: try later, with the cause kept apart.
it.each([['P2034', 'USAGE_WRITE_CONFLICT'], ['P2002', 'USAGE_WRITE_CONFLICT'],
  ['P2028', 'USAGE_TRANSACTION_FAILED'], ['P2024', 'USAGE_BUSY']])(
  'answers busy storage error %s with 429, its fixed category and a Retry-After', async (code, expected) => {
    methods.ingestProductUsage.mockRejectedValue(Object.assign(new Error('PRIVATE_CANARY'), { code, meta: 'PRIVATE_CANARY' }))
    const response = await submit(good)
    expect(response.statusCode).toBe(429)
    expect(response.json().error.code).toBe(expected)
    expectRetryAfter(response)
    expect(response.body).not.toContain('PRIVATE_CANARY')
  },
)
it('answers a Mongo lock wait that outlasted its retries as busy', async () => {
  methods.ingestProductUsage.mockRejectedValue(new Error('PRIVATE_CANARY Error code 24 (LockTimeout): Unable to acquire IX lock, labels: {"TransientTransactionError"}'))
  const response = await submit(good)
  expect(response.statusCode).toBe(429)
  expect(response.json().error.code).toBe('USAGE_BUSY')
  expectRetryAfter(response)
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
// An outage stays 503, so the counters still show storage down.
it.each(['P1001', 'PRIVATE_CANARY'])('answers storage error %s as unavailable, not busy', async code => {
  methods.ingestProductUsage.mockRejectedValue(Object.assign(new Error('PRIVATE_CANARY'), { code }))
  const response = await submit(good)
  expect(response.statusCode).toBe(503)
  expect(response.json().error.code).toBe('USAGE_UNAVAILABLE')
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
it('accepts the same native Desktop report exercised through the real daemon proxy', async () => {
  const report = JSON.parse(readFileSync(new URL('../../../tests/fixtures/desktop-product-usage-report.json', import.meta.url), 'utf8'))
  expect((await submit(report)).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', report)
})
it('also sanitizes malformed JSON and oversized bodies before schema validation', async () => {
  for (const payload of ['{"prompt":"PRIVATE_CANARY', JSON.stringify({ prompt: 'PRIVATE_CANARY'.repeat(1000) })]) {
    const response = await app.inject({ method: 'POST', url: '/api/product-usage/report', headers: {
      authorization: 'fixture', 'content-type': 'application/json',
    }, payload })
    expect([400, 413]).toContain(response.statusCode)
    expect(response.body).not.toContain('PRIVATE_CANARY')
    expect(methods.ingestProductUsage).not.toHaveBeenCalled()
  }
})
it('does not expose preference lookup failures', async () => {
  methods.productUsageChoice.mockRejectedValue(new Error('PRIVATE_CANARY'))
  const response = await app.inject({ method: 'GET', url: '/api/product-usage/settings', headers: { authorization: 'fixture' } })
  expect(response.statusCode).toBe(503)
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
it('the visible control changes only the authenticated account', async () => {
  const request = { method: 'POST' as const, url: '/api/product-usage/settings', headers: { authorization: 'fixture' }, payload: { enabled: false } }
  expect((await app.inject(request)).statusCode).toBe(200)
  expect(methods.setProductUsageChoice).toHaveBeenCalledWith('account', false)
  expect((await app.inject({ ...request, payload: { enabled: true, userId: 'another' } })).statusCode).toBe(400)
})

it('the complete vocabulary fits bounded chunks, including the longest metric keys', async () => {
  for (let i = 0; i < PRODUCT_USAGE_METRICS.length; i += 64) {
    const payload = { ...good, context: { surface: 'desktop', release: '999.999.999', platform: 'windows', channel: 'production' }, counters: Object.fromEntries(PRODUCT_USAGE_METRICS.slice(i, i + 64).map(k => [k, PRODUCT_USAGE_MAX_COUNT])) }
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(8192)
    expect((await submit(payload)).statusCode).toBe(200)
  }
})

it('takes the CLI\'s launch codes, late launch failures and first launches by engine, and still no name outside the list', async () => {
  const context = { surface: 'cli', release: '0.4.9', platform: 'macos', channel: 'production' }
  const counters = { launch_failed_other: 2, launch_failed_code_invalid_prompt: 1, launch_failed_code_unlisted: 1,
    launch_late_failed: 1, launch_late_failed_code_engine_did_not_start: 1, create_error_code_none: 1,
    resume_error_code_session_not_found: 1, first_launch_engine_claude: 1, first_launch_claude_signed_in: 1,
    first_launch_engine_other: 1, first_launch_codex_unknown: 1,
    // Every delete and restart refusal by its code, the `setup` kind's own included.
    delete_error_code_delete_failed: 1, restart_error_code_spawn_failed: 1, restart_error_code_internal: 1,
    // The phone's again, apart.
    phone_delete_error_code_delete_failed: 1, phone_restart_error_code_spawn_failed: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledWith('account', expect.objectContaining({ counters }))
  methods.ingestProductUsage.mockClear()
  // A name outside the list is never stored: the report keeps its known counters without it (an unknown
  // name no longer refuses the whole report), and alone it is still refused.
  for (const name of ['launch_failed_code_PRIVATE_CANARY', 'launch_failed_code_ENGINE_DID_NOT_START', 'fork_error_code_internal',
    'first_launch_engine_cursor', 'first_launch_opencode_signed_in', 'launch_late_failed_other']) {
    const response = await submit({ ...good, context, counters: { launch_late_failed: 1, [name]: 1 } })
    expect(response.statusCode, name).toBe(200)
    expect(response.body).not.toContain('PRIVATE_CANARY')
    expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account', expect.objectContaining(
      { counters: { launch_late_failed: 1, health_cli_report_unknown_metric: 1 } }))
    expect((await submit({ ...good, context, counters: { [name]: 1 } })).statusCode, name).toBe(400)
  }
})
it('keeps an OpenClaw with no Gateway token and one that did not take its first task as listed codes in every family', async () => {
  const context = { surface: 'cli', release: '0.6.20', platform: 'macos', channel: 'production' }
  const counters = Object.fromEntries(LAUNCH_ERROR_FAMILIES.flatMap(family =>
    ['openclaw_no_token', 'first_task_not_taken'].map(code => [`${family}_${code}`, 1])))
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context, counters })
})

it('takes a phone build context: its release and iOS or Android, nothing finer', async () => {
  for (const platform of ['ios', 'android']) {
    const response = await submit({ ...good, context: { surface: 'phone', release: '1.0.3', platform, channel: 'production' } })
    expect(response.statusCode).toBe(200)
  }
  const model = await submit({ ...good, context: { surface: 'phone', release: '1.0.3', platform: 'iPhone15,2', channel: 'production' } })
  expect(model.statusCode).toBe(400)
})

it('takes how the phone opened Find or Computers, and the phone\'s own requests, and nothing else', async () => {
  const context = { surface: 'phone', release: '1.0.4', platform: 'ios', channel: 'production' }
  const counters = { ui_phone_screen_find_swipe: 2, ui_phone_screen_find_button: 1, ui_phone_screen_computers_swipe: 1,
    ui_phone_screen_computers_button: 1, request_phone_create_started: 1, request_phone_resume_error_other: 1,
    request_phone_resume_reason_busy: 1, request_phone_automatic_history_ok: 1, request_phone_automatic_store_list_error_timeout: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  for (const name of ['ui_phone_screen_settings_swipe', 'ui_phone_screen_find_pinch', 'ui_desktop_screen_find_swipe',
    'request_phone_automatic_create_ok', 'request_desktop_automatic_history_ok']) {
    expect((await submit({ ...good, context, counters: { [name]: 1 } })).statusCode).toBe(400)
  }
})

it('takes the Desktop\'s Add Phone card and each way into Add Phone, and no other name like them', async () => {
  const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' }
  const counters = { ui_desktop_phone_offer_started: 2, ui_desktop_phone_offer_ok: 1, ui_desktop_phone_offer_cancelled: 1,
    ui_desktop_phone_offer_unknown: 1, ui_desktop_phone_offer_over_1m: 1, ui_desktop_add_phone_offer: 1,
    ui_desktop_phone_offer_after_work_started: 1, ui_desktop_phone_offer_after_work_ok: 1,
    ui_desktop_phone_offer_away_waited_started: 1, ui_desktop_phone_offer_away_finished_cancelled: 1,
    ui_desktop_add_phone_titlebar: 2, ui_desktop_add_phone_menu: 1, ui_desktop_add_phone_account: 1,
    ui_desktop_add_phone_machines: 1, ui_desktop_add_phone_command: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  for (const name of ['ui_desktop_add_phone_welcome', 'ui_desktop_add_phone_qr', 'ui_phone_add_phone_offer', 'ui_web_add_phone_command']) {
    expect((await submit({ ...good, context, counters: { [name]: 1 } })).statusCode).toBe(400)
  }
})

it('takes a tester\'s build as its own channel, and the phone\'s new onboarding names, and no other channel', async () => {
  const context = { surface: 'phone', release: '1.0.7', platform: 'ios', channel: 'testing' }
  const counters = { ui_phone_first_open: 1, ui_phone_sign_in_new_account: 1, ui_phone_computer_wait_joined_after_leaving: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  expect((await submit({ ...good, context: { ...context, channel: 'beta' } })).statusCode).toBe(400)
})

it('rejects extra context, custom versions and device fingerprints without echoing them', async () => {
  const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' }
  for (const c of [{ ...context, path: 'PRIVATE_CANARY' }, { ...context, release: 'PRIVATE_CANARY' },
    { ...context, platform: 'PRIVATE_CANARY' }, { ...context, channel: 'PRIVATE_CANARY' }]) {
    const response = await submit({ ...good, context: c })
    expect(response.statusCode).toBe(400); expect(response.body).not.toContain('PRIVATE_CANARY')
  }
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
})

const setup = { schemaVersion: 1, consent: true, id: good.id, day: good.day, counters: { setup_desktop_sign_in_started: 1 } }
const sendSetup = (payload: unknown = setup, headers = {}) => app.inject({ method: 'POST', url: '/api/product-usage/setup', payload: payload as Record<string, unknown>, headers })
it('keeps legacy explicit setup opt-in without credentials or account lookup', async () => {
  expect((await sendSetup()).statusCode).toBe(200)
  expect(methods.ingestSetupUsage).toHaveBeenCalledWith(setup)
  expect(methods.productUsageChoice).not.toHaveBeenCalled()
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
  for (const payload of [{ ...setup, consent: false }, { ...setup, account: 'PRIVATE_CANARY' },
    { ...setup, counters: { turns_started: 1 } }, { ...setup, counters: { setup_desktop_sign_in_started: 1001 } },
    // hn has no signed-out channel: it counts only through its signed-in daemon.
    { ...setup, counters: { setup_tui_sign_in_started: 1 } }, { ...setup, counters: { ui_tui_sign_in_started: 1 } }]) {
    const response = await sendSetup(payload)
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain('PRIVATE_CANARY')
  }
  for (const headers of [{ authorization: 'fixture' }, { cookie: 'PRIVATE_CANARY' }]) expect((await sendSetup(setup, headers)).statusCode).toBe(400)
})
it('accepts why a Desktop sign-in ended, from the fixed reasons only', async () => {
  const counters = { setup_desktop_sign_in_started: 2, setup_desktop_sign_in_failed: 1, setup_desktop_sign_in_reason_no_result: 1,
    setup_desktop_sign_in_reason_cancelled: 1 }
  expect((await sendSetup({ ...setup, counters })).statusCode).toBe(200)
  expect(methods.ingestSetupUsage).toHaveBeenCalledWith({ ...setup, counters })
  methods.ingestSetupUsage.mockClear()
  for (const reason of ['PRIVATE_CANARY', 'NO_RESULT']) {
    const response = await sendSetup({ ...setup, counters: { [`setup_desktop_sign_in_reason_${reason}`]: 1 } })
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain('PRIVATE_CANARY')
  }
  // Only Desktop signs in through the CLI; the phone counts its sign-in by button.
  expect((await sendSetup({ ...setup, counters: { setup_phone_sign_in_reason_timeout: 1 } })).statusCode).toBe(400)
  expect(methods.ingestSetupUsage).not.toHaveBeenCalled()
})
it('accepts default-on sharing only for Desktop or phone setup, one at a time, without asserting consent', async () => {
  const { consent: _, ...fields } = setup
  const report = { ...fields, sharing: 'default' }
  const phone = { ...report, counters: { setup_phone_sign_in_started: 1, setup_phone_sign_in_google_ok: 1 } }
  for (const accepted of [report, phone]) {
    expect((await sendSetup(accepted)).statusCode).toBe(200)
    expect(methods.ingestSetupUsage).toHaveBeenCalledWith(accepted)
  }
  expect(methods.productUsageChoice).not.toHaveBeenCalled()
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
  methods.ingestSetupUsage.mockClear()
  for (const payload of [fields, { ...report, consent: true }, { ...report, sharing: 'off' },
    { ...report, counters: { setup_web_sign_in_started: 1 } },
    { ...report, counters: { ...setup.counters, setup_phone_sign_in_started: 1 } },
    { ...report, counters: { ui_desktop_sign_in_started: 1 } },
    { ...report, account: 'PRIVATE_CANARY' }]) {
    const response = await sendSetup(payload)
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain('PRIVATE_CANARY')
  }
  for (const headers of [{ authorization: 'fixture' }, { cookie: 'PRIVATE_CANARY' }]) {
    expect((await sendSetup(report, headers)).statusCode).toBe(400)
  }
  expect(methods.ingestSetupUsage).not.toHaveBeenCalled()
})
it('bounds untrusted setup writes independently of signed-in reports', async () => {
  let finish!: (value: unknown) => void
  methods.ingestSetupUsage.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  // A shared deferred completion releases all four admitted requests.
  const done = new Promise(resolve => { finish = resolve })
  methods.ingestSetupUsage.mockReturnValue(done)
  const pending = Array.from({ length: 4 }, () => sendSetup().then((r: { statusCode: number }) => r.statusCode))
  await vi.waitFor(() => expect(methods.ingestSetupUsage).toHaveBeenCalledTimes(4))
  const busy = await sendSetup()
  expect(busy.statusCode).toBe(429)
  expectRetryAfter(busy)
  expect((await submit(good)).statusCode).toBe(200)
  finish({ accepted: true })
  expect(await Promise.all(pending)).toEqual([200, 200, 200, 200])
})

const hub = { schemaVersion: 1, id: good.id, day: good.day, counters: { hub_view_harness_visitor: 3, hub_entry_search: 1, hub_fork: 1, hub_harness_dwell_over_1m: 2 } }
const sendHub = (payload: unknown = hub, headers = {}) => app.inject({ method: 'POST', url: '/api/product-usage/hub', payload: payload as Record<string, unknown>, headers })
it('accepts anonymous Hub totals through the setup receipt path without an account lookup', async () => {
  expect((await sendHub()).statusCode).toBe(200)
  expect(methods.ingestSetupUsage).toHaveBeenCalledExactlyOnceWith(hub)
  expect(methods.productUsageChoice).not.toHaveBeenCalled()
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
  // The whole vocabulary fits one report under the key cap and body limit at the largest values,
  // so the cap cannot be exceeded with valid names until the vocabulary outgrows it.
  const all = { ...hub, counters: Object.fromEntries(HUB_METRICS.map(k => [k, HUB_REPORT_MAX_VALUE])) }
  expect(HUB_METRICS.length).toBeLessThanOrEqual(HUB_REPORT_MAX_COUNTERS)
  expect(Buffer.byteLength(JSON.stringify(all))).toBeLessThan(4096)
  expect((await sendHub(all)).statusCode).toBe(200)
})
it('refuses Hub reports with credentials, foreign or malformed counters, or extra fields, without echoing them', async () => {
  for (const headers of [{ authorization: 'fixture' }, { cookie: 'PRIVATE_CANARY' }]) expect((await sendHub(hub, headers)).statusCode).toBe(400)
  for (const payload of [{ ...hub, counters: {} },
    { ...hub, counters: { PRIVATE_CANARY: 1 } }, { ...hub, counters: { hub_view_harness_PRIVATE_CANARY: 1 } },
    // Signed-in and setup counters have their own routes; they never arrive as anonymous Hub totals.
    { ...hub, counters: { turns_started: 1 } }, { ...hub, counters: { setup_desktop_sign_in_started: 1 } },
    { ...hub, counters: { hub_fork: 0 } }, { ...hub, counters: { hub_fork: HUB_REPORT_MAX_VALUE + 1 } }, { ...hub, counters: { hub_fork: 1.5 } },
    { ...hub, day: '2026-10-1' }, { ...hub, day: 'PRIVATE_CANARY' }, { ...hub, id: 'PRIVATE_CANARY' }, { ...hub, schemaVersion: 2 },
    { ...hub, url: 'https://PRIVATE_CANARY' }, { ...hub, referrer: 'PRIVATE_CANARY' }, { ...hub, consent: true }]) {
    const response = await sendHub(payload)
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain('PRIVATE_CANARY')
  }
  expect(methods.ingestSetupUsage).not.toHaveBeenCalled()
  // Nor do Hub counters ride the signed-in or setup reports.
  expect((await submit({ ...good, counters: { hub_fork: 1 } })).statusCode).toBe(400)
  expect((await sendSetup({ ...setup, counters: { hub_fork: 1 } })).statusCode).toBe(400)
})
it('answers busy storage behind setup and Hub reports as 429 with a Retry-After, and an outage as 503', async () => {
  for (const send of [() => sendSetup(), () => sendHub()]) {
    methods.ingestSetupUsage.mockRejectedValueOnce(Object.assign(new Error('PRIVATE_CANARY'), { code: 'P2034' }))
    const busy = await send()
    expect(busy.statusCode).toBe(429)
    expect(busy.json().error.code).toBe('USAGE_UNAVAILABLE')
    expectRetryAfter(busy)
    expect(busy.body).not.toContain('PRIVATE_CANARY')
    methods.ingestSetupUsage.mockRejectedValueOnce(Object.assign(new Error('PRIVATE_CANARY'), { code: 'P1001' }))
    const down = await send()
    expect(down.statusCode).toBe(503)
    expect(down.headers['retry-after']).toBeUndefined()
  }
})
it('does not reflect a Hub storage error', async () => {
  methods.ingestSetupUsage.mockRejectedValue(new Error('PRIVATE_CANARY'))
  const response = await sendHub()
  expect(response.statusCode).toBe(503)
  expect(response.body).not.toContain('PRIVATE_CANARY')
})
it('bounds Hub writes with a budget of their own, so they never starve setup measurement', async () => {
  let finish!: (value: unknown) => void
  const done = new Promise(resolve => { finish = resolve })
  methods.ingestSetupUsage.mockReturnValue(done)
  const pending = Array.from({ length: 4 }, () => sendHub().then((r: { statusCode: number }) => r.statusCode))
  await vi.waitFor(() => expect(methods.ingestSetupUsage).toHaveBeenCalledTimes(4))
  const busy = await sendHub()
  expect(busy.statusCode).toBe(429)
  expect(busy.json().error.code).toBe('USAGE_UNAVAILABLE')
  expectRetryAfter(busy)
  const setupWhileHubBusy = sendSetup()
  await vi.waitFor(() => expect(methods.ingestSetupUsage).toHaveBeenCalledTimes(5))
  finish({ accepted: true })
  expect(await Promise.all(pending)).toEqual([200, 200, 200, 200])
  expect((await setupWhileHubBusy).statusCode).toBe(200)
})
it('caps Hub writes per minute', async () => {
  vi.useFakeTimers({ now: new Date('2026-10-13T12:00:00Z'), toFake: ['Date'] })
  try {
    for (let i = 0; i < 240; i++) expect((await sendHub()).statusCode).toBe(200)
    expect((await sendHub()).statusCode).toBe(429)
    expect((await sendSetup()).statusCode).toBe(200)
    vi.setSystemTime(new Date('2026-10-13T12:01:00Z'))
    expect((await sendHub()).statusCode).toBe(200)
  } finally { vi.useRealTimers() }
})

it('feedback reduces a voluntary fixed choice to one unlinked, retry-safe count', async () => {
  const request = { method: 'POST' as const, url: '/api/product-usage/feedback', headers: { authorization: 'fixture' }, payload: { id: good.id, answer: 'useful' } }
  expect((await app.inject(request)).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledWith('account', expect.objectContaining({ id: good.id, revision: 0, counters: { feedback_useful: 1 } }))
  methods.ingestProductUsage.mockClear()
  const bad = await app.inject({ ...request, payload: { ...request.payload, task: 'PRIVATE_CANARY' } })
  expect(bad.statusCode).toBe(400); expect(bad.body).not.toContain('PRIVATE_CANARY')
  methods.productUsageChoice.mockResolvedValue({ enabled: false, revision: 1 })
  expect((await app.inject(request)).statusCode).toBe(409)
  expect(methods.ingestProductUsage).not.toHaveBeenCalled()
})

it('accepts every returning-offer skip and pairing-source counter', async () => {
  const metrics = [
    ...['started', 'ok', 'cancelled', 'unknown'].map(x => `ui_desktop_phone_offer_returning_${x}`),
    ...['has_phone', 'no_device_list', 'already_shown', 'stopped', 'cap_reached', 'not_signed_in',
      'viewer', 'card_showing', 'no_storage', 'account_changed', 'read_limit'].map(x => `ui_desktop_phone_offer_skipped_${x}`),
    ...['offer', 'titlebar', 'menu', 'account', 'machines', 'command'].map(x => `ui_desktop_add_phone_paired_${x}`),
  ]
  for (const metric of metrics) {
    const report = { ...good, context: { surface: 'desktop', release: '1.3.0', platform: 'macos', channel: 'production' },
      counters: { [metric]: 1 } }
    expect((await submit(report)).statusCode, metric).toBe(200)
    expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account', report)
  }
})

it('accepts every Import agent outcome from a Desktop (task #2379), and keeps it in the report', async () => {
  for (const measure of ['started', 'ok', 'failed', 'cancelled', 'unknown', 'under_1s', 'over_1m']) {
    const metric = `ui_desktop_agent_import_${measure}`
    const report = { ...good, context: { surface: 'desktop', release: '1.3.0', platform: 'macos', channel: 'production' },
      counters: { [metric]: 1 } }
    expect((await submit(report)).statusCode, metric).toBe(200)
    expect(methods.ingestProductUsage).toHaveBeenLastCalledWith('account', report)
  }
})

// Team accounts are removed from people's computers (anh Dee, 2026-11-10): the Desktop counts how each removal ends, so a removal
// that the system refused or the person cancelled is seen (standard 8). Removed (or already gone) is ok; refused or kept is failed.
it('takes the Desktop\'s Team account removal outcomes, and keeps no outcome it does not know', async () => {
  const context = { surface: 'desktop', release: '1.2.80', platform: 'macos', channel: 'production' }
  const counters = { ui_desktop_team_account_removal_started: 3, ui_desktop_team_account_removal_ok: 1, ui_desktop_team_account_removal_failed: 1,
    ui_desktop_team_account_removal_cancelled: 1, ui_desktop_team_account_removal_under_1s: 1 }
  expect((await submit({ ...good, context, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context, counters })
  // `kept` is no outcome: it is counted failed. A report carrying it keeps its known names and counts the other as unknown.
  methods.ingestProductUsage.mockClear()
  expect((await submit({ ...good, context, counters: { ui_desktop_team_account_removal_ok: 1, ui_desktop_team_account_removal_kept: 1 } })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context, counters: { ui_desktop_team_account_removal_ok: 1, health_desktop_report_unknown_metric: 1 } })
})

// The dial's counts (docs/plans/2026-11-23-dial-usage-counts-design.md) travel in a report of their own from the CLI's gateway.
const cli = { surface: 'cli', release: '0.6.82', platform: 'macos', channel: 'production' }
it('takes a report of dial counts only and keeps each name', async () => {
  const counters = { dial_used_installation_days: 1, dial_voice_delivered: 3 }
  const response = await submit({ ...good, context: cli, counters })
  expect(response.statusCode).toBe(200)
  expect(response.json().data).toEqual({ accepted: true })
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('takes the value from the dial: the counts, their flags and the period flags', async () => {
  const counters = { dial_value_installation_days: 1, dial_value_ring_answered_2m: 2, dial_value_ring_answered_10m_installation_days: 1,
    dial_value_ring_away_answered_10m: 1, dial_value_done_away_prompted_10m: 1, dial_value_week_installations: 1,
    dial_value_28d_installations: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('keeps dial names beside product names', async () => {
  const counters = { turns_started: 2, dial_connected_installation_days: 1, dial_open_ok: 4 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('takes the dial skill\'s names', async () => {
  const counters = Object.fromEntries(['dial_skill_claude_installation_days', 'dial_skill_codex_installation_days',
    'dial_notice_installation_days', 'dial_notice_claude', 'dial_notice_codex', 'dial_notice_other',
    'dial_notice_claude_installation_days', 'dial_notice_codex_installation_days', 'dial_notice_other_installation_days',
    'dial_notice_shown', 'dial_notice_no_dial', 'dial_notice_limited', 'dial_notice_proceeding', 'dial_notice_waiting',
    'dial_notice_plain']
    .map((name) => [name, 1]))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-15-dialog-needs-you-design.md, "Measure": written out from it, not from the contract's lists.
it('takes the dialog rings\' names (#5479)', async () => {
  const counters = Object.fromEntries(['dial_needs_dialog_account', 'dial_needs_dialog_trust', 'dial_needs_dialog_sign_in',
    'dial_needs_dialog_update', 'dial_needs_dialog_model'].map((name) => [name, 1]))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-17-claude-waiting-screens-design.md, "Measures": written out from it, not from the contract's lists.
it('takes the new dialog rings\' names (#5622)', async () => {
  const counters = Object.fromEntries(['dial_needs_dialog_bypass', 'dial_needs_dialog_api_key',
    'dial_needs_dialog_org_settings', 'dial_needs_dialog_held_message', 'dial_needs_dialog_mcp_input',
    'dial_needs_dialog_resume', 'dial_needs_dialog_credits', 'dial_needs_dialog_auto_mode',
    'dial_needs_dialog_renderer'].map((name) => [name, 1]))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// #6144: Claude Code's view scrolled up over its dialog, written out from the issue, not from the contract's lists.
it('takes the scrolled view\'s dialog ring\'s name (#6144)', async () => {
  const counters = { dial_needs_dialog_scrolled: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// #6154: a question cut at its top by a short pane, written out from the issue, not from the contract's lists.
it('takes the cut question\'s dialog ring\'s name (#6154)', async () => {
  const counters = { dial_needs_dialog_cut: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// #6173: Claude Code's permission or question over a draft in its box, written out from the issue, not from the contract's lists.
it('takes the dialog over a draft\'s ring\'s name (#6173)', async () => {
  const counters = { dial_needs_dialog_draft: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-17-codex-waiting-screens-design.md: written out from it, not from the contract's lists.
it('takes Codex\'s new dialog rings\' names (#5623)', async () => {
  const counters = { dial_needs_dialog_daemon: 1, dial_needs_dialog_sandbox: 1, dial_needs_dialog_verify: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-18-codex-more-waits-design.md: written out from it, not from the contract's lists.
it('takes Codex\'s safety stop ring\'s name (#5653)', async () => {
  const counters = { dial_needs_dialog_safety: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-16-codex-queued-question-design.md, "The measure": written out from it, not from the contract's lists.
it('takes the queued question ring\'s name (#5520)', async () => {
  const counters = { dial_needs_question_queued: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-17-dial-active-funnel-design.md: written out from it, not from the contract's lists.
it('takes the active funnel\'s names (#5604)', async () => {
  const counters = Object.fromEntries(['dial_active_installation_days', 'dial_funnel_connected_installation_days',
    'dial_active_d1_returning_installations', 'dial_active_d7_returning_installations',
    'dial_active_d28_returning_installations', 'dial_new_installations', 'dial_new_active_installations',
    'dial_new_d1_returning_installations', 'dial_new_d7_returning_installations', 'dial_new_d28_returning_installations',
    'dial_first_attach_installations']
    .map((name) => [name, 1]))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/product-measurement.md, "How many dials are active, or plugged in, in any 7 days?": written out from it.
it('takes the active and connected gaps\' names, and no other gap (#6012)', async () => {
  const counters = Object.fromEntries(['active', 'connected'].flatMap((kind) =>
    ['1', '2', '3', '4', '5', '6', '7plus'].map((gap) => [`dial_${kind}_gap_${gap}_installation_days`, 1])))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
  expect((await submit({ ...good, context: cli, counters: { dial_active_gap_7_installation_days: 1 } })).statusCode).toBe(400)
})
// docs/plans/2026-12-01-waiting-answered-counts-design.md, "Names": written out from it, not from the contract's lists.
it('takes the waiting cards\' names', async () => {
  const every = ['installation_days', 'shown', 'answered_under_30s', 'answered_30s_to_2m', 'answered_2m_to_10m',
    'answered_10m_to_1h', 'answered_over_1h']
  const named = (agents: string[], ends: string[]) => agents.flatMap((a) => ends.map((e) => [`dial_notice_waiting_${a}_${e}`, 1]))
  const counters = Object.fromEntries([...named(['claude', 'codex'], [...every, 'unprompted', 'maybe', 'none']),
    ...named(['claude_pane', 'codex_pane', 'other'], [...every, 'unknown'])])
  expect(Object.keys(counters)).toHaveLength(44)
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-02-notice-long-design.md, D3: Clarify is Claude Code's alone, so its count has no other agent.
it('takes Claude Code\'s clarified waiting cards, and no other agent\'s', async () => {
  const counters = { dial_notice_waiting_claude_clarified: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
  for (const name of ['dial_notice_waiting_codex_clarified', 'dial_notice_waiting_claude_pane_clarified']) {
    expect((await submit({ ...good, context: cli, counters: { [name]: 1 } })).statusCode).toBe(400)
  }
})
// Retired names (DIAL_RETIRED_METRICS): an older CLI still sends them, and a report refused for one is sent again for days.
it.each(['dial_notice_answered_10m', 'dial_notice_present_answered_10m', 'dial_stop_claude_no_nudge_present',
  'dial_stop_codex_no_nudge_present', 'dial_notice_present', 'dial_notice_present_roused'])(
  'takes a report with a retired name alone, as an older CLI sends it: %s', async (name) => {
    expect((await submit({ ...good, context: cli, counters: { [name]: 2 } })).statusCode).toBe(200)
    expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters: { [name]: 2 } })
  })
it('a retired name beside others is no unknown metric', async () => {
  const counters = { dial_notice_shown: 3, dial_notice_answered_10m: 2, dial_notice_present_answered_10m: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// What a newer CLI sends of a report an older one left with retired names alone (cli/src/gateway/productUsage.ts).
it('takes a report left with no name', async () => {
  expect((await submit({ ...good, context: cli, counters: {} })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters: {} })
})
it('takes the second look\'s names', async () => {
  const counters = { dial_nudge_claude: 1, dial_nudge_codex: 1, dial_nudge_claude_rang: 1, dial_nudge_codex_rang: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('takes the stops heard', async () => {
  const counters = { dial_stop_claude_installation_days: 1, dial_stop_claude: 1, dial_stop_claude_ask: 1,
    dial_stop_claude_ask_rang: 1, dial_stop_codex_installation_days: 1, dial_stop_codex: 1, dial_stop_codex_ask: 1,
    dial_stop_codex_ask_rang: 1 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-16-passing-states-capacity-design.md, "The names": written out from it, not from the lists.
it('takes the rings and passing states', async () => {
  const counters = Object.fromEntries([
    ...['harness', 'hook', 'remote'].flatMap((s) => [`dial_ring_wait_${s}`, `dial_ring_wait_${s}_cleared_5s`]),
    ...['harness', 'hook', 'herdr_core', 'listing', 'remote', 'rollout']
      .flatMap((s) => [`dial_ring_failed_${s}`, `dial_ring_failed_${s}_cleared_5s`]),
    ...['quota', 'capacity', 'other'].map((k) => `dial_ring_failed_kind_${k}`), 'dial_ring_installation_days',
  ].map((name) => [name, 1]))
  expect(Object.keys(counters)).toHaveLength(22)
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-07-codex-plugin-daemon-design.md, (ii) and (iii): written out from it, not from the contract's lists.
it('takes the Codex plugin\'s states and why an ask got no nudge', async () => {
  const counters = Object.fromEntries([
    ...['on_trusted', 'too_old', 'no_codex', 'own_marketplace', 'update_waiting', 'not_trusted', 'absent', 'failed']
      .map((s) => `dial_codex_plugin_${s}_installation_days`),
    ...['claude', 'codex'].flatMap((e) => ['no_dial', 'rang', 'clarify', 'cooldown']
      .map((w) => `dial_stop_${e}_no_nudge_${w}`)),
  ].map((name) => [name, 1]))
  expect(Object.keys(counters)).toHaveLength(16)
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
// docs/plans/2026-12-07-codex-0174-hook-trust-design.md, Design 4: written out from it, not from the contract's lists.
it('takes Codex\'s version buckets', async () => {
  const counters = Object.fromEntries(['below_min', 'known', 'newer', 'unknown']
    .map((v) => [`dial_codex_version_${v}_installation_days`, 1]))
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('takes a failed voice\'s new causes and the older check\'s two (#6372)', async () => {
  const counters = { dial_voice_failed_too_short: 4, dial_voice_failed_silent: 3, dial_voice_failed_speech_no_words: 2,
    dial_voice_failed_no_speech: 6, dial_voice_failed_no_words: 5 }
  expect((await submit({ ...good, context: cli, counters })).statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account', { ...good, context: cli, counters })
})
it('drops a dial name it does not know and keeps the rest', async () => {
  const response = await submit({ ...good, context: cli, counters: { dial_used_installation_days: 1, dial_future_name: 1 } })
  expect(response.statusCode).toBe(200)
  expect(methods.ingestProductUsage).toHaveBeenCalledExactlyOnceWith('account',
    { ...good, context: cli, counters: { dial_used_installation_days: 1, health_cli_report_unknown_metric: 1 } })
})

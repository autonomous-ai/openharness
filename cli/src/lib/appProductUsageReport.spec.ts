import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { APP_USAGE_VOCABULARY } from '../core/api.js'
import { appProductUsageReport, isAppProductUsageReport } from './appProductUsageReport.js'
import { HEALTH_MEASURES, CLI_REPORT_FAILURES } from './productHealthContract.js'
import { PRODUCT_USAGE_ADD_PHONE_METRICS, PRODUCT_USAGE_UI_METRICS } from './productUsageContract.js'

const native = JSON.parse(readFileSync(new URL('../../../tests/fixtures/desktop-product-usage-report.json', import.meta.url), 'utf8'))
const { context: _context, ...legacy } = native
const old = { ...legacy, counters: { ui_desktop_sign_in_ok: 1 } }

it('admits the current native report and every fixed Desktop health measure', () => {
  expect(isAppProductUsageReport(native)).toBe(true)
  const dart = readFileSync(new URL('../../../desktop/lib/measurement/product_health_contract.dart', import.meta.url), 'utf8')
  const wires = [...dart.split('class ProductUsageContext')[0].matchAll(/\('([^']+)'\)/g)].map(match => match[1])
  expect(wires.toSorted()).toEqual([...HEALTH_MEASURES,
    ...CLI_REPORT_FAILURES.map(reason => `report_failure_${reason}`)].toSorted())
  for (const wire of wires) expect(isAppProductUsageReport({ ...native, counters: { [`health_desktop_${wire}`]: 1000 } })).toBe(true)
  for (const platform of ['macos', 'windows', 'linux', 'other']) for (const channel of ['production', 'development']) {
    expect(isAppProductUsageReport({ ...native, context: { ...native.context, platform, channel, release: 'unknown' } })).toBe(true)
  }
})

const appMetrics = PRODUCT_USAGE_UI_METRICS.filter(metric => !metric.startsWith('ui_tui_'))
it('keeps all legacy app UI counters compatible, in bounded batches', () => {
  for (let i = 0; i < appMetrics.length; i += 32) {
    const counters = Object.fromEntries(appMetrics.slice(i, i + 32).map(key => [key, 1000]))
    expect(isAppProductUsageReport({ ...old, counters })).toBe(true)
  }
  expect(isAppProductUsageReport({ ...native, counters: old.counters })).toBe(true)
  expect(isAppProductUsageReport({ ...old, counters: {} })).toBe(true)
})

it('refuses arbitrary context, non-Desktop attribution, daemon counts and malformed values', () => {
  const counters = (key: string, count: unknown = 1) => ({ ...native, counters: { [key]: count } })
  const context = (change: object) => ({ ...native, context: { ...native.context, ...change } })
  const invalid = [null, [], {}, { ...native, prompt: 'PRIVATE_CANARY' }, { ...native, revision: -1 },
    { ...native, revision: Number.MAX_SAFE_INTEGER + 1 }, { ...native, schemaVersion: 2 },
    { ...native, id: 'PRIVATE_CANARY' }, { ...native, day: 'PRIVATE_CANARY' },
    { ...native, context: null }, { ...native, context: [] }, { ...native, context: {} },
    context({ userId: 'PRIVATE_CANARY' }), context({ release: '1.2.75-PRIVATE_CANARY' }), context({ release: '1000.1.1' }),
    context({ release: '01.2.75' }), context({ surface: 'cli' }), context({ platform: 'PRIVATE_CANARY' }),
    context({ channel: 'PRIVATE_CANARY' }), context({ release: undefined }),
    counters('turns_started'), counters('request_app_create_started'), counters('health_cli_collector_days'),
    counters('setup_desktop_sign_in_ok'), counters('ui_phone_sign_in_ok'), counters('ui_web_sign_in_ok'),
    // hn's are the daemon's to count from hn's own frame, never an app's report.
    counters('ui_tui_sign_in_ok'), counters('health_tui_funnel_first_work'),
    { ...old, counters: { ui_tui_sign_in_ok: 1 } }, { ...old, counters: { health_tui_funnel_first_work: 1 } },
    counters('PRIVATE_CANARY'), counters('health_desktop_collector_days', 'PRIVATE_CANARY'),
    ...[0, -1, 1001, 1.5, NaN, Infinity].map(value => counters('health_desktop_collector_days', value)),
    { ...old, counters: { health_desktop_collector_days: 1 } },
    { ...native, counters: [] }, { ...native, counters: null },
    { ...old, counters: Object.fromEntries(PRODUCT_USAGE_UI_METRICS.slice(0, 33).map(key => [key, 1])) },
  ]
  for (const value of invalid) expect(isAppProductUsageReport(value), JSON.stringify(value)).toBe(false)
  for (const key of ['id', 'revision', 'schemaVersion', 'day', 'counters']) {
    const missing = { ...native }; delete missing[key]
    expect(isAppProductUsageReport(missing)).toBe(false)
  }
})

it('drops names this contract does not know yet, says so once, and refuses everything else as before', () => {
  // A newer Desktop's report used to be refused whole, and the Desktop drops a refused packet for good.
  const counters = { ...native.counters, health_desktop_frame_from_the_future: 3, PRIVATE_CANARY: 'any value' }
  const kept = appProductUsageReport({ ...native, counters })
  expect(kept).toEqual({ ...native, counters: { ...native.counters, health_desktop_report_unknown_metric: 1 } })
  expect(JSON.stringify(kept)).not.toMatch(/future|PRIVATE_CANARY/)
  // A UI-only report has no surface to count that under, as at the backend.
  expect(appProductUsageReport({ ...old, counters: { ...old.counters, ui_desktop_from_the_future: 1 } })).toEqual(old)
  // A full report with one unknown name stays within 32 counters once it is counted.
  const full = Object.fromEntries(HEALTH_MEASURES.slice(0, 31).map(m => [`health_desktop_${m}`, 1]))
  expect(Object.keys(appProductUsageReport({ ...native, counters: { ...full, PRIVATE_CANARY: 1 } })!.counters)).toHaveLength(32)
  // Unchanged reports are forwarded as they are.
  expect(appProductUsageReport(native)).toBe(native)
  for (const refused of [
    // Nothing known left.
    { ...native, counters: { PRIVATE_CANARY: 1 } },
    // A known name an app may not file is not unknown: a daemon's, hn's, the phone's, the backend's own.
    ...['turns_started', 'health_cli_collector_days', 'health_tui_funnel_first_work', 'ui_phone_sign_in_ok',
      'health_desktop_report_unknown_metric'].map(key => ({ ...native, counters: { [key]: 1, PRIVATE_CANARY: 1 } })),
    // A known name's bad value, and more than 32 names, unknown ones included.
    { ...native, counters: { health_desktop_collector_days: 0, PRIVATE_CANARY: 1 } },
    { ...native, counters: { ...full, [`health_desktop_${HEALTH_MEASURES[31]}`]: 1, PRIVATE_CANARY: 1 } },
    { ...native, prompt: 'PRIVATE_CANARY', counters: { ...native.counters, PRIVATE_CANARY: 1 } },
  ]) expect(appProductUsageReport(refused), JSON.stringify(refused)).toBeUndefined()
})

it('announces vocabulary 6 including first-arrival, invite and existing Add Phone names', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(6)
  for (const measure of ['frame_slow_wait', 'frame_slow_build', 'frame_slow_raster', 'frame_long_collector']) {
    expect(appProductUsageReport({ ...native, counters: { [`health_desktop_${measure}`]: 1 } })).toBeDefined()
  }
  // The Add Phone card's flow and each way into Add Phone, from a Desktop, forwarded as they are.
  const addPhone = { ...native, counters: { ui_desktop_phone_offer_started: 1, ui_desktop_phone_offer_ok: 1,
    ui_desktop_phone_offer_after_work_started: 1, ui_desktop_phone_offer_after_work_cancelled: 1,
    ui_desktop_phone_offer_away_waited_ok: 1, ui_desktop_phone_offer_away_finished_unknown: 1,
    ui_desktop_phone_offer_cancelled: 1, ui_desktop_phone_offer_over_1m: 1,
    ...Object.fromEntries(PRODUCT_USAGE_ADD_PHONE_METRICS.map(metric => [metric, 1])) } }
  expect(appProductUsageReport(addPhone)).toBe(addPhone)
  expect(PRODUCT_USAGE_ADD_PHONE_METRICS).toEqual(['ui_desktop_add_phone_offer', 'ui_desktop_add_phone_titlebar',
    'ui_desktop_add_phone_menu', 'ui_desktop_add_phone_account', 'ui_desktop_add_phone_machines', 'ui_desktop_add_phone_command'])
  // Only a Desktop report with its context files them: not the legacy UI-only form.
  expect(appProductUsageReport({ ...old, counters: { ui_desktop_add_phone_menu: 1 } })).toBeUndefined()
})

it('forwards returning offers, every skip reason and every pairing source in vocabulary 6', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(6)
  const metrics = [
    ...['started', 'ok', 'cancelled', 'unknown', 'under_1s', 'over_1m'].map(x => `ui_desktop_phone_offer_returning_${x}`),
    ...['has_phone', 'no_device_list', 'already_shown', 'stopped', 'cap_reached', 'not_signed_in',
      'viewer', 'card_showing', 'no_storage', 'account_changed', 'read_limit'].map(x => `ui_desktop_phone_offer_skipped_${x}`),
    ...['offer', 'titlebar', 'menu', 'account', 'machines', 'command'].map(x => `ui_desktop_add_phone_paired_${x}`),
  ]
  for (const metric of metrics) {
    const report = { ...native, counters: { [metric]: 1 } }
    expect(appProductUsageReport(report), metric).toEqual(report)
  }
})

it('forwards Import agent outcomes in vocabulary 7 (task #2379)', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(7)
  const report = { ...native, counters: Object.fromEntries(['started', 'ok', 'failed', 'cancelled', 'unknown', 'over_1m']
    .map(measure => [`ui_desktop_agent_import_${measure}`, 1])) }
  expect(appProductUsageReport(report)).toBe(report)
})

it('forwards an opened agent Browser from a Desktop in vocabulary 9, and only the name', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(9)
  const report = { ...native, counters: { ...native.counters, agent_browser_opened: 3 } }
  expect(appProductUsageReport(report)).toBe(report)
  // Only a Desktop report with its context files it, and never the daemon's own agent browser counts.
  expect(appProductUsageReport({ ...old, counters: { agent_browser_opened: 1 } })).toBeUndefined()
  expect(appProductUsageReport({ ...native, counters: { agent_browser_start_ok: 1 } })).toBeUndefined()
  // An older vocabulary's names are forwarded as before.
  const older = { ...native, counters: { ui_desktop_agent_import_ok: 1, ui_desktop_add_phone_paired_menu: 1 } }
  expect(appProductUsageReport(older)).toBe(older)
})

it('forwards an older Desktop\'s report without its Hachi names, and says so once', () => {
  // Gone with Hachi (#5466): a Desktop from before still counts its window's, and its report is not refused for it.
  expect(appProductUsageReport({ ...native, counters: { ui_desktop_hachi_switch_on: 1, ui_desktop_sign_in_ok: 1 } }))
    .toEqual({ ...native, counters: { ui_desktop_sign_in_ok: 1, health_desktop_report_unknown_metric: 1 } })
  expect(appProductUsageReport({ ...native, counters: { hachi_open_failed_home_asleep: 1, ui_desktop_layout_chosen_list: 1 } }))
    .toEqual({ ...native, counters: { ui_desktop_layout_chosen_list: 1, health_desktop_report_unknown_metric: 1 } })
  // Hachi's names alone are refused as any report of unknown names alone is, as at the backend.
  expect(appProductUsageReport({ ...native, counters: { ui_desktop_hachi_open_tab: 1 } })).toBeUndefined()
})

it('forwards the Layout palette\'s choice from a Desktop in vocabulary 11, and never from an older report', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(11)
  const report = { ...native, counters: { ui_desktop_layout_chosen_list: 1, ui_desktop_layout_chosen_grid: 1 } }
  expect(appProductUsageReport(report)).toBe(report)
  expect(appProductUsageReport({ ...old, counters: { ui_desktop_layout_chosen_list: 1 } })).toBeUndefined()
})

const stallPlaces = ['clipboard', 'process_start', 'file_io', 'file_sync', 'socket_wait', 'webview',
  'text_layout', 'raster_wait', 'swift_handler', 'dart', 'other']
const stallCounters = {
  ...Object.fromEntries(stallPlaces.flatMap(place => [
    [`health_desktop_stall_${place}_1s_to_5s`, 1000],
    [`health_desktop_stall_${place}_over_5s`, 1],
  ])),
  health_desktop_stall_watched: 1,
  health_desktop_stall_day_over_1s: 1,
  health_desktop_stall_day_over_5s: 1,
}

it('announces vocabulary 12 for Desktop stalls', () => {
  expect(APP_USAGE_VOCABULARY).toBe(12)
})

it('forwards all 25 stall counters together from a macOS Desktop within the report limits', () => {
  expect(Object.keys(stallCounters)).toHaveLength(25)
  const report = { ...native, counters: stallCounters }
  expect(appProductUsageReport(report)).toBe(report)
  const full = { ...native, counters: { ...stallCounters, ...Object.fromEntries(Object.entries(native.counters).slice(0, 7)) } }
  expect(appProductUsageReport(full)).toBe(full)
  expect(appProductUsageReport({ ...full, counters: { ...full.counters, unknown: 1 } })).toBeUndefined()
  for (const count of [0, -1, 1.5, 1001, '1']) {
    expect(appProductUsageReport({ ...native, counters: { health_desktop_stall_clipboard_over_5s: count } })).toBeUndefined()
  }
})

it('drops an unknown stall place only when a known counter remains', () => {
  const unknown = { health_desktop_stall_future_place_over_5s: 1 }
  const known = { health_desktop_stall_watched: 1 }
  expect(appProductUsageReport({ ...native, counters: unknown })).toBeUndefined()
  expect(appProductUsageReport({ ...native, counters: { ...known, ...unknown } }))
    .toEqual({ ...native, counters: { ...known, health_desktop_report_unknown_metric: 1 } })
})

it('refuses known stalls outside a macOS Desktop even alongside a valid UI counter', () => {
  const counters = { ...old.counters, ...stallCounters }
  expect(appProductUsageReport({ ...legacy, counters })).toBeUndefined()
  for (const platform of ['windows', 'linux', 'ios', 'android', 'other']) {
    expect(appProductUsageReport({ ...native, context: { ...native.context, platform }, counters })).toBeUndefined()
  }
  expect(appProductUsageReport({ ...native, context: { ...native.context, surface: 'phone' }, counters })).toBeUndefined()
})

it('forwards Team account removal outcomes in vocabulary 8 (2026-11-10)', () => {
  expect(APP_USAGE_VOCABULARY).toBeGreaterThanOrEqual(8)
  const report = { ...native, counters: Object.fromEntries(['started', 'ok', 'failed', 'cancelled', 'unknown', 'under_1s']
    .map(measure => [`ui_desktop_team_account_removal_${measure}`, 1])) }
  expect(appProductUsageReport(report)).toBe(report)
})

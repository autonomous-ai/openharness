import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { cleanUsageContext, HEALTH_MEASURES, HEALTH_FLOWS, PRODUCT_HEALTH_METRICS } from '../types/productHealthContract.js'
import { PRODUCT_USAGE_ADD_PHONE_OPENINGS, PRODUCT_USAGE_DESKTOP_FLOWS } from '../types/productUsage.js'
import { DAILY_PRODUCT_METRICS } from './dailyProductUsage.js'
import { dailyProductHealth, healthBreakdowns } from './productHealth.js'

const context = { surface: 'desktop', release: '1.2.73', platform: 'macos', channel: 'production' } as const
it('keeps the CLI contract identical and every Desktop enum in the server vocabulary', () => {
  expect(readFileSync('../cli/src/lib/productHealthContract.ts', 'utf8')).toBe(readFileSync('src/types/productHealthContract.ts', 'utf8'))
  const dart = readFileSync('../desktop/lib/measurement/product_health_contract.dart', 'utf8')
  for (const metric of HEALTH_MEASURES) expect(dart).toContain(`'${metric}'`)
  const flows = readFileSync('../desktop/lib/measurement/product_measurement.dart', 'utf8')
  for (const flow of HEALTH_FLOWS) expect(flows).toContain(`'${flow}'`)
})
it('names the Desktop\'s Add Phone card and every way into Add Phone as the Desktop does', () => {
  const dart = readFileSync('../desktop/lib/measurement/product_measurement.dart', 'utf8')
  for (const flow of PRODUCT_USAGE_DESKTOP_FLOWS) expect(dart).toContain(`'${flow}'`)
  const openings = dart.split('enum AddPhoneOpening')[1].split('const AddPhoneOpening(')[0]
  expect([...openings.matchAll(/\w+\('([a-z_]+)'\)/g)].map(match => match[1])).toEqual([...PRODUCT_USAGE_ADD_PHONE_OPENINGS])
})
it('shows hn\'s session milestones beside the Desktop\'s', () => {
  const row = (metric: string, value: number) => ({ dayUtc: new Date('2026-10-01'), metric, value })
  const data = dailyProductHealth([row('health_tui_funnel_first_work', 3), row('health_tui_first_work_under_1m', 2),
    row('health_desktop_funnel_first_work', 7)], new Date('2026-10-04'))
  const [, desktop, tui] = data.daily[0].activation
  expect(desktop.milestones.first_work).toBe(7)
  expect(tui).toMatchObject({ milestones: { first_work: 3, setup_seen: null }, waitBuckets: { first_work_under_1m: 2 } })
  expect(tui.population).toBe('Consented signed-in hn sessions')
})
it('creates two independent margins with no joint dimensions or arbitrary labels', () => {
  expect(healthBreakdowns(context, 'turns_started')).toEqual(['breakdown:release:desktop:1.2.73:turns_started', 'breakdown:platform:desktop:macos:turns_started'])
  expect(healthBreakdowns({ ...context, channel: 'development' }, 'turns_started')).toEqual([])
  expect(healthBreakdowns(context, 'PRIVATE')).toEqual([])
  expect(cleanUsageContext({ ...context, release: 'PRIVATE/custom-build', private: 'PRIVATE' })).toEqual({ ...context, release: 'unknown' })
  expect(cleanUsageContext({ ...context, platform: 'PRIVATE' })).toBeUndefined()
})
it('margins the dial\'s who-uses flags and no other dial name', () => {
  const production = { surface: 'cli', release: '0.6.82', platform: 'linux', channel: 'production' } as const
  expect(healthBreakdowns(production, 'dial_used_installation_days')).toEqual([
    'breakdown:release:cli:0.6.82:dial_used_installation_days', 'breakdown:platform:cli:linux:dial_used_installation_days'])
  expect(healthBreakdowns(production, 'dial_voice_delivered')).toEqual([])
})
it('takes a tester\'s build as its own channel, with no release or platform margins', () => {
  const phone = { surface: 'phone', release: '1.0.7', platform: 'ios', channel: 'testing' } as const
  expect(cleanUsageContext(phone)).toEqual(phone)
  expect(healthBreakdowns(phone, 'ui_phone_computer_wait_started')).toEqual([])
  expect(cleanUsageContext({ ...phone, channel: 'beta' })).toBeUndefined()
})
it('splits phone onboarding counts by release and platform, and drops a development build', () => {
  const phone = { surface: 'phone', release: '1.0.3', platform: 'android', channel: 'production' } as const
  expect(healthBreakdowns(phone, 'ui_phone_computer_wait_started')).toEqual([
    'breakdown:release:phone:1.0.3:ui_phone_computer_wait_started', 'breakdown:platform:phone:android:ui_phone_computer_wait_started'])
  expect(healthBreakdowns({ ...phone, channel: 'development' }, 'ui_phone_computer_wait_started')).toEqual([])
  const row = (metric: string, value: number) => ({ dayUtc: new Date('2026-10-01'), metric, value })
  const data = dailyProductHealth([
    row('health_phone_collector_days', 25),
    row('breakdown:platform:phone:android:health_phone_collector_days', 25),
    row('breakdown:platform:phone:android:ui_phone_computer_wait_started', 12),
  ], new Date('2026-10-04'))
  expect(data.daily[0].coverage.phoneSessions).toBe(25)
  expect(data.breakdowns).toEqual([expect.objectContaining({ dimension: 'platform', surface: 'phone', bucket: 'android',
    counters: expect.objectContaining({ ui_phone_computer_wait_started: 12 }) })])
})

it('reads the relay\'s count of the phone\'s opens by release with the release\'s coverage', () => {
  const row = (metric: string, value: number) => ({ dayUtc: new Date('2026-10-01'), metric, value })
  const data = dailyProductHealth([
    row('breakdown:release:phone:1.0.8:health_phone_collector_days', 25),
    row('breakdown:release:phone:1.0.8:relay_mobile_opens', 344),
    row('breakdown:release:phone:unknown:health_phone_collector_days', 3),
    row('breakdown:release:phone:unknown:relay_mobile_opens', 9000),
    row('breakdown:release:phone:1.0.8:relay_mobile_debug_opens', 15104),
  ], new Date('2026-10-04'))
  expect(data.breakdowns).toEqual([expect.objectContaining({ dimension: 'release', surface: 'phone', bucket: '1.0.8',
    counters: { health_phone_collector_days: 25, relay_mobile_opens: 344 } })])
  expect(data.sparseBreakdownsSuppressed).toBe(1)
})
it('suppresses sparse labels, distinguishes missing from zero, and matures first-work cohorts', () => {
  const row = (day: string, metric: string, value: number) => ({ dayUtc: new Date(day), metric, value })
  const data = dailyProductHealth([
    row('2026-10-01', 'health_cli_first_interactive_work', 10),
    row('2026-10-01', 'health_cli_first_work_d1_return', 4),
    row('2026-10-02', 'health_cli_collector_days', 30),
    row('2026-10-01', 'breakdown:release:desktop:1.2.73:health_desktop_collector_days', 19),
    row('2026-10-01', 'breakdown:platform:desktop:macos:health_desktop_collector_days', 20),
    row('2026-10-01', 'breakdown:release:desktop:PRIVATE:turns_started', 500),
    row('2026-10-01', 'create_requests', 4), row('2026-10-01', 'create_ok', 2),
  ], new Date('2026-10-04'))
  expect(data.breakdowns).toHaveLength(1); expect(JSON.stringify(data)).not.toContain('1.2.73')
  expect(JSON.stringify(data)).not.toContain('PRIVATE')
  expect(data.daily[0].firstWorkRetention[0]).toMatchObject({ denominator: 10, returned: 4, percent: 40, mature: true })
  expect(data.daily[0].firstWorkRetention[1].percent).toBeNull()
  expect(data.daily[0].requestReconciliation[0]).toMatchObject({ starts: 4, outcomes: 2, difference: 2 })
  expect(data.daily[1].firstWorkRetention[0].denominator).toBeNull()
})

const stallPlaces = ['clipboard', 'process_start', 'file_io', 'file_sync', 'socket_wait', 'webview',
  'text_layout', 'raster_wait', 'swift_handler', 'dart', 'other']
const stallRow = (name: string, value: number, day = '2026-10-01') =>
  ({ dayUtc: new Date(day), metric: `health_desktop_stall_${name}`, value })

it('counts each stall once and keeps overlapping days separate', () => {
  const data = dailyProductHealth([
    stallRow('watched', 8), stallRow('day_over_1s', 3), stallRow('day_over_5s', 2),
    stallRow('dart_1s_to_5s', 4), stallRow('dart_over_5s', 2), stallRow('other_over_5s', 1),
  ], new Date('2026-10-04'))
  expect(data.daily[0]).toMatchObject({ desktopStalls: {
    watchedCollectorDays: 8, daysOver1s: 3, daysOver5s: 2, events: 7,
    byPlace: { dart: { from1sTo5s: 4, over5s: 2 }, other: { from1sTo5s: 0, over5s: 1 } },
  } })
})

it('distinguishes unwatched days from watched days without stalls', () => {
  const data = dailyProductHealth([
    { dayUtc: new Date('2026-10-01'), metric: 'health_desktop_collector_days', value: 25 },
    stallRow('dart_over_5s', 2, '2026-10-02'),
    stallRow('watched', 1, '2026-10-03'),
    stallRow('watched', 0, '2026-10-04'),
  ], new Date('2026-10-05'))
  const buckets = (count: number | null) =>
    Object.fromEntries(stallPlaces.map(place => [place, { from1sTo5s: count, over5s: count }]))
  const unknown = { watchedCollectorDays: null, daysOver1s: null, daysOver5s: null, events: null, byPlace: buckets(null) }
  expect(data.daily.map(row => row.desktopStalls)).toEqual([
    unknown,
    { ...unknown, byPlace: { ...unknown.byPlace, dart: { from1sTo5s: null, over5s: 2 } } },
    { watchedCollectorDays: 1, daysOver1s: 0, daysOver5s: 0, events: 0, byPlace: buckets(0) },
    { ...unknown, watchedCollectorDays: 0 },
  ])
})

it('writes stall margins only for Desktop in mixed reports', () => {
  const report = ['turns_started', ...DAILY_PRODUCT_METRICS.filter(name => name.startsWith('health_desktop_stall_'))]
  for (const client of [
    { ...context, surface: 'cli', platform: 'linux' },
    { ...context, surface: 'phone', platform: 'ios' },
  ] as const) {
    expect(report.flatMap(metric => healthBreakdowns(client, metric))).toEqual([
      `breakdown:release:${client.surface}:1.2.73:turns_started`,
      `breakdown:platform:${client.surface}:${client.platform}:turns_started`,
    ])
  }
  expect(healthBreakdowns(context, 'health_desktop_stall_watched')).toEqual([
    'breakdown:release:desktop:1.2.73:health_desktop_stall_watched',
    'breakdown:platform:desktop:macos:health_desktop_stall_watched',
  ])
})

it('ignores stored stall margins outside Desktop even at 20 collector-days', () => {
  const row = (metric: string, value: number) => ({ dayUtc: new Date('2026-10-01'), metric, value })
  const groups = ['release:cli:0.6.82', 'platform:cli:linux', 'release:phone:1.0.7', 'platform:phone:ios']
  const data = dailyProductHealth([
    stallRow('watched', 2),
    ...groups.flatMap(group => [
      row(`breakdown:${group}:health_${group.split(':')[1]}_collector_days`, 20),
      row(`breakdown:${group}:turns_started`, 4),
      row(`breakdown:${group}:health_desktop_stall_watched`, 2),
      row(`breakdown:${group}:health_desktop_stall_dart_over_5s`, 1),
    ]),
    row('breakdown:release:desktop:1.2.73:health_desktop_collector_days', 20),
    row('breakdown:release:desktop:1.2.73:health_desktop_stall_watched', 2),
  ], new Date('2026-10-04'))
  expect(data.daily[0].signals.health_desktop_stall_watched).toBe(2)
  expect(data.breakdowns.map(group => group.counters)).toEqual([
    { health_cli_collector_days: 20, turns_started: 4 },
    { health_cli_collector_days: 20, turns_started: 4 },
    { health_phone_collector_days: 20, turns_started: 4 },
    { health_phone_collector_days: 20, turns_started: 4 },
    { health_desktop_collector_days: 20, health_desktop_stall_watched: 2 },
  ])
})

it('reads all 25 stall totals and suppresses sparse margins', () => {
  const events = stallPlaces.flatMap((place, i) => [
    stallRow(`${place}_1s_to_5s`, 2 * i + 1), stallRow(`${place}_over_5s`, 2 * i + 2),
  ])
  const rows = [...events, stallRow('watched', 5), stallRow('day_over_1s', 4), stallRow('day_over_5s', 3)]
  expect(DAILY_PRODUCT_METRICS.filter(name => name.startsWith('health_desktop_stall_')).sort())
    .toEqual(rows.map(row => row.metric).sort())
  const margin = (group: string, metric: string, value: number) =>
    ({ dayUtc: new Date('2026-10-01'), metric: `breakdown:${group}:${metric}`, value })
  const data = dailyProductHealth([...rows,
    margin('release:desktop:1.2.73', 'health_desktop_collector_days', 19),
    margin('release:desktop:1.2.73', 'health_desktop_stall_watched', 20),
    margin('release:desktop:1.2.73', 'health_desktop_stall_dart_over_5s', 901),
    margin('release:desktop:1.2.74', 'health_desktop_stall_dart_over_5s', 902),
    margin('platform:desktop:macos', 'health_desktop_collector_days', 20),
    margin('platform:desktop:macos', 'health_desktop_stall_dart_over_5s', 7),
  ], new Date('2026-10-04'))
  expect(data.daily[0].signals).toEqual(Object.fromEntries(rows.map(row => [row.metric, row.value])))
  expect(data.daily[0].desktopStalls).toEqual({
    watchedCollectorDays: 5, daysOver1s: 4, daysOver5s: 3, events: 253,
    byPlace: Object.fromEntries(stallPlaces.map((place, i) => [place, { from1sTo5s: 2 * i + 1, over5s: 2 * i + 2 }])),
  })
  expect(data.breakdowns).toEqual([expect.objectContaining({
    dimension: 'platform', surface: 'desktop', bucket: 'macos', coverage: 20,
    counters: { health_desktop_collector_days: 20, health_desktop_stall_dart_over_5s: 7 },
  })])
  expect(data.sparseBreakdownsSuppressed).toBe(2)
  for (const hidden of ['1.2.73', '1.2.74', '901', '902']) expect(JSON.stringify(data)).not.toContain(hidden)
  for (const phrase of ['watched collector-days', 'visible macOS Desktop', 'five seconds also count for one second',
    'restarting', 'changing accounts', 'resetting the sharing choice', 'forced quits', 'early startup', 'hidden stalls',
    'missing proxy answer', 'sharing off', 'missed delivery']) {
    expect(data.definitions.desktopStalls).toContain(phrase)
  }
})

it('reports first-run activation only against its own observed episode denominator', () => {
  const row = (metric: string, value: number) => ({ dayUtc: new Date('2026-10-20'), metric: `health_desktop_${metric}`, value })
  const report = dailyProductHealth([row('first_run_started', 10), row('first_run_ready', 9),
    row('first_run_work', 8), row('first_run_response', 7), row('first_run_response_under_1m', 6)], new Date('2026-10-21'))
  expect(report.daily[0].firstRun).toMatchObject({ started: 10, ready: 9, work: 8, response: 7, responsePercent: 70, mature: false })
  expect(dailyProductHealth([row('collector_days', 5)], new Date('2026-10-23')).daily[0].firstRun.responsePercent).toBeNull()
  expect(dailyProductHealth([row('first_run_started', 1), row('first_run_response', 2)], new Date('2026-10-23')).daily[0].firstRun.responsePercent).toBeNull()
})

it('names each resume preparation kind per source', () => {
  for (const kind of ['invalid_json', 'foreign_session', 'not_owned_file', 'changed_during', 'other'])
    expect((PRODUCT_HEALTH_METRICS as readonly string[]).includes(`request_app_resume_preparation_${kind}`), kind).toBe(true)
})

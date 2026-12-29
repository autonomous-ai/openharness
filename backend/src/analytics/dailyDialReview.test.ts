import { describe, expect, it } from 'vitest'
import { DIAL_REVIEW_METRICS, dailyDialReview } from './dailyDialReview.js'
import { DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_METRICS } from '../types/dialUsage.js'
import { VOICE_USAGE_METRICS } from '../lib/voiceUsage.js'

const DAY = 86_400_000
const now = new Date('2026-11-23T12:00:00Z')
/** The UTC day [n] days before today (2026-11-23): 1 is the last complete day. */
const ago = (n: number) => new Date(Date.parse('2026-11-23') - n * DAY)
const row = (n: number, metric: string, value: number) => ({ dayUtc: ago(n), metric, value })
type Review = ReturnType<typeof dailyDialReview>
const rowOf = (review: Review['outsideTeam'], section: string, name: string) =>
  review.find(s => s.name.startsWith(section))?.rows.find(r => r.name === name)

describe('dailyDialReview', () => {
  it('opens with the signed-in and hooked-engines limits', () => {
    const { limits } = dailyDialReview([], [], now)
    expect(limits[0]).toMatch(/^Signed-in computers only/)
    expect(limits[1]).toMatch(/hooked engines only/)
  })

  it('reads outside the team first and the team apart', () => {
    const review = dailyDialReview([row(1, 'dial_connected_installation_days', 6), row(1, 'staff:dial_connected_installation_days', 7),
      row(1, 'testing:dial_connected_installation_days', 2), row(1, 'health_cli_collector_days', 40),
      row(1, 'staff:health_cli_collector_days', 9)], [], now)
    expect(Object.keys(review).indexOf('outsideTeam')).toBeLessThan(Object.keys(review).indexOf('team'))
    expect(rowOf(review.outsideTeam, 'Who uses a dial', 'Connected (computer-days)')?.computers.day).toBe(6)
    expect(rowOf(review.team, 'Who uses a dial', 'Connected (computer-days)')?.computers.day).toBe(9)
    expect(review.coverage).toEqual({ day: 40, d7: 40, d28: 40 })
  })

  it('shows the days the gateway could not read the devices\' file, beside coverage', () => {
    const review = dailyDialReview([row(1, 'dial_file_unreadable_installation_days', 6), row(2, 'dial_file_unreadable_installation_days', 2),
      row(1, 'health_cli_collector_days', 40)], [], now)
    const keys = Object.keys(review)
    expect(keys.indexOf('fileUnreadable')).toBe(keys.indexOf('coverage') + 1)
    expect((review as Record<string, unknown>).fileUnreadable).toEqual({ name: "Devices' file unreadable (computer-days)",
      computers: { day: 6, d7: 8, d28: 8 } })
  })

  it('shows <5 under five computers, and on the events beside them', () => {
    const review = dailyDialReview([row(1, 'dial_engine_claude_installation_days', 3), row(1, 'dial_engine_claude_agents', 40),
      row(10, 'dial_engine_claude_installation_days', 5), row(10, 'dial_engine_claude_agents', 2)], [], now)
    expect(rowOf(review.outsideTeam, 'Engines shown', 'claude')).toEqual({ name: 'claude',
      computers: { day: '<5', d7: '<5', d28: 8 }, events: { day: '<5', d7: '<5', d28: 42 } })
  })

  it('hides one computer counted every day in every column: a 7- or 28-day column is tested by its largest day', () => {
    const daily = (metric: string) => Array.from({ length: 56 }, (_, i) => row(i + 1, metric, 1))
    const review = dailyDialReview(['dial_host_zellij_installation_days', 'dial_host_zellij_agents', 'dial_used_installation_days',
      'dial_d1_returning_installations', 'voice_account_days', 'health_cli_collector_days'].flatMap(daily), [], now)
    const hidden = { day: '<5', d7: '<5', d28: '<5' }
    expect(rowOf(review.outsideTeam, 'Hosts shown', 'zellij')).toEqual({ name: 'zellij', computers: hidden, events: hidden })
    expect(rowOf(review.outsideTeam, 'Return', 'Again on N+1')?.computers).toEqual(hidden)
    expect(rowOf(review.outsideTeam, 'Return', 'Used on day N (N+28 complete)')?.computers).toEqual(hidden)
    expect(review.voice.outsideTeam.accountDays.all).toEqual(hidden)
    expect(review.voice.outsideTeam.accountDays.under1m).toEqual(hidden)
    expect(review.coverage).toEqual(hidden)
  })

  it('adds seven and twenty-eight complete days, today left out', () => {
    const metric = 'dial_connected_installation_days'
    const review = dailyDialReview([row(0, metric, 100), row(1, metric, 5), row(7, metric, 5), row(8, metric, 5),
      row(28, metric, 5), row(29, metric, 100)], [], now)
    expect(rowOf(review.outsideTeam, 'Who uses a dial', 'Connected (computer-days)')?.computers).toEqual({ day: 5, d7: 10, d28: 20 })
  })

  it('derives the voice buckets and hides them under five', () => {
    const { voice } = dailyDialReview([row(1, 'voice_account_days', 20), row(1, 'voice_account_days_over_1m', 12),
      row(1, 'voice_account_days_over_5m', 5), row(1, 'voice_account_days_over_20m', 2)], [], now)
    expect(voice.outsideTeam.accountDays.label).toMatch(/all voice through \/api\/voice\/stt on the account, dial and the rest/i)
    const day = Object.fromEntries(['all', 'under1m', 'm1to5', 'm5to20', 'over20m']
      .map(k => [k, (voice.outsideTeam.accountDays as unknown as Record<string, { day: unknown }>)[k].day]))
    expect(day).toEqual({ all: 20, under1m: 8, m1to5: 7, m5to20: '<5', over20m: '<5' })
  })

  it('shows the dial\'s voice apart from the rest, each hidden under its own five, with the older-CLI note', () => {
    const { voice } = dailyDialReview([row(1, 'dial_voice_installation_days', 6), row(1, 'voice_dial_clips', 30),
      row(1, 'voice_dial_audio_s', 90), row(1, 'voice_dial_transcribe_ms', 30_000), row(1, 'voice_account_days', 3),
      row(1, 'voice_rest_clips', 12), row(1, 'voice_rest_audio_s', 600), row(1, 'voice_rest_transcribe_ms', 60_000),
      row(10, 'voice_account_days', 5), row(10, 'voice_rest_clips', 1)], [], now)
    expect(voice.outsideTeam.note).toBe('Voice from older CLIs counts as the rest until they update.')
    expect(voice.outsideTeam.dial).toEqual({ clips: { day: 30, d7: 30, d28: 30 }, audioMinutes: { day: 1.5, d7: 1.5, d28: 1.5 },
      transcribeMinutes: { day: 0.5, d7: 0.5, d28: 0.5 } })
    expect(voice.outsideTeam.rest).toEqual({ clips: { day: '<5', d7: '<5', d28: 13 }, audioMinutes: { day: '<5', d7: '<5', d28: 10 },
      transcribeMinutes: { day: '<5', d7: '<5', d28: 1 } })
  })

  it('hides the rest\'s voice until five accounts with voice are beside the dial\'s computers', () => {
    // Five dial accounts and one phone account: the rest is one person's phone.
    const rest = (accounts: number) => dailyDialReview([row(1, 'voice_account_days', accounts), row(1, 'dial_voice_installation_days', 5),
      row(1, 'voice_rest_clips', 3), row(1, 'voice_rest_audio_s', 60), row(1, 'voice_rest_transcribe_ms', 6_000)], [], now).voice.outsideTeam.rest
    expect(rest(6)).toEqual({ clips: { day: '<5', d7: '<5', d28: '<5' }, audioMinutes: { day: '<5', d7: '<5', d28: '<5' },
      transcribeMinutes: { day: '<5', d7: '<5', d28: '<5' } })
    expect(rest(10).clips).toEqual({ day: 3, d7: 3, d28: 3 })
  })

  it('shows each cause of a failed voice by its own count, the older check\'s two marked (#6372)', () => {
    const review = dailyDialReview([row(1, 'dial_voice_installation_days', 6), row(1, 'dial_voice_failed', 20),
      row(1, 'dial_voice_failed_too_short', 4), row(1, 'dial_voice_failed_silent', 3), row(1, 'dial_voice_failed_speech_no_words', 2),
      row(1, 'dial_voice_failed_no_speech', 6), row(1, 'dial_voice_failed_no_words', 5)], [], now)
    const failed = review.outsideTeam.find(s => s.name === 'Voice to an agent')!.rows
      .filter(r => r.name.startsWith('failed: ') && r.events!.day !== 0)
    expect(Object.fromEntries(failed.map(r => [r.name, r.events!.day]))).toEqual({ 'failed: too_short': 4, 'failed: silent': 3,
      'failed: speech_no_words': 2, 'failed: no_speech (older check)': 6, 'failed: no_words (older check)': 5 })
  })

  it('says a testing build\'s dial clips count outside the team', () => {
    expect(dailyDialReview([], [], now).limits.join(' ')).toMatch(/testing: build's dial clips count outside the team/)
  })

  it('labels the period flags and first use as distinct computers, connected as computer-days', () => {
    const review = dailyDialReview([row(1, 'dial_connected_installation_days', 9), row(1, 'dial_used_installation_days', 6),
      row(2, 'dial_used_installation_days', 6), row(2, 'dial_used_week_installations', 7), row(20, 'dial_used_28d_installations', 8),
      row(1, 'dial_first_use_installations', 5)], [], now)
    const who = review.outsideTeam.find(s => s.name === 'Who uses a dial')!.rows
    expect(who.map(r => r.name)).toEqual(['Connected (computer-days)',
      'Used (day: computers; 7 and 28 days: distinct computers)', 'First use ever (distinct computers)'])
    expect(who[1]!.computers).toEqual({ day: 6, d7: 7, d28: 8 })
    expect(review.limits.join(' ')).toMatch(/Monday week/)
  })

  it('shows who got value from the dial after who used it, and the value counts in a section of their own', () => {
    const review = dailyDialReview([row(1, 'dial_used_installation_days', 8), row(1, 'dial_value_installation_days', 6),
      row(2, 'dial_value_installation_days', 6), row(2, 'dial_value_week_installations', 7), row(20, 'dial_value_28d_installations', 9),
      row(1, 'dial_value_ring_answered_2m_installation_days', 5), row(1, 'dial_value_ring_answered_2m', 12),
      row(1, 'dial_value_ring_answered_10m_installation_days', 6), row(1, 'dial_value_ring_answered_10m', 20),
      row(1, 'dial_value_ring_away_answered_10m_installation_days', 2), row(1, 'dial_value_ring_away_answered_10m', 3),
      row(1, 'dial_value_done_away_prompted_10m_installation_days', 5), row(1, 'dial_value_done_away_prompted_10m', 7),
      row(1, 'staff:dial_value_installation_days', 2), row(1, 'staff:dial_value_ring_answered_2m_installation_days', 3),
      row(1, 'testing:dial_value_ring_answered_2m_installation_days', 4), row(1, 'staff:dial_value_ring_answered_2m', 9)], [], now)
    const who = review.outsideTeam.find(s => s.name === 'Who uses a dial')!.rows
    const used = who.findIndex(r => r.name.startsWith('Used ('))
    expect(who[used + 1]).toEqual({ name: 'Got value from the dial (day: computers; 7 and 28 days: distinct computers)',
      computers: { day: 6, d7: 7, d28: 9 } })
    const names = review.outsideTeam.map(s => s.name)
    const value = names.findIndex(n => n.startsWith('Value from the dial'))
    expect(value).toBe(names.indexOf('Who uses a dial') + 1)
    expect(review.outsideTeam[value]!.rows).toEqual([
      { name: 'Rang, answered anywhere within 2 min', computers: { day: 5, d7: 5, d28: 5 }, events: { day: 12, d7: 12, d28: 12 } },
      { name: 'Rang, answered anywhere within 10 min', computers: { day: 6, d7: 6, d28: 6 }, events: { day: 20, d7: 20, d28: 20 } },
      { name: 'Rang with its app not in front, answered within 10 min', computers: { day: '<5', d7: '<5', d28: '<5' },
        events: { day: '<5', d7: '<5', d28: '<5' } },
      { name: 'Turn end announced with its app not in front, the person\'s next prompt within 10 min',
        computers: { day: 5, d7: 5, d28: 5 }, events: { day: 7, d7: 7, d28: 7 } },
    ])
    // The team's apart, under the same rule: staff and testing together.
    expect(rowOf(review.team, 'Value from the dial', 'Rang, answered anywhere within 2 min'))
      .toEqual({ name: 'Rang, answered anywhere within 2 min', computers: { day: 7, d7: 7, d28: 7 }, events: { day: 9, d7: 9, d28: 9 } })
    expect(rowOf(review.team, 'Who uses a dial', 'Got value from the dial (day: computers; 7 and 28 days: distinct computers)')?.computers)
      .toEqual({ day: '<5', d7: '<5', d28: '<5' })
  })

  it('shows the rings and passing states right after the value from the dial, against the computers that rang', () => {
    const review = dailyDialReview([row(1, 'dial_ring_installation_days', 6), row(1, 'dial_ring_wait_hook', 10),
      row(1, 'dial_ring_wait_hook_cleared_5s', 4), row(1, 'dial_ring_failed_harness', 3), row(1, 'dial_ring_failed_kind_capacity', 2),
      row(1, 'dial_value_ring_answered_2m_installation_days', 5), row(1, 'dial_value_ring_answered_2m', 12)], [], now)
    const names = review.outsideTeam.map(s => s.name)
    const rings = names.indexOf('Rings and passing states (computer-days that rang; rings)')
    expect(rings).toBe(names.findIndex(n => n.startsWith('Value from the dial')) + 1)
    const section = review.outsideTeam[rings]!.rows
    // A source's cleared row stands beside its rang row at 0 too: none cleared is what the 5 s decision reads.
    expect(section.map(r => r.name)).toEqual(["Waits rang, from an outside agent's hook",
      "Waits from an outside agent's hook, cleared on their own within 5 s", 'Failed turns rang, from a Harness pane',
      'Failed turns from a Harness pane, cleared on their own within 5 s', 'Failed turns: model at capacity'])
    const all = (n: number) => ({ day: n, d7: n, d28: n })
    expect(section.map(r => [r.computers, r.events]))
      .toEqual([[all(6), all(10)], [all(6), all(4)], [all(6), all(3)], [all(6), all(0)], [all(6), all(2)]])
  })

  it('shows the failed turns an outside Codex\'s rollout told', () => {
    const review = dailyDialReview([row(1, 'dial_ring_installation_days', 6), row(1, 'dial_ring_failed_rollout', 3),
      row(1, 'dial_ring_failed_rollout_cleared_5s', 1)], [], now)
    const section = review.outsideTeam.find(s => s.name.startsWith('Rings and passing states'))!.rows
    expect(section.map(r => r.name)).toEqual(["Failed turns rang, from an outside Codex's rollout",
      "Failed turns from an outside Codex's rollout, cleared on their own within 5 s"])
    const all = (n: number) => ({ day: n, d7: n, d28: n })
    expect(section.map(r => [r.computers, r.events])).toEqual([[all(6), all(3)], [all(6), all(1)]])
  })

  it('hides the rings under five computers that rang, by the largest day', () => {
    const daily = (metric: string, value: number) => Array.from({ length: 28 }, (_, i) => row(i + 1, metric, value))
    const review = dailyDialReview([...daily('dial_ring_installation_days', 4), ...daily('dial_ring_wait_harness', 9),
      ...daily('dial_ring_failed_remote_cleared_5s', 2), ...daily('dial_ring_failed_kind_quota', 3)], [], now)
    const hidden = { day: '<5', d7: '<5', d28: '<5' }
    const section = review.outsideTeam.find(s => s.name.startsWith('Rings and passing states'))!.rows
    expect(section.map(r => r.name)).toEqual(['Waits rang, from a Harness pane',
      'Waits from a Harness pane, cleared on their own within 5 s',
      'Failed turns from another computer or the cloud, cleared on their own within 5 s', 'Failed turns: a usage limit'])
    for (const r of section) expect([r.computers, r.events], r.name).toEqual([hidden, hidden])
  })

  it('keeps the team\'s rings apart', () => {
    const review = dailyDialReview([row(1, 'staff:dial_ring_installation_days', 4), row(1, 'testing:dial_ring_installation_days', 3),
      row(1, 'staff:dial_ring_failed_herdr_core', 5), row(1, 'testing:dial_ring_failed_listing', 6)], [], now)
    expect(review.outsideTeam.find(s => s.name.startsWith('Rings and passing states'))).toBeUndefined()
    expect(rowOf(review.team, 'Rings and passing states', "Failed turns rang, from Herdr Core's list"))
      .toEqual({ name: "Failed turns rang, from Herdr Core's list", computers: { day: 7, d7: 7, d28: 7 }, events: { day: 5, d7: 5, d28: 5 } })
    expect(rowOf(review.team, 'Rings and passing states', "Failed turns rang, from another app's list")?.events)
      .toEqual({ day: 6, d7: 6, d28: 6 })
  })

  it('states the rings\' limit', () => {
    expect(dailyDialReview([], [], now).limits).toContain('Rings and passing states: each wait and failed turn counts once it settles, up to 30 s after it rang, on that day. Cleared within 5 s means its state ended with nothing of the person between: no answer, tap, voice or Reply from the dial, no prompt of theirs, no window over it, the person not with the agent. A permission prompt answered in the agent\'s own terminal, and a prompt typed to an agent no hook of Harness\'s follows (another app\'s list), cannot be told and read as cleared. A failed turn told twice is one ring.')
  })

  it('reads the twenty-two ring names, the team\'s too', () => {
    const names = [...['harness', 'hook', 'remote'].flatMap(s => [`dial_ring_wait_${s}`, `dial_ring_wait_${s}_cleared_5s`]),
      ...['harness', 'hook', 'herdr_core', 'listing', 'remote', 'rollout'].flatMap(s => [`dial_ring_failed_${s}`, `dial_ring_failed_${s}_cleared_5s`]),
      ...['quota', 'capacity', 'other'].map(k => `dial_ring_failed_kind_${k}`), 'dial_ring_installation_days']
    for (const name of names) expect(DIAL_REVIEW_METRICS).toEqual(expect.arrayContaining([name, `staff:${name}`, `testing:${name}`]))
  })

  it('never crosses engine, host or margin', () => {
    const rows = DIAL_REVIEW_METRICS.flatMap(metric => Array.from({ length: 28 }, (_, i) => row(i + 1, metric, 10)))
    const breakdowns = ['release:cli:0.6.84', 'platform:cli:linux'].flatMap(bucket => ['dial_connected_installation_days',
      'dial_used_installation_days', 'dial_used_outside_app_installation_days', 'health_cli_collector_days']
      .map(metric => row(1, `breakdown:${bucket}:${metric}`, 30)))
    const review = dailyDialReview(rows, breakdowns, now)
    const engineOnly = DIAL_USAGE_ENGINES.filter(e => !(DIAL_USAGE_HOSTS as readonly string[]).includes(e))
    const hostOnly = DIAL_USAGE_HOSTS.filter(h => !(DIAL_USAGE_ENGINES as readonly string[]).includes(h))
    const names = [...review.outsideTeam, ...review.team].flatMap(s => s.rows.map(r => r.name))
    expect(names.length).toBeGreaterThan(100)
    for (const name of names) {
      const tokens = name.toLowerCase().split(/[^a-z0-9_]+/)
      const lists = [engineOnly.some(e => tokens.includes(e)), hostOnly.some(h => tokens.includes(h)),
        ['macos', 'linux', 'windows'].some(p => tokens.includes(p))].filter(Boolean)
      expect(lists.length, name).toBeLessThanOrEqual(1)
    }
    const margin = { day: '2026-11-22', connected: 30, used: 30, usedOutsideApp: 30 }
    expect(review.margins).toEqual({ platform: [{ ...margin, bucket: 'linux' }], release: [{ ...margin, bucket: '0.6.84' }] })
  })

  it('leaves out a row with nothing', () => {
    const review = dailyDialReview([row(1, 'dial_engine_codex_installation_days', 6), row(1, 'dial_engine_codex_agents', 9)], [], now)
    expect(review.outsideTeam.map(s => s.name)).toEqual([expect.stringMatching(/^Engines shown/)])
    expect(review.outsideTeam[0]!.rows.map(r => r.name)).toEqual(['codex'])
    expect(review.team).toEqual([])
  })

  it('reads a return on its return day against the day L days earlier, outside the app apart', () => {
    // The gateway counts a return on day N+L, the day the computer is used again.
    const review = dailyDialReview([row(2, 'dial_used_installation_days', 6), row(1, 'dial_d1_returning_installations', 5),
      row(1, 'dial_used_installation_days', 9), row(2, 'dial_used_outside_app_installation_days', 5),
      row(1, 'dial_d1_returning_outside_app_installations', 5)], [], now)
    const rows = review.outsideTeam.find(s => s.name.startsWith('Return'))!.rows
    expect(rows.find(r => r.name === 'Used on day N (N+1 complete)')?.computers.day).toBe(6)
    expect(rows.find(r => r.name === 'Again on N+1')?.computers.day).toBe(5)
    expect(rows.find(r => r.name === 'Outside the app, again on N+1')?.computers.day).toBe(5)
  })

  it('rates an N+28 return against a used day 29 days back, and reads only the used days that far back', () => {
    const review = dailyDialReview([row(29, 'dial_used_installation_days', 6), row(1, 'dial_d28_returning_installations', 5),
      row(29, 'dial_used_outside_app_installation_days', 5), row(1, 'dial_d28_returning_outside_app_installations', 5),
      row(40, 'dial_d28_returning_installations', 7), row(40, 'dial_connected_installation_days', 9)], [], now)
    const section = review.outsideTeam.find(s => s.name.startsWith('Return'))!
    expect(section.rows.find(r => r.name === 'Used on day N (N+28 complete)')?.computers.day).toBe(6)
    expect(section.rows.find(r => r.name === 'Again on N+28')?.computers).toEqual({ day: 5, d7: 5, d28: 5 })
    expect(section.rows.find(r => r.name === 'Outside the app, again on N+28')?.computers.day).toBe(5)
    expect(review.outsideTeam.find(s => s.name === 'Who uses a dial')).toBeUndefined()
  })

  it('suppresses a margin under 20 collector observations', () => {
    const b = (bucket: string, metric: string, value: number) => row(1, `breakdown:${bucket}:${metric}`, value)
    const review = dailyDialReview([], [b('platform:cli:macos', 'health_cli_collector_days', 25), b('platform:cli:macos', 'dial_used_installation_days', 8),
      b('platform:cli:linux', 'health_cli_collector_days', 10), b('platform:cli:linux', 'dial_used_installation_days', 6),
      b('release:cli:0.6.84', 'health_cli_collector_days', 30), b('release:cli:0.6.84', 'dial_used_installation_days', 3)], now)
    expect(review.margins).toEqual({ platform: [{ day: '2026-11-22', bucket: 'macos', connected: '<5', used: 8, usedOutsideApp: '<5' }],
      release: [{ day: '2026-11-22', bucket: '0.6.84', connected: '<5', used: '<5', usedOutsideApp: '<5' }] })
  })

  it('shows connected, used and used outside the app in each margin, each hidden under five', () => {
    const b = (metric: string, value: number) => row(1, `breakdown:platform:cli:macos:${metric}`, value)
    const review = dailyDialReview([], [b('health_cli_collector_days', 25), b('dial_connected_installation_days', 9),
      b('dial_used_outside_app_installation_days', 6)], now)
    expect(review.margins.platform).toEqual([{ day: '2026-11-22', bucket: 'macos', connected: 9, used: '<5', usedOutsideApp: 6 }])
  })

  it('shows the dial skill per engine, installed beside rang, other without a denominator', () => {
    const review = dailyDialReview([row(1, 'dial_skill_claude_installation_days', 6), row(1, 'dial_notice_claude_installation_days', 5),
      row(1, 'dial_notice_claude', 12), row(1, 'dial_notice_other_installation_days', 5), row(1, 'dial_notice_other', 7)], [], now)
    const installed = 'claude: skill installed (computer-days)', rang = 'claude: agents rang (computer-days; notices)'
    expect(rowOf(review.outsideTeam, 'Dial skill', installed)?.computers.day).toBe(6)
    expect(rowOf(review.outsideTeam, 'Dial skill', rang)).toMatchObject({ computers: { day: 5 }, events: { day: 12 } })
    expect(rowOf(review.outsideTeam, 'Dial skill', 'other: agents rang (computer-days; notices)')).toBeDefined()
    expect(rowOf(review.outsideTeam, 'Dial skill', 'other: skill installed (computer-days)')).toBeUndefined()
    const names = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows.map(r => r.name)
    expect(names.indexOf(rang)).toBe(names.indexOf(installed) + 1)
  })

  it('reach and rules are events against computers with a notice, under five hidden', () => {
    const reach = (computers: number) => rowOf(dailyDialReview([row(1, 'dial_notice_installation_days', computers),
      row(1, 'dial_notice_shown', 9)], [], now).outsideTeam, 'Dial skill', 'Reach: shown')
    expect(reach(4)).toMatchObject({ computers: { day: '<5' }, events: { day: '<5' } })
    expect(reach(6)).toMatchObject({ computers: { day: 6 }, events: { day: 9 } })
  })

  // Retired (#5489): an older CLI's held-quiet counts have no line.
  it('shows no Quiet line: its names are retired', () => {
    const review = dailyDialReview([row(1, 'dial_notice_installation_days', 6), row(1, 'dial_notice_shown', 9),
      row(1, 'dial_notice_plain', 4), row(1, 'dial_notice_present', 5), row(1, 'dial_notice_present_roused', 3)], [], now)
    const names = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows.map(r => r.name)
    expect(names.filter(n => n.startsWith('Quiet'))).toEqual([])
    expect(names.at(-1)).toBe('Rule: plain')
    expect(DIAL_REVIEW_METRICS.filter(m => /dial_notice_present(_roused)?$/.test(m))).toEqual([])
  })

  // Counted by older CLIs alone, and kept until their TTL (DIAL_RETIRED_METRICS).
  it('never reads a retired name', () => {
    const retired = ['dial_notice_answered_10m', 'dial_notice_present_answered_10m', 'dial_stop_claude_no_nudge_present',
      'dial_stop_codex_no_nudge_present', 'dial_notice_present', 'dial_notice_present_roused'].flatMap(name => [name, `staff:${name}`, `testing:${name}`])
    expect(DIAL_REVIEW_METRICS.filter(name => retired.includes(name))).toEqual([])
    const kept = ['', 'staff:'].flatMap(team => [['installation_days', 6], ['shown', 9], ['plain', 4]]
      .map(([name, value]) => row(1, `${team}dial_notice_${name}`, value as number)))
    const review = dailyDialReview([...kept, ...retired.flatMap(name => [row(1, name, 7), row(10, name, 8)])], [], now)
    expect(review).toEqual(dailyDialReview(kept, [], now))
    for (const sections of [review.outsideTeam, review.team]) {
      const names = sections.find(s => s.name === 'Dial skill')!.rows.map(r => r.name)
      expect(names.filter(name => /^(Answered|Quiet, answered)/.test(name))).toEqual([])
    }
    expect(review.limits.filter(limit => limit.startsWith('Answered is'))).toEqual([])
  })

  it('shows the waiting cards of each kind of agent after the dial skill, against the computers with one', () => {
    const answered = { answered_under_30s: 4, answered_30s_to_2m: 15, answered_2m_to_10m: 12, answered_10m_to_1h: 7, answered_over_1h: 3 }
    const counts = (kind: string, computers: number, more: Record<string, number>) =>
      Object.entries({ installation_days: computers, shown: 90, ...answered, ...more })
        .map(([name, value]) => row(1, `dial_notice_waiting_${kind}_${name}`, value))
    const review = dailyDialReview([row(1, 'dial_notice_installation_days', 6), row(1, 'dial_notice_shown', 9),
      row(1, 'dial_first_agent_first_under_1m_installations', 6),
      ...counts('claude', 6, { unprompted: 2, maybe: 18, none: 24, clarified: 5 }),
      ...counts('claude_pane', 7, { unknown: 28 }), ...counts('other', 5, { unknown: 1 })], [], now)
    const same = (n: number) => ({ day: n, d7: n, d28: n })
    const rows = (kind: string, computers: number, events: Array<[string, number]>) =>
      events.map(([name, n]) => ({ name: `${kind}: ${name}`, computers: same(computers), events: same(n) }))
    const first: Array<[string, number]> = [['shown', 90], ['answered, under 30 s', 4], ['answered, 30 s to 2 min', 15],
      ['answered, 2 to 10 min', 12], ['answered, 10 min to 1 h', 7], ['answered, over 1 h', 3]]
    expect(review.outsideTeam.find(s => s.name === 'Waiting cards')?.rows).toEqual([
      ...rows('claude', 6, [...first, ['closed, no prompt', 2], ['maybe', 18], ['none', 24], ['clarified', 5]]),
      ...rows('claude_pane', 7, [...first, ['cannot tell', 28]]),
      ...rows('other', 5, [...first, ['cannot tell', 1]]),
    ])
    expect(review.outsideTeam.map(s => s.name)).toEqual(['Dial skill', 'Waiting cards', expect.stringMatching(/^First agent on the dial/)])
  })

  it('hides a kind\'s waiting cards under five computers, the cards beside them too, and keeps the team\'s apart', () => {
    const review = dailyDialReview([row(1, 'dial_notice_waiting_codex_installation_days', 4), row(1, 'dial_notice_waiting_codex_shown', 40),
      row(1, 'staff:dial_notice_waiting_other_installation_days', 6), row(1, 'staff:dial_notice_waiting_other_unknown', 8)], [], now)
    const hidden = { day: '<5', d7: '<5', d28: '<5' }
    expect(rowOf(review.outsideTeam, 'Waiting cards', 'codex: shown')).toEqual({ name: 'codex: shown', computers: hidden, events: hidden })
    expect(rowOf(review.team, 'Waiting cards', 'other: cannot tell')).toEqual({ name: 'other: cannot tell',
      computers: { day: 6, d7: 6, d28: 6 }, events: { day: 8, d7: 8, d28: 8 } })
    const kinds = (sections: Review['team']) =>
      [...new Set(sections.find(s => s.name === 'Waiting cards')?.rows.map(r => r.name.split(':')[0]))]
    expect([kinds(review.outsideTeam), kinds(review.team)]).toEqual([['codex'], ['other']])
  })

  it('states what a waiting card\'s rate divides by', () => {
    expect(dailyDialReview([], [], now).limits).toContain('Waiting cards: shown counts on the day a card was shown, its outcome on the day it ended, so a rate divides by the ended, every outcome added, never by shown.')
  })

  it('shows the second look per engine against the computers with the skill, hidden with no yes', () => {
    const review = dailyDialReview([row(1, 'dial_notice_installation_days', 6), row(1, 'dial_notice_plain', 3),
      row(1, 'dial_skill_claude_installation_days', 6), row(1, 'dial_nudge_claude', 9), row(1, 'dial_nudge_claude_rang', 4),
      row(1, 'dial_skill_codex_installation_days', 8)], [], now)
    const rule = 'Rule: plain'
    const yes = 'claude: second looks, yes (skill computer-days; yeses)'
    const rang = 'claude: second looks, rang after (skill computer-days; rings)'
    expect(rowOf(review.outsideTeam, 'Dial skill', yes)).toMatchObject({ computers: { day: 6 }, events: { day: 9 } })
    expect(rowOf(review.outsideTeam, 'Dial skill', rang)).toMatchObject({ computers: { day: 6 }, events: { day: 4 } })
    const names = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows.map(r => r.name)
    expect(names.slice(names.indexOf(rule), names.indexOf(rule) + 3)).toEqual([rule, yes, rang])
    expect(names.filter(n => n.startsWith('codex: second looks'))).toEqual([])
    // No ring after some yeses is the signal, so the rang row shows beside its yes row.
    const noRing = dailyDialReview([row(1, 'dial_skill_claude_installation_days', 6), row(1, 'dial_nudge_claude', 9)], [], now)
    expect(rowOf(noRing.outsideTeam, 'Dial skill', rang)).toMatchObject({ computers: { day: 6 }, events: { day: 0 } })
    expect(DIAL_REVIEW_METRICS).toEqual(expect.arrayContaining(
      ['dial_nudge_claude', 'dial_nudge_codex', 'dial_nudge_claude_rang', 'dial_nudge_codex_rang']))
  })

  it('states the second look\'s limit', () => {
    expect(dailyDialReview([], [], now).limits).toContain("Second looks count only yeses the devices gave a stop that ended on a question, and a notice rung while that stop was held, once a yes: a yes on a session's first stop, told done before its report came, can never count as rang.")
  })

  /** An engine's three rows of the stops heard, by their names. */
  const stopRows = (engine: string) => ['stops heard', 'stops that ask', 'stops that ask, rang in that turn']
    .map(name => `${engine}: ${name} (computer-days; stops)`)

  it('shows the stops heard per engine, before its second look', () => {
    const review = dailyDialReview([row(1, 'dial_notice_installation_days', 6), row(1, 'dial_notice_plain', 3),
      row(1, 'dial_stop_claude_installation_days', 6), row(1, 'dial_stop_claude', 40), row(1, 'dial_stop_claude_ask', 9),
      row(1, 'dial_stop_claude_ask_rang', 4), row(1, 'dial_stop_codex_installation_days', 7), row(1, 'dial_stop_codex', 12),
      row(1, 'dial_skill_claude_installation_days', 6), row(1, 'dial_nudge_claude', 3)], [], now)
    const rows = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows
    const rule = 'Rule: plain'
    // Codex stopped and got no yes: it has no second look row.
    expect(rows.slice(rows.findIndex(r => r.name === rule)).map(r => r.name)).toEqual([rule, ...stopRows('claude'),
      'claude: second looks, yes (skill computer-days; yeses)', 'claude: second looks, rang after (skill computer-days; rings)',
      ...stopRows('codex')])
    const same = (n: number) => ({ day: n, d7: n, d28: n })
    const shown = (engine: string) => rows.filter(r => stopRows(engine).includes(r.name)).map(r => [r.computers, r.events])
    expect(shown('claude')).toEqual([40, 9, 4].map(n => [same(6), same(n)]))
    // No ask and no ring of a computer that stops is the signal, so both rows show at 0.
    expect(shown('codex')).toEqual([12, 0, 0].map(n => [same(7), same(n)]))
  })

  it('hides the stops heard under five computers, by the largest day', () => {
    const review = dailyDialReview(Array.from({ length: 28 }, (_, i) => [row(i + 1, 'dial_stop_claude_installation_days', 4),
      row(i + 1, 'dial_stop_claude', 40), row(i + 1, 'dial_stop_claude_ask', 20), row(i + 1, 'dial_stop_claude_ask_rang', 10)]).flat(), [], now)
    const hidden = { day: '<5', d7: '<5', d28: '<5' }
    expect(review.outsideTeam.find(s => s.name === 'Dial skill')?.rows)
      .toEqual(stopRows('claude').map(name => ({ name, computers: hidden, events: hidden })))
  })

  // A report holds 64 names: the asks of one may reach the backend and its flag not.
  it('an engine with stops and no flag has no row', () => {
    const review = dailyDialReview([row(1, 'dial_stop_claude_installation_days', 6), row(1, 'dial_stop_claude', 4),
      row(1, 'dial_stop_codex', 9), row(1, 'dial_stop_codex_ask', 3)], [], now)
    const names = review.outsideTeam.find(s => s.name === 'Dial skill')?.rows.map(r => r.name)
    expect(names).toEqual(stopRows('claude'))
    expect(names?.filter(name => name.startsWith('codex: stops'))).toEqual([])
  })

  it('keeps the team\'s stops heard apart', () => {
    const review = dailyDialReview([row(1, 'staff:dial_stop_codex_installation_days', 4), row(1, 'staff:dial_stop_codex', 20),
      row(1, 'testing:dial_stop_codex_installation_days', 3), row(1, 'testing:dial_stop_codex', 5)], [], now)
    const [heard] = stopRows('codex')
    expect(rowOf(review.team, 'Dial skill', heard!)).toMatchObject({ computers: { day: 7 }, events: { day: 25 } })
    expect(review.outsideTeam.flatMap(s => s.rows).filter(r => r.name.startsWith('codex: stops'))).toEqual([])
  })

  it('states the stops heard\'s limit', () => {
    expect(dailyDialReview([], [], now).limits).toContain('Stops heard: no flag does not tell a Stop hook that is not trusted from a day with no turn, and stops that ask with no ring before them include those with no dial attached.')
    const names = ['dial_stop_claude_installation_days', 'dial_stop_claude', 'dial_stop_claude_ask', 'dial_stop_claude_ask_rang',
      'dial_stop_codex_installation_days', 'dial_stop_codex', 'dial_stop_codex_ask', 'dial_stop_codex_ask_rang']
    expect(DIAL_REVIEW_METRICS).toEqual(expect.arrayContaining(names.flatMap(name => [name, `staff:${name}`, `testing:${name}`])))
  })

  it('shows why asks got no nudge per engine, after its rang row', () => {
    const review = dailyDialReview([row(1, 'dial_stop_claude_installation_days', 6), row(1, 'dial_stop_claude', 20),
      row(1, 'dial_stop_claude_ask', 9), row(1, 'dial_nudge_claude', 2), row(1, 'dial_stop_claude_no_nudge_no_dial', 3),
      row(1, 'dial_stop_claude_no_nudge_rang', 4), row(1, 'dial_skill_claude_installation_days', 6)], [], now)
    const rows = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows
    const noDial = 'claude: stops that ask, no nudge, no dial attached (computer-days; stops)'
    const rang = 'claude: stops that ask, no nudge, rang in that turn (computer-days; stops)'
    const names = rows.map(r => r.name)
    // A reason at 0 has no row: present, clarify and cooldown here.
    expect(names.slice(names.indexOf(stopRows('claude')[2]!), names.indexOf(stopRows('claude')[2]!) + 4)).toEqual([stopRows('claude')[2],
      noDial, rang, 'claude: second looks, yes (skill computer-days; yeses)'])
    expect(names.filter(n => n.includes('no nudge'))).toEqual([noDial, rang])
    const same = (n: number) => ({ day: n, d7: n, d28: n })
    expect(rows.find(r => r.name === noDial)).toEqual({ name: noDial, computers: same(6), events: same(3) })
    expect(rows.find(r => r.name === rang)).toEqual({ name: rang, computers: same(6), events: same(4) })
  })

  // An older CLI still sends `present` (retired, #5489): it has no line.
  it('names each reason an ask got no nudge', () => {
    const review = dailyDialReview([row(1, 'dial_stop_codex_installation_days', 6), row(1, 'dial_stop_codex', 20),
      ...['no_dial', 'rang', 'present', 'clarify', 'cooldown'].map(w => row(1, `dial_stop_codex_no_nudge_${w}`, 1))], [], now)
    expect(review.outsideTeam.find(s => s.name === 'Dial skill')!.rows.map(r => r.name).filter(n => n.includes('no nudge')))
      .toEqual(['no dial attached', 'rang in that turn', 'a Clarify turn', 'a yes within the once rule']
        .map(label => `codex: stops that ask, no nudge, ${label} (computer-days; stops)`))
  })

  const PLUGIN = 'Codex plugin (computer-days)'
  it('shows each Codex plugin state beside the computers with Codex\'s skill', () => {
    const review = dailyDialReview([row(1, 'dial_skill_codex_installation_days', 10), row(1, 'dial_codex_plugin_on_trusted_installation_days', 6),
      row(1, 'dial_codex_plugin_update_waiting_installation_days', 5), row(1, 'dial_codex_plugin_absent_installation_days', 2)], [], now)
    const same = (n: number | '<5') => ({ day: n, d7: n, d28: n })
    expect(review.outsideTeam.find(s => s.name === PLUGIN)?.rows).toEqual([
      { name: 'codex: skill installed (computer-days)', computers: same(10) },
      { name: 'on trusted', computers: same(6) },
      { name: 'update waiting', computers: same(5) },
      { name: 'absent', computers: same('<5') },
    ])
    const sections = review.outsideTeam.map(s => s.name)
    expect(sections.indexOf(PLUGIN)).toBe(sections.indexOf('Dial skill') + 1)
  })

  it('names each Codex plugin state', () => {
    const states = ['on_trusted', 'too_old', 'no_codex', 'own_marketplace', 'update_waiting', 'not_trusted', 'absent', 'failed']
    const review = dailyDialReview(states.map(s => row(1, `dial_codex_plugin_${s}_installation_days`, 6)), [], now)
    expect(review.outsideTeam.find(s => s.name === PLUGIN)?.rows.map(r => r.name))
      .toEqual(['on trusted', 'too old', 'no codex', 'own marketplace', 'update waiting', 'not trusted', 'absent', 'failed'])
  })

  it('shows no Codex plugin rows with no state flag', () => {
    const review = dailyDialReview([row(1, 'dial_skill_codex_installation_days', 10)], [], now)
    expect(review.outsideTeam.find(s => s.name === PLUGIN)).toBeUndefined()
    expect(rowOf(review.outsideTeam, 'Dial skill', 'codex: skill installed (computer-days)')?.computers.day).toBe(10)
  })

  it('keeps the team\'s Codex plugin states apart', () => {
    const review = dailyDialReview([row(1, 'staff:dial_skill_codex_installation_days', 4), row(1, 'staff:dial_codex_plugin_failed_installation_days', 3),
      row(1, 'testing:dial_skill_codex_installation_days', 3), row(1, 'testing:dial_codex_plugin_failed_installation_days', 3)], [], now)
    expect(rowOf(review.team, PLUGIN, 'codex: skill installed (computer-days)')?.computers.day).toBe(7)
    expect(rowOf(review.team, PLUGIN, 'failed')?.computers.day).toBe(6)
    expect(review.outsideTeam.find(s => s.name === PLUGIN)).toBeUndefined()
  })

  const VERSION = 'Codex version (computer-days)'
  it('shows each Codex version bucket beside the computers with Codex\'s skill, after the plugin states', () => {
    const review = dailyDialReview([row(1, 'dial_skill_codex_installation_days', 10), row(1, 'dial_codex_plugin_on_trusted_installation_days', 6),
      row(1, 'dial_codex_version_known_installation_days', 7), row(1, 'dial_codex_version_newer_installation_days', 5),
      row(1, 'dial_codex_version_unknown_installation_days', 2)], [], now)
    const same = (n: number | '<5') => ({ day: n, d7: n, d28: n })
    expect(review.outsideTeam.find(s => s.name === VERSION)?.rows).toEqual([
      { name: 'codex: skill installed (computer-days)', computers: same(10) },
      { name: 'known', computers: same(7) },
      { name: 'newer', computers: same(5) },
      { name: 'unknown', computers: same('<5') },
    ])
    const sections = review.outsideTeam.map(s => s.name)
    expect(sections.indexOf(VERSION)).toBe(sections.indexOf(PLUGIN) + 1)
  })

  it('names each Codex version bucket', () => {
    const review = dailyDialReview(['below_min', 'known', 'newer', 'unknown'].map(v => row(1, `dial_codex_version_${v}_installation_days`, 6)), [], now)
    expect(review.outsideTeam.find(s => s.name === VERSION)?.rows.map(r => r.name)).toEqual(['below min', 'known', 'newer', 'unknown'])
  })

  it('shows no Codex version rows with no version flag', () => {
    const review = dailyDialReview([row(1, 'dial_skill_codex_installation_days', 10)], [], now)
    expect(review.outsideTeam.find(s => s.name === VERSION)).toBeUndefined()
  })

  it('states the plugin states\', the versions\' and the no-nudge limits, after the stops heard\'s and before the second look\'s', () => {
    const { limits } = dailyDialReview([], [], now)
    const stops = limits.findIndex(l => l.startsWith('Stops heard:'))
    expect(limits.slice(stops + 1)).toEqual([
      "Codex plugin states: each setup pass sets the flag of the state it left each served Codex home in, so a computer counts in every state any of its homes was left in that day and the states can add up to more than the skill's computers. They can add up to fewer too: passes run only at the devices' start and while a dial is attached, the skill's flag is also set at each UTC midnight, and a pass sets none for a home whose files it could not read or that Harness's own codex command held.",
      "Codex versions: below min, known and newer are against the oldest Codex the plugin is set up for and the newest whose hooks Harness checked, as the computer's CLI has them, so a CLI release can move a computer from one to another. Each pass sets the flag of the version its devices last read, asked once a binary, so a computer whose Codex changed that day counts in two versions, and one whose served homes all have the person's own marketplace counts in none; unknown is a codex not found, or a --version that failed or hung, asked again after an hour.",
      'Asks with no nudge count each ask the devices answered no by the first reason that held, in the answer\'s order: with the yeses they add up to the stops that ask.',
      expect.stringMatching(/^Second looks count only/),
    ])
  })

  it('keeps the team\'s dial skill apart', () => {
    const review = dailyDialReview([row(1, 'staff:dial_skill_codex_installation_days', 7)], [], now)
    expect(rowOf(review.team, 'Dial skill', 'codex: skill installed (computer-days)')?.computers.day).toBe(7)
    expect(rowOf(review.outsideTeam, 'Dial skill', 'codex: skill installed (computer-days)')).toBeUndefined()
  })

  it('states the notice limit', () => {
    expect(dailyDialReview([], [], now).limits).toContain("Dial skill notices count only what reached the devices: with them not running the command prints no dial and nothing is counted, nor what the listener's own rate refuses.")
  })

  it('shows the funnel after the returns, active again on N+L against active on day N, the team apart (#5604)', () => {
    const rows = [row(2, 'dial_active_installation_days', 6), row(1, 'dial_active_installation_days', 7),
      row(1, 'dial_funnel_connected_installation_days', 9), row(1, 'dial_active_d1_returning_installations', 5),
      row(1, 'staff:dial_funnel_connected_installation_days', 2)]
    const review = dailyDialReview(rows, [], now)
    const funnel = review.outsideTeam.find(s => s.name.startsWith('Funnel'))!
    expect(funnel.name).toBe('Funnel (day, d7 and d28 are return days N+L; day N is L days earlier)')
    expect(funnel.rows.map(r => [r.name, r.computers.day])).toEqual([['Connected (computer-days)', 9],
      ['Active: used the dial or a notice shown (computer-days)', 7], ['Active on day N (N+1 complete)', 6], ['Again on N+1', 5]])
    expect(rowOf(review.team, 'Funnel', 'Connected (computer-days)')?.computers).toEqual({ day: '<5', d7: '<5', d28: '<5' })
    const names = dailyDialReview([...rows, row(2, 'dial_used_installation_days', 6)], [], now).outsideTeam.map(s => s.name)
    expect(names[names.findIndex(n => n.startsWith('Return')) + 1]).toBe(funnel.name)
  })

  it('rates N+28 active and new-dial returns against day N 29 days back, reading only those bases that far (#5604)', () => {
    const review = dailyDialReview([row(29, 'dial_active_installation_days', 6), row(1, 'dial_active_d28_returning_installations', 5),
      row(29, 'dial_new_installations', 5), row(1, 'dial_new_d28_returning_installations', 5),
      row(40, 'dial_new_active_installations', 7)], [], now)
    expect(rowOf(review.outsideTeam, 'Funnel', 'Active on day N (N+28 complete)')?.computers.day).toBe(6)
    expect(rowOf(review.outsideTeam, 'Funnel', 'Again on N+28')?.computers).toEqual({ day: 5, d7: 5, d28: 5 })
    expect(rowOf(review.outsideTeam, 'Funnel', 'New dials on day N (N+28 complete)')?.computers.day).toBe(5)
    expect(rowOf(review.outsideTeam, 'Funnel', 'New dials active again on N+28')?.computers.day).toBe(5)
    expect(rowOf(review.outsideTeam, 'Funnel', 'New dials active that day (distinct computers)')).toBeUndefined()
  })

  it('shows new dials as distinct computers, hidden by their own sums (#5604)', () => {
    const review = dailyDialReview([row(1, 'dial_new_installations', 3), row(3, 'dial_new_installations', 4),
      row(1, 'dial_new_active_installations', 2), row(3, 'dial_new_active_installations', 3)], [], now)
    expect(rowOf(review.outsideTeam, 'Funnel', 'New dials (distinct computers)')?.computers).toEqual({ day: '<5', d7: 7, d28: 7 })
    expect(rowOf(review.outsideTeam, 'Funnel', 'New dials active that day (distinct computers)')?.computers)
      .toEqual({ day: '<5', d7: 5, d28: 5 })
  })

  it('states the funnel\'s limit, after the day line (#5604)', () => {
    const { limits } = dailyDialReview([], [], now)
    expect(limits[limits.findIndex(l => l.startsWith('day is the last complete UTC day')) + 1]).toBe('Funnel: only computers on a CLI that counts active (from 2026-12-18); before it, the Used and Return rows are the used-only numbers (voice, open, a press). Active is a day the dial was used or a notice was shown on it. A new dial counts on the day its dial is first plugged in, and a computer that connected a dial before that release never counts as new. A return is active on exactly day N+L, not within L days, as the used returns are, so D7 is not "within a week"; D7 and D28 fill in as the days pass.')
  })

  it('reads every dial and voice name, the team\'s too', () => {
    for (const name of [...DIAL_USAGE_METRICS, ...VOICE_USAGE_METRICS, 'health_cli_collector_days']) {
      expect(DIAL_REVIEW_METRICS).toEqual(expect.arrayContaining([name, `staff:${name}`, `testing:${name}`]))
    }
  })
})

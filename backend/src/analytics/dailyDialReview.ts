import type { PrismaClient } from '@prisma/client'
import { DIAL_CODEX_PLUGIN_STATES, DIAL_CODEX_VERSIONS, DIAL_FIRST_AGENT_BUCKETS, DIAL_NO_NUDGE_REASONS, DIAL_NOTICE_ENGINES, DIAL_NOTICE_KINDS, DIAL_NOTICE_RESULTS, DIAL_OPEN_FAILURES, DIAL_OTHER_APPS,
  DIAL_RECOGNITION, DIAL_RING_FAILED_KINDS, DIAL_RING_FAILED_SOURCES, DIAL_RING_WAIT_SOURCES, DIAL_SKILL_ENGINES, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MARGIN_METRICS, DIAL_USAGE_METRICS, DIAL_VALUE_COUNTS, DIAL_VOICE_FAILURES, DIAL_VOICE_OUTCOMES,
  DIAL_WAIT_BUCKETS, DIAL_WAITING_AGENTS, DIAL_WAITING_CLARIFIED, DIAL_WAITING_HEARD, DIAL_WAITING_TIMES, type DialNoNudge, type DialRingFailedKind, type DialRingFailedSource, type DialValueCount,
  type DialWaitingTime } from '../types/dialUsage.js'
import { VOICE_USAGE_METRICS } from '../lib/voiceUsage.js'

/** The `dial` section of usage:daily (docs/plans/2026-11-23-dial-usage-counts-design.md, "Daily review"). */
type Row = { dayUtc: Date; metric: string; value: number }
type Count = number | '<5'
export type Cells = { day: Count; d7: Count; d28: Count }
type Raw = { day: number; d7: number; d28: number }
type Column = keyof Raw
type Measure = (column: Column) => number
type Day = Record<string, number>
/** A computer count and what the "<5" rule tests. Computer-days add up, one computer every day of a week to 7, so a 7- or
 * 28-day column is tested by its largest single day; a period flag or a once-ever count is distinct computers already. */
type Computers = { cells: Measure; fewest: Measure }
export type Section = { name: string; rows: Array<{ name: string; computers: Cells; events?: Cells }> }

const DAY = 86_400_000
// The design's read cost: 28 days of totals at most (Design 3).
const READ_DAYS = 28
const SPAN: Raw = { day: 1, d7: 7, d28: 28 }
const COLUMNS = Object.keys(SPAN) as Column[]
// At G1 30-50 computers, many of them the team's: a smaller cell is a person (design, "Small numbers also identify").
const FEWEST = 5
const RETURN_DAYS = [1, 7, 28] as const
const VALUE_LABELS = {
  ring_answered_2m: 'Rang, answered anywhere within 2 min',
  ring_answered_10m: 'Rang, answered anywhere within 10 min',
  ring_away_answered_2m: 'Rang with its app not in front, answered within 2 min',
  ring_away_answered_10m: 'Rang with its app not in front, answered within 10 min',
  done_away_prompted_10m: "Turn end announced with its app not in front, the person's next prompt within 10 min",
} as const satisfies Record<DialValueCount, string>
const WAITING_TIME_LABELS = { under_30s: 'under 30 s', '30s_to_2m': '30 s to 2 min', '2m_to_10m': '2 to 10 min', '10m_to_1h': '10 min to 1 h',
  over_1h: 'over 1 h' } as const satisfies Record<DialWaitingTime, string>
const NO_NUDGE_LABELS = { no_dial: 'no dial attached', rang: 'rang in that turn', clarify: 'a Clarify turn',
  cooldown: 'a yes within the once rule' } as const satisfies Record<DialNoNudge, string>
// docs/plans/2026-12-16-passing-states-capacity-design.md: where a ring came from, and what failed a turn.
const RING_SOURCE_LABELS = { harness: 'a Harness pane', hook: "an outside agent's hook", herdr_core: "Herdr Core's list",
  listing: "another app's list", remote: 'another computer or the cloud', rollout: "an outside Codex's rollout" } as const satisfies
  Record<DialRingFailedSource, string>
const RING_KIND_LABELS = { quota: 'a usage limit', capacity: 'model at capacity', other: 'any other failure' } as const satisfies
  Record<DialRingFailedKind, string>
// A return is counted on its return day N+L and rated against the used day N, L days earlier: an N+28 return in the
// 28-day column needs used days 29-56 days back, so they read 28 days more than the rest (Design 3). The funnel's active
// and new-dial days are its returns' day N the same way (docs/plans/2026-12-17-dial-active-funnel-design.md, Design 3).
const COHORT_NAMES = new Set<string>(['dial_used_installation_days', 'dial_used_outside_app_installation_days',
  'dial_active_installation_days', 'dial_new_installations'])
const COHORT_READ_DAYS = READ_DAYS + Math.max(...RETURN_DAYS)
type MarginMetric = typeof DIAL_USAGE_MARGIN_METRICS[number]
/** Each flag the margins are written for (lib/productHealth.ts), by its name in the review. */
const MARGIN_FLAGS = { dial_connected_installation_days: 'connected', dial_used_installation_days: 'used',
  dial_used_outside_app_installation_days: 'usedOutsideApp' } as const satisfies Record<MarginMetric, string>
type Flags = Record<typeof MARGIN_FLAGS[MarginMetric], number>
const MARGIN = new RegExp(`^breakdown:(release|platform):cli:([^:]+):(health_cli_collector_days|${DIAL_USAGE_MARGIN_METRICS.join('|')})$`)
const NAMES = new Set<string>([...DIAL_USAGE_METRICS, ...VOICE_USAGE_METRICS, 'health_cli_collector_days'])
/** [names], outside the team and the team's (`staff:`, `testing:`; lib/productUsage.ts apartPrefixes). */
const withTeam = (names: Set<string>) => [...names].flatMap(name => [name, `staff:${name}`, `testing:${name}`])
/** Every dial and voice name, outside the team and the team's. */
export const DIAL_REVIEW_METRICS = withTeam(NAMES)

/** The 28 complete days before [now] of DIAL_REVIEW_METRICS, and the 28 before those of COHORT_NAMES. Plain `$match`es:
 * Prisma sends `in` as `$expr`, which no index bounds (backend/AGENTS.md rule 3). Bounded by the (day, name) unique index:
 * one row a day and name at most. */
export async function readDialRows(db: Pick<PrismaClient, 'productUsageTotal'>, now: Date): Promise<Row[]> {
  const today = Math.floor(now.getTime() / DAY) * DAY
  const read = async (fromDays: number, toDays: number, metrics: string[]) => await db.productUsageTotal.aggregateRaw({ pipeline: [
    { $match: { dayUtc: { $gte: { $date: new Date(today - fromDays * DAY).toISOString() }, $lt: { $date: new Date(today - toDays * DAY).toISOString() } },
      metric: { $in: metrics } } },
    { $project: { _id: 0, day: { $dateToString: { date: '$dayUtc', format: '%Y-%m-%d', timezone: 'UTC' } }, metric: 1, value: 1 } },
  ], options: { maxTimeMS: 15_000, allowDiskUse: false } }) as unknown as Array<{ day: string; metric: string; value: number }>
  const rows = (await Promise.all([read(READ_DAYS, 0, DIAL_REVIEW_METRICS), read(COHORT_READ_DAYS, READ_DAYS, withTeam(COHORT_NAMES))])).flat()
  return rows.map(row => ({ dayUtc: new Date(row.day), metric: row.metric, value: row.value }))
}

/** [cells] with each column under five computers, by [computers], shown as "<5". */
function shown(computers: Raw, cells: Raw): Cells {
  return Object.fromEntries(COLUMNS.map(k => [k, computers[k] < FEWEST ? '<5' : cells[k]])) as Cells
}
const raw = (measure: Measure): Raw => ({ day: measure('day'), d7: measure('d7'), d28: measure('d28') })
const distinct = (cells: Measure): Computers => ({ cells, fewest: cells })
const of = (metric: string) => (day: Day) => day[metric] ?? 0

export function dailyDialReview(rows: Row[], breakdowns: Row[], now: Date) {
  const today = Math.floor(now.getTime() / DAY) * DAY
  const outside = new Map<number, Day>(), team = new Map<number, Day>()
  for (const row of rows) {
    const stamp = row.dayUtc.getTime()
    if (!Number.isSafeInteger(row.value) || row.value < 0 || stamp >= today) continue
    const [, prefix, name] = /^(staff:|testing:)?(.*)$/.exec(row.metric)!
    if (!NAMES.has(name!) || stamp < today - (COHORT_NAMES.has(name!) ? COHORT_READ_DAYS : READ_DAYS) * DAY) continue
    const days = prefix ? team : outside, c = days.get(stamp) ?? {}
    c[name!] = (c[name!] ?? 0) + row.value; days.set(stamp, c)
  }
  /** [value] over [column]'s complete days, [lag] days earlier (the used days a return is rated against), added up; with
   * [most], its largest single day. */
  const over = (days: Map<number, Day>, value: (day: Day) => number, column: Column, lag = 0, most = false) => {
    let n = 0
    for (let i = 1; i <= SPAN[column]; i++) {
      const v = value(days.get(today - (i + lag) * DAY) ?? {})
      n = most ? Math.max(n, v) : n + v
    }
    return n
  }

  const sections = (days: Map<number, Day>): Section[] => {
    const sum = (metric: string, lag = 0): Measure => column => over(days, of(metric), column, lag)
    const computerDays = (metric: string, lag = 0): Computers =>
      ({ cells: sum(metric, lag), fewest: column => over(days, of(metric), column, lag, true) })
    // Dial used: the day's flag, then the period flags, which count a computer once a period (Decision 3).
    const period = (flag: string, week: string, days28: string): Computers => distinct(column =>
      over(days, of(column === 'day' ? flag : column === 'd7' ? week : days28), column))
    const line = (name: string, computers: Computers, events?: Measure) => {
      const c = raw(computers.cells), e = events && raw(events), fewest = raw(computers.fewest)
      if (![c, e].some(r => r && COLUMNS.some(k => r[k] > 0))) return []
      return [{ name, computers: shown(fewest, c), ...e ? { events: shown(fewest, e) } : {} }]
    }
    const voiced = computerDays('dial_voice_installation_days'), opened = computerDays('dial_open_installation_days')
    const noticed = computerDays('dial_notice_installation_days')
    const used = 'dial_used_installation_days', usedOutside = 'dial_used_outside_app_installation_days'
    const pluginStates = DIAL_CODEX_PLUGIN_STATES.flatMap(s =>
      line(s.replaceAll('_', ' '), computerDays(`dial_codex_plugin_${s}_installation_days`)))
    const codexVersions = DIAL_CODEX_VERSIONS.flatMap(v =>
      line(v.replaceAll('_', ' '), computerDays(`dial_codex_version_${v}_installation_days`)))
    // Every ring row shares the computers that rang, so [line] alone would show a source with no ring. A cleared row shows
    // while its source's rang row does ([beside]), at 0 too: none cleared is what the 5 s decision reads.
    const rang = computerDays('dial_ring_installation_days')
    const rings = (name: string, metric: string, beside = metric) =>
      [metric, beside].some(m => COLUMNS.some(k => sum(m)(k) > 0)) ? line(name, rang, sum(metric)) : []
    const codexSkill = () => line('codex: skill installed (computer-days)', computerDays('dial_skill_codex_installation_days'))
    return [
      { name: 'Who uses a dial', rows: [
        ...line('Connected (computer-days)', computerDays('dial_connected_installation_days')),
        ...line('Connected outside the app (computer-days)', computerDays('dial_connected_outside_app_installation_days')),
        ...line('Used (day: computers; 7 and 28 days: distinct computers)',
          period(used, 'dial_used_week_installations', 'dial_used_28d_installations')),
        ...line('Got value from the dial (day: computers; 7 and 28 days: distinct computers)',
          period('dial_value_installation_days', 'dial_value_week_installations', 'dial_value_28d_installations')),
        ...line('Used outside the app (day: computers; 7 and 28 days: distinct computers)',
          period(usedOutside, 'dial_used_outside_app_week_installations', 'dial_used_outside_app_28d_installations')),
        // Once ever per computer, so its sums are distinct computers already.
        ...line('First use ever (distinct computers)', distinct(sum('dial_first_use_installations'))),
        ...line('First use ever outside the app (distinct computers)', distinct(sum('dial_first_use_outside_app_installations'))),
      ] },
      { name: 'Value from the dial (counts, not proof: glancing at the dial is not measured)', rows: DIAL_VALUE_COUNTS.flatMap(v =>
        line(VALUE_LABELS[v], computerDays(`dial_value_${v}_installation_days`), sum(`dial_value_${v}`))) },
      { name: 'Rings and passing states (computer-days that rang; rings)', rows: [
        ...DIAL_RING_WAIT_SOURCES.flatMap(s => [...rings(`Waits rang, from ${RING_SOURCE_LABELS[s]}`, `dial_ring_wait_${s}`),
          ...rings(`Waits from ${RING_SOURCE_LABELS[s]}, cleared on their own within 5 s`, `dial_ring_wait_${s}_cleared_5s`,
            `dial_ring_wait_${s}`)]),
        ...DIAL_RING_FAILED_SOURCES.flatMap(s => [...rings(`Failed turns rang, from ${RING_SOURCE_LABELS[s]}`, `dial_ring_failed_${s}`),
          ...rings(`Failed turns from ${RING_SOURCE_LABELS[s]}, cleared on their own within 5 s`, `dial_ring_failed_${s}_cleared_5s`,
            `dial_ring_failed_${s}`)]),
        ...DIAL_RING_FAILED_KINDS.flatMap(k => rings(`Failed turns: ${RING_KIND_LABELS[k]}`, `dial_ring_failed_kind_${k}`)),
      ] },
      // docs/plans/2026-11-26-dial-skill-usage-design.md, "The review": each engine's installed row beside its rang row so
      // the share reads off them; `other` names no skill folder, so it rang without a denominator.
      { name: 'Dial skill', rows: [
        ...DIAL_NOTICE_ENGINES.flatMap(e => [
          ...(DIAL_SKILL_ENGINES as readonly string[]).includes(e)
            ? line(`${e}: skill installed (computer-days)`, computerDays(`dial_skill_${e}_installation_days`)) : [],
          ...line(`${e}: agents rang (computer-days; notices)`, computerDays(`dial_notice_${e}_installation_days`), sum(`dial_notice_${e}`)),
        ]),
        ...line('Any notice (computer-days)', noticed),
        ...DIAL_NOTICE_RESULTS.flatMap(r => line(`Reach: ${r.replace('_', ' ')}`, noticed, sum(`dial_notice_${r}`))),
        ...DIAL_NOTICE_KINDS.flatMap(k => line(`Rule: ${k}`, noticed, sum(`dial_notice_${k}`))),
        // The stops heard show with their engine's flag, even at 0, as 0 asks is the signal. With no flag they have no
        // row: a report of 64 names can carry the asks and not the flag.
        // The second look asks only where Harness's skill is on, so its computers are the skill's. Those show before any
        // CLI counts a yes, so an engine's rows wait for one; then its rang row shows even at 0, as 0 rings is the signal.
        ...DIAL_SKILL_ENGINES.flatMap(e => {
          const stopped = computerDays(`dial_stop_${e}_installation_days`)
          const stops = (name: string, metric: string) => line(`${e}: ${name} (computer-days; stops)`, stopped, sum(metric))
          const heard = COLUMNS.some(k => stopped.cells(k) > 0) ? [...stops('stops heard', `dial_stop_${e}`),
            ...stops('stops that ask', `dial_stop_${e}_ask`),
            ...stops('stops that ask, rang in that turn', `dial_stop_${e}_ask_rang`),
            // A reason no ask got has no row: unlike the asks, its 0 tells nothing.
            ...DIAL_NO_NUDGE_REASONS.flatMap(w => COLUMNS.some(k => sum(`dial_stop_${e}_no_nudge_${w}`)(k) > 0)
              ? stops(`stops that ask, no nudge, ${NO_NUDGE_LABELS[w]}`, `dial_stop_${e}_no_nudge_${w}`) : [])] : []
          const yeses = sum(`dial_nudge_${e}`), skill = computerDays(`dial_skill_${e}_installation_days`)
          if (!COLUMNS.some(k => yeses(k) > 0)) return heard
          return [...heard, ...line(`${e}: second looks, yes (skill computer-days; yeses)`, skill, yeses),
            ...line(`${e}: second looks, rang after (skill computer-days; rings)`, skill, sum(`dial_nudge_${e}_rang`))]
        }),
      ] },
      // docs/plans/2026-12-07-codex-plugin-daemon-design.md: the skill's computers are the states' denominator, as the setup's
      // passes set that flag too (and each UTC midnight, with no pass: the limit says so); the engine's flag needs a Codex
      // agent on the dial that day, so the states could exceed it. With no state, no row.
      { name: 'Codex plugin (computer-days)', rows: pluginStates.length ? [...codexSkill(), ...pluginStates] : [] },
      // docs/plans/2026-12-07-codex-0174-hook-trust-design.md: the same denominator, read beside it, no ratio worked out.
      { name: 'Codex version (computer-days)', rows: codexVersions.length ? [...codexSkill(), ...codexVersions] : [] },
      // docs/plans/2026-12-01-waiting-answered-counts-design.md, "Outcomes": only where the devices hear the person's
      // prompt is a card told prompted or not.
      { name: 'Waiting cards', rows: DIAL_WAITING_AGENTS.flatMap(a => {
        const computers = computerDays(`dial_notice_waiting_${a}_installation_days`)
        const cards = (name: string, metric: string) => line(`${a}: ${name}`, computers, sum(`dial_notice_waiting_${a}_${metric}`))
        return [...cards('shown', 'shown'),
          ...DIAL_WAITING_TIMES.flatMap(t => cards(`answered, ${WAITING_TIME_LABELS[t]}`, `answered_${t}`)),
          ...(DIAL_WAITING_HEARD as readonly string[]).includes(a)
            ? [...cards('closed, no prompt', 'unprompted'), ...cards('maybe', 'maybe'), ...cards('none', 'none')]
            : cards('cannot tell', 'unknown'),
          ...(DIAL_WAITING_CLARIFIED as readonly string[]).includes(a) ? cards('clarified', 'clarified') : []]
      }) },
      { name: 'First agent on the dial, from a dial connected with an agent running', rows: [
        ...DIAL_FIRST_AGENT_BUCKETS.flatMap(b => line(`First connection ever: ${b}`, distinct(sum(`dial_first_agent_first_${b}_installations`)))),
        ...DIAL_FIRST_AGENT_BUCKETS.flatMap(b => line(`Day's first connection: ${b}`, computerDays(`dial_first_agent_day_${b}_installations`))),
      ] },
      { name: 'Engines shown (agents capped per computer a day)',
        rows: DIAL_USAGE_ENGINES.flatMap(e => line(e, computerDays(`dial_engine_${e}_installation_days`), sum(`dial_engine_${e}_agents`))) },
      { name: 'Hosts shown (agents capped per computer a day)',
        rows: DIAL_USAGE_HOSTS.flatMap(h => line(h, computerDays(`dial_host_${h}_installation_days`), sum(`dial_host_${h}_agents`))) },
      { name: 'Hooked agents found, by engine (hooked engines only)', rows: DIAL_USAGE_ENGINES.flatMap(e =>
        DIAL_RECOGNITION.flatMap(r => line(`${e}: ${r}`, computerDays(`dial_hooked_${e}_installation_days`), sum(`dial_hooked_${e}_${r}`)))) },
      { name: 'The Other page, by app',
        rows: DIAL_OTHER_APPS.flatMap(a => line(a, computerDays(`dial_other_app_${a}_installation_days`), sum(`dial_other_app_${a}_agents`))) },
      { name: 'Voice to an agent', rows: [
        ...DIAL_VOICE_OUTCOMES.flatMap(o => line(o, voiced, sum(`dial_voice_${o}`))),
        // The older check's two are no trend with too_short, silent and speech_no_words (#6372).
        ...DIAL_VOICE_FAILURES.flatMap(f => line(`failed: ${f}${f === 'no_speech' || f === 'no_words' ? ' (older check)' : ''}`,
          voiced, sum(`dial_voice_failed_${f}`))),
        ...DIAL_USAGE_HOSTS.flatMap(h => DIAL_VOICE_OUTCOMES.flatMap(o =>
          line(`${h}: ${o}`, computerDays(`dial_voice_host_${h}_installation_days`), sum(`dial_voice_host_${h}_${o}`)))),
      ] },
      { name: 'Tap to open', rows: [
        ...(['ok', 'failed', 'unlisted'] as const).flatMap(o => line(o, opened, sum(`dial_open_${o}`))),
        ...DIAL_OPEN_FAILURES.flatMap(f => line(`failed: ${f}`, opened, sum(`dial_open_failed_${f}`))),
        ...DIAL_USAGE_HOSTS.flatMap(h => (['ok', 'failed'] as const).flatMap(o =>
          line(`${h}: ${o}`, computerDays(`dial_open_host_${h}_installation_days`), sum(`dial_open_host_${h}_${o}`)))),
      ] },
      // Decision 1: a computer with no dial runs no devices component, so the comparison is within dial computers.
      { name: 'Wait for the person: days a dial was used against days it was connected and not used', rows: [
        ...DIAL_WAIT_BUCKETS.flatMap(b => line(`Dial-used days, answered on the dial: ${b}`,
          computerDays('dial_wait_used_day_installation_days'), sum(`dial_wait_used_day_dial_${b}`))),
        ...DIAL_WAIT_BUCKETS.flatMap(b => line(`Dial-used days, answered elsewhere: ${b}`,
          computerDays('dial_wait_used_day_installation_days'), sum(`dial_wait_used_day_elsewhere_${b}`))),
        ...line('Dial-used days, no answer', computerDays('dial_wait_used_day_installation_days'), sum('dial_wait_used_day_none')),
        ...DIAL_WAIT_BUCKETS.flatMap(b => line(`Connected, not-used days, answered elsewhere: ${b}`,
          computerDays('dial_wait_unused_day_installation_days'), sum(`dial_wait_unused_day_elsewhere_${b}`))),
        ...line('Connected, not-used days, no answer', computerDays('dial_wait_unused_day_installation_days'), sum('dial_wait_unused_day_none')),
      ] },
      { name: 'Wrong agent (proxies, not proof)', rows: [
        ...line('Voice, then voice to another agent within 30 s', voiced, sum('dial_voice_redirected_30s')),
        ...line('Delivered voice interrupted within 10 s (hooked agents)', voiced, sum('dial_voice_interrupted_10s')),
        ...DIAL_USAGE_HOSTS.flatMap(h => [
          ...line(`${h}: voice to another agent within 30 s`, computerDays(`dial_voice_host_${h}_installation_days`), sum(`dial_voice_host_${h}_redirected_30s`)),
          ...line(`${h}: interrupted within 10 s`, computerDays(`dial_voice_host_${h}_installation_days`), sum(`dial_voice_host_${h}_interrupted_10s`)),
        ]),
      ] },
      // The gateway counts a return on its return day N+L: each column's returns against the used days L days earlier.
      { name: 'Return (day, d7 and d28 are return days N+L; day N is L days earlier)', rows: RETURN_DAYS.flatMap(lag => [
        ...line(`Used on day N (N+${lag} complete)`, computerDays(used, lag)),
        ...line(`Again on N+${lag}`, computerDays(`dial_d${lag}_returning_installations`)),
        ...line(`Used outside the app on day N (N+${lag} complete)`, computerDays(usedOutside, lag)),
        ...line(`Outside the app, again on N+${lag}`, computerDays(`dial_d${lag}_returning_outside_app_installations`)),
      ]) },
      // docs/plans/2026-12-17-dial-active-funnel-design.md, Decided 6: only CLIs that count active set the funnel's flags,
      // so its rows are read against each other, not against Who uses a dial or Return. A new dial is once ever a computer.
      { name: 'Funnel (day, d7 and d28 are return days N+L; day N is L days earlier)', rows: [
        ...line('Connected (computer-days)', computerDays('dial_funnel_connected_installation_days')),
        ...line('Active: used the dial or a notice shown (computer-days)', computerDays('dial_active_installation_days')),
        ...RETURN_DAYS.flatMap(lag => [
          ...line(`Active on day N (N+${lag} complete)`, computerDays('dial_active_installation_days', lag)),
          ...line(`Again on N+${lag}`, computerDays(`dial_active_d${lag}_returning_installations`)),
        ]),
        ...line('New dials (distinct computers)', distinct(sum('dial_new_installations'))),
        ...line('New dials active that day (distinct computers)', distinct(sum('dial_new_active_installations'))),
        ...RETURN_DAYS.flatMap(lag => [
          ...line(`New dials on day N (N+${lag} complete)`, distinct(sum('dial_new_installations', lag))),
          ...line(`New dials active again on N+${lag}`, distinct(sum(`dial_new_d${lag}_returning_installations`))),
        ]),
      ] },
    ].filter(section => section.rows.length)
  }

  const voice = (days: Map<number, Day>) => {
    const cells = (value: (day: Day) => number) => raw(column => over(days, value, column))
    // Account-days add up as computer-days do: a 7- or 28-day column is tested by its largest day.
    const fewest = (value: (day: Day) => number) => raw(column => over(days, value, column, 0, true))
    const bucket = (value: (day: Day) => number) => shown(fewest(value), cells(value))
    const less = (a: (day: Day) => number, b: (day: Day) => number) => (day: Day) => Math.max(0, a(day) - b(day))
    // Tenths of a minute, from the audio's seconds or the transcription's milliseconds.
    const minutes = (r: Raw, perMinute: number): Raw => ({ day: Math.round(r.day * 10 / perMinute) / 10, d7: Math.round(r.d7 * 10 / perMinute) / 10,
      d28: Math.round(r.d28 * 10 / perMinute) / 10 })
    const accounts = of('voice_account_days'), over1m = of('voice_account_days_over_1m')
    const over5m = of('voice_account_days_over_5m'), over20m = of('voice_account_days_over_20m')
    const dialComputers = of('dial_voice_installation_days')
    const totals = (surface: 'dial' | 'rest', computers: Raw) => ({ clips: shown(computers, cells(of(`voice_${surface}_clips`))),
      audioMinutes: shown(computers, minutes(cells(of(`voice_${surface}_audio_s`)), 60)),
      transcribeMinutes: shown(computers, minutes(cells(of(`voice_${surface}_transcribe_ms`)), 60_000)) })
    return { note: 'Voice from older CLIs counts as the rest until they update.',
      accountDays: { label: 'All voice through /api/voice/stt on the account, dial and the rest: account-days by audio a day.',
        all: bucket(accounts), under1m: bucket(less(accounts, over1m)), m1to5: bucket(less(over1m, over5m)),
        m5to20: bucket(less(over5m, over20m)), over20m: bucket(over20m) },
      // The dial's totals by its own computers. The rest's, the phone and older CLIs, by the accounts with voice less the
      // dial's computers: five dial accounts and one phone would otherwise show that one person's phone.
      dial: totals('dial', fewest(dialComputers)), rest: totals('rest', fewest(less(accounts, dialComputers))) }
  }

  // Release and platform, each on its own (no cross product), where the day's collectors reach the health review's 20.
  const margins = new Map<string, { day: number; dimension: 'platform' | 'release'; bucket: string; collectors: number } & Flags>()
  for (const row of breakdowns) {
    const m = MARGIN.exec(row.metric)
    const day = row.dayUtc.getTime()
    if (!m || day >= today || !Number.isSafeInteger(row.value) || row.value < 0) continue
    const key = `${day}:${m[1]}:${m[2]}`
    const margin = margins.get(key) ?? { day, dimension: m[1] as 'platform' | 'release', bucket: m[2]!, collectors: 0,
      connected: 0, used: 0, usedOutsideApp: 0 }
    if (m[3] === 'health_cli_collector_days') margin.collectors += row.value
    else margin[MARGIN_FLAGS[m[3] as MarginMetric]] += row.value
    margins.set(key, margin)
  }
  const count = (n: number): Count => n < FEWEST ? '<5' : n
  const margin = (dimension: 'platform' | 'release') => [...margins.values()]
    .filter(m => m.dimension === dimension && m.collectors >= 20 && (m.connected > 0 || m.used > 0 || m.usedOutsideApp > 0))
    .sort((a, b) => b.day - a.day || a.bucket.localeCompare(b.bucket))
    .map(m => ({ day: new Date(m.day).toISOString().slice(0, 10), bucket: m.bucket, connected: count(m.connected), used: count(m.used),
      usedOutsideApp: count(m.usedOutsideApp) }))

  /** [value] outside the team, a 7- or 28-day column tested by its largest day. */
  const outsideCells = (value: (day: Day) => number) =>
    shown(raw(column => over(outside, value, column, 0, true)), raw(column => over(outside, value, column)))
  return {
    limits: [
      'Signed-in computers only: voice needs a sign-in, so these lean to voice users and are not all dial users.',
      'Agents found covers hooked engines only: an agent with no hook is invisible to the dial and to these counts.',
      'Computer counts are computer-days unless a row says distinct computers; event counts beside them are not people.',
      'Distinct computers count a computer once a Monday week or fixed 28-day period, on its first use in it: a column across two periods can count it twice, or miss it when that first use fell before the column.',
      "A clip carries no build, so a testing: build's dial clips count outside the team.",
      'Any cell under 5 computers, and the events beside it, shows "<5"; a 7- or 28-day column of computer-days goes by its largest day.',
      'day is the last complete UTC day; d7 and d28 the 7 and 28 complete days before today.',
      'Funnel: only computers on a CLI that counts active (from 2026-12-18); before it, the Used and Return rows are the used-only numbers (voice, open, a press). Active is a day the dial was used or a notice was shown on it. A new dial counts on the day its dial is first plugged in, and a computer that connected a dial before that release never counts as new. A return is active on exactly day N+L, not within L days, as the used returns are, so D7 is not "within a week"; D7 and D28 fill in as the days pass.',
      "Dial skill notices count only what reached the devices: with them not running the command prints no dial and nothing is counted, nor what the listener's own rate refuses.",
      'Waiting cards: shown counts on the day a card was shown, its outcome on the day it ended, so a rate divides by the ended, every outcome added, never by shown.',
      "Rings and passing states: each wait and failed turn counts once it settles, up to 30 s after it rang, on that day. Cleared within 5 s means its state ended with nothing of the person between: no answer, tap, voice or Reply from the dial, no prompt of theirs, no window over it, the person not with the agent. A permission prompt answered in the agent's own terminal, and a prompt typed to an agent no hook of Harness's follows (another app's list), cannot be told and read as cleared. A failed turn told twice is one ring.",
      'Stops heard: no flag does not tell a Stop hook that is not trusted from a day with no turn, and stops that ask with no ring before them include those with no dial attached.',
      "Codex plugin states: each setup pass sets the flag of the state it left each served Codex home in, so a computer counts in every state any of its homes was left in that day and the states can add up to more than the skill's computers. They can add up to fewer too: passes run only at the devices' start and while a dial is attached, the skill's flag is also set at each UTC midnight, and a pass sets none for a home whose files it could not read or that Harness's own codex command held.",
      "Codex versions: below min, known and newer are against the oldest Codex the plugin is set up for and the newest whose hooks Harness checked, as the computer's CLI has them, so a CLI release can move a computer from one to another. Each pass sets the flag of the version its devices last read, asked once a binary, so a computer whose Codex changed that day counts in two versions, and one whose served homes all have the person's own marketplace counts in none; unknown is a codex not found, or a --version that failed or hung, asked again after an hour.",
      "Asks with no nudge count each ask the devices answered no by the first reason that held, in the answer's order: with the yeses they add up to the stops that ask.",
      "Second looks count only yeses the devices gave a stop that ended on a question, and a notice rung while that stop was held, once a yes: a yes on a session's first stop, told done before its report came, can never count as rang.",
    ],
    coverage: outsideCells(of('health_cli_collector_days')),
    // Too large or misshapen, once a computer a day: while it is, that computer's dial counts are not sent.
    fileUnreadable: { name: "Devices' file unreadable (computer-days)", computers: outsideCells(of('dial_file_unreadable_installation_days')) },
    outsideTeam: sections(outside), team: sections(team),
    voice: { outsideTeam: voice(outside), team: voice(team) },
    margins: { platform: margin('platform'), release: margin('release') },
  }
}

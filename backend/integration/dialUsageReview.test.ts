import { afterAll, beforeAll, expect, it } from 'vitest'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { planDatabase, plan, profiled } from './plans.test-support.js'
import { voiceIncrements } from '../src/lib/voiceUsage.js'
import { DIAL_CODEX_PLUGIN_STATES, DIAL_CODEX_VERSIONS, DIAL_NO_NUDGE_REASONS, DIAL_SKILL_ENGINES } from '../src/types/dialUsage.js'

// The dial's counts from ingest to the `dial` section of usage:daily (docs/plans/2026-11-23-dial-usage-counts-plan.md,
// Task 4). A fresh loopback replica set with made-up accounts; the app's Prisma client is pointed at it before anything
// imports it. Never DATABASE_URL.
let replica: MongoMemoryReplSet
let db: PrismaClient
let usage: typeof import('../src/lib/productUsage.js')
let review: typeof import('../src/analytics/dailyDialReview.js')
const DAY = 86_400_000
const now = new Date()
const yesterday = new Date(Math.floor(now.getTime() / DAY) * DAY - DAY)
const day = yesterday.toISOString().slice(0, 10)

beforeAll(async () => {
  let uri: string
  ({ replica, db, uri } = await planDatabase('dial_usage_review_test'))
  process.env.DATABASE_URL = uri
  usage = await import('../src/lib/productUsage.js')
  review = await import('../src/analytics/dailyDialReview.js')
})
afterAll(async () => {
  await (await import('../src/lib/prisma.js')).prisma.$disconnect()
  await db?.$disconnect()
  await replica?.stop()
})

it('counts the dial outside the team and the team apart, a dial clip and a rest clip in their own rows, an N+28 return on its day against the used day 29 days back, by the day index', async () => {
  const outside = (await db.user.create({ data: { email: 'dial-outside@example.invalid', externalId: 'dial-review-outside' } })).id
  const staff = (await db.user.create({ data: { email: 'dial-staff@autonomous.ai', externalId: 'dial-review-staff' } })).id
  const context = (channel: 'production' | 'development') => ({ surface: 'cli', release: '0.6.84', platform: 'macos', channel }) as const
  // The return goes in yesterday's report, as the gateway sends it: one dated on its cohort's day would be EXPIRED.
  const report = (id: string, channel: 'production' | 'development' = 'production') => ({ schemaVersion: 1 as const, revision: 0, id, day,
    context: context(channel), counters: { dial_connected_installation_days: 1, dial_voice_installation_days: 1, dial_voice_delivered: 3,
      dial_d28_returning_installations: 1, dial_skill_claude_installation_days: 1, dial_notice_installation_days: 1,
      dial_notice_claude_installation_days: 1, dial_notice_claude: 2, dial_notice_shown: 2, dial_notice_answered_10m: 1,
      dial_notice_waiting_claude_installation_days: 1, dial_notice_waiting_claude_shown: 2,
      dial_notice_waiting_claude_answered_30s_to_2m: 1,
      dial_stop_claude_installation_days: 1, dial_stop_claude: 4, dial_stop_claude_ask: 2, dial_stop_claude_ask_rang: 1,
      dial_stop_codex_installation_days: 1, dial_stop_codex: 3, dial_stop_codex_ask: 2, dial_stop_codex_ask_rang: 1,
      dial_skill_codex_installation_days: 1,
      ...Object.fromEntries(DIAL_CODEX_PLUGIN_STATES.map(s => [`dial_codex_plugin_${s}_installation_days`, 1])),
      ...Object.fromEntries(DIAL_CODEX_VERSIONS.map(v => [`dial_codex_version_${v}_installation_days`, 1])),
      ...Object.fromEntries(DIAL_SKILL_ENGINES.flatMap(e => DIAL_NO_NUDGE_REASONS.map(w => [`dial_stop_${e}_no_nudge_${w}`, 1]))),
      // As an older CLI sends them: retired (#5489), taken and read by no line.
      dial_stop_claude_no_nudge_present: 1, dial_stop_codex_no_nudge_present: 1 } })
  // Five computers outside the team, one of the team's, and a development build's report that is kept nowhere.
  for (const n of [1, 2, 3, 4, 5]) expect(await usage.ingestProductUsage(outside, report(`dial-outside-${n}`), now)).toMatchObject({ accepted: true })
  expect(await usage.ingestProductUsage(staff, report('dial-staff-1'), now)).toMatchObject({ accepted: true })
  expect(await usage.ingestProductUsage(outside, report('dial-development-1', 'development'), now)).toMatchObject({ accepted: true })
  await usage.recordVoiceUsage(outside, yesterday, voiceIncrements('dial', 0, 30_000, 1_000))
  await usage.recordVoiceUsage(outside, yesterday, voiceIncrements('rest', 30_000, 45_000, 2_000))
  await usage.flushRelayUsage()
  // Yesterday's N+28 cohort, 29 days back, past what a report may still date: its used, active and new-dial days are read, a return or another
  // name that far back is not, nor a used day 60 days back.
  const ago = (n: number) => new Date(yesterday.getTime() - (n - 1) * DAY)
  await db.productUsageTotal.createMany({ data: [{ dayUtc: ago(29), metric: 'dial_used_installation_days', value: 6 },
    { dayUtc: ago(29), metric: 'dial_active_installation_days', value: 6 }, { dayUtc: ago(29), metric: 'dial_new_installations', value: 5 },
    { dayUtc: ago(40), metric: 'dial_d28_returning_installations', value: 7 },
    { dayUtc: ago(40), metric: 'dial_connected_installation_days', value: 8 }, { dayUtc: ago(60), metric: 'dial_used_installation_days', value: 9 }] })

  const entries = await profiled(db, () => review.readDialRows(db, now))
  // Two reads of the totals: 28 days of every name, then the 28 before them of the returns' day N. The first's list of
  // names passes the profiler's 50 KB, which keeps no filter of it.
  const read = entries.filter(e => e.ns.endsWith('.product_usage_totals'))
  expect(read, JSON.stringify(plan(read))).toHaveLength(2)
  for (const entry of read) {
    expect(entry.planSummary, JSON.stringify(plan(read))).toMatch(/IXSCAN \{ dayUtc: 1, metric: 1/)
    expect(entry.docsExamined, JSON.stringify(plan(read))).toBe(entry.nreturned)
  }

  // Retired: taken from an older CLI, kept until its TTL, and read by no review.
  const retired = 'dial_notice_answered_10m'
  expect(await db.productUsageTotal.findMany({ where: { metric: { endsWith: retired } }, select: { metric: true, value: true },
    orderBy: { metric: 'asc' } })).toEqual([{ metric: retired, value: 5 }, { metric: `staff:${retired}`, value: 1 }])

  const rows = await review.readDialRows(db, now)
  expect(rows.filter(r => r.metric.endsWith(retired))).toEqual([])
  const value = (metric: string) => rows.find(r => r.metric === metric)?.value
  // Sorted by name: the read's order is not fixed.
  expect(rows.filter(r => r.dayUtc < ago(28)).map(r => [r.metric, r.value]).sort()).toEqual([['dial_active_installation_days', 6],
    ['dial_new_installations', 5], ['dial_used_installation_days', 6]])
  expect([value('voice_dial_clips'), value('voice_dial_audio_s'), value('voice_rest_clips'), value('voice_rest_audio_s')])
    .toEqual([1, 30, 1, 45])
  const section = review.dailyDialReview(rows, [], now)
  const connected = (sections: typeof section.outsideTeam) => sections.find(s => s.name === 'Who uses a dial')!.rows
    .find(r => r.name === 'Connected (computer-days)')!.computers.day
  expect(connected(section.outsideTeam)).toBe(5)
  expect(connected(section.team)).toBe('<5')
  const returns = section.outsideTeam.find(s => s.name.startsWith('Return'))!.rows
  expect(returns.find(r => r.name === 'Again on N+28')?.computers.day).toBe(5)
  expect(returns.find(r => r.name === 'Used on day N (N+28 complete)')?.computers.day).toBe(6)
  const funnel = section.outsideTeam.find(s => s.name.startsWith('Funnel'))?.rows
  expect(funnel?.find(r => r.name === 'Active on day N (N+28 complete)')?.computers.day).toBe(6)
  expect(funnel?.find(r => r.name === 'New dials on day N (N+28 complete)')?.computers.day).toBe(5)
  const skill = (sections: typeof section.outsideTeam, name: string) => sections.find(s => s.name === 'Dial skill')?.rows
    .find(r => r.name === name)
  expect(skill(section.outsideTeam, 'claude: skill installed (computer-days)')?.computers.day).toBe(5)
  expect(skill(section.outsideTeam, 'Reach: shown')?.events?.day).toBe(10)
  expect(section.outsideTeam.find(s => s.name === 'Dial skill')!.rows.filter(r => r.name.startsWith('Answered'))).toEqual([])
  expect(skill(section.team, 'claude: skill installed (computer-days)')?.computers.day).toBe('<5')
  for (const [name, stops] of [['claude: stops heard', 20], ['claude: stops that ask', 10], ['claude: stops that ask, rang in that turn', 5],
    ['codex: stops heard', 15], ['codex: stops that ask', 10], ['codex: stops that ask, rang in that turn', 5]] as const) {
    expect(skill(section.outsideTeam, `${name} (computer-days; stops)`)).toMatchObject({ computers: { day: 5 }, events: { day: stops } })
    expect(skill(section.team, `${name} (computer-days; stops)`)).toMatchObject({ computers: { day: '<5' }, events: { day: '<5' } })
  }
  const labels = ['no dial attached', 'rang in that turn', 'a Clarify turn', 'a yes within the once rule']
  for (const name of DIAL_SKILL_ENGINES.flatMap(e => labels.map(label => `${e}: stops that ask, no nudge, ${label} (computer-days; stops)`))) {
    expect(skill(section.outsideTeam, name)).toMatchObject({ computers: { day: 5 }, events: { day: 5 } })
    expect(skill(section.team, name)).toMatchObject({ computers: { day: '<5' }, events: { day: '<5' } })
  }
  expect(section.outsideTeam.flatMap(s => s.rows.map(r => r.name)).filter(n => n.includes('the person with the agent'))).toEqual([])
  const plugin = (sections: typeof section.outsideTeam) => sections.find(s => s.name === 'Codex plugin (computer-days)')?.rows
    .map(r => [r.name, r.computers.day])
  const states = ['on trusted', 'too old', 'no codex', 'own marketplace', 'update waiting', 'not trusted', 'absent', 'failed']
  expect(plugin(section.outsideTeam)).toEqual([['codex: skill installed (computer-days)', 5], ...states.map(s => [s, 5])])
  expect(plugin(section.team)).toEqual([['codex: skill installed (computer-days)', '<5'], ...states.map(s => [s, '<5'])])
  const version = (sections: typeof section.outsideTeam) => sections.find(s => s.name === 'Codex version (computer-days)')?.rows
    .map(r => [r.name, r.computers.day])
  const versions = ['below min', 'known', 'newer', 'unknown']
  expect(version(section.outsideTeam)).toEqual([['codex: skill installed (computer-days)', 5], ...versions.map(v => [v, 5])])
  expect(version(section.team)).toEqual([['codex: skill installed (computer-days)', '<5'], ...versions.map(v => [v, '<5'])])
  const waiting = (sections: typeof section.outsideTeam, name: string) => sections.find(s => s.name === 'Waiting cards')?.rows
    .find(r => r.name === `claude: ${name}`)
  expect(waiting(section.outsideTeam, 'shown')).toMatchObject({ computers: { day: 5 }, events: { day: 10 } })
  expect(waiting(section.outsideTeam, 'answered, 30 s to 2 min')).toMatchObject({ computers: { day: 5 }, events: { day: 5 } })
  expect(waiting(section.team, 'shown')).toMatchObject({ computers: { day: '<5' }, events: { day: '<5' } })
  expect(section.voice.outsideTeam.dial.clips.day).toBe(1)
  expect(section.voice.outsideTeam.rest.clips.day).toBe('<5')
}, 60_000)

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_IDS, UNKNOWN_APP } from '../cable/hosts/hostDetect.js'
import type { NeedRow } from '../cable/needs.js'
import { ENGINES } from '../engines/types.js'
import { composeNotice, isNoticeResult, noticeKind } from './dialNotice.js'
import {
  DIAL_DERIVED_METRICS, DIAL_DEVICE_METRICS, DIAL_FILE_METRICS, DIAL_FLAG_METRICS, DIAL_NEEDS_ROW_KINDS, DIAL_NOTICE_KINDS,
  DIAL_NOTICE_RESULTS, DIAL_REMOTE_ROW_KINDS, DIAL_RETIRED_METRICS, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MARGIN_METRICS, DIAL_USAGE_MAX_COUNT, DIAL_USAGE_METRICS, DIAL_VOICE_SURFACE,
  DIAL_VOICE_SURFACE_HEADER, DIAL_WAIT_RAW_METRICS,
} from './dialUsageContract.js'
import { PRODUCT_USAGE_METRICS } from './productUsageContract.js'

describe('the dial usage vocabulary', () => {
  it('names every engine the daemon knows, then other', () =>
    expect(DIAL_USAGE_ENGINES).toEqual([...ENGINES, 'other']))

  it('names every dial host, the unknown app as other', () =>
    expect([...DIAL_USAGE_HOSTS].sort()).toEqual(
      APP_IDS.map((id) => id === UNKNOWN_APP ? 'other' : id.replaceAll('-', '_')).sort()))

  it('every name is unique, at most 64 characters, starts with dial_, and is no product usage name', () => {
    const all: readonly string[] = [...DIAL_DEVICE_METRICS, ...DIAL_WAIT_RAW_METRICS, ...DIAL_DERIVED_METRICS]
    expect(new Set(all).size).toBe(all.length)
    const product = new Set<string>(PRODUCT_USAGE_METRICS)
    for (const name of all) {
      expect(name.length).toBeLessThanOrEqual(64)
      expect(name).toMatch(/^dial_[a-z0-9_]+$/)
      expect(product.has(name)).toBe(false)
    }
  })

  it('the file holds the devices\' names and the waits; a report, the devices\' names and the gateway\'s', () => {
    expect([...DIAL_FILE_METRICS].sort()).toEqual([...DIAL_DEVICE_METRICS, ...DIAL_WAIT_RAW_METRICS].sort())
    expect([...DIAL_USAGE_METRICS].sort()).toEqual([...DIAL_DEVICE_METRICS, ...DIAL_DERIVED_METRICS].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS)
    const file = new Set<string>(DIAL_FILE_METRICS)
    expect(DIAL_WAIT_RAW_METRICS.filter((m) => usage.has(m))).toEqual([])
    expect(DIAL_DERIVED_METRICS.filter((m) => file.has(m))).toEqual([])
  })

  it('a flag is a computer count by its name', () => {
    const named = [...new Set<string>([...DIAL_FILE_METRICS, ...DIAL_USAGE_METRICS])]
      .filter((m) => /_installation(s|_days)$/.test(m)).sort()
    expect([...DIAL_FLAG_METRICS].sort()).toEqual(named)
    const flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const margin of DIAL_USAGE_MARGIN_METRICS) expect(flags.has(margin)).toBe(true)
  })

  // The names sent to the PM for the value from the dial: each count with its computer flag, sent as it comes, and the
  // period flags the gateway derives as a day closes.
  it('names the value from the dial', () => {
    const device = new Set<string>(DIAL_DEVICE_METRICS)
    expect(device.has('dial_value_installation_days')).toBe(true)
    for (const count of ['ring_answered_2m', 'ring_answered_10m', 'ring_away_answered_2m', 'ring_away_answered_10m',
      'done_away_prompted_10m']) {
      expect(device.has(`dial_value_${count}`), count).toBe(true)
      expect(device.has(`dial_value_${count}_installation_days`), count).toBe(true)
    }
    expect(DIAL_DERIVED_METRICS).toEqual(expect.arrayContaining(['dial_value_week_installations', 'dial_value_28d_installations']))
  })

  // The names sent to the PM for the dial skill's use (docs/plans/2026-11-26-dial-skill-usage-design.md), and those of
  // the open cards an agent keeps (docs/plans/2026-12-08-dial-needs-list-design.md, "Measures").
  it('names the dial skill\'s use: twenty-two names, six of them computer flags', () => {
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_(skill|notice)_(?!waiting_)/.test(m)).sort()).toEqual([
      'dial_skill_claude_installation_days', 'dial_skill_codex_installation_days', 'dial_notice_installation_days',
      'dial_notice_claude', 'dial_notice_codex', 'dial_notice_other', 'dial_notice_claude_installation_days',
      'dial_notice_codex_installation_days', 'dial_notice_other_installation_days', 'dial_notice_shown',
      'dial_notice_no_dial', 'dial_notice_limited', 'dial_notice_proceeding', 'dial_notice_waiting', 'dial_notice_plain',
      'dial_notice_reminded', 'dial_notice_reminder_closed', 'dial_notice_reminder_rang', 'dial_notice_open_max_1',
      'dial_notice_open_max_2_3', 'dial_notice_open_max_4_10', 'dial_notice_limited_full',
    ].sort())
    expect(DIAL_FLAG_METRICS.filter((m) => /^dial_(skill|notice)_(?!waiting_)/.test(m)).sort()).toEqual([
      'dial_skill_claude_installation_days', 'dial_skill_codex_installation_days', 'dial_notice_installation_days',
      'dial_notice_claude_installation_days', 'dial_notice_codex_installation_days', 'dial_notice_other_installation_days',
    ].sort())
  })

  // docs/plans/2026-12-01-waiting-answered-counts-design.md, "Names", and docs/plans/2026-12-02-notice-long-design.md, D3
  // (Clarify is Claude Code's alone): written out from them, not from the contract's lists.
  it('names the waiting cards: forty-five names, five of them computer flags', () => {
    const every = ['installation_days', 'shown', 'answered_under_30s', 'answered_30s_to_2m', 'answered_2m_to_10m',
      'answered_10m_to_1h', 'answered_over_1h']
    const named = (agents: string[], ends: string[]) => agents.flatMap((a) => ends.map((e) => `dial_notice_waiting_${a}_${e}`))
    const names = [...named(['claude', 'codex'], [...every, 'unprompted', 'maybe', 'none']),
      ...named(['claude_pane', 'codex_pane', 'other'], [...every, 'unknown']), 'dial_notice_waiting_claude_clarified']
    expect(names).toHaveLength(45)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_notice_waiting_/.test(m)).sort()).toEqual([...names].sort())
    expect(DIAL_FLAG_METRICS.filter((m) => /^dial_notice_waiting_/.test(m)).sort()).toEqual(
      named(['claude', 'codex', 'claude_pane', 'codex_pane', 'other'], ['installation_days']).sort())
  })

  // Older CLIs send them, so the backend takes them; nothing this CLI writes, sends or counts as a flag may hold one.
  it('six names are retired: in none of the device, file, usage and flag lists', () => {
    expect(DIAL_RETIRED_METRICS).toEqual(['dial_notice_answered_10m', 'dial_notice_present_answered_10m',
      'dial_stop_claude_no_nudge_present', 'dial_stop_codex_no_nudge_present', 'dial_notice_present', 'dial_notice_present_roused'])
    const lists = new Set<string>([...DIAL_DEVICE_METRICS, ...DIAL_FILE_METRICS, ...DIAL_USAGE_METRICS, ...DIAL_FLAG_METRICS])
    expect(DIAL_RETIRED_METRICS.filter((m) => lists.has(m))).toEqual([])
  })

  // Part 5's counts (docs/plans/2026-11-26-needs-you-right-design.md, "Part 5's counts"): events, not computer flags.
  it('names the second look\'s counts: four, none a computer flag', () => {
    const four = ['dial_nudge_claude', 'dial_nudge_codex', 'dial_nudge_claude_rang', 'dial_nudge_codex_rang']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_nudge_/.test(m)).sort()).toEqual([...four].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of four) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
    }
  })

  // docs/plans/2026-12-01-dial-stop-counts-design.md, "Names": written out from it, not from the contract's lists.
  it('names the stops heard: eight names, two of them computer flags', () => {
    const eight = ['dial_stop_claude_installation_days', 'dial_stop_claude', 'dial_stop_claude_ask', 'dial_stop_claude_ask_rang',
      'dial_stop_codex_installation_days', 'dial_stop_codex', 'dial_stop_codex_ask', 'dial_stop_codex_ask_rang']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_stop_/.test(m) && !/_no_nudge_/.test(m)).sort()).toEqual([...eight].sort())
    expect(DIAL_FLAG_METRICS.filter((m) => /^dial_stop_/.test(m)).sort()).toEqual(
      ['dial_stop_claude_installation_days', 'dial_stop_codex_installation_days'])
    const usage = new Set<string>(DIAL_USAGE_METRICS)
    for (const name of eight) expect(usage.has(name), name).toBe(true)
  })

  // docs/plans/2026-12-07-codex-plugin-daemon-design.md, (iii): with dial_nudge_<e> they add up to dial_stop_<e>_ask.
  it('names why an ask got no nudge: eight counts, no flag', () => {
    const eight = ['dial_stop_claude_no_nudge_no_dial', 'dial_stop_claude_no_nudge_rang',
      'dial_stop_claude_no_nudge_clarify', 'dial_stop_claude_no_nudge_cooldown', 'dial_stop_codex_no_nudge_no_dial',
      'dial_stop_codex_no_nudge_rang', 'dial_stop_codex_no_nudge_clarify', 'dial_stop_codex_no_nudge_cooldown']
    expect(DIAL_DEVICE_METRICS.filter((m) => /_no_nudge_/.test(m)).sort()).toEqual([...eight].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of eight) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
    }
  })

  // docs/plans/2026-12-07-codex-plugin-daemon-design.md, (ii): read against dial_skill_codex_installation_days.
  it('names the Codex plugin\'s states: eight computer flags', () => {
    const eight = ['on_trusted', 'too_old', 'no_codex', 'own_marketplace', 'update_waiting', 'not_trusted', 'absent', 'failed']
      .map((s) => `dial_codex_plugin_${s}_installation_days`)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_codex_plugin_/.test(m)).sort()).toEqual([...eight].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of eight) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(true)
    }
  })

  // docs/plans/2026-12-07-codex-0174-hook-trust-design.md: read against dial_skill_codex_installation_days.
  it('names Codex\'s version buckets: four computer flags', () => {
    const four = ['below_min', 'known', 'newer', 'unknown'].map((v) => `dial_codex_version_${v}_installation_days`)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_codex_version_/.test(m)).sort()).toEqual([...four].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of four) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(true)
    }
  })

  // docs/plans/2026-12-11-pro-needs-ignore-design.md, "Measures": written out from it, not from the contract's lists.
  it('names the Needs you rows a dial cleared: three counts by kind, no flag', () => {
    const three = ['dial_needs_ignored_card', 'dial_needs_ignored_wait', 'dial_needs_ignored_pane']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_needs_ignored_/.test(m)).sort()).toEqual([...three].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of three) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
      expect(name.length, name).toBeLessThanOrEqual(64)
      expect(name, name).toMatch(/^dial_[a-z0-9_]+$/)
    }
  })

  // docs/plans/2026-12-15-dialog-needs-you-design.md, docs/plans/2026-12-17-claude-waiting-screens-design.md and
  // docs/plans/2026-12-17-codex-waiting-screens-design.md, "Measure(s)": written out from them, not from the
  // contract's lists.
  it('names the dialog rings: a count per kind, no flag (#5479, #5622, #5623, #5653, #5900, #6144, #6154, #6173)', () => {
    const kinds = ['dial_needs_dialog_account', 'dial_needs_dialog_trust', 'dial_needs_dialog_sign_in',
      'dial_needs_dialog_update', 'dial_needs_dialog_model', 'dial_needs_dialog_bypass', 'dial_needs_dialog_api_key',
      'dial_needs_dialog_org_settings', 'dial_needs_dialog_held_message', 'dial_needs_dialog_mcp_input',
      'dial_needs_dialog_resume', 'dial_needs_dialog_credits', 'dial_needs_dialog_auto_mode',
      'dial_needs_dialog_renderer', 'dial_needs_dialog_scrolled', 'dial_needs_dialog_cut', 'dial_needs_dialog_draft', 'dial_needs_dialog_daemon', 'dial_needs_dialog_sandbox', 'dial_needs_dialog_verify',
      'dial_needs_dialog_safety', 'dial_needs_dialog_open_elsewhere', 'dial_needs_dialog_other_account']
    expect(kinds).toHaveLength(23)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_needs_dialog_/.test(m)).sort()).toEqual([...kinds].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of kinds) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
      expect(name.length, name).toBeLessThanOrEqual(64)
      expect(name, name).toMatch(/^dial_[a-z0-9_]+$/)
    }
  })

  // docs/plans/2026-12-18-remote-needs-rows-design.md, "Measures and logs": written out from it, not from the
  // contract's lists.
  it('names a linked computer\'s rows: twenty-five counts, no flag (#5683)', () => {
    const kinds = ['wait', 'question', 'dialog', 'menu', 'quota', 'stopped']
    const remote = ['dial_remote_row_wait_shown', 'dial_remote_row_wait_rang', 'dial_remote_row_wait_closed',
      'dial_remote_row_question_shown', 'dial_remote_row_question_rang', 'dial_remote_row_question_closed',
      'dial_remote_row_dialog_shown', 'dial_remote_row_dialog_rang', 'dial_remote_row_dialog_closed',
      'dial_remote_row_menu_shown', 'dial_remote_row_menu_rang', 'dial_remote_row_menu_closed',
      'dial_remote_row_quota_shown', 'dial_remote_row_quota_rang', 'dial_remote_row_quota_closed',
      'dial_remote_row_stopped_shown', 'dial_remote_row_stopped_rang', 'dial_remote_row_stopped_closed']
    const posted = ['dial_row_post_wait', 'dial_row_post_question', 'dial_row_post_dialog', 'dial_row_post_menu',
      'dial_row_post_quota', 'dial_row_post_stopped', 'dial_row_post_failed']
    expect([...remote, ...posted]).toHaveLength(25)
    expect([...DIAL_REMOTE_ROW_KINDS]).toEqual(kinds)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_remote_row_/.test(m)).sort()).toEqual([...remote].sort())
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_row_post_/.test(m)).sort()).toEqual([...posted].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of [...remote, ...posted]) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
      expect(name.length, name).toBeLessThanOrEqual(64)
      expect(name, name).toMatch(/^dial_[a-z0-9_]+$/)
    }
  })

  // docs/plans/2026-12-16-card-closes-on-terminal-answer-design.md, "Measures": written out from it, not from the
  // contract's lists.
  it('names an outside wait\'s clear by kind: two counts sent as they come, no flag', () => {
    const two = ['dial_wait_cleared_process', 'dial_wait_cleared_transcript']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_wait_cleared_/.test(m)).sort()).toEqual(two)
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    const raw = new Set<string>(DIAL_WAIT_RAW_METRICS)
    for (const name of two) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name) || raw.has(name), name).toBe(false)
      expect(name.length, name).toBeLessThanOrEqual(64)
    }
  })

  // docs/plans/2026-12-16-turn-without-end-design.md: written out from it, not from the contract's lists.
  it('names each stop told by its engine and place: dial_stopped_<claude|codex>_<pane|outside>', () => {
    const four = ['dial_stopped_claude_pane', 'dial_stopped_claude_outside', 'dial_stopped_codex_pane',
      'dial_stopped_codex_outside']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_stopped_/.test(m)).sort()).toEqual([...four].sort())
    const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
    for (const name of four) {
      expect(usage.has(name), name).toBe(true)
      expect(flags.has(name), name).toBe(false)
      expect(name.length, name).toBeLessThanOrEqual(64)
      expect(name, name).toMatch(/^dial_[a-z0-9_]+$/)
    }
  })

  // docs/plans/2026-12-16-codex-queued-question-design.md, "The measure": written out from it, not from the contract's lists.
  it('names the queued question ring: one count, no flag (#5520)', () => {
    const name = 'dial_needs_question_queued'
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_needs_question_/.test(m))).toEqual([name])
    expect(new Set<string>(DIAL_USAGE_METRICS).has(name)).toBe(true)
    expect(new Set<string>(DIAL_FLAG_METRICS).has(name)).toBe(false)
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/^dial_[a-z0-9_]+$/)
  })

  // The contract imports nothing, so this pins its row kinds to the devices' own (NeedRow of cable/needs.ts).
  it('names a Needs you row\'s kinds as cable/needs.ts does', () => {
    const kinds: Record<NeedRow['kind'], true> = { card: true, wait: true, pane: true }
    expect([...DIAL_NEEDS_ROW_KINDS].sort()).toEqual(Object.keys(kinds).sort())
  })

  // docs/plans/2026-12-16-passing-states-capacity-design.md, "The names": written out from it, not from the lists.
  it('names the rings and passing states: twenty-two names, one computer flag', () => {
    const names = [
      ...['harness', 'hook', 'remote'].flatMap((s) => [`dial_ring_wait_${s}`, `dial_ring_wait_${s}_cleared_5s`]),
      ...['harness', 'hook', 'herdr_core', 'listing', 'remote', 'rollout']
        .flatMap((s) => [`dial_ring_failed_${s}`, `dial_ring_failed_${s}_cleared_5s`]),
      ...['quota', 'capacity', 'other'].map((k) => `dial_ring_failed_kind_${k}`), 'dial_ring_installation_days']
    expect(names).toHaveLength(22)
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_ring_/.test(m)).sort()).toEqual([...names].sort())
    expect(DIAL_FLAG_METRICS.filter((m) => /^dial_ring_/.test(m))).toEqual(['dial_ring_installation_days'])
    const usage = new Set<string>(DIAL_USAGE_METRICS)
    for (const name of names) expect(usage.has(name), name).toBe(true)
  })

  // The contract imports nothing, so this pins its words to the devices' own.
  it('names a notice\'s answers and kinds as lib/dialNotice.ts does', () => {
    // `not needed` is an answer and no count.
    expect(isNoticeResult('not needed')).toBe(true)
    expect(DIAL_NOTICE_RESULTS).not.toContain('not_needed')
    expect(DIAL_NOTICE_RESULTS).toHaveLength(3)
    for (const result of DIAL_NOTICE_RESULTS) expect(isNoticeResult(result.replaceAll('_', ' ')), result).toBe(true)
    expect(DIAL_NOTICE_KINDS).toHaveLength(3)
    for (const kind of DIAL_NOTICE_KINDS) {
      expect(noticeKind(composeNotice('q', 's', kind === 'plain' ? undefined : kind)), kind).toBe(kind)
    }
  })

  it('a report of the 64 longest names at DIAL_USAGE_MAX_COUNT fits the backend\'s 8 KiB body', () => {
    const counters = Object.fromEntries([...DIAL_USAGE_METRICS].sort((a, b) => b.length - a.length).slice(0, 64)
      .map((m) => [m, DIAL_USAGE_MAX_COUNT]))
    const report = {
      schemaVersion: 1, revision: 2 ** 31, id: randomUUID(), day: '2026-11-23',
      context: { surface: 'cli', release: '10.10.100', platform: 'windows', channel: 'production' }, counters,
    }
    expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThanOrEqual(8192)
  })

  it('imports nothing, so the backend\'s copy is the same file', () =>
    expect(readFileSync(new URL('./dialUsageContract.ts', import.meta.url), 'utf8')).not.toMatch(/^import /m))

  it('marks the dial\'s voice with one fixed lower-case header and value', () => {
    expect(DIAL_VOICE_SURFACE_HEADER).toBe('x-harness-voice-surface')
    expect(DIAL_VOICE_SURFACE).toBe('dial')
  })

  // docs/plans/2026-12-17-dial-active-funnel-design.md: written out from it, not from the lists.
  it('names the active funnel: three device flags, eight gateway flags, seven gaps for active and for connected (#5604, #6012)', () => {
    const device = ['dial_active_installation_days', 'dial_funnel_connected_installation_days',
      'dial_first_attach_installations']
    const derived = ['dial_active_d1_returning_installations', 'dial_active_d7_returning_installations',
      'dial_active_d28_returning_installations', 'dial_new_installations', 'dial_new_active_installations',
      'dial_new_d1_returning_installations', 'dial_new_d7_returning_installations', 'dial_new_d28_returning_installations',
      'dial_active_gap_1_installation_days', 'dial_active_gap_2_installation_days', 'dial_active_gap_3_installation_days',
      'dial_active_gap_4_installation_days', 'dial_active_gap_5_installation_days', 'dial_active_gap_6_installation_days',
      'dial_active_gap_7plus_installation_days',
      'dial_connected_gap_1_installation_days', 'dial_connected_gap_2_installation_days', 'dial_connected_gap_3_installation_days',
      'dial_connected_gap_4_installation_days', 'dial_connected_gap_5_installation_days', 'dial_connected_gap_6_installation_days',
      'dial_connected_gap_7plus_installation_days']
    expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_(active|funnel|first_attach)_/.test(m)).sort()).toEqual([...device].sort())
    expect(DIAL_DERIVED_METRICS.filter((m) => /^dial_(active|new|connected_gap)_/.test(m)).sort()).toEqual([...derived].sort())
    expect(DIAL_USAGE_METRICS).toEqual(expect.arrayContaining([...device, ...derived]))
    expect(DIAL_FLAG_METRICS).toEqual(expect.arrayContaining([...device, ...derived]))
    const file = new Set<string>(DIAL_FILE_METRICS)
    expect(derived.filter((m) => file.has(m))).toEqual([])
  })
})
